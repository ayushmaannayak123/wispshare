import { config } from "../lib/config.js";
import { getAccess } from "../lib/auth.js";
import { normalizeName, isValidRoomId, publicRoom } from "../lib/rooms.js";

// Real-time layer.
//
// The shared text is a Yjs document (a CRDT), so several people can type at
// once without overwriting each other. The server never parses it: it stores
// each update as opaque bytes in Redis and relays it to everyone else. That's
// what makes end-to-end encryption possible: in encrypted rooms those bytes
// are ciphertext the server can't read.
//
// The update log is compacted by clients: once it gets long, a client loads
// the whole log, merges it into one snapshot, and swaps it in (guarded by a
// generation counter so two clients can't compact over each other).

// Small per-socket rate limiter: at most `limit` events per second.
function rateGate(limit) {
  let windowStart = Date.now();
  let count = 0;
  return () => {
    const now = Date.now();
    if (now - windowStart > 1000) {
      windowStart = now;
      count = 0;
    }
    count += 1;
    return count <= limit;
  };
}

function toBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

// socket.io limits how many separate binary buffers one message may carry, so
// the update log is sent as a single blob: [u32 length][bytes] repeated.
export function packUpdates(updates) {
  const total = updates.reduce((sum, u) => sum + 4 + u.length, 0);
  const out = Buffer.allocUnsafe(total);
  let offset = 0;
  for (const u of updates) {
    out.writeUInt32BE(u.length, offset);
    u.copy(out, offset + 4);
    offset += 4 + u.length;
  }
  return out;
}

function packDoc(doc) {
  return { packed: packUpdates(doc.updates), count: doc.updates.length, gen: doc.gen };
}

function safeAck(ack) {
  return typeof ack === "function" ? ack : () => {};
}

export function presenceCount(io, roomId) {
  return io.sockets.adapter.rooms.get(roomId)?.size || 0;
}

function emitPresence(io, roomId) {
  io.to(roomId).emit("presence:count", { count: presenceCount(io, roomId) });
}

// Removes every socket except `exceptSocketId` from a room and tells them to
// show the password screen. Used when a password is set or changed.
export function kickFromRoom(io, roomId, exceptSocketId, payload) {
  const ids = io.sockets.adapter.rooms.get(roomId) || new Set();
  for (const socketId of [...ids]) {
    if (socketId === exceptSocketId) continue;
    const s = io.sockets.sockets.get(socketId);
    if (!s) continue;
    s.leave(roomId);
    s.data.roomId = null;
    s.emit("room:locked", payload);
  }
  emitPresence(io, roomId);
}

export function registerRoomSocket(io, { store, stats, writer }) {
  io.on("connection", (socket) => {
    socket.data.roomId = null;
    const allowDocUpdate = rateGate(40);
    const allowAwareness = rateGate(30);

    function leaveCurrent() {
      const current = socket.data.roomId;
      if (!current) return;
      socket.leave(current);
      socket.data.roomId = null;
      socket.to(current).emit("presence:left");
      emitPresence(io, current);
    }

    // Payloads come straight from the network and can be anything, null included.
    // Unpack them inside the handler: a default parameter doesn't cover null, and
    // an error there would take down the whole server.
    socket.on("room:join", async (payload, rawAck) => {
      const { roomId, token, ownerToken } = payload ?? {};
      const ack = safeAck(rawAck);
      try {
        const id = normalizeName(roomId);
        let room = isValidRoomId(id) ? await store.getRoom(id) : null;
        if (!room) return ack({ ok: false, error: "not-found" });

        const access = getAccess(room, { token, ownerToken });
        if (!access.authorized) return ack({ ok: false, locked: true, encrypted: room.encrypted });

        // Burn after reading: the first visit by anyone other than the creator
        // starts a short self-destruct countdown.
        if (room.burn && !room.burnTriggered && !access.isOwner) {
          room.burnTriggered = true;
          room.expiresAt = Math.min(room.expiresAt, Date.now() + config.burnWindowMs);
          room = (await store.saveRoom(room)) || room;
          io.to(id).emit("room:updated", publicRoom(room));
        }

        if (socket.data.roomId !== id) leaveCurrent();
        // Join the broadcast room BEFORE loading the text. Every edit is then
        // either in the loaded text (saved before the load) or sent to this
        // socket live (arrived after the join); some may come both ways, which
        // Yjs ignores. Loading first would leave a gap where edits that arrive
        // mid-load reach neither.
        socket.join(id);
        socket.data.roomId = id;
        const [files, doc] = await Promise.all([store.listFiles(id), writer.load(id)]);
        stats.track("room_joins");
        stats.visitor(socket.handshake.headers["x-forwarded-for"]?.split(",").pop()?.trim() || socket.handshake.address);

        ack({ ok: true, room: publicRoom(room, access.isOwner), files, doc: packDoc(doc) });
        socket.to(id).emit("presence:joined");
        emitPresence(io, id);
      } catch (err) {
        console.error("[socket] join failed:", err);
        ack({ ok: false, error: "server" });
      }
    });

    socket.on("room:leave", () => leaveCurrent());

    // A batch of edits from this client.
    socket.on("doc:update", async (data, rawAck) => {
      const ack = safeAck(rawAck);
      const roomId = socket.data.roomId;
      const update = toBuffer(data);
      if (!roomId) return ack({ ok: false, error: "not-joined" });
      if (!update || update.length === 0 || update.length > config.maxUpdateBytes) {
        return ack({ ok: false, error: "too-large" });
      }
      if (!allowDocUpdate()) return ack({ ok: false, error: "rate-limited", retry: true });

      try {
        const result = await writer.append(roomId, update, (id) => io.to(id).emit("doc:compact-needed"));
        if (!result.ok) return ack({ ok: false, error: "full", compact: true });
        socket.to(roomId).emit("doc:update", update);
        ack({ ok: true, compact: result.length > config.compactThreshold });
      } catch (err) {
        console.error("[socket] doc:update failed:", err.message);
        ack({ ok: false, error: "server", retry: true });
      }
    });

    // Full update log, used for compaction and resyncing.
    socket.on("doc:load", async (rawAck) => {
      const ack = safeAck(rawAck);
      const roomId = socket.data.roomId;
      if (!roomId) return ack({ ok: false, error: "not-joined" });
      try {
        ack({ ok: true, ...packDoc(await writer.load(roomId)) });
      } catch (err) {
        console.error("[socket] doc:load failed:", err.message);
        ack({ ok: false, error: "server" });
      }
    });

    socket.on("doc:compact", async (payload, rawAck) => {
      const { gen, count, snapshot } = payload ?? {};
      const ack = safeAck(rawAck);
      const roomId = socket.data.roomId;
      const snap = toBuffer(snapshot);
      if (!roomId) return ack({ ok: false, error: "not-joined" });
      if (!snap || !Number.isInteger(count) || count < 1) return ack({ ok: false, error: "bad-request" });
      try {
        const result = await writer.compact(roomId, { gen: String(gen), count, snapshot: snap });
        if (result === -1) return ack({ ok: false, error: "full" });
        ack({ ok: result === 1, stale: result === 0 });
      } catch (err) {
        console.error("[socket] doc:compact failed:", err.message);
        ack({ ok: false, error: "server" });
      }
    });

    // Cursor positions and names. Relayed, never stored.
    socket.on("awareness:update", (data) => {
      const roomId = socket.data.roomId;
      const update = toBuffer(data);
      if (!roomId || !update || update.length > 16 * 1024 || !allowAwareness()) return;
      socket.to(roomId).emit("awareness:update", update);
    });

    socket.on("disconnect", () => leaveCurrent());
  });
}
