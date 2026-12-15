import { HttpError, send, wrap, jsonBody, str } from './_lib/http.js'
import { saveRsvp, syncPending } from './_lib/rsvps.js'

export default wrap(async (req, res) => {
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
  const b = jsonBody(req)
  if (b['bot-field']) return send(res, 200, { ok: true }) // honeypot: pretend success
  const name = str(b.name, 80)
  if (!name) throw new HttpError(400, 'Please enter your name.')
  const attending = b.attending === 'no' ? 'No' : 'Yes'
  const guests = attending === 'No' ? 0 : Math.min(10, Math.max(1, parseInt(b.guests, 10) || 1))
  await saveRsvp({ name, guests, attending, message: str(b.message, 400) }) // saved first: this is the RSVP
  try { await syncPending() } catch (e) { console.error('RSVP saved, but copying to the Google Sheet failed:', e?.message) } // optional copy
  send(res, 200, { ok: true })
})
