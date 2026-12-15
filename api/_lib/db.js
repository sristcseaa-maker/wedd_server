import { MongoClient } from 'mongodb'
import { HttpError } from './http.js'

/** Valid Mongo database name from MONGODB_DB, else the default (a pasted connection string or a name with '.' would crash). */
export function dbName() {
  const n = (process.env.MONGODB_DB || '').trim()
  if (/^[A-Za-z0-9_-]{1,38}$/.test(n)) return n
  if (n) console.warn('MONGODB_DB is not a valid database name (use something like wedding_site). Using "wedding_site" instead.')
  return 'wedding_site'
}

/** Turns a raw driver error into a message that says what to fix (never includes the connection string or password). */
export function explainDbError(e) {
  const t = `${e?.codeName || ''} ${e?.name || ''} ${e?.message || ''}`
  if (/AuthenticationFailed|bad auth|authentication failed/i.test(t)) return 'MongoDB rejected the username or password in MONGODB_URI.'
  if (/not authorized|Unauthorized|requires authentication/i.test(t)) return 'The MongoDB user can connect but is not allowed to read/write. In Atlas, give it the "Read and write to any database" role.'
  if (/Invalid scheme|Invalid connection string|Invalid URI|must be a string/i.test(t)) return 'MONGODB_URI is not a valid MongoDB connection string.'
  if (/ENOTFOUND|querySrv|getaddrinfo|ECONNREFUSED|EAI_AGAIN/i.test(t)) return 'Cannot find the MongoDB server. Check the host in MONGODB_URI and your internet connection.'
  if (/ServerSelection|timed out|timeout|whitelist|not allowed|SSL|TLS/i.test(t)) return 'Cannot reach MongoDB. In Atlas go to Network Access and allow your IP (use 0.0.0.0/0 on Vercel).'
  return 'Cannot connect to MongoDB.'
}

/** One shared connection per warm serverless instance. MongoDB is used ONLY for admin accounts and sign-up settings. */
export function getDb() {
  if (!process.env.MONGODB_URI) throw new HttpError(500, 'MONGODB_URI is not set on the server.')
  if (!globalThis.__mongo) {
    let client
    try { client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 5, serverSelectionTimeoutMS: 8000 }) }
    catch (e) { throw new HttpError(500, explainDbError(e)) }
    const p = client.connect().then(async (c) => {
      const db = c.db(dbName())
      await db.collection('users').createIndex({ email: 1 }, { unique: true })
      return db
    })
    // A failed attempt is not cached, so the next request retries; callers get a clear, safe message.
    globalThis.__mongo = p.catch((e) => { globalThis.__mongo = undefined; console.error('MongoDB connection failed:', e?.message); throw new HttpError(503, explainDbError(e)) })
  }
  return globalThis.__mongo
}
