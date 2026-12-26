# WispShare

**Share anything. One link. No account.**

[![CI](https://github.com/ayushmaannayak123/wispshare/actions/workflows/ci.yml/badge.svg)](https://github.com/ayushmaannayak123/wispshare/actions/workflows/ci.yml)

WispShare moves text and files between screens without accounts or installs. Open a room, paste or drop what you need, and send the link, a QR code, or the room's name. Everyone in the room can edit together live, and the room deletes itself when its timer runs out.

**Live:** https://wispshare.vercel.app

![WispShare home page](docs/screenshots/home.png)

![A room with two people editing Python together](docs/screenshots/room.png)

<p align="center">
  <img src="docs/screenshots/phone.png" alt="WispShare on a phone" width="300" />
  <img src="docs/screenshots/share.png" alt="Share dialog with QR code" width="520" />
</p>

## In numbers

Measured with the server limited to **Render's free instance size (0.1 CPU, 512 MB)**. Methodology and full tables are in [`bench/`](bench/README.md).

| | |
|---|---|
| People typing at once (p95 sync delay under 100 ms) | **~300** (p95 52 ms, 100% delivered) |
| Connected people (idle) | **3,000+** tested, ~20 KB of memory each |
| Median sync delay, server side | **< 1 ms** (plus the user's own internet round trip) |
| Recovery after a hard crash, 60 people | **6 s** until everyone is resynced, **0** characters lost |
| Recovery after a hard crash, 300 people, full CPU (Docker) | **0.9 s**, **0** characters lost |
| Redis commands for 1 minute of 30 people typing | **1,942** (v1.0: 65,300, **34x fewer**) |
| Automated tests | 36 server · 11 client · 14 browser, run on every push (Linux + Windows + Docker) |

## Features

**Rooms**
- **Name your room** (`/room/ayush-notes`) or get a short random code (`k7m2qx`) that's easy to type on another device. Names are case-insensitive, availability is checked live as you type, and the join box accepts a name, a code or a pasted link.
- **Timers** from 10 minutes to 7 days. Everything (text, files, metadata) is deleted when the timer runs out.
- **Rooms survive restarts and crashes.** Rooms and text live in Redis, not in server memory. Edits typed while the server is down are re-sent by the browsers automatically.
- **Passwords.** Only the room's creator can add the first one, so a stranger who guesses a room name can't lock the creator out. Changing the password pushes everyone else back to the password screen instantly.
- **Burn after reading.** The room self-destructs 5 minutes after someone other than the creator opens it, and the countdown can't be extended.
- **Creator controls.** The creator can delete the room for everyone at any time and never has to type their own password.

**Editing**
- **Real-time co-editing** using a CRDT ([Yjs](https://yjs.dev)), so people typing at the same moment never overwrite each other. You can see everyone's cursor and name.
- **Code mode** with syntax highlighting for JavaScript, TypeScript, Python, Java, C/C++, HTML, CSS, JSON, Markdown and SQL. The language setting syncs to everyone.

**Files**
- **Drag and drop anywhere, or paste screenshots** straight from the clipboard. Multiple files upload with progress bars.
- **Direct-to-storage uploads.** Browsers upload to Backblaze B2 (or any S3-compatible bucket) with short-lived signed URLs, so large files never pass through the API server.
- **Previews** for images, PDFs, video, audio and text/code files.
- **Download all as .zip**, built in the browser.
- **QR code** for every room, so a phone can join by scanning it.

**Privacy and safety**
- **Optional end-to-end encryption.** The browser generates an AES-256-GCM key and keeps it in the link's `#fragment`, which browsers never send to servers. Text, files and file names are encrypted before they leave the device, so the server only stores ciphertext.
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
    WB[Write buffer<br/>1 save / room / 2 s]
    JOB[Cleanup job]
  end

  R[(Upstash Redis<br/>rooms, text log,<br/>file metadata, stats)]
  S3[(Backblaze B2<br/>file blobs)]

  FE --> UI
  UI <--> Y
  Y <-- "edits, relayed instantly<br/>(encrypted in E2E rooms)" --> WS
  WS --> WB --> R
  UI -- "create / join / unlock / file init" --> API
  UI -- "PUT / GET with signed URL" --> S3
  API --> R
  API -- "sign URLs, verify size" --> S3
  JOB -- "delete expired rooms' files" --> S3
```

**How the live text works.** The shared text is a Yjs document. Each browser batches its edits every 80 ms and sends them as binary updates. The server never parses them: it relays each one to everyone else in the room immediately, and a write buffer saves them to a Redis list at most once every 2 seconds per room, in a single Lua call with one variadic `RPUSH`. That's why the Redis bill doesn't grow with the number of typists. It's also why end-to-end encryption works: in encrypted rooms the updates are ciphertext. Once the log passes 300 entries, a client merges it into one snapshot and swaps it in atomically (a generation counter stops two clients compacting at once).

**Why nothing is lost in a crash.** Edits still in the 2-second buffer are lost from Redis if the server is killed, but every browser holds the full document. When it reconnects, it compares its copy with the server's and sends whatever is missing. On a normal shutdown (a redeploy, or `docker stop`) the buffer is saved first.

**How expiry works.** Every Redis key for a room expires at the same moment the room does, so Redis deletes the text and metadata itself. Files live in the bucket, so a cleanup job checks for expired rooms every 5 minutes and deletes their files.

**How uploads work.** `POST /files/init` checks limits and returns a signed upload URL. The browser `PUT`s the bytes straight to the bucket. `POST /files/:id/complete` then confirms the object exists with the declared size before adding it to the room. The signed URL also locks the size, because `content-length` is a signed header.

### Project structure

```
client/          React + Vite frontend (Vercel). Dockerfile + nginx.conf for Docker
server/          Express + Socket.IO API (Render). Dockerfile for Docker
  app.js           createApp(): the whole API around a store + storage driver
  lib/docWriter.js write buffer: instant relay, batched Redis saves
  lib/store/       Redis store (+ in-memory fallback for local dev)
  lib/storage/     S3/B2 storage (+ local disk fallback, used by Docker)
  test/            node:test suites (unit, API, restart + crash recovery)
e2e/             Playwright browser tests
bench/           load and crash-recovery benchmarks + results
docker-compose.yml   Redis (AOF) + API + site, for running everything locally
.github/workflows/   CI
```

## Run it on your computer

### Option A: Docker (one command, Windows/macOS/Linux)

Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) (free for personal use), then from the project folder:

```powershell
docker compose up --build
```

Open http://localhost:8080. Redis saves to disk, and files are kept in a Docker volume, so rooms and files survive `docker compose restart` and even rebooting your PC. Stop it with `Ctrl+C`, or `docker compose down` (add `-v` to wipe all data).

### Option B: Node directly

Needs Node 20 or newer. Without Redis and S3 settings, the server keeps rooms in memory and files in `server/uploads/`.

```powershell
# terminal 1
cd server; npm install; npm run dev      # http://localhost:4000

# terminal 2
cd client; npm install; npm run dev      # http://localhost:5173
```

## Tests

Every push runs all of these on GitHub Actions (free for public repos): Linux with Redis, Windows, the browser suite on Redis + an S3 mock, and the full Docker stack. The Docker job also restarts the API and Redis and checks that rooms are still there.

```powershell
cd server; npm test        # 23 tests, no setup needed (memory store)
cd client; npm test        # 11 tests: encryption, names, sync engine
cd e2e; npm install; npx playwright install chromium; npm test   # 14 browser tests, starts everything itself
```

To run the server suite against Redis as well (that adds the restart and crash-recovery tests), start Redis (for example `docker run -p 6379:6379 redis:7.4-alpine`) and set `TEST_REDIS_URL`:

```powershell
$env:TEST_REDIS_URL="redis://localhost:6379/15"; npm test     # PowerShell
TEST_REDIS_URL=redis://localhost:6379/15 npm test             # bash
```

## Deploy for free (no credit card anywhere)

Every service below has a free plan that doesn't ask for a card. Things to know:
- **Render's free instance** sleeps after 15 idle minutes. The site shows a "waking up" banner while it starts.
- **Upstash's free plan** allows 500K commands a month. WispShare is built to stay well inside that: an open room with nobody typing costs nothing, and a room with active typing costs about 3 commands a second.
- **Backblaze B2** gives 10 GB of storage free, plus downloads up to 3x what you store.
- **Avoid Cloudflare R2:** it asks for a card or PayPal even for its free tier.

### 1. Redis: Upstash (free, no card)
1. Sign up at [upstash.com](https://upstash.com) and create a Redis database in the region closest to your Render service.
2. Copy the **`rediss://` connection string**. That's `REDIS_URL`.

### 2. File storage: Backblaze B2 (free 10 GB, no card)
1. Sign up at [backblaze.com](https://www.backblaze.com/sign-up/cloud-storage) and create a **private** bucket, e.g. `wispshare-files`.
2. Note the bucket's **S3 endpoint**, shown on the bucket page, e.g. `s3.us-west-004.backblazeb2.com`. The middle part (`us-west-004`) is your region.
3. **Application Keys → Add a New Application Key** with read and write access to that bucket only. Copy the `keyID` and `applicationKey` (the second one is shown only once).
4. **Caps & Alerts:** set the daily caps for storage, download bandwidth and transactions to **$0**. If you ever go over the free amounts, B2 then blocks the extra requests instead of billing you.
5. Let browsers talk to the bucket (CORS). Put the values from steps 2 and 3, plus your Vercel URL as `CLIENT_ORIGIN`, in `server/.env`, then run:
   ```powershell
   cd server; npm install; npm run setup:bucket
   ```
6. *(Optional safety net)* Bucket → **Lifecycle Settings → custom rule** for prefix `rooms/`: hide after 8 days, delete 1 day after hiding. The server already deletes expired rooms' files itself.

### 3. API: Render (free, no card)
In your existing WispShare service (or **New → Web Service** with root directory `server`, build command `npm ci`, start command `npm start`, health check path `/api/health`), set:

| Variable | Value |
|---|---|
| `CLIENT_ORIGIN` | `https://wispshare.vercel.app` |
| `REDIS_URL` | the Upstash `rediss://…` URL |
| `S3_BUCKET` | `wispshare-files` |
| `S3_ENDPOINT` | `https://s3.us-west-004.backblazeb2.com` (yours) |
| `S3_REGION` | `us-west-004` (yours) |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | B2 `keyID` / `applicationKey` |
| `ROOM_TOKEN_SECRET` | long random string |
| `ADMIN_KEY` | another long random string (for usage stats and take-downs) |

All options and limits are documented in [`server/.env.example`](server/.env.example). `/api/health` never touches Redis, so Render's own health checks and uptime pingers don't use up your Upstash quota.

**Optional: keep it awake.** Create a free monitor at [UptimeRobot](https://uptimerobot.com) (no card) that requests `https://<your-api>.onrender.com/api/health` every 10 minutes. One always-on service fits inside Render's 750 free hours a month.

### 4. Frontend: Vercel (free Hobby plan, no card)
Root directory `client`, with:

| Variable | Value |
|---|---|
| `VITE_API_URL` | your Render URL, e.g. `https://wispshare-api.onrender.com` |
| `VITE_POSTHOG_KEY` | *(optional)* PostHog project key; PostHog's free plan needs no card |

Redeploy after changing variables, because Vite bakes them in at build time.

## Usage numbers

The server keeps permanent, anonymous counters in Redis: totals since launch plus one row per day, including an approximate count of **unique visitors** (IPs are hashed with a salt that changes daily and are never stored).

```powershell
curl.exe -H "x-admin-key: YOUR_ADMIN_KEY" "https://<your-api>.onrender.com/api/admin/stats?days=30"
```

Other admin endpoints: `GET /api/admin/reports` lists abuse reports, and `DELETE /api/admin/rooms/<id>` removes a room immediately.

## Limits (defaults)

| | |
|---|---|
| File size | 100 MB |
| Files per room | 50 (500 MB total) |
| Shared text | 5 MB per room |
| Longest timer | 7 days |
| Burn-after-reading window | 5 minutes |
| Text saved to Redis | at most every 2 s per room (`DOC_FLUSH_MS`) |

## Scaling notes

- The Socket.IO relay assumes one API instance. To run several, add the [`@socket.io/redis-adapter`](https://socket.io/docs/v4/redis-adapter/) using the same Redis.
- Everything else (rooms, the text log, files and signing secrets) already lives outside the process.

## Tech

React 18 · Vite · CodeMirror 6 · Yjs · Socket.IO · Express · Redis (ioredis, Lua) · S3 API (AWS SDK v3, presigned URLs) · WebCrypto AES-GCM · Docker · Playwright · Vitest · node:test · GitHub Actions
