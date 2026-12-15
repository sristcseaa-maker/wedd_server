import { ObjectId } from 'mongodb'
import { getDb } from './db.js'
import { HttpError } from './http.js'
import { appendRsvps, loadConfig } from './sheets.js'

/** RSVPs are stored in MongoDB (the source of truth). A connected Google Sheet is an optional copy: a sheet problem never loses or rejects an RSVP. */
const col = async () => {
  const c = (await getDb()).collection('rsvps')
  if (!globalThis.__rsvpIdx) globalThis.__rsvpIdx = c.createIndex({ createdAt: -1 }).catch(() => { globalThis.__rsvpIdx = undefined })
  return c
}

export async function saveRsvp({ name, guests, attending, message }) {
  const c = await col()
  const time = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
  const doc = { name, guests, attending, message, time, createdAt: new Date(), synced: false }
  doc._id = (await c.insertOne(doc)).insertedId
  return doc
}

export async function listRsvps() {
  const rows = await (await col()).find({}).sort({ createdAt: -1 }).limit(2000).toArray()
  return rows.map((r) => ({ id: String(r._id), time: r.time, name: r.name, guests: String(r.guests), attending: r.attending, message: r.message || '', synced: !!r.synced }))
}

export async function countPending() { return (await col()).countDocuments({ synced: { $ne: true } }) }

/** Copies every RSVP that is not in the sheet yet (oldest first). Returns how many were copied; throws if the sheet refuses. */
export async function syncPending() {
  const cfg = await loadConfig()
  if (!cfg) return 0
  const c = await col()
  const rows = await c.find({ synced: { $ne: true } }).sort({ createdAt: 1 }).limit(500).toArray()
  if (!rows.length) return 0
  await appendRsvps(cfg, rows)
  await c.updateMany({ _id: { $in: rows.map((r) => r._id) } }, { $set: { synced: true } })
  return rows.length
}

/** A different sheet (or tab) was connected: mark everything as not copied so all RSVPs go into it. */
export async function resetSynced() { await (await col()).updateMany({}, { $set: { synced: false } }) }

const rid = (v) => { try { return new ObjectId(String(v)) } catch { throw new HttpError(400, 'Invalid RSVP.') } }

/** Admin edit. Declined RSVPs always count 0 guests, like new ones. (A copy already in the Google Sheet is not changed.) */
export async function updateRsvp(id, { name, guests, attending, message }) {
  const yes = attending !== 'No'
  const r = await (await col()).updateOne({ _id: rid(id) }, { $set: { name, attending: yes ? 'Yes' : 'No', guests: yes ? Math.min(10, Math.max(1, parseInt(guests, 10) || 1)) : 0, message, editedAt: new Date() } })
  if (!r.matchedCount) throw new HttpError(404, 'That RSVP no longer exists.')
}
export async function deleteRsvp(id) {
  const r = await (await col()).deleteOne({ _id: rid(id) })
  if (!r.deletedCount) throw new HttpError(404, 'That RSVP no longer exists.')
}
