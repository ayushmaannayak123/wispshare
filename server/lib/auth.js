import crypto from "crypto";

// A random secret per process is fine for a single-instance MVP — tokens just
// won't survive a server restart (users would need to re-enter the password).
// For production with persistent sessions across restarts, set ROOM_TOKEN_SECRET
// in your environment.
const SECRET = process.env.ROOM_TOKEN_SECRET || crypto.randomBytes(32).toString("hex");
if (!process.env.ROOM_TOKEN_SECRET) {
  console.warn(
    "[auth] ROOM_TOKEN_SECRET not set — using a random per-process secret. " +
      "Set ROOM_TOKEN_SECRET in production so access tokens survive restarts."
  );
}

function sign(payload) {
  return crypto.createHmac("sha256", SECRET).update(payload).digest("base64url");
}

// --- Password hashing (scrypt, salted) ---

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored) return false;
  const [salt, hash] = stored.split(":");
  const attempt = crypto.scryptSync(password, salt, 64).toString("hex");
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(attempt, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// --- Room access tokens ---
// Stateless: signs roomId + the room's current passwordVersion. Changing or
// removing a room's password bumps passwordVersion, which instantly
// invalidates every previously issued token for that room — no server-side
// session storage needed.

export function issueToken(roomId, passwordVersion) {
  const payload = `${roomId}.${passwordVersion}`;
  return Buffer.from(`${payload}.${sign(payload)}`).toString("base64url");
}

export function verifyToken(token, roomId, passwordVersion) {
  if (!token) return false;
  try {
    const decoded = Buffer.from(token, "base64url").toString("utf8");
    const parts = decoded.split(".");
    if (parts.length !== 3) return false;
    const [tRoomId, tVersion, sig] = parts;
    if (tRoomId !== roomId || Number(tVersion) !== passwordVersion) return false;
    const expected = sign(`${tRoomId}.${tVersion}`);
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
