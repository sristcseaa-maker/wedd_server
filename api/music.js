import { HttpError, send, wrap } from './_lib/http.js'
import { getQueue, streamSong } from './_lib/music.js'

/**
 * Public. GET /api/music            -> the playlist the wedding site plays, in order: { tracks: [{ id, title, url } | { id, default: true }] }.
 *         GET /api/music?file=<id>  -> the audio itself, streamed from MongoDB with Range support.
 * The first form never fails loudly: on a database problem the site keeps playing its bundled default song.
 */
export default wrap(async (req, res) => {
  const file = new URL(req.url, 'http://x').searchParams.get('file')
  if (file) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed')
    return streamSong(req, res, file)
  }
  try {
    send(res, 200, { tracks: await getQueue() })
  } catch (e) {
    console.error('music lookup failed:', e?.message)
    send(res, 200, { tracks: null })
  }
})
