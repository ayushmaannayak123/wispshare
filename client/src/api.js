import axios from "axios";

export const API_BASE = (import.meta.env.VITE_API_URL || "http://localhost:4000").replace(/\/$/, "");

const client = axios.create({ baseURL: `${API_BASE}/api`, timeout: 70000 });

// creds = { token, ownerToken }
function authHeaders(creds = {}) {
  const headers = {};
  if (creds.token) headers["x-room-token"] = creds.token;
  if (creds.ownerToken) headers["x-owner-token"] = creds.ownerToken;
  return headers;
}

function authQuery(creds = {}) {
  const params = new URLSearchParams();
  if (creds.token) params.set("token", creds.token);
  if (creds.ownerToken) params.set("owner", creds.ownerToken);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export function errorMessage(err, fallback) {
  return err?.response?.data?.error || fallback;
}

export async function checkHealth() {
  const { data } = await client.get("/health", { timeout: 70000 });
  return data;
}

export async function checkName(name) {
  const { data } = await client.get(`/rooms/check/${encodeURIComponent(name)}`);
  return data; // { name, valid, available, reason }
}

// options: { name, duration, encrypted, burn, password }
export async function createRoom(options) {
  const { data } = await client.post("/rooms", options);
  return data; // { room, ownerToken, token }
}

export async function unlockRoom(roomId, password) {
  const { data } = await client.post(`/rooms/${roomId}/unlock`, { password });
  return data; // { token, locked }
}

// Empty password removes protection. socketId lets the server skip kicking us.
export async function setRoomPassword(roomId, password, creds, socketId) {
  const headers = authHeaders(creds);
  if (socketId) headers["x-socket-id"] = socketId;
  const { data } = await client.post(`/rooms/${roomId}/password`, { password }, { headers });
  return data; // { locked, token }
}

export async function updateExpiry(roomId, duration, creds) {
  const { data } = await client.patch(`/rooms/${roomId}/expiry`, { duration }, { headers: authHeaders(creds) });
  return data; // { expiresAt }
}

export async function deleteRoom(roomId, creds) {
  await client.delete(`/rooms/${roomId}`, { headers: authHeaders(creds) });
}

export async function reportRoom(roomId, reason, details) {
  await client.post(`/rooms/${roomId}/report`, { reason, details });
}

// ---- files ----

export async function initUpload(roomId, details, creds) {
  const { data } = await client.post(`/rooms/${roomId}/files/init`, details, { headers: authHeaders(creds) });
  return data; // { fileId, upload: { url, method, headers } }
}

// Sends the bytes straight to storage (R2/S3 signed URL, or the API's disk route).
export async function putFile(upload, body, onProgress) {
  const url = upload.url.startsWith("/") ? `${API_BASE}${upload.url}` : upload.url;
  await axios.request({
    url,
    method: upload.method,
    data: body,
    headers: upload.headers,
    timeout: 0,
    onUploadProgress: (evt) => {
      if (onProgress && evt.total) onProgress(Math.round((evt.loaded / evt.total) * 100));
    },
  });
}

export async function completeUpload(roomId, fileId, creds) {
  const { data } = await client.post(`/rooms/${roomId}/files/${fileId}/complete`, {}, { headers: authHeaders(creds) });
  return data;
}

// Link the browser can open directly to download a file (works for plain rooms).
export function downloadLink(roomId, fileId, creds) {
  return `${API_BASE}/api/rooms/${roomId}/files/${fileId}/download${authQuery(creds)}`;
}

// Fetches the raw stored bytes (ciphertext in encrypted rooms).
export async function fetchFileBytes(roomId, fileId, creds) {
  const { data } = await client.get(`/rooms/${roomId}/files/${fileId}/download`, {
    params: { json: 1 },
    headers: authHeaders(creds),
  });
  const res = await fetch(data.url || downloadLink(roomId, fileId, creds));
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

export async function deleteFile(roomId, fileId, creds) {
  await client.delete(`/rooms/${roomId}/files/${fileId}`, { headers: authHeaders(creds) });
}
