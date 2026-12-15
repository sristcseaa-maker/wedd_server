# One-time service setup (server)

- **Google Sheet (optional):** RSVPs are always saved in MongoDB first and shown in the admin panel; a connected sheet just gets a copy. The server needs only the service-account login (`GOOGLE_CLIENT_EMAIL`, `GOOGLE_PRIVATE_KEY`; run `node scripts/google-env.mjs your-key.json` to get both lines) and the Google Sheets API enabled for that project. The sheet itself is NOT configured here: in `/admin` -> Google Sheet tab, an admin pastes their own sheet link after sharing it (as Editor) with the email shown there.
- **MongoDB (everything):** Network Access -> allow `0.0.0.0/0` (Render has no fixed IP on the free plan). One database holds admin accounts and sign-in, the sign-up switch, and the wedding song (audio is stored in 1 MB parts in the `song_chunks` collection, max 30 MB per song). Put the connection link in `MONGODB_URI`. The Atlas free tier has 512 MB, so a few songs are fine.
- **Owner account:** set `ADMIN_SETUP_CODE`; the first sign-up at `/admin` needs it and becomes the owner. Sign-up is then hidden until the owner shows it.

## Check that it works
- `npm run check` (in `server/`) tests MongoDB, a full sign-up/sign-in round trip (with a temporary account it deletes again) and song storage from your `.env`, and tells you exactly what to fix.
- Open `/api/health?deep=1` on the deployed server for the same check; the admin panel's Access tab has a "Run system check" button. While you are signed in, the top bar re-checks your session every minute.
