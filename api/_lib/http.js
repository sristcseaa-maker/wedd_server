export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

export function send(res, status, data, headers = {}) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
  res.end(JSON.stringify(data))
}

/** Wraps a handler so thrown HttpErrors become JSON errors and anything else becomes a generic 500. */
export function wrap(fn) {
  return async (req, res) => {
    try { await fn(req, res) }
    catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message })
      console.error(e)
      send(res, 500, { error: 'Something went wrong on the server.' })
    }
  }
}

export function jsonBody(req) {
  let b = req.body
  if (typeof b === 'string') { try { b = JSON.parse(b) } catch { b = {} } }
  return b && typeof b === 'object' ? b : {}
}

export const str = (v, max) => String(v ?? '').trim().slice(0, max)
export const action = (req) => new URL(req.url, 'http://x').searchParams.get('action') || ''
