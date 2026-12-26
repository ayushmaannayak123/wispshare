// roomStore.js
//
// In-memory room store for local dev / early launch.
// Every room lives here; nothing is written to disk except uploaded files.
//
// SCALING NOTE: this only works on a single server process, since state
// lives in memory. When you outgrow one server, replace this file with a
// Redis-backed version (same function signatures) — nothing else in the
// app needs to change. Redis's native key TTL (`EXPIRE`) maps directly to
// the `expiresAt` field already used here.

const rooms = new Map();

const DURATIONS_MS = {
  "10m": 10 * 60 * 1000,
  "30m": 30 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  never: null,
};

export function createRoom(id, duration = "24h") {
  const ms = DURATIONS_MS[duration] ?? DURATIONS_MS["24h"];
  const room = {
    id,
    text: "",
    files: [], // { id, originalName, storedName, size, mimeType, uploadedAt }
    createdAt: Date.now(),
    expiresAt: ms ? Date.now() + ms : null,
    passwordHash: null, // null = no password set
    passwordVersion: 0, // bumped on every password set/change/remove — invalidates old tokens
  };
  rooms.set(id, room);
  return room;
}

export function getRoom(id) {
  const room = rooms.get(id);
  if (!room) return null;
  // Leave expired rooms in the map: the cleanup job needs the entry to find and
  // delete the room's files. Removing it here would leave those files on disk.
  if (room.expiresAt && Date.now() > room.expiresAt) return null;
  return room;
}

export function roomExists(id) {
  return Boolean(getRoom(id));
}

export function setRoomText(id, text) {
  const room = getRoom(id);
  if (!room) return null;
  room.text = text;
  return room;
}

export function addFile(id, fileMeta) {
  const room = getRoom(id);
  if (!room) return null;
  room.files.push(fileMeta);
  return room;
}

export function removeFile(id, fileId) {
  const room = getRoom(id);
  if (!room) return null;
  const idx = room.files.findIndex((f) => f.id === fileId);
  if (idx === -1) return null;
  const [removed] = room.files.splice(idx, 1);
  return removed;
}

export function deleteRoom(id) {
  const room = rooms.get(id);
  rooms.delete(id);
  return room ?? null;
}

// Update an existing room's expiry — this is the "edit timer" feature.
// duration is one of the DURATIONS_MS keys ("10m", "1h", "never", etc).
export function updateRoomExpiry(id, duration) {
  const room = getRoom(id);
  if (!room) return null;
  if (!(duration in DURATIONS_MS)) return null;
  const ms = DURATIONS_MS[duration];
  room.expiresAt = ms ? Date.now() + ms : null;
  return room;
}

// Sets, changes, or removes (passwordHash = null) a room's password.
// Always bumps passwordVersion so previously issued access tokens stop working.
export function setRoomPassword(id, passwordHash) {
  const room = getRoom(id);
  if (!room) return null;
  room.passwordHash = passwordHash;
  room.passwordVersion += 1;
  return room;
}

// Returns every room whose TTL has passed, without deleting them —
// the cleanup job uses this list to remove files from disk first,
// then calls deleteRoom for each.
export function getExpiredRooms() {
  const now = Date.now();
  const expired = [];
  for (const room of rooms.values()) {
    if (room.expiresAt && now > room.expiresAt) expired.push(room);
  }
  return expired;
}

export function listDurations() {
  return Object.keys(DURATIONS_MS);
}
