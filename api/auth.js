import { getDb } from './_lib/db.js'
import { HttpError, send, wrap, jsonBody, str, action } from './_lib/http.js'
import { RENEW_BELOW, checkCsrf, checkPassword, getSession, getSetupCode, getUser, hashPassword, publicUser, safeEqual, sessionCookie, signToken } from './_lib/auth.js'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export default wrap(async (req, res) => {
  const a = action(req)
  const db = await getDb()
  const users = db.collection('users'), settings = db.collection('settings')
  const isFirstRun = async () => (await users.countDocuments({}, { limit: 1 })) === 0
  const signupOpen = async () => (await isFirstRun()) || (await settings.findOne({ _id: 'signup' }))?.open === true

  // Session check: is this browser really signed in? Verifies the cookie signature, expiry AND that the account still exists in MongoDB.
  // Active sessions close to their end are renewed, so someone using the panel is not logged out mid-task.
  if (a === 'check') {
    const t0 = Date.now()
    const ses = await getSession(req)
    if (!ses.ok) return send(res, 200, { valid: false, reason: ses.reason }, ses.reason === 'no-session' ? {} : { 'Set-Cookie': sessionCookie(req, '', 0) })
    const left = ses.exp - Math.floor(Date.now() / 1000)
    const headers = left < RENEW_BELOW ? { 'Set-Cookie': sessionCookie(req, signToken(ses.user._id)) } : {}
    return send(res, 200, { valid: true, user: publicUser(ses.user), expiresAt: (headers['Set-Cookie'] ? Math.floor(Date.now() / 1000) + 7 * 24 * 3600 : ses.exp) * 1000, renewed: !!headers['Set-Cookie'], ms: Date.now() - t0 }, headers)
  }

  if (a === 'status') {
    const first = await isFirstRun()
    const u = await getUser(req)
    return send(res, 200, {
      firstRun: first,
      signupOpen: first || (await signupOpen()),
      setupCodeRequired: !!(await getSetupCode()),
      user: u ? publicUser(u) : null,
    })
  }

  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
  checkCsrf(req)
  const b = jsonBody(req)

  if (a === 'signout') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) })

  const email = str(b.email, 120).toLowerCase()
  const pw = String(b.password || '')
  if (!EMAIL.test(email)) throw new HttpError(400, 'Enter a valid email address.')

  if (a === 'signin') {
    const u = await users.findOne({ email })
    if (u?.lockUntil && u.lockUntil > new Date()) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.')
    if (!u || !(await checkPassword(pw, u.passHash))) {
      if (u) {
        const fails = (u.fails || 0) + 1
        await users.updateOne({ _id: u._id }, { $set: fails >= 5 ? { fails: 0, lockUntil: new Date(Date.now() + 10 * 60e3) } : { fails } })
      }
      throw new HttpError(401, 'Incorrect email or password.')
    }
    await users.updateOne({ _id: u._id }, { $set: { fails: 0 }, $unset: { lockUntil: '' } })
    return send(res, 200, { user: publicUser(u) }, { 'Set-Cookie': sessionCookie(req, signToken(u._id)) })
  }

  if (a === 'signup') {
    const name = str(b.name, 60)
    if (name.length < 2) throw new HttpError(400, 'Enter your name.')
    if (pw.length < 8 || pw.length > 128) throw new HttpError(400, 'Password must be 8 to 128 characters.')
    const passHash = await hashPassword(pw)

    // The very first account becomes the owner. The claim is an atomic insert, so two simultaneous sign-ups cannot both win.
    // Every sign-up (owner or later admin) must give the current sign-up code when one is set; the owner can change it in the admin panel.
    const code = await getSetupCode()
    const codeOk = !code || safeEqual(b.setupCode || '', code)
    let owner = false
    if (await isFirstRun()) {
      if (!codeOk) throw new HttpError(403, 'Invalid setup code.')
      try {
        await settings.insertOne({ _id: 'owner', email })
        owner = true
        await settings.updateOne({ _id: 'signup' }, { $set: { open: false } }, { upsert: true }) // closed by default once the owner exists
      } catch (e) { if (e.code !== 11000) throw e }
    }
    if (!owner) {
      if ((await settings.findOne({ _id: 'signup' }))?.open !== true) throw new HttpError(403, 'Sign-up is currently closed.')
      if (!codeOk) throw new HttpError(403, 'Invalid setup code.')
    }

    const doc = { email, name, passHash, role: owner ? 'owner' : 'admin', createdAt: new Date() }
    try { doc._id = (await users.insertOne(doc)).insertedId }
    catch (e) {
      if (owner) await settings.deleteOne({ _id: 'owner' }) // release the claim so setup can be retried
      throw e.code === 11000 ? new HttpError(409, 'An account with this email already exists.') : e
    }
    return send(res, 201, { user: publicUser(doc) }, { 'Set-Cookie': sessionCookie(req, signToken(doc._id)) })
  }

  throw new HttpError(404, 'Unknown action')
})
