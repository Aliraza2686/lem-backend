# Agent portal API (`/api/portal`)

Backend for https://agent.luminaearthminerals.com (frontend repo: `lumina-agent-portal`).
Everything lives in this folder; the website's existing routes and collections are untouched.
Collections are prefixed `portal_` in the existing database.

## Environment variables (Render)

Already set and reused: `MONGO_URI`, `JWT_SECRET`, `RESEND_API_KEY`, `TO_EMAIL`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`.

Optional, with defaults:

| Variable | Default | Purpose |
|---|---|---|
| `PORTAL_URL` | `https://agent.luminaearthminerals.com` | Links in emails |
| `PORTAL_ORIGINS` | `https://agent.luminaearthminerals.com,http://localhost:3000` | Origins allowed to make changes (CSRF check) |
| `PORTAL_EMAIL_FROM` | `Lumina Earth Minerals <info@luminaearthminerals.com>` | Sender (domain already verified in Resend) |
| `PORTAL_ADMIN_NOTIFY` | `TO_EMAIL` | Who gets "new application" emails |
| `PORTAL_ENCRYPTION_KEY` | derived from `JWT_SECRET` | 32-byte base64 key for encrypted fields (admin TOTP secrets). Set one so rotating `JWT_SECRET` never breaks two-step login: `openssl rand -base64 32` |
| `PORTAL_CLOUDINARY_FOLDER` | `lem-portal/private` | Folder for private documents |

## First admin

```bash
node portal/scripts/seedAdmin.js owner@example.com "Owner Name"
```
The admin gets a one-hour "set password" email, then sets up two-step login (authenticator app) on first sign-in at `/admin/login`. No password is ever printed.

## Local development and tests

```bash
PORT=4010 npm run portal:dev   # in-memory DB, fake storage, emails in /__dev/outbox — never touches live data
npm test                       # API tests incl. agent isolation (Agent A gets 404 for Agent B's files)
```

## Security notes

- Sessions: random token in an HTTP-only cookie, stored hashed; suspending an agent deletes all their sessions.
- Every agent query is scoped to the logged-in user on the server; no route accepts a user id from the client.
- Documents: uploaded straight to Cloudinary as `authenticated` (private) resources, format and size checked on Cloudinary's copy (PDF/JPG/PNG, ≤10 MB); opened only through 5-minute signed links; every admin view is audit-logged.
- Rate limits (MongoDB-backed) on apply, login, two-step code, verify, password reset and uploads.
