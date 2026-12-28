import crypto from "crypto";
import { config } from "./config.js";

// The signing secret comes from ROOM_TOKEN_SECRET if set. Otherwise we generate
// one and keep it in the store (Redis in production), so tokens survive restarts
// even if you forget to set the variable.
let SECRET = null;

export async function initAuth(store) {
  if (config.tokenSecret) {
    SECRET = config.tokenSecret;
    return;
  }
  SECRET = await store.getOrCreateSecret("token-secret", () =>
    crypto.randomBytes(32).toString("hex")
  );
  if (store.kind === "memory") {
    console.warn(
      "[auth] ROOM_TOKEN_SECRET not set and no Redis configured: tokens reset on every restart."
    );
  }
}

export function getSecret() {
  if (!SECRET) throw new Error("initAuth() must run before tokens are used");
  return SECRET;
}

function sign(payload) {
  return crypto.createHmac("sha256", getSecret()).update(payload).digest("base64url");
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Generic signed token: "<payload>.<signature>", base64url encoded.
function issue(payload) {
  return Buffer.from(`${payload}|${sign(payload)}`).toString("base64url");
}

function read(token) {
  if (typeof token !== "string" || token.length > 600) return null;
  try {
    const decoded = Buffer.from(token, "base64url").toString("utf8");
    const cut = decoded.lastIndexOf("|");
    if (cut === -1) return null;
    const payload = decoded.slice(0, cut);
    return safeEqual(decoded.slice(cut + 1), sign(payload)) ? payload : null;
  } catch {
    return null;
  }
}

// ---- Password hashing (scrypt, salted) ----

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || typeof password !== "string") return false;
  const [salt, hash] = stored.split(":");
  const attempt = crypto.scryptSync(password, salt, 64).toString("hex");
  return safeEqual(hash, attempt);
}

// ---- Room access tokens ----
// Signed over roomId + createdAt + passwordVersion. Changing the password bumps
// the version, which instantly invalidates old tokens. Including createdAt means
// a token for an expired room can't unlock a new room that reuses the same name.

export function issueAccessToken(room) {
  return issue(`access.${room.id}.${room.createdAt}.${room.passwordVersion}`);
}

function isAccessToken(token, room) {
  return read(token) === `access.${room.id}.${room.createdAt}.${room.passwordVersion}`;
}

// Owner token: handed to whoever created the room. Lets them delete it, set the
// first password, and skip the password gate on their own device.
export function issueOwnerToken(room) {
  return issue(`owner.${room.id}.${room.createdAt}`);
}

function isOwnerToken(token, room) {
  return read(token) === `owner.${room.id}.${room.createdAt}`;
}

export function getAccess(room, { token, ownerToken } = {}) {
  const isOwner = isOwnerToken(ownerToken, room);
  const authorized = !room.passwordHash || isOwner || isAccessToken(token, room);
  return { authorized, isOwner };
}

// Short-lived token that lets a browser PUT one file straight to the server's
// disk (only used when no S3 bucket is configured).
export function issueUploadToken(roomId, fileId, size) {
  const exp = Date.now() + 60 * 60 * 1000;
  return issue(`upload.${roomId}.${fileId}.${size}.${exp}`);
}

export function readUploadToken(token, roomId, fileId) {
  const payload = read(token);
  if (!payload) return null;
  const [kind, tRoom, tFile, size, exp] = payload.split(".");
  if (kind !== "upload" || tRoom !== roomId || tFile !== fileId) return null;
  if (Date.now() > Number(exp)) return null;
  return { size: Number(size) };
}

// Turns an IP into an anonymous daily visitor id for counting unique people.
// The salt changes every day, so the same person can't be tracked across days
// and the IP itself is never stored.
export function visitorId(ip) {
  const day = new Date().toISOString().slice(0, 10);
  return crypto
    .createHmac("sha256", getSecret())
    .update(`${day}|${ip || "unknown"}`)
    .digest("hex")
    .slice(0, 16);
}
