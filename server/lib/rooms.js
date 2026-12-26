import crypto from "crypto";
import { DURATIONS_MS, DEFAULT_DURATION } from "./config.js";

// ---- Room names ----
// Rooms can be named by the user ("ayush-notes") or get a random code ("k7m2qx").
// Names are case-insensitive: everything is stored lowercase.

const NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,30})[a-z0-9]$/;
const RESERVED = new Set([
  "api", "admin", "new", "room", "rooms", "privacy", "about", "help",
  "www", "static", "assets", "health", "login", "signup", "settings", "check",
]);

// No 0/o, 1/l/i so codes are easy to read out loud or type from a phone.
const CODE_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const CODE_LENGTH = 6;

export function normalizeName(input) {
  if (typeof input !== "string") return "";
  return input
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-{2,}/g, "-");
}

// Returns null if the name is fine, otherwise a human-readable reason.
export function nameProblem(name) {
  if (!name) return "Enter a name.";
  if (name.length < 3) return "Names need at least 3 characters.";
  if (name.length > 32) return "Names can be at most 32 characters.";
  if (!NAME_PATTERN.test(name)) {
    return "Use letters, numbers and hyphens, starting and ending with a letter or number.";
  }
  if (RESERVED.has(name)) return "That name is reserved.";
  return null;
}

export function isValidRoomId(id) {
  return typeof id === "string" && NAME_PATTERN.test(id);
}

export function randomCode() {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let out = "";
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return out;
}

// ---- Room objects ----

export function newRoom({ id, duration, encrypted, burn, named, passwordHash }) {
  const chosen = DURATIONS_MS[duration] ? duration : DEFAULT_DURATION;
  const now = Date.now();
  return {
    id,
    named: Boolean(named),
    createdAt: now,
    expiresAt: now + DURATIONS_MS[chosen],
    encrypted: Boolean(encrypted),
    burn: Boolean(burn),
    burnTriggered: false,
    passwordHash: passwordHash || null,
    passwordVersion: passwordHash ? 1 : 0,
  };
}

// What clients are allowed to see about a room. Never includes the password hash.
export function publicRoom(room, isOwner = false) {
  return {
    id: room.id,
    named: room.named,
    createdAt: room.createdAt,
    expiresAt: room.expiresAt,
    locked: Boolean(room.passwordHash),
    encrypted: room.encrypted,
    burn: room.burn,
    burnTriggered: room.burnTriggered,
    isOwner,
  };
}

export function listDurations() {
  return Object.keys(DURATIONS_MS);
}
