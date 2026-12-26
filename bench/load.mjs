// Load test: many simulated people typing in shared rooms.
//
//   node load.mjs --url http://localhost:4000 --steps 50,100,200,400 --room-size 3 --rate 2
//
// Each simulated person keeps a real Yjs document, joins a room over Socket.IO
// and types --rate edits per second. Every edit is timestamped when sent; the
// delay is measured when each other person in the room receives it, so the
// numbers are true end-to-end sync delay (sender -> server -> receiver).
//
// For each step (total people online) it reports delivery rate and delay
// percentiles, and stops once the server can't keep up (p95 > --max-p95 ms or
// fewer than 99.5% of edits delivered).
import { io } from "socket.io-client";
import * as Y from "yjs";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith("--") ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs), [])
);
const URL = args.url || "http://localhost:4000";
const STEPS = (args.steps || "25,50,100,200").split(",").map(Number);
const ROOM_SIZE = Number(args["room-size"] || 3);
const RATE = Number(args.rate || 2); // edits per second per person
const SECONDS = Number(args.seconds || 20);
const MAX_P95 = Number(args["max-p95"] || 250);
const IDLE = Number(args.idle || 0); // extra connected-but-idle people per step

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const emit = (s, ev, data) => new Promise((r) => s.timeout(30000).emit(ev, data, (err, res) => r(err ? { ok: false } : res)));

function percentile(sorted, p) {
  if (!sorted.length) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function createRoom() {
  const res = await fetch(`${URL}/api/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ duration: "1h" }),
  });
  if (!res.ok) throw new Error(`room creation failed: ${res.status} ${await res.text()}`);
  return (await res.json()).room.id;
}

async function connectPerson(roomId) {
  const socket = io(URL, { transports: ["websocket"], forceNew: true, reconnection: false });
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });
  const joined = await emit(socket, "room:join", { roomId });
  if (!joined.ok) throw new Error("join failed");
  return { socket, doc: new Y.Doc(), roomId };
}

async function runStep(total) {
  const rooms = Math.ceil(total / ROOM_SIZE);
  const people = [];
  const sentAt = new Map(); // update key -> send time
  const latencies = [];
  let expected = 0;
  let errors = 0;

  for (let r = 0; r < rooms; r++) {
    const roomId = await createRoom();
    const members = [];
    for (let m = 0; m < ROOM_SIZE && people.length < total; m++) {
      const person = await connectPerson(roomId);
      members.push(person);
      people.push(person);
    }
    for (const p of members) {
      p.socket.on("doc:update", (data) => {
        const t = sentAt.get(Buffer.from(data).toString("base64"));
        if (t) latencies.push(performance.now() - t);
      });
    }
    for (const p of members) p.peers = members.length - 1;
  }
  const idle = [];
  for (let i = 0; i < IDLE; i++) idle.push(await connectPerson(await createRoom()));

  // Everyone types at RATE edits/s, starting at random offsets.
  const intervalMs = 1000 / RATE;
  const end = Date.now() + SECONDS * 1000;
  await Promise.all(
    people.map(async (p) => {
      await sleep(Math.random() * intervalMs);
      while (Date.now() < end) {
        const before = Y.encodeStateVector(p.doc);
        p.doc.getText("content").insert(p.doc.getText("content").length, "x");
        const update = Y.encodeStateAsUpdate(p.doc, before);
        sentAt.set(Buffer.from(update).toString("base64"), performance.now());
        expected += p.peers;
        p.socket.emit("doc:update", update, (res) => {
          if (!res?.ok) errors += 1;
        });
        await sleep(intervalMs);
      }
    })
  );
  await sleep(1500); // let the last messages arrive

  for (const p of [...people, ...idle]) p.socket.close();
  const sorted = latencies.sort((a, b) => a - b);
  return {
    people: total,
    rooms,
    editsPerSec: Math.round(total * RATE),
    deliveriesPerSec: Math.round((expected / SECONDS) || 0),
    delivered: expected ? latencies.length / expected : 1,
    errors,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1],
  };
}

const fmt = (n) => (Number.isFinite(n) ? `${n.toFixed(0)} ms` : "-");
console.log(`WispShare load test -> ${URL}`);
console.log(`room size ${ROOM_SIZE}, ${RATE} edits/s per person, ${SECONDS}s per step${IDLE ? `, +${IDLE} idle connections` : ""}\n`);
console.log("people | rooms | edits/s | deliveries/s | delivered | p50 | p95 | p99 | max");
const results = [];
for (const total of STEPS) {
  const r = await runStep(total);
  results.push(r);
  console.log(
    `${r.people} | ${r.rooms} | ${r.editsPerSec} | ${r.deliveriesPerSec} | ${(r.delivered * 100).toFixed(2)}% | ${fmt(r.p50)} | ${fmt(r.p95)} | ${fmt(r.p99)} | ${fmt(r.max)}` +
      (r.errors ? ` | ${r.errors} errors` : "")
  );
  if (r.p95 > MAX_P95 || r.delivered < 0.995) {
    console.log(`\nstopped: p95 above ${MAX_P95} ms or delivery under 99.5%`);
    break;
  }
  await sleep(2000);
}
const ok = results.filter((r) => r.p95 <= MAX_P95 && r.delivered >= 0.995);
const best = ok[ok.length - 1];
console.log(best ? `\nlargest step within limits: ${best.people} people typing at once (p95 ${fmt(best.p95)})` : "\nno step stayed within limits");
console.log(`JSON ${JSON.stringify(results)}`);
process.exit(0);
