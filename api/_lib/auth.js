import crypto from 'node:crypto'
import { ObjectId } from 'mongodb'
import { getDb } from './db.js'
import { HttpError } from './http.js'

const COOKIE = 'wd_session'
const TTL = 7 * 24 * 3600 // 7 days

function secret() {
  const s = process.env.AUTH_SECRET
  if (!s || s.length < 24) throw new HttpError(500, 'AUTH_SECRET must be set on the server (24+ random characters).')
  return s
}
const hmac = (data) => crypto.createHmac('sha256', secret()).update(data).digest()

export function signToken(uid) {
  const p = Buffer.from(JSON.stringify({ uid: String(uid), exp: Math.floor(Date.now() / 1000) + TTL })).toString('base64url')
  return `${p}.${hmac(p).toString('base64url')}`
}
export function readToken(t) {
  if (!t || !t.includes('.')) return null
  const [p, s] = t.split('.')
  const want = hmac(p), got = Buffer.from(s, 'base64url')
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null
  try {
    const d = JSON.parse(Buffer.from(p, 'base64url').toString())
    return d.exp > Date.now() / 1000 ? d : null
  } catch { return null }
}

const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? no(e) : ok(k))))
export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16)
  return `s1$${salt.toString('base64')}$${(await scrypt(pw, salt)).toString('base64')}`
}
export async function checkPassword(pw, stored) {
  const [v, s, k] = String(stored).split('$')
  if (v !== 's1' || !s || !k) return false
  const want = Buffer.from(k, 'base64'), got = await scrypt(pw, Buffer.from(s, 'base64'))
  return got.length === want.length && crypto.timingSafeEqual(got, want)
}
export const safeEqual = (a, b) =>
  crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest())

export function sessionCookie(req, token, maxAge = TTL) {
  const secure = String(req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : ''
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`
}
const cookieOf = (req) => {
  const m = String(req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='))
  return m ? m.slice(COOKIE.length + 1) : ''
}

/** Full session look-up: why it failed (for the auth check), when it ends, and the user read fresh from MongoDB (removed users lose access at once). */
export async function getSession(req) {
  const raw = cookieOf(req)
  if (!raw) return { ok: false, reason: 'no-session' }
  const d = readToken(raw)
  if (!d) return { ok: false, reason: 'expired' }
  let id
  try { id = new ObjectId(d.uid) } catch { return { ok: false, reason: 'invalid' } }
  const user = await (await getDb()).collection('users').findOne({ _id: id }, { projection: { passHash: 0 } })
  return user ? { ok: true, user, exp: d.exp } : { ok: false, reason: 'user-removed' }
}
/** The signed-in user, or null. */
export async function getUser(req) { const s = await getSession(req); return s.ok ? s.user : null }
export const RENEW_BELOW = 3 * 24 * 3600 // sessions with less than 3 days left are renewed while you use the admin panel

/** Blocks cross-site form posts: browsers can't add this custom header cross-origin without a CORS preflight, which we never allow. */
export function checkCsrf(req) {
  if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'wedding-admin') throw new HttpError(403, 'Blocked request.')
}
export async function requireUser(req, { owner = false } = {}) {
  checkCsrf(req)
  const u = await getUser(req)
  if (!u) throw new HttpError(401, 'Please sign in.')
  if (owner && u.role !== 'owner') throw new HttpError(403, 'Only the owner can do this.')
  return u
}
export const publicUser = (u) => ({ id: String(u._id), name: u.name, email: u.email, role: u.role })

/** The sign-up code: set by the owner in the admin panel (stored in MongoDB); until then the ADMIN_SETUP_CODE environment value is used. '' = no code. */
export async function getSetupCode() {
  const d = await (await getDb()).collection('settings').findOne({ _id: 'setupcode' })
  return typeof d?.code === 'string' ? d.code : (process.env.ADMIN_SETUP_CODE || '')
}
