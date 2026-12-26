import { getRoom, setRoomText } from "../lib/roomStore.js";
import { verifyToken } from "../lib/auth.js";

// Text sync strategy: debounced full-content broadcast, last-write-wins.
// This is intentionally simple for the MVP — good enough for one person
// pasting a snippet and another reading/editing it. True concurrent
// multi-cursor editing needs a CRDT (e.g. Yjs) and is a deliberate
// post-MVP upgrade, not an oversight.

function isAuthorized(room, token) {
  if (!room.passwordHash) return true;
  return verifyToken(token, room.id, room.passwordVersion);
}

export function registerRoomSocket(io) {
  io.on("connection", (socket) => {
    // Tracks which rooms THIS socket has successfully authenticated into.
    // Without this, a socket could skip room:join and emit text:update for
    // any roomId it guesses — password or not. Every write below checks it.
    socket.data.joinedRooms = new Set();

    // Payloads come straight from the network. An exception in a handler would take
    // down the whole process, so check their shape before using them.
    socket.on("room:join", (payload, ack) => {
      const { roomId, token } = payload ?? {};
      const reply = typeof ack === "function" ? ack : () => {};
      const room = getRoom(roomId);
      if (!room) {
        reply({ ok: false, error: "Room not found or expired" });
        return;
      }
      if (!isAuthorized(room, token)) {
        reply({ ok: false, locked: true, error: "Password required" });
        return;
      }

      socket.join(roomId);
      socket.data.joinedRooms.add(roomId);
      socket.to(roomId).emit("presence:update", { event: "joined" });
      reply({ ok: true, text: room.text, files: room.files, expiresAt: room.expiresAt });
    });

    socket.on("text:update", (payload) => {
      const { roomId, text } = payload ?? {};
      if (typeof text !== "string") return;
      if (!socket.data.joinedRooms.has(roomId)) return; // not authorized for this room
      const room = setRoomText(roomId, text);
      if (!room) return;
      socket.to(roomId).emit("text:updated", text);
    });

    socket.on("disconnect", () => {
      for (const roomId of socket.data.joinedRooms) {
        socket.to(roomId).emit("presence:update", { event: "left" });
      }
    });
  });
}
