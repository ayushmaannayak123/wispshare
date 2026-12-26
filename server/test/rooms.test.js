import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";

import { createRoom, getRoom } from "../lib/roomStore.js";
import { startCleanupJob } from "../lib/cleanup.js";
import { registerRoomSocket } from "../sockets/roomSocket.js";

const UPLOADS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "uploads");

test("files of an expired room are deleted even if someone opens the room first", async () => {
  const room = createRoom("TESTAA", "10m");
  const roomDir = path.join(UPLOADS_DIR, room.id);
  fs.mkdirSync(roomDir, { recursive: true });
  fs.writeFileSync(path.join(roomDir, "note.txt"), "hello");
  room.expiresAt = Date.now() - 1;

  assert.equal(getRoom(room.id), null);

  const timer = startCleanupJob(10);
  await new Promise((resolve) => setTimeout(resolve, 200));
  clearInterval(timer);
  assert.equal(fs.existsSync(roomDir), false);
});

test("malformed socket messages do not throw", () => {
  const io = new EventEmitter();
  registerRoomSocket(io);
  const socket = new EventEmitter();
  socket.data = {};
  io.emit("connection", socket);

  for (const payload of [undefined, null, 5, "x", {}, { roomId: "NOPE22", text: 1 }]) {
    assert.doesNotThrow(() => socket.emit("text:update", payload));
    assert.doesNotThrow(() => socket.emit("room:join", payload));
    assert.doesNotThrow(() => socket.emit("room:join", payload, "not a function"));
  }
});
