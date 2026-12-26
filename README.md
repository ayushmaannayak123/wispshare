# WispShare

**Share anything. One link. No account.**

WispShare moves text and files between screens without accounts or installs. Open a room, paste or drop what you need, and send the link, a QR code, or the room's name. Everyone in the room can edit together live, and the room deletes itself when its timer runs out.

**Live:** https://your-wispshare.vercel.app <!-- replace with your Vercel URL -->

![WispShare home page](docs/screenshots/home.png)

![A room with two people editing Python together](docs/screenshots/room.png)

<p align="center">
  <img src="docs/screenshots/phone.png" alt="WispShare on a phone" width="300" />
  <img src="docs/screenshots/share.png" alt="Share dialog with QR code" width="520" />
</p>

## Features

**Rooms**
- **Name your room** (`/room/ayush-notes`) or get a short random code (`k7m2qx`) that's easy to type on another device. Names are case-insensitive, availability is checked live as you type, and the join box accepts a name, a code or a pasted link.
- **Timers** from 10 minutes to 7 days. Everything (text, files, metadata) is deleted when the timer runs out.
- **Passwords.** Only the room's creator can add the first one, so a stranger who guesses a room name can't lock the creator out. Changing the password pushes everyone else back to the password screen instantly.
- **Burn after reading.** The room self-destructs 5 minutes after someone other than the creator opens it, and the countdown can't be extended.
- **Creator controls.** The creator can delete the room for everyone at any time and never has to type their own password.

