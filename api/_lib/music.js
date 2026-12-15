import crypto from 'node:crypto'
import { Binary, ObjectId } from 'mongodb'
import { getDb } from './db.js'
import { HttpError } from './http.js'

// Songs live in MongoDB: one `songs` document per file + many `song_chunks` documents holding 1 MiB of audio each.
export const CHUNK = 1024 * 1024
export const MAX_SIZE = 30 * 1024 * 1024
const MAX_SLICE = 3 * CHUNK // one response never exceeds ~3 MB (serverless response limit is 4.5 MB)
const MIME = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', flac: 'audio/flac' }
const EXT = /\.(mp3|m4a|aac|wav|ogg|oga|flac)$/i

let indexed
async function cols() {
  const db = await getDb()
  if (!indexed) {
    indexed = Promise.all([
      db.collection('song_chunks').createIndex({ songId: 1, n: 1 }, { unique: true }),
      db.collection('songs').createIndex({ ready: 1, createdAt: -1 }),
    ]).catch((e) => { indexed = undefined; throw e })
  }
  await indexed
  return { songs: db.collection('songs'), chunks: db.collection('song_chunks'), settings: db.collection('settings') }
}
function oid(v) {
  try { return new ObjectId(String(v)) } catch { throw new HttpError(400, 'Invalid song.') }
}
const urlOf = (id) => `/api/music?file=${id}`

export async function listSongs() {
  const { songs } = await cols()
  const rows = await songs.find({ ready: true }).sort({ createdAt: -1 }).limit(200).toArray()
  return rows.map((s) => ({ id: String(s._id), name: s.name, title: s.title || s.name.replace(/\.[^.]+$/, ''), size: s.size, createdAt: s.createdAt, url: urlOf(s._id) }))
}

// ---- the playlist (queue): songs play one by one in this order, then start again from the first ----
// Stored in settings as { _id: 'playlist', ids: ['default' | songId, ...] }. 'default' is the song bundled with the site.
// Before a playlist is ever saved, the old single "active song" setting is honoured; an empty playlist means the default song.
export const DEFAULT_ID = 'default'
const DEFAULT_TRACK = { id: DEFAULT_ID, title: '', default: true }

async function storedIds() {
  const { settings } = await cols()
  const d = await settings.findOne({ _id: 'playlist' })
  if (Array.isArray(d?.ids)) return d.ids.map(String)
  const old = await settings.findOne({ _id: 'music' })
  return old?.songId ? [String(old.songId)] : []
}

/** The queue as the site plays it: ordered tracks ({id,title,url} or {id,default:true}); songs that were deleted are skipped. */
export async function getQueue() {
  const { songs } = await cols()
  const ids = await storedIds()
  const real = ids.filter((i) => i !== DEFAULT_ID).map((i) => { try { return new ObjectId(i) } catch { return null } }).filter(Boolean)
  const rows = real.length ? await songs.find({ _id: { $in: real }, ready: true }).toArray() : []
  const by = new Map(rows.map((r) => [String(r._id), r]))
  const out = []
  for (const i of ids) {
    if (i === DEFAULT_ID) out.push({ ...DEFAULT_TRACK })
    else { const r = by.get(i); if (r) out.push({ id: i, title: r.title || r.name.replace(/\.[^.]+$/, ''), url: urlOf(r._id) }) }
  }
  return out.length ? out : [{ ...DEFAULT_TRACK }]
}

export async function setQueue(ids) {
  const { songs, settings } = await cols()
  const clean = [...new Set((Array.isArray(ids) ? ids : []).map((i) => String(i)))].slice(0, 100)
  for (const i of clean) {
    if (i === DEFAULT_ID) continue
    if (!(await songs.findOne({ _id: oid(i), ready: true }, { projection: { _id: 1 } }))) throw new HttpError(404, 'A song in the playlist was not found.')
  }
  await settings.updateOne({ _id: 'playlist' }, { $set: { ids: clean, updatedAt: new Date() } }, { upsert: true })
  return clean
}

/** Adds songs at the end of the queue (the default song counts as the queue when nothing has been saved yet). */
export async function appendToQueue(id) {
  const cur = (await getQueue()).map((t) => t.id)
  if (!cur.includes(id)) cur.push(id)
  return setQueue(cur)
}

/** Step 1 of an upload: validate and reserve a song record. Stale half-finished uploads are cleaned up here. */
export async function startUpload(filename, size, by) {
  const m = EXT.exec(String(filename))
  if (!m) throw new HttpError(400, 'Choose an audio file (mp3, m4a, aac, wav, ogg or flac).')
  if (!Number.isFinite(size) || size <= 0) throw new HttpError(400, 'That file is empty.')
  if (size > MAX_SIZE) throw new HttpError(413, `File is too large (limit ${MAX_SIZE / 1048576} MB).`)
  const { songs, chunks } = await cols()
  const stale = await songs.find({ ready: false, createdAt: { $lt: new Date(Date.now() - 3600e3) } }, { projection: { _id: 1 } }).toArray()
  if (stale.length) {
    const ids = stale.map((s) => s._id)
    await chunks.deleteMany({ songId: { $in: ids } }); await songs.deleteMany({ _id: { $in: ids } })
  }
  const ext = m[1].toLowerCase()
  const name = String(filename).replace(/[\\/]/g, '').slice(0, 120)
  const doc = { name, ext, mime: MIME[ext], size, chunks: Math.ceil(size / CHUNK), ready: false, createdAt: new Date(), by: by || '' }
  const { insertedId } = await songs.insertOne(doc)
  return { id: String(insertedId), chunkSize: CHUNK, chunks: doc.chunks }
}

