import { getDb, dbName } from './_lib/db.js'
import { signToken, readToken } from './_lib/auth.js'
import { send, wrap } from './_lib/http.js'
import { storageTest } from './_lib/music.js'

const has = (...k) => k.every((x) => !!process.env[x])
const msgOf = (e) => (e && e.message) || 'failed'

/**
 * GET /api/health          -> which settings are present (true/false only).
 * GET /api/health?deep=1   -> also really connects: MongoDB ping + read/write permission, song storage, and a sign-in token round trip.
 * Never returns secrets or connection strings.
 */
export default wrap(async (req, res) => {
  const out = {
    ok: true,
    settings: {
      mongo: has('MONGODB_URI'),
      authSecret: (process.env.AUTH_SECRET || '').length >= 24,
      googleAccount: has('GOOGLE_CLIENT_EMAIL', 'GOOGLE_PRIVATE_KEY'), // the sheet itself is chosen in the admin panel
    },
  }
  if (new URL(req.url, 'http://x').searchParams.get('deep')) {
    const t0 = Date.now()
    out.mongo = { connected: false }
    try {
      const db = await getDb()
      await db.command({ ping: 1 })
      out.mongo = { connected: true, database: dbName(), ms: Date.now() - t0 }
      // a real write+delete proves the user may write (needed for sign-up)
      await db.collection('settings').updateOne({ _id: 'healthcheck' }, { $set: { at: new Date() } }, { upsert: true })
      await db.collection('settings').deleteOne({ _id: 'healthcheck' })
      out.mongo.canWrite = true
      const users = await db.collection('users').countDocuments({}, { limit: 1 })
      const signup = await db.collection('settings').findOne({ _id: 'signup' })
      out.accounts = { exists: users > 0, signupOpen: users === 0 || signup?.open === true }
      out.music = { stored: false }
      try { out.music = { stored: true, ...(await storageTest()) } } catch (e) { out.music.error = msgOf(e) }
    } catch (e) { out.mongo.error = msgOf(e) }
    out.auth = { working: false }
    try { out.auth.working = readToken(signToken('check'))?.uid === 'check' } catch (e) { out.auth.error = msgOf(e) }
    out.ok = !!(out.mongo.connected && out.mongo.canWrite && out.auth.working && out.music?.stored)
  }
  send(res, out.ok ? 200 : 503, out)
})