**Editing**
- **Real-time co-editing** using a CRDT ([Yjs](https://yjs.dev)), so people typing at the same moment never overwrite each other. You can see everyone's cursor and name.
- **Code mode** with syntax highlighting for JavaScript, TypeScript, Python, Java, C/C++, HTML, CSS, JSON, Markdown and SQL. The language setting syncs to everyone.
- **Works through disconnects.** Edits made while offline sync when the connection comes back.

**Files**
- **Drag and drop anywhere, or paste screenshots** straight from the clipboard. Multiple files upload with progress bars.
- **Direct-to-storage uploads.** Browsers upload to Cloudflare R2 / S3 with short-lived signed URLs, so large files never pass through the API server.
- **Previews** for images, PDFs, video, audio and text/code files.
- **Download all as .zip**, built in the browser.
- **QR code** for every room, so a phone can join by scanning it.

**Privacy and safety**
- **Optional end-to-end encryption.** The browser generates an AES-256-GCM key and keeps it in the link's `#fragment`, which browsers never send to servers. Text, files and file names are encrypted before they leave the device, so the server only stores ciphertext. (Tested: the Redis and bucket contents of an encrypted room contain no readable text or file names.)
- **Privacy-first analytics.** Only named events like `room_created` are sent. There's no autocapture or session recording, and nothing anyone types, uploads or names is ever included.
- **Abuse handling.** Dangerous file types (`.exe`, `.bat`, `.scr`…) are blocked, every room has a Report link, and the owner can take rooms down through the admin API.
- Rate limits on room creation, uploads, password attempts and socket messages. Passwords are hashed with salted scrypt.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[React + CodeMirror]
    Y[Yjs doc]
    C[WebCrypto<br/>AES-GCM, E2E rooms]
  end

  subgraph Vercel
    FE[Static frontend]
  end

  subgraph Render
    API[Express API]
    WS[Socket.IO relay]
    JOB[Cleanup job]
  end

  R[(Upstash Redis<br/>rooms, text log,<br/>file metadata, stats)]
  S3[(Cloudflare R2<br/>file blobs)]

  FE --> UI
  UI <--> Y
  Y <-- "updates (encrypted in E2E rooms)" --> WS
  UI -- "create / join / unlock / file init" --> API
  UI -- "PUT / GET with signed URL" --> S3
  API --> R
  WS --> R
  API -- "sign URLs, verify size" --> S3
  JOB -- "delete expired rooms' files" --> S3
  JOB --> R
```

**How the live text works.** The shared text is a Yjs document. Each browser batches its edits every 80 ms and sends them as binary updates. The server never parses them: it appends each update to a Redis list (`room:<id>:u`) and relays it to everyone else in the room. That's why end-to-end encryption works: in encrypted rooms the updates are ciphertext. Once the log grows past 300 entries, a client loads it, merges it into one snapshot and swaps it in atomically (a Lua script with a generation counter, so two clients can't compact over each other).

**How expiry works.** Every Redis key for a room expires at the same moment the room does, so Redis deletes the text and metadata itself. Files live in R2, so a cleanup job checks a sorted set of expiry times every minute and deletes those files.

**How uploads work.** `POST /files/init` checks limits and returns a signed upload URL. The browser `PUT`s the bytes straight to R2. `POST /files/:id/complete` then confirms the object exists with the declared size before adding it to the room. The signed URL also locks the size (`content-length` is a signed header).

### Project structure

```
client/                     React + Vite frontend (deploys to Vercel)
  src/pages/                Home, Room, Privacy
  src/components/           Editor, FilesPanel, modals, WakeBanner…
  src/lib/collab.js         RoomSync: Yjs <-> Socket.IO, batching, compaction, awareness
  src/lib/crypto.js         AES-GCM helpers, key <-> URL fragment
  src/lib/files.js          upload / download / zip / encrypted file helpers
server/                     Express + Socket.IO API (deploys to Render)
  lib/store/                Redis store (+ in-memory fallback for local dev)
  lib/storage/              S3/R2 storage (+ local disk fallback)
  lib/auth.js               password hashing, signed room/owner/upload tokens
  routes/                   rooms, files, admin
  sockets/roomSocket.js     join, doc updates, compaction, presence, cursors
render.yaml                 Render blueprint for the API
```

## Run it locally

Needs Node 20 or newer. Nothing else is required: without Redis and S3 settings, the server keeps rooms in memory and files in `server/uploads/`.

```bash
# terminal 1
cd server && npm install && npm run dev      # http://localhost:4000

# terminal 2
cd client && npm install && npm run dev      # http://localhost:5173
```

## Deploy (all free tiers)

### 1. Redis: Upstash
1. Create a database at [upstash.com](https://upstash.com) (pick a region close to your Render region).
2. Copy the **`rediss://` TLS connection string**. That's `REDIS_URL`.

### 2. File storage: Cloudflare R2
1. Create a bucket, e.g. `wispshare-files`.
2. **R2 → Manage API tokens → Create token** with *Object Read & Write* on that bucket. Note the access key ID, secret, and the S3 endpoint `https://<account-id>.r2.cloudflarestorage.com`.
3. **Bucket → Settings → CORS policy**, so browsers can upload and download directly:
   ```json
   [
     {
       "AllowedOrigins": ["https://your-wispshare.vercel.app"],
       "AllowedMethods": ["GET", "PUT"],
       "AllowedHeaders": ["content-type"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```
4. **Bucket → Settings → Object lifecycle rules:** add a rule that deletes objects older than **8 days**. This is a safety net in case the cleanup job misses something while the server is asleep.

AWS S3, Supabase Storage, Backblaze B2 and MinIO work too, since anything S3-compatible does.

### 3. API: Render
Either use **New → Blueprint** with this repo (it reads `render.yaml`), or create a **Web Service** with root directory `server`, build command `npm ci`, start command `npm start`, and health check path `/api/health`. Set these environment variables:

| Variable | Value |
|---|---|
| `CLIENT_ORIGIN` | your Vercel URL, e.g. `https://your-wispshare.vercel.app` |
| `REDIS_URL` | Upstash `rediss://…` URL |
| `S3_BUCKET` | `wispshare-files` |
| `S3_ENDPOINT` | `https://<account-id>.r2.cloudflarestorage.com` |
| `S3_REGION` | `auto` |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | from the R2 token |
| `ROOM_TOKEN_SECRET` | long random string (`openssl rand -hex 32`) |
| `ADMIN_KEY` | another long random string (for usage stats and take-downs) |

All options and limits are documented in [`server/.env.example`](server/.env.example).

**Keep it awake.** Free Render services sleep after 15 idle minutes, and the next visitor waits 30 to 60 seconds. The site shows a "waking up" banner when that happens, but you can avoid it entirely: create a free monitor at [UptimeRobot](https://uptimerobot.com) or [cron-job.org](https://cron-job.org) that requests `https://<your-api>.onrender.com/api/health` every 10 minutes. One always-on service fits inside Render's 750 free hours a month.

### 4. Frontend: Vercel
Import the repo, set the **root directory** to `client`, and add:

| Variable | Value |
|---|---|
| `VITE_API_URL` | your Render URL, e.g. `https://wispshare-api.onrender.com` |
| `VITE_POSTHOG_KEY` | *(optional)* PostHog project key for analytics |
| `VITE_SITE_URL` | *(only for a custom domain)* used for link-preview images |

Redeploy after changing variables (Vite bakes them in at build time).

## Usage numbers

The server keeps permanent, anonymous counters in Redis: totals since launch plus one row per day, including an approximate count of **unique visitors** (IPs are hashed with a salt that changes daily and are never stored).

```bash
curl -H "x-admin-key: $ADMIN_KEY" https://<your-api>.onrender.com/api/admin/stats?days=30
```

```json
{
  "totals": { "rooms_created": 412, "rooms_named": 130, "rooms_encrypted": 37, "room_joins": 1290, "files_uploaded": 655, "bytes_uploaded": 3120044111, "reports": 1 },
  "daily": [{ "day": "2026-12-20", "visitors": 41, "rooms_created": 18, "files_uploaded": 22 }]
}
```

Other admin endpoints: `GET /api/admin/reports` lists abuse reports, and `DELETE /api/admin/rooms/<id>` removes a room immediately.

If you set `VITE_POSTHOG_KEY`, PostHog also receives these events: `room_created`, `room_joined`, `text_shared`, `file_uploaded`, `file_downloaded`, `zip_downloaded`, `qr_opened`, `room_reported`, `room_deleted`, plus pageviews with room names removed.

## Limits (defaults)

| | |
|---|---|
| File size | 100 MB |
| Files per room | 50 (500 MB total) |
| Shared text | 5 MB per room |
| Longest timer | 7 days |
| Burn-after-reading window | 5 minutes |

## Scaling notes

- The Socket.IO relay assumes one API instance. To run several, add the [`@socket.io/redis-adapter`](https://socket.io/docs/v4/redis-adapter/) using the same Redis.
- Everything else (rooms, the text log, files and signing secrets) already lives outside the process.

## Tech

React 18 · Vite · CodeMirror 6 · Yjs · Socket.IO · Express · Redis (ioredis, Lua) · Cloudflare R2 (AWS SDK v3, presigned URLs) · WebCrypto AES-GCM · fflate · PostHog
