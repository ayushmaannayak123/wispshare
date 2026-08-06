import express from "express";
import { customAlphabet } from "nanoid";
import rateLimit from "express-rate-limit";
import {
  createRoom,
  getRoom,
  listDurations,
  updateRoomExpiry,
  setRoomPassword,
} from "../lib/roomStore.js";
import { hashPassword, verifyPassword, issueToken, verifyToken } from "../lib/auth.js";

// Room IDs: short, unambiguous alphabet (no 0/O/1/I confusion), URL-safe.
const genId = customAlphabet("23456789ABCDEFGHJKLMNPQRSTUVWXYZ", 6);

const router = express.Router();

// Strict limiter just for password attempts — this is the one endpoint where
// brute-forcing is a real risk, so it gets a much tighter budget than the rest of the API.
const unlockLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts. Try again later." },
});

function getToken(req) {
  return req.headers["x-room-token"] || req.query.token || null;
}

// Returns true if the request is allowed to see/modify this room's protected content.
function isAuthorized(room, req) {
  if (!room.passwordHash) return true; // no password set — open room
  return verifyToken(getToken(req), room.id, room.passwordVersion);
}

router.post("/", (req, res) => {
  const { duration } = req.body ?? {};
  const durations = listDurations();
  const chosenDuration = durations.includes(duration) ? duration : "24h";

  let id = genId();
  while (getRoom(id)) id = genId();

  const room = createRoom(id, chosenDuration);
  res.status(201).json({
    id: room.id,
    expiresAt: room.expiresAt,
    durations,
  });
});

router.get("/:roomId", (req, res) => {
  const room = getRoom(req.params.roomId);
  if (!room) return res.status(404).json({ error: "Room not found or expired" });

  if (!isAuthorized(room, req)) {
    return res.status(401).json({ locked: true, error: "Password required" });
  }

  res.json({
    id: room.id,
    text: room.text,
    files: room.files,
    expiresAt: room.expiresAt,
    createdAt: room.createdAt,
    locked: Boolean(room.passwordHash),
  });
});

// Attempt to unlock a password-protected room. On success, issues an access
// token the client attaches to subsequent requests (header x-room-token, or
// ?token= for plain download links).
router.post("/:roomId/unlock", unlockLimiter, (req, res) => {
  const room = getRoom(req.params.roomId);
  if (!room) return res.status(404).json({ error: "Room not found or expired" });

  if (!room.passwordHash) {
    // No password set — nothing to unlock, but respond helpfully rather than erroring.
    return res.json({ token: null, locked: false });
  }

  const { password } = req.body ?? {};
  if (!password || !verifyPassword(password, room.passwordHash)) {
    return res.status(401).json({ error: "Incorrect password" });
  }

  const token = issueToken(room.id, room.passwordVersion);
  res.json({ token, locked: true });
});

// Set, change, or remove a room's password.
// - If the room currently has NO password, anyone with the room link can set one
//   (this covers the moment right after creation, before the link is shared).
// - If the room ALREADY has a password, you must already be authorized (i.e. know
//   the current password) to change or remove it — this stops a third party who
//   guesses/finds the room ID from locking out the people who already have access.
router.post("/:roomId/password", (req, res) => {
  const room = getRoom(req.params.roomId);
  if (!room) return res.status(404).json({ error: "Room not found or expired" });

  if (room.passwordHash && !isAuthorized(room, req)) {
    return res.status(401).json({ error: "Current password required to change it" });
  }

  const wasLocked = Boolean(room.passwordHash);
  const { password } = req.body ?? {};
  const trimmed = typeof password === "string" ? password.trim() : "";
  const io = req.app.get("io");
  // The client's own socket id, so we can skip kicking the person who just
  // set the password out of their own room — they already proved they know
  // it, no need to make them type it again.
  const callerSocketId = req.headers["x-socket-id"] || null;

  if (!trimmed) {
    // Empty password = remove protection entirely. Nobody needs to be kicked —
    // the room just becomes open to anyone with the link/code.
    setRoomPassword(room.id, null);
    return res.json({ locked: false, token: null });
  }

  if (trimmed.length < 4) {
    return res.status(400).json({ error: "Password must be at least 4 characters" });
  }

  const updated = setRoomPassword(room.id, hashPassword(trimmed));
  const token = issueToken(updated.id, updated.passwordVersion);

  // Push everyone else currently in the room into a locked state immediately —
  // revoke their socket's room membership so they can't keep editing, and tell
  // their client to show the password prompt. The setter's own socket (matched
  // by callerSocketId) is skipped, so they keep working without interruption.
  const socketIdsInRoom = io.sockets.adapter.rooms.get(room.id) || new Set();
  for (const socketId of socketIdsInRoom) {
    if (socketId === callerSocketId) continue;
    const s = io.sockets.sockets.get(socketId);
    if (!s) continue;
    s.leave(room.id);
    s.data.joinedRooms?.delete(room.id);
    s.emit("room:locked", { changed: wasLocked });
  }

  res.json({ locked: true, token });
});

// Edit a room's expiry after creation — the "edit timer" feature.
router.patch("/:roomId/expiry", (req, res) => {
  const room = getRoom(req.params.roomId);
  if (!room) return res.status(404).json({ error: "Room not found or expired" });

  if (!isAuthorized(room, req)) {
    return res.status(401).json({ locked: true, error: "Password required" });
  }

  const { duration } = req.body ?? {};
  const updated = updateRoomExpiry(room.id, duration);
  if (!updated) return res.status(400).json({ error: "Invalid duration" });

  req.app.get("io").to(room.id).emit("expiry:updated", updated.expiresAt);
  res.json({ expiresAt: updated.expiresAt });
});

export default router;
