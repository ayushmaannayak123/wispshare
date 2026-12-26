// End-to-end encryption for "encrypted" rooms.
//
// A random AES-256-GCM key is created in the browser and kept in the URL
// fragment (#key=...). Browsers never send the fragment to any server, so the
// WispShare backend only ever sees ciphertext: text, file contents and file
// names are all encrypted before they leave the page.

const ALGORITHM = { name: "AES-GCM", length: 256 };
const IV_BYTES = 12;

function toBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function cryptoAvailable() {
  return Boolean(window.crypto?.subtle);
}

export async function generateKey() {
  return crypto.subtle.generateKey(ALGORITHM, true, ["encrypt", "decrypt"]);
}

export async function exportKey(key) {
  return toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", key)));
}

// Returns null if the string isn't a valid key.
export async function importKey(encoded) {
  try {
    const raw = fromBase64Url(encoded.trim());
    if (raw.length !== 32) return null;
    return await crypto.subtle.importKey("raw", raw, ALGORITHM, false, ["encrypt", "decrypt"]);
  } catch {
    return null;
  }
}

// Output layout: 12-byte random IV followed by the ciphertext.
export async function encryptBytes(key, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes));
  const out = new Uint8Array(IV_BYTES + cipher.length);
  out.set(iv, 0);
  out.set(cipher, IV_BYTES);
  return out;
}

export async function decryptBytes(key, data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const iv = bytes.subarray(0, IV_BYTES);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, bytes.subarray(IV_BYTES)));
}

export async function encryptJSON(key, value) {
  return toBase64Url(await encryptBytes(key, new TextEncoder().encode(JSON.stringify(value))));
}

export async function decryptJSON(key, encoded) {
  return JSON.parse(new TextDecoder().decode(await decryptBytes(key, fromBase64Url(encoded))));
}

// ---- key <-> URL ----

export function keyFromHash(hash = window.location.hash) {
  const match = /(?:^#|&)key=([A-Za-z0-9_-]+)/.exec(hash);
  return match ? match[1] : null;
}

// Accepts a full share link or just the key itself.
export function extractKey(input) {
  if (!input) return null;
  const trimmed = input.trim();
  const fromLink = keyFromHash(trimmed.includes("#") ? trimmed.slice(trimmed.indexOf("#")) : "");
  return fromLink || (/^[A-Za-z0-9_-]{40,50}$/.test(trimmed) ? trimmed : null);
}
