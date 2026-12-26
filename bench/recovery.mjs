// Recovery test: how long until everyone is back after the server dies, and
// is any text lost?
//
//   node recovery.mjs --url http://localhost:4000 --rooms 20 --room-size 3 --crash "<command that kills the server>"
//
// Uses the real browser sync engine (client/src/lib/collab.js). People type in
// shared rooms; mid-typing the --crash command kills the API (e.g. `kill -9`
// or `docker kill`) and whatever supervisor you use restarts it (Docker's
// restart policy, Render, or --restart below). Then it measures:
//   - downtime: crash -> API answering again
//   - reconnect: API back -> every person rejoined and resynced (p50 / max)
//   - integrity: every room's saved text equals what each person sees
import { spawnSync, spawn } from "child_process";
import { io } from "socket.io-client";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith("--") ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs), [])
);
const URL = args.url || "http://localhost:4000";
const ROOMS = Number(args.rooms || 20);
const ROOM_SIZE = Number(args["room-size"] || 3);
const CRASH = args.crash;
const RESTART = args.restart; // optional command to start the server again
if (!CRASH) throw new Error("--crash is required");

const { RoomSync } = await import("../client/src/lib/collab.js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs = 60000, every = 25) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(every);
  }
  return false;
}

async function healthy() {
  try {
    return (await fetch(`${URL}/api/health`)).ok;
  } catch {
    return false;
  }
}

function openTab(roomId) {
  const socket = io(URL, { transports: ["websocket"], forceNew: true, reconnectionDelay: 500, reconnectionDelayMax: 3000 });
  const sync = new RoomSync({ socket, key: null });
  const tab = { socket, sync, joins: 0, joinedAt: 0, roomId };
  socket.on("connect", () => {
    socket.emit("room:join", { roomId }, async (res) => {
      if (!res?.ok) return;
      await sync.resync(res.doc);
      tab.joins += 1;
      tab.joinedAt = Date.now();
    });
  });
  socket.on("disconnect", () => sync.markDisconnected());
  return tab;
}

const tabs = [];
for (let r = 0; r < ROOMS; r++) {
  const res = await fetch(`${URL}/api/rooms`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const roomId = (await res.json()).room.id;
  for (let m = 0; m < ROOM_SIZE; m++) tabs.push(openTab(roomId));
}
await waitFor(() => tabs.every((t) => t.joins === 1));
console.log(`${tabs.length} people in ${ROOMS} rooms connected`);

// Everyone types for a few seconds, and keeps typing through the crash.
let typing = true;
const typers = tabs.map(async (t, i) => {
  while (typing) {
    if (t.socket.connected) t.sync.text.insert(t.sync.text.length, String(i % 10));
    await sleep(250);
  }
});
await sleep(3000);

const joinsBefore = tabs.map((t) => t.joins);
const crashAt = Date.now();
spawnSync(CRASH, { shell: true, stdio: "inherit" });
if (RESTART) spawn(RESTART, { shell: true, stdio: "ignore", detached: true }).unref();

await waitFor(async () => !(await healthy()), 5000, 10);
await waitFor(healthy, 120000, 20);
const upAt = Date.now();
const allBack = await waitFor(() => tabs.every((t, i) => t.joins > joinsBefore[i]), 60000);
const reconnectTimes = tabs.map((t) => t.joinedAt - upAt).sort((a, b) => a - b);

await sleep(1500);
typing = false;
await Promise.all(typers);
await sleep(2500); // last edits relayed and saved

// Integrity: in every room, all people agree, and a fresh visitor loads the
// same text. A busy server may still be catching up, so wait (up to 60s) and
// report how long it took to settle.
const byRoom = new Map();
for (const t of tabs) byRoom.set(t.roomId, [...(byRoom.get(t.roomId) || []), t]);
const stoppedAt = Date.now();
async function roomSettled(roomId, members) {
  const fresh = openTab(roomId);
  await waitFor(() => fresh.joins === 1, 10000);
  const saved = fresh.sync.text.toString();
  fresh.socket.close();
  return saved.length > 0 && members.every((m) => m.sync.text.toString() === saved);
}
const settled = new Set();
const settleDeadline = Date.now() + Number(process.env.SETTLE_MS || 60000);
while (settled.size < byRoom.size && Date.now() < settleDeadline) {
  for (const [roomId, members] of byRoom) {
    if (!settled.has(roomId) && (await roomSettled(roomId, members))) settled.add(roomId);
  }
  if (settled.size < byRoom.size) await sleep(1000);
}
const roomsOk = settled.size;
if (process.env.DEBUG_ROOMS) {
  let shown = 0;
  for (const [roomId, members] of byRoom) {
    if (settled.has(roomId) || shown++ >= 3) continue;
    const fresh = openTab(roomId);
    await waitFor(() => fresh.joins === 1, 10000);
    console.log(`room ${roomId}: saved ${fresh.sync.text.length} chars; people see ${members.map((m) => m.sync.text.length).join(", ")}; connected ${members.map((m) => m.socket.connected).join(",")}; joins ${members.map((m) => m.joins).join(",")}`);
    fresh.socket.close();
  }
}
const settleMs = Date.now() - stoppedAt;
const chars = [...byRoom.values()].reduce((sum, m) => sum + m[0].sync.text.length, 0);

const p = (q) => reconnectTimes[Math.min(reconnectTimes.length - 1, Math.floor(q * reconnectTimes.length))];
console.log(`downtime (crash -> API answering): ${upAt - crashAt} ms`);
console.log(`everyone rejoined: ${allBack ? "yes" : "NO"}; after API was back: p50 ${p(0.5)} ms, max ${reconnectTimes[reconnectTimes.length - 1]} ms`);
console.log(`total recovery (crash -> last person resynced): ${Math.max(...tabs.map((t) => t.joinedAt)) - crashAt} ms`);
console.log(`integrity: ${roomsOk}/${byRoom.size} rooms identical for every person and on the server (${chars} chars typed), settled ${settleMs} ms after typing stopped`);
console.log(
  `JSON ${JSON.stringify({ downtime: upAt - crashAt, p50: p(0.5), max: reconnectTimes.at(-1), total: Math.max(...tabs.map((t) => t.joinedAt)) - crashAt, roomsOk, rooms: byRoom.size, settleMs })}`
);
for (const t of tabs) t.socket.close();
process.exit(roomsOk === byRoom.size && allBack ? 0 : 1);
