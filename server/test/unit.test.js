import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeName, nameProblem, randomCode, isValidRoomId, newRoom } from "../lib/rooms.js";
import { createMemoryStore } from "../lib/store/memory.js";
import { createDocWriter } from "../lib/docWriter.js";
import { packUpdates } from "../sockets/roomSocket.js";
import { unpack, sleep } from "./helpers.js";

const auth = await import("../lib/auth.js");
await auth.initAuth(createMemoryStore());

test("room names are normalised and validated", () => {
  assert.equal(normalizeName("  Ayush  Notes__2 "), "ayush-notes-2");
  assert.equal(nameProblem("ab"), "Names need at least 3 characters.");
  assert.match(nameProblem("admin"), /reserved/);
  assert.match(nameProblem("-bad-"), /letters, numbers and hyphens/i);
  assert.equal(nameProblem("good-name-1"), null);
  assert.equal(isValidRoomId("a".repeat(33)), false);
});

test("random codes are 6 easy-to-read characters", () => {
  for (let i = 0; i < 200; i++) {
    const code = randomCode();
    assert.match(code, /^[23456789abcdefghjkmnpqrstuvwxyz]{6}$/);
  }
});

test("passwords hash with salt and verify", () => {
  const a = auth.hashPassword("hunter22");
  const b = auth.hashPassword("hunter22");
  assert.notEqual(a, b);
  assert.ok(auth.verifyPassword("hunter22", a));
  assert.ok(!auth.verifyPassword("wrong", a));
});

test("access tokens die when the password changes or the name is reused", () => {
  const room = newRoom({ id: "token-room", duration: "1h", passwordHash: "x:y" });
  const token = auth.issueAccessToken(room);
  assert.ok(auth.getAccess(room, { token }).authorized);
  assert.ok(!auth.getAccess({ ...room, passwordVersion: 2 }, { token }).authorized);
  assert.ok(!auth.getAccess({ ...room, createdAt: room.createdAt + 1 }, { token }).authorized);
  assert.ok(!auth.getAccess(room, { token: token + "x" }).authorized);
});

test("owner tokens identify the creator and bypass the password", () => {
  const room = newRoom({ id: "owner-room", duration: "1h", passwordHash: "x:y" });
  const ownerToken = auth.issueOwnerToken(room);
  assert.deepEqual(auth.getAccess(room, { ownerToken }), { authorized: true, isOwner: true });
  assert.deepEqual(auth.getAccess(room, {}), { authorized: false, isOwner: false });
});

test("upload tokens are bound to room, file and size", () => {
  const token = auth.issueUploadToken("room-a", "file000001", 123);
  assert.deepEqual(auth.readUploadToken(token, "room-a", "file000001"), { size: 123 });
  assert.equal(auth.readUploadToken(token, "room-b", "file000001"), null);
});

test("update packing round-trips many buffers", () => {
  const updates = Array.from({ length: 500 }, (_, i) => Buffer.from(`update-${i}`));
  const back = unpack(packUpdates(updates));
  assert.equal(back.length, 500);
  assert.equal(back[499].toString(), "update-499");
});

test("doc writer batches many edits into one store write", async () => {
  const store = createMemoryStore();
  await store.createRoom(newRoom({ id: "batch-room", duration: "1h" }));
  let writes = 0;
  const original = store.appendUpdates.bind(store);
  store.appendUpdates = (...args) => {
    writes += 1;
    return original(...args);
  };
  const writer = createDocWriter(store, { flushMs: 40, maxBytes: 1e6, maxUpdates: 1000 });
  for (let i = 0; i < 50; i++) await writer.append("batch-room", Buffer.from([i]));
  await sleep(80);
  assert.equal(writes, 1, "50 edits should be saved in a single write");
  assert.equal((await store.loadDoc("batch-room")).updates.length, 50);
});

test("doc writer load() includes edits still in the buffer", async () => {
  const store = createMemoryStore();
  await store.createRoom(newRoom({ id: "load-room", duration: "1h" }));
  const writer = createDocWriter(store, { flushMs: 10_000, maxBytes: 1e6, maxUpdates: 1000 });
  await writer.append("load-room", Buffer.from("a"));
  await writer.append("load-room", Buffer.from("b"));
  const doc = await writer.load("load-room");
  assert.equal(doc.updates.length, 2);
  writer.forget("load-room");
});

test("doc writer refuses edits past the size limit", async () => {
  const store = createMemoryStore();
  await store.createRoom(newRoom({ id: "full-room", duration: "1h" }));
  const writer = createDocWriter(store, { flushMs: 10, maxBytes: 10, maxUpdates: 1000 });
  assert.ok((await writer.append("full-room", Buffer.alloc(8))).ok);
  const res = await writer.append("full-room", Buffer.alloc(8));
  assert.equal(res.ok, false);
  assert.equal(res.full, true);
  await writer.flushAll();
});

test("compaction swaps in a snapshot and rejects stale attempts", async () => {
  const store = createMemoryStore();
  await store.createRoom(newRoom({ id: "compact-room", duration: "1h" }));
  await store.appendUpdates("compact-room", [Buffer.from("1"), Buffer.from("2"), Buffer.from("3")], { maxBytes: 1e6, maxUpdates: 100 });
  const { gen } = await store.loadDoc("compact-room");
  assert.equal(await store.compactDoc("compact-room", { gen, count: 2, snapshot: Buffer.from("S"), maxBytes: 1e6 }), 1);
  assert.equal(await store.compactDoc("compact-room", { gen, count: 2, snapshot: Buffer.from("S"), maxBytes: 1e6 }), 0);
  const doc = await store.loadDoc("compact-room");
  assert.deepEqual(doc.updates.map(String), ["S", "3"]);
});
