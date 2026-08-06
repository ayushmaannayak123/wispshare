import axios from "axios";

export const API_BASE = import.meta.env.VITE_API_URL || "http://localhost:4000";

const client = axios.create({ baseURL: `${API_BASE}/api` });

function authHeaders(token) {
  return token ? { "x-room-token": token } : {};
}

export async function createRoom(duration = "24h") {
  const { data } = await client.post("/rooms", { duration });
  return data;
}

// Returns the room, or throws with err.response.status === 401 and
// err.response.data.locked === true if a password is required.
export async function getRoom(roomId, token) {
  const { data } = await client.get(`/rooms/${roomId}`, { headers: authHeaders(token) });
  return data;
}

export async function unlockRoom(roomId, password) {
  const { data } = await client.post(`/rooms/${roomId}/unlock`, { password });
  return data; // { token, locked }
}

// Pass an empty string to remove password protection. socketId (optional) lets
// the server skip kicking the caller's own live connection out of the room.
export async function setRoomPassword(roomId, password, token, socketId) {
  const headers = { ...authHeaders(token) };
  if (socketId) headers["x-socket-id"] = socketId;
  const { data } = await client.post(`/rooms/${roomId}/password`, { password }, { headers });
  return data; // { locked, token }
}

export async function updateExpiry(roomId, duration, token) {
  const { data } = await client.patch(
    `/rooms/${roomId}/expiry`,
    { duration },
    { headers: authHeaders(token) }
  );
  return data; // { expiresAt }
}

export async function uploadFile(roomId, file, token, onProgress) {
  const form = new FormData();
  form.append("file", file);
  const { data } = await client.post(`/rooms/${roomId}/files`, form, {
    headers: { "Content-Type": "multipart/form-data", ...authHeaders(token) },
    onUploadProgress: (evt) => {
      if (onProgress && evt.total) {
        onProgress(Math.round((evt.loaded / evt.total) * 100));
      }
    },
  });
  return data;
}

// Plain <a href> downloads can't send custom headers, so the token (if any)
// goes in the query string instead.
export function downloadFileUrl(roomId, fileId, token) {
  const base = `${API_BASE}/api/rooms/${roomId}/files/${fileId}/download`;
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}

export async function deleteFile(roomId, fileId, token) {
  await client.delete(`/rooms/${roomId}/files/${fileId}`, { headers: authHeaders(token) });
}
