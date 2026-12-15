// Usage: node scripts/google-env.mjs path/to/service-account.json
// Prints the two lines to paste into server/.env (or Vercel env vars). Prints nothing else; never commit the JSON file.
import { readFileSync } from 'node:fs'
const f = process.argv[2]
if (!f) { console.error('Usage: node scripts/google-env.mjs path/to/service-account.json'); process.exit(1) }
const j = JSON.parse(readFileSync(f, 'utf8'))
if (!j.client_email || !j.private_key) { console.error('That file is not a service-account key.'); process.exit(1) }
console.log(`GOOGLE_CLIENT_EMAIL=${j.client_email}`)
console.log(`GOOGLE_PRIVATE_KEY="${j.private_key.replace(/\n/g, '\\n')}"`)
