import { JWT } from 'google-auth-library'
import { getDb } from './db.js'
import { HttpError } from './http.js'

export const HEADER = ['Time (IST)', 'Name', 'Guests', 'Attending', 'Message']
let client

/** The server holds ONE Google service account. Each admin shares THEIR sheet with its email, then picks that sheet in the admin panel. */
export const serviceEmail = () => process.env.GOOGLE_CLIENT_EMAIL || ''
export const accountReady = () => !!(process.env.GOOGLE_CLIENT_EMAIL && process.env.GOOGLE_PRIVATE_KEY)
function auth() {
  if (!client) {
    if (!accountReady()) throw new HttpError(500, 'Google service account is not configured on the server (GOOGLE_CLIENT_EMAIL / GOOGLE_PRIVATE_KEY).')
    client = new JWT({ email: process.env.GOOGLE_CLIENT_EMAIL, key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n'), scopes: ['https://www.googleapis.com/auth/spreadsheets'] })
  }
  return client
}

/** Accepts a full Google Sheets link or a bare sheet id. */
export function parseSheetId(input) {
  const s = String(input || '').trim()
  const m = /\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/.exec(s)
  const id = m ? m[1] : s
  if (!/^[a-zA-Z0-9_-]{20,100}$/.test(id)) throw new HttpError(400, 'Paste the full Google Sheet link (or its ID).')
  return id
}

async function call(id, path, { method = 'GET', params, data } = {}) {
  const c = auth() // config errors surface as-is, not as a network error
  try {
    return (await c.request({ url: `https://sheets.googleapis.com/v4/spreadsheets/${id}${path}`, method, params, data })).data
  } catch (e) {
    const status = e?.response?.status, msg = String(e?.response?.data?.error?.message || e.message)
    console.error('Google Sheets error:', status, msg)
    if (/has not been used in project|is disabled|SERVICE_DISABLED/i.test(msg)) throw new HttpError(502, "The Google Sheets API is not switched on for the service account's Google Cloud project.")
    if (status === 404) throw new HttpError(400, 'That sheet was not found. Check the link.')
    if (status === 403) throw new HttpError(400, `No access to that sheet. Share it with ${serviceEmail()} as Editor, then try again.`)
    throw new HttpError(502, 'Could not reach Google Sheets. Please try again.')
  }
}

export async function inspectSheet(id) {
  const d = await call(id, '', { params: { fields: 'properties.title,sheets.properties.title' } })
  return { title: d.properties?.title || 'Untitled sheet', tabs: (d.sheets || []).map((s) => s.properties.title) }
}

// ---- which sheet receives RSVPs: chosen in the admin panel, stored in the settings collection ----
export async function loadConfig() {
  const c = await (await getDb()).collection('settings').findOne({ _id: 'sheet' })
  return c?.sheetId ? { sheetId: c.sheetId, tab: c.tab || 'Sheet1', title: c.title || '' } : null
}
export async function saveConfig({ sheetId, tab, title }, by) {
  await (await getDb()).collection('settings').updateOne({ _id: 'sheet' }, { $set: { sheetId, tab, title, by, at: new Date() } }, { upsert: true })
}
export async function clearConfig() { await (await getDb()).collection('settings').deleteOne({ _id: 'sheet' }) }
export const sheetUrl = (cfg) => `https://docs.google.com/spreadsheets/d/${cfg.sheetId}/edit`

const range = (cfg, r) => encodeURIComponent(`'${cfg.tab.replace(/'/g, "''")}'!${r}`)
const append = (cfg, r, values) => call(cfg.sheetId, `/values/${range(cfg, r)}:append`, { method: 'POST', params: { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' }, data: { values } })

export async function appendRsvp(cfg, { name, guests, attending, message }) {
  const first = await call(cfg.sheetId, `/values/${range(cfg, 'A1:A1')}`)
  if (!first.values?.length) await append(cfg, 'A1', [HEADER])
  const time = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
  await append(cfg, 'A:E', [[time, name, guests, attending, message]]) // RAW: guest text is never treated as a formula
}

export async function readRsvps(cfg) {
  const rows = (await call(cfg.sheetId, `/values/${range(cfg, 'A:E')}`)).values || []
  if (rows[0]?.[0] === HEADER[0]) rows.shift()
  return rows
    .filter((r) => r.some((c) => String(c || '').trim()))
    .map((r) => ({ time: r[0] || '', name: r[1] || '', guests: r[2] || '', attending: r[3] || '', message: r[4] || '' }))
    .reverse() // newest first
}

/** Appends many RSVP rows at once (header written once). Used to copy RSVPs from MongoDB into the sheet. */
export async function appendRsvps(cfg, rows) {
  if (!rows.length) return
  const first = await call(cfg.sheetId, `/values/${range(cfg, 'A1:A1')}`)
  if (!first.values?.length) await append(cfg, 'A1', [HEADER])
  await append(cfg, 'A:E', rows.map((r) => [r.time, r.name, r.guests, r.attending, r.message])) // RAW: guest text is never treated as a formula
}
