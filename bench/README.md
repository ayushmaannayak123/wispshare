# Benchmarks

Two scripts measure how WispShare behaves under load and after a crash. Both work on Windows, macOS and Linux.

```bash
cd bench
npm install
# the recovery script also uses the real browser sync engine:
cd ../client && npm install && cd ../bench
```

## Results

Measured on 26 Dec 2026. The API server was limited to **Render's free instance size (0.1 CPU, 512 MB RAM)** using Linux cgroups, with Redis 7 and the load generator on a separate CPU core. The delays are server-side sync delay on one machine. Real users add their own internet round trip on top, usually 20 to 150 ms depending on distance to the server.

### Users supported (Render free size: 0.1 CPU, 512 MB)

Rooms of 3, everyone typing 2 edits a second at the same time (a heavy case: in real rooms most people read most of the time).

| People typing at once | Edits/s | Deliveries/s | Delivered | p50 | p95 | p99 |
|---|---|---|---|---|---|---|
| 30 | 60 | 120 | 100% | 1 ms | 1 ms | 3 ms |
| 120 | 240 | 480 | 100% | 0 ms | 1 ms | 89 ms |
| 240 | 480 | 960 | 100% | 0 ms | 14 ms | 157 ms |
| **300** | 600 | 1,199 | 100% | 0 ms | **52 ms** | 152 ms |
| 420 | 840 | 1,680 | 100% | 3 ms | 243 ms | 305 ms |
| 480 | 960 | 1,919 | 100% | 50 ms | 366 ms | 429 ms |

- **About 300 people typing at once** before the 95th-percentile delay passes 100 ms. No edit was ever dropped, even past that point. Things only got slower.
- **Connected but idle:** 3,000 extra people sitting in rooms, plus 60 typing, used **111 MB** peak (about 20 KB per connection), and the typists' p95 stayed at **1 ms**.
- **With a full CPU** (for example the Docker setup on your own computer): 2,000 people typing at once had a p95 of **14 ms**. The load generator, not the server, was the limit at that point.

### Recovery after a crash

The server was killed with `kill -9` while everyone was typing, then started again right away (what Docker's restart policy or Render does).

| Setup | People | API back after | Everyone resynced after crash | Text lost |
|---|---|---|---|---|
| 0.1 CPU (Render free size) | 60 in 20 rooms | 3.1 s | **6.0 s** | none (20/20 rooms identical) |
| 0.1 CPU (Render free size) | 300 in 100 rooms | 3.2 s | **15.1 s** | none (100/100 rooms identical) |
| 1 CPU (Docker, own computer) | 300 in 100 rooms | 0.3 s | **0.9 s** | none (100/100 rooms identical) |

At 0.1 CPU most of the downtime is Node starting up, and with 300 people the reconnect rush itself takes time. Edits typed while the server was down appear for everyone once they're back. The automated test `server/test/restart.test.js` proves the same thing on every push: it kills the server before an edit has been saved, checks that Redis really doesn't have it, then checks that it comes back.

This benchmark also found a real bug, now fixed and covered by a regression test. Someone joining a busy room could permanently miss an edit made while the room was loading for them.

### Redis commands (free Upstash: 500K a month)

The same 60 seconds of 30 people typing in 10 rooms (7,200 edits):

| Version | Redis commands |
|---|---|
| v1.0 (one save per edit) | 65,300 |
| now (batched, about 5 commands per room every 2 s) | **1,942 (34x fewer)** |

An open room with nobody typing uses no Redis commands at all. A room with active typing costs about 3 commands a second whatever the number of typists, so 500K a month covers roughly **40+ hours of rooms with active typing**. At the old rate, the same activity would have used up the free quota in under 10 minutes.

## Run it yourself

Start the API first (`npm run dev` in `server`, or `docker compose up`).

```bash
# users supported: ramps up until p95 > 250 ms or delivery < 99.5%
node load.mjs --url http://localhost:4000 --steps 50,100,200,400 --room-size 3 --rate 2 --seconds 20

# add idle connections alongside the typists
node load.mjs --url http://localhost:4000 --steps 60 --idle 3000

# crash recovery against the Docker stack (works in PowerShell too)
node recovery.mjs --url http://localhost:4000 --rooms 20 --room-size 3 --crash "docker compose kill server" --restart "docker compose start server"
```

`load.mjs` creates many rooms from one IP, so raise the server's limit for the test: set `CREATE_LIMIT_PER_10MIN=100000` on the API.
