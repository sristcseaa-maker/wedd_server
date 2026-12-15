import { ObjectId } from 'mongodb'
import { getDb } from './_lib/db.js'
import { HttpError, send, wrap, jsonBody, str, action } from './_lib/http.js'
import { getSetupCode, hashPassword, requireUser } from './_lib/auth.js'
import { accountReady, clearConfig, inspectSheet, loadConfig, parseSheetId, saveConfig, serviceEmail, sheetUrl } from './_lib/sheets.js'
import { countPending, deleteRsvp, listRsvps, resetSynced, syncPending, updateRsvp } from './_lib/rsvps.js'
import { appendToQueue, finishUpload, getQueue, listSongs, removeSong, renameSong, saveChunk, setQueue, startUpload } from './_lib/music.js'

/** Everything here needs a signed-in admin; the few owner-only actions are marked. */
export default wrap(async (req, res) => {
  const a = action(req)
  const ownerOnly = ['users', 'user-update', 'user-remove', 'signup-toggle', 'setup-code', 'setup-code-set'].includes(a)
  const me = await requireUser(req, { owner: ownerOnly })
  const b = req.method === 'POST' ? jsonBody(req) : {}

  switch (a) {
    case 'rsvps': {
      const [cfg, rows, pending] = await Promise.all([loadConfig(), listRsvps(), countPending()])
      return send(res, 200, { rows, sheetConnected: !!cfg, sheetUrl: cfg ? sheetUrl(cfg) : undefined, pending: cfg ? pending : 0 })
    }
    case 'rsvp-update': {
      const name = str(b.name, 80)
      if (!name) throw new HttpError(400, 'The guest name cannot be empty.')
      await updateRsvp(str(b.id, 40), { name, guests: b.guests, attending: b.attending === 'No' || b.attending === 'no' ? 'No' : 'Yes', message: str(b.message, 400) })
      return send(res, 200, { ok: true })
    }
    case 'rsvp-delete':
      await deleteRsvp(str(b.id, 40))
      return send(res, 200, { ok: true })
    case 'rsvp-sync': {
      if (!(await loadConfig())) throw new HttpError(400, 'Connect a Google Sheet first.')
      return send(res, 200, { copied: await syncPending() })
    }
    case 'sheet': {
      const cfg = await loadConfig()
      return send(res, 200, { connected: !!cfg, title: cfg?.title, tab: cfg?.tab, sheetUrl: cfg ? sheetUrl(cfg) : undefined, serviceEmail: serviceEmail(), accountReady: accountReady() })
    }
    case 'sheet-inspect':
      return send(res, 200, await inspectSheet(parseSheetId(b.input)))
    case 'sheet-connect': {
      const sheetId = parseSheetId(b.input)
      const info = await inspectSheet(sheetId)
      const tab = str(b.tab, 100) || info.tabs[0]
      if (!info.tabs.includes(tab)) throw new HttpError(400, 'Pick one of the tabs in that sheet.')
      const prev = await loadConfig()
      await saveConfig({ sheetId, tab, title: info.title }, me.email)
      if (!prev || prev.sheetId !== sheetId || prev.tab !== tab) await resetSynced()
      let copied = 0
      try { copied = await syncPending() } catch (e) { console.error('RSVP copy to new sheet failed:', e?.message) } // RSVPs already received are copied in
      return send(res, 200, { ok: true, title: info.title, tab, copied })
    }
    case 'sheet-disconnect':
      await clearConfig()
      return send(res, 200, { ok: true })

    case 'songs': {
      const [songs, queue] = await Promise.all([listSongs(), getQueue()])
      return send(res, 200, { songs, queue })
    }
    case 'music-start':
      return send(res, 200, await startUpload(str(b.filename, 200), Number(b.size), me.email))
    case 'music-chunk':
      await saveChunk(str(b.id, 40), Number(b.n), String(b.data || ''))
      return send(res, 200, { ok: true })
    case 'music-finish': {
      const song = await finishUpload(str(b.id, 40), str(b.title, 100))
      const mode = b.mode || (b.use ? 'only' : 'none') // only = play just this song, queue = add to the end of the playlist, none = keep in the library
      if (mode === 'only') await setQueue([song.id])
      else if (mode === 'queue') await appendToQueue(song.id)
      return send(res, 200, { ok: true, id: song.id })
    }
    case 'music-queue': // save the whole playlist, in order
      return send(res, 200, { ids: await setQueue(Array.isArray(b.ids) ? b.ids.map((i) => str(i, 40)) : []) })
    case 'music-rename': {
      const title = str(b.title, 100)
      if (!title) throw new HttpError(400, 'The title cannot be empty.')
      await renameSong(str(b.id, 40), title)
      return send(res, 200, { ok: true })
    }
    case 'music-delete':
      await removeSong(str(b.id, 40))
      return send(res, 200, { ok: true })

    case 'users': {
      const db = await getDb()
      const list = await db.collection('users').find({}, { projection: { passHash: 0 } }).sort({ createdAt: 1 }).toArray()
      const s = await db.collection('settings').findOne({ _id: 'signup' })
      return send(res, 200, { signupOpen: s?.open === true, users: list.map((u) => ({ id: String(u._id), name: u.name, email: u.email, role: u.role, createdAt: u.createdAt })) })
    }
    case 'setup-code':
      return send(res, 200, { code: await getSetupCode() })
    case 'setup-code-set': {
      const code = str(b.code, 40)
      if (code.length < 4) throw new HttpError(400, 'The sign-up code must be at least 4 characters.')
      if (/\s/.test(code)) throw new HttpError(400, 'The sign-up code cannot contain spaces.')
      await (await getDb()).collection('settings').updateOne({ _id: 'setupcode' }, { $set: { code, updatedAt: new Date(), by: me.email } }, { upsert: true })
      return send(res, 200, { code })
    }
    case 'signup-toggle': {
      await (await getDb()).collection('settings').updateOne({ _id: 'signup' }, { $set: { open: b.open === true } }, { upsert: true })
      return send(res, 200, { signupOpen: b.open === true })
    }
    case 'user-update': {
      let id
      try { id = new ObjectId(str(b.id, 40)) } catch { throw new HttpError(400, 'Invalid user.') }
      const name = str(b.name, 60), email = str(b.email, 120).toLowerCase(), pw = String(b.password || '')
      if (name.length < 2) throw new HttpError(400, 'Enter the name.')
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new HttpError(400, 'Enter a valid email address.')
      if (pw && (pw.length < 8 || pw.length > 128)) throw new HttpError(400, 'Password must be 8 to 128 characters.')
      const db = await getDb(), users = db.collection('users')
      const target = await users.findOne({ _id: id }, { projection: { email: 1, role: 1 } })
      if (!target) throw new HttpError(404, 'That admin no longer exists.')
      const set = { name, email }, unset = {}
      if (pw) { set.passHash = await hashPassword(pw); set.fails = 0; unset.lockUntil = '' } // a new password also lifts a sign-in lock
      try { await users.updateOne({ _id: id }, unset.lockUntil === undefined ? { $set: set } : { $set: set, $unset: unset }) }
      catch (e) { throw e.code === 11000 ? new HttpError(409, 'Another account already uses this email.') : e }
      if (target.role === 'owner' && target.email !== email) await db.collection('settings').updateOne({ _id: 'owner' }, { $set: { email } })
      return send(res, 200, { ok: true })
    }
    case 'user-remove': {
      let id
      try { id = new ObjectId(str(b.id, 40)) } catch { throw new HttpError(400, 'Invalid user.') }
      if (String(id) === String(me._id)) throw new HttpError(400, 'You cannot remove your own account.')
      await (await getDb()).collection('users').deleteOne({ _id: id })
      return send(res, 200, { ok: true })
    }
  }
  throw new HttpError(404, 'Unknown action')
})
