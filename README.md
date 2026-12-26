# WispShare

Move text or a file from one screen to another without making an account. Open a room, paste or drop what you want to share, and send the link or the six-character code. Everyone in the room sees changes live, and the room deletes itself when its timer runs out.

**[Try it live](https://wispshare.vercel.app)**

## Features

- **Live shared text.** Edits reach everyone in the room over WebSockets.
- **File sharing.** Up to 100 MB per file, with upload progress. New and removed files show up for everyone at once.
- **Rooms that expire.** Pick 10 minutes, 30 minutes, 1 hour, 24 hours, 7 days or never, and change it later. A cleanup job removes expired rooms and their files.
- **Optional passwords.** Setting or changing a password immediately locks out everyone else in the room until they enter it.
- **No accounts.** The link or the code is all anyone needs.

## How it works

```
React client  ──  REST (rooms, files, passwords)  ──▶  Express server  ──▶  room state in memory
              ◀─  Socket.IO (live text and events) ─▶                  ──▶  uploaded files on disk
```

Some details worth knowing:

- Room codes leave out look-alike characters (0/O, 1/I) so they are easy to read aloud or type.
- Room passwords are hashed with scrypt and a random salt. Access tokens are signed with HMAC and carry a password version, so changing the password cancels every old token without the server storing sessions.
- Creating rooms, uploading files and guessing passwords are each rate limited per IP. Password attempts have the strictest limit: 10 every 15 minutes.
- A socket can only edit a room it has joined, so knowing a room code is not enough to write to a locked room.

## Run it locally

You need Node.js 18 or newer.

```bash
git clone https://github.com/ayushmaannayak123/wispshare.git
cd wispshare
```

Start the server in one terminal:

```bash
cd server
npm install
npm run dev
```

Start the client in a second terminal:

```bash
cd client
npm install
npm run dev
```

Then open http://localhost:5173. The defaults work for local use, so no `.env` file is needed.

## Deployment

The client is a static Vite build (Vercel config included) and the server is a normal Node process (for example on Render).

| Variable | Where | What it does |
|---|---|---|
| `VITE_API_URL` | client | URL of the deployed server |
| `CLIENT_ORIGIN` | server | Allowed frontend URLs, separated by commas |
| `ROOM_TOKEN_SECRET` | server | Signs room access tokens. Set it so tokens survive a restart |
| `VITE_POSTHOG_KEY` | client | Optional analytics. Leave it out to turn analytics off |

## Current limits

- Room state lives in memory, so restarting the server clears every room and the app runs on a single instance. `server/lib/roomStore.js` is the only file that needs replacing to move to Redis.
- Text sync is last write wins. Two people typing at the same moment can overwrite each other.

## Built with

React, Vite, Express, Socket.IO and Multer.
