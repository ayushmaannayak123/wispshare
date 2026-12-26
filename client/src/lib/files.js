import { zip } from "fflate";
import * as api from "../api.js";
import { encryptBytes, decryptBytes, encryptJSON, decryptJSON } from "./crypto.js";

export const MAX_FILE_BYTES = (Number(import.meta.env.VITE_MAX_FILE_MB) || 100) * 1024 * 1024;

// Same list as the server. The server checks plain rooms itself; in encrypted
// rooms it can't see names, so this check is the only one.
const BLOCKED = new Set(["exe", "msi", "scr", "pif", "com", "bat", "cmd", "vbs", "vbe", "jse", "wsf", "wsh", "cpl", "hta", "lnk"]);

export function extensionOf(name = "") {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

export function isBlocked(name) {
  return BLOCKED.has(extensionOf(name));
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Screenshots pasted from the clipboard are all called "image.png".
export function renamePasted(file) {
  if (file.name && file.name !== "image.png") return file;
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const ext = extensionOf(file.name) || (file.type.split("/")[1] || "png");
  return new File([file], `pasted-${stamp}.${ext}`, { type: file.type });
}

// Server file records -> what the UI shows. Decrypts names in encrypted rooms.
export async function readFileList(files, key) {
  return Promise.all(
    files.map(async (f) => {
      if (!f.enc) return { ...f, encrypted: false };
      try {
        const meta = await decryptJSON(key, f.enc);
        return { id: f.id, uploadedAt: f.uploadedAt, size: meta.size, name: meta.name, type: meta.type, encrypted: true };
      } catch {
        return { id: f.id, uploadedAt: f.uploadedAt, size: f.size, name: "Unreadable file", type: "", encrypted: true, broken: true };
      }
    })
  );
}

export async function uploadFile({ roomId, file, key, creds, onProgress }) {
  if (file.size > MAX_FILE_BYTES) throw new Error(`Files can be at most ${MAX_FILE_BYTES / 1048576} MB.`);
  if (isBlocked(file.name)) throw new Error(`.${extensionOf(file.name)} files can't be shared on WispShare.`);

  let body = file;
  let details = { size: file.size, name: file.name, type: file.type };
  if (key) {
    const sealed = await encryptBytes(key, new Uint8Array(await file.arrayBuffer()));
    body = new Blob([sealed]);
    details = {
      size: sealed.length,
      encMeta: await encryptJSON(key, { name: file.name, type: file.type, size: file.size }),
    };
  }

  const { fileId, upload } = await api.initUpload(roomId, details, creds);
  await api.putFile(upload, body, onProgress);
  return api.completeUpload(roomId, fileId, creds);
}

const TYPE_BY_EXT = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", svg: "image/svg+xml", mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg",
  wav: "audio/wav", ogg: "audio/ogg", txt: "text/plain",
};

export function mimeFor(file) {
  return file.type || TYPE_BY_EXT[extensionOf(file.name)] || "application/octet-stream";
}

// Returns a Blob of the original file (decrypted if needed).
export async function fetchFile({ roomId, file, key, creds }) {
  let bytes = await api.fetchFileBytes(roomId, file.id, creds);
  if (key) bytes = await decryptBytes(key, bytes);
  return new Blob([bytes], { type: mimeFor(file) });
}

export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export async function downloadFile({ roomId, file, key, creds }) {
  if (!key) {
    // Plain rooms: let the browser download directly (no memory copy).
    window.location.assign(api.downloadLink(roomId, file.id, creds));
    return;
  }
  saveBlob(await fetchFile({ roomId, file, key, creds }), file.name);
}

function uniqueName(name, used) {
  if (!used.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let i = 2;
  while (used.has(`${base} (${i})${ext}`)) i++;
  return `${base} (${i})${ext}`;
}

// Fetches every file and zips them in the browser.
export async function downloadAllAsZip({ roomId, files, key, creds, onProgress }) {
  const entries = {};
  const used = new Set();
  let done = 0;
  for (const file of files.filter((f) => !f.broken)) {
    const blob = await fetchFile({ roomId, file, key, creds });
    const name = uniqueName(file.name, used);
    used.add(name);
    entries[name] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }];
    onProgress?.(Math.round((++done / files.length) * 100));
  }
  const zipped = await new Promise((resolve, reject) =>
    zip(entries, (err, data) => (err ? reject(err) : resolve(data)))
  );
  saveBlob(new Blob([zipped], { type: "application/zip" }), `wispshare-${roomId}.zip`);
}
