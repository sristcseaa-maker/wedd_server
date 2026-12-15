// Standalone Node server: used for local development and for Render (npm start).
// On Vercel you don't need this file: each file in api/ is deployed as its own function.
import http from 'node:http'
import auth from './api/auth.js'
import rsvp from './api/rsvp.js'
import music from './api/music.js'
import admin from './api/admin.js'
import health from './api/health.js'

const routes = { auth, rsvp, music, admin, health }
http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname
  // Render health check / uptime pings (no database call, always fast)
  if (path === '/' || path === '/healthz') { res.setHeader('Content-Type', 'application/json'); return res.end('{"ok":true}') }
  const m = /^\/api\/([a-z]+)\/?$/.exec(path)
  const handler = m && routes[m[1]]
  if (!handler) { res.statusCode = 404; res.setHeader('Content-Type', 'application/json'); return res.end('{"error":"Not found"}') }
  if (req.method === 'POST') {
    const chunks = []; let n = 0
    for await (const c of req) { n += c.length; if (n > 3e6) { res.statusCode = 413; return res.end() } chunks.push(c) }
    try { req.body = JSON.parse(Buffer.concat(chunks).toString()) } catch { req.body = {} }
  }
  handler(req, res)
}).listen(Number(process.env.PORT) || 4000, '0.0.0.0', () => console.log(`API listening on port ${process.env.PORT || 4000}`))
process.on('SIGTERM', () => process.exit(0))