/** Step 2: store one piece (base64) of the file. Sizes are verified so a corrupt upload cannot be marked ready. */
export async function saveChunk(id, n, b64) {
  const { songs, chunks } = await cols()
  const _id = oid(id)
  const s = await songs.findOne({ _id, ready: false })
  if (!s) throw new HttpError(404, 'This upload is no longer open. Start it again.')
  if (!Number.isInteger(n) || n < 0 || n >= s.chunks) throw new HttpError(400, 'Invalid part number.')
  const buf = Buffer.from(String(b64 || ''), 'base64')
  const want = n === s.chunks - 1 ? s.size - CHUNK * (s.chunks - 1) : CHUNK
  if (buf.length !== want) throw new HttpError(400, 'That part arrived damaged. Please upload again.')
  await chunks.replaceOne({ songId: _id, n }, { songId: _id, n, data: new Binary(buf) }, { upsert: true })
}

/** Step 3: confirm every part is present, then publish the song to the list. */
export async function finishUpload(id, title = '') {
  const { songs, chunks } = await cols()
  const _id = oid(id)
  const s = await songs.findOne({ _id, ready: false })
  if (!s) throw new HttpError(404, 'This upload is no longer open. Start it again.')
  if ((await chunks.countDocuments({ songId: _id })) !== s.chunks) throw new HttpError(400, 'The upload is incomplete. Please try again.')
  await songs.updateOne({ _id }, { $set: title ? { ready: true, title } : { ready: true } })
  return { id: String(_id), name: s.name }
}

/** Admin edit: change the title shown for an uploaded song (and on the site if that song is playing). */
export async function renameSong(id, title) {
  const { songs } = await cols()
  const r = await songs.updateOne({ _id: oid(id), ready: true }, { $set: { title } })
  if (!r.matchedCount) throw new HttpError(404, 'That song was not found.')
}

export async function removeSong(id) {
  const { songs, chunks, settings } = await cols()
  const _id = oid(id)
  await chunks.deleteMany({ songId: _id })
  await songs.deleteOne({ _id })
  await settings.updateOne({ _id: 'music', songId: _id }, { $set: { songId: null, title: '' } })
  await settings.updateOne({ _id: 'playlist' }, { $pull: { ids: String(_id) } })
}

/** Public audio endpoint: honours Range requests (needed by browsers to play and seek) and never sends more than ~3 MB at once. */
export async function streamSong(req, res, id) {
  const { songs, chunks } = await cols()
  const s = await songs.findOne({ _id: oid(id), ready: true })
  if (!s) throw new HttpError(404, 'Song not found.')
  const total = s.size
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim())
  let start = 0, end = Math.min(total - 1, MAX_SLICE - 1), partial = false
  if (m && (m[1] || m[2])) {
    partial = true
    if (m[1] === '') { start = Math.max(0, total - Number(m[2])); end = total - 1 } // "last N bytes"
    else { start = Number(m[1]); end = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1) }
    if (start >= total || start > end) { res.statusCode = 416; res.setHeader('Content-Range', `bytes */${total}`); return res.end() }
    end = Math.min(end, start + MAX_SLICE - 1)
  } else if (total > MAX_SLICE) partial = true // a big file asked without a Range: send the first slice, the player asks for the rest
  const first = Math.floor(start / CHUNK), last = Math.floor(end / CHUNK)
  const parts = await chunks.find({ songId: s._id, n: { $gte: first, $lte: last } }).sort({ n: 1 }).toArray()
  if (parts.length !== last - first + 1) throw new HttpError(500, 'This song is damaged. Delete it and upload it again.')
  const body = Buffer.concat(parts.map((p) => p.data.buffer)).subarray(start - first * CHUNK, end - first * CHUNK + 1)
  res.statusCode = partial ? 206 : 200
  res.setHeader('Content-Type', s.mime || 'audio/mpeg')
  res.setHeader('Accept-Ranges', 'bytes')
  res.setHeader('Cache-Control', 'public, max-age=86400')
  res.setHeader('Content-Length', body.length)
  if (partial) res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`)
  res.end(req.method === 'HEAD' ? undefined : body)
}

/** Used by /api/health and `npm run check`: proves MongoDB can store and return binary audio data. */
export async function storageTest() {
  const { chunks } = await cols()
  const songId = new ObjectId(), data = crypto.randomBytes(64 * 1024)
  try {
    await chunks.insertOne({ songId, n: 0, data: new Binary(data) })
    const back = await chunks.findOne({ songId, n: 0 })
    if (!back || !Buffer.from(back.data.buffer).equals(data)) throw new Error('audio data did not read back correctly')
  } finally { await chunks.deleteMany({ songId }) }
  const n = await (await cols()).songs.countDocuments({ ready: true })
  return { songs: n }
}
