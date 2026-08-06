import express from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import fsPromises from "fs/promises";
import { fileURLToPath } from "url";
import { nanoid } from "nanoid";
import { getRoom, addFile, removeFile } from "../lib/roomStore.js";
import { verifyToken } from "../lib/auth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UPLOADS_DIR = path.join(__dirname, "..", "uploads");

const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100MB per file — tune for your infra

function getToken(req) {
  return req.headers["x-room-token"] || req.query.token || null;
}

function isAuthorized(room, req) {
  if (!room.passwordHash) return true;
  return verifyToken(getToken(req), room.id, room.passwordVersion);
}

const storage = multer.diskStorage({
  destination: (req, _file, cb) => {
    const roomDir = path.join(UPLOADS_DIR, req.params.roomId);
    fs.mkdirSync(roomDir, { recursive: true });
    cb(null, roomDir);
  },
  filename: (_req, file, cb) => {
    const storedName = `${nanoid(10)}-${file.originalname}`;
    cb(null, storedName);
  },
});

const upload = multer({ storage, limits: { fileSize: MAX_FILE_SIZE } });

const router = express.Router();

// POST /api/rooms/:roomId/files
router.post("/:roomId/files", (req, res) => {
  const room = getRoom(req.params.roomId);
  if (!room) return res.status(404).json({ error: "Room not found or expired" });
  if (!isAuthorized(room, req)) return res.status(401).json({ error: "Password required" });

  upload.single("file")(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: "No file provided" });

    const fileMeta = {
      id: nanoid(8),
      originalName: req.file.originalname,
      storedName: req.file.filename,
      size: req.file.size,
      mimeType: req.file.mimetype,
      uploadedAt: Date.now(),
    };
    addFile(room.id, fileMeta);
    req.app.get("io").to(room.id).emit("files:updated", room.files);
    res.status(201).json(fileMeta);
  });
});

// GET /api/rooms/:roomId/files/:fileId/download
router.get("/:roomId/files/:fileId/download", async (req, res) => {
  const room = getRoom(req.params.roomId);
  if (!room) return res.status(404).json({ error: "Room not found or expired" });
  if (!isAuthorized(room, req)) return res.status(401).json({ error: "Password required" });

  const file = room.files.find((f) => f.id === req.params.fileId);
  if (!file) return res.status(404).json({ error: "File not found" });

  const filePath = path.join(UPLOADS_DIR, room.id, file.storedName);
  try {
    await fsPromises.access(filePath);
  } catch {
    return res.status(404).json({ error: "File missing on disk" });
  }
  res.download(filePath, file.originalName);
});

// DELETE /api/rooms/:roomId/files/:fileId
router.delete("/:roomId/files/:fileId", async (req, res) => {
  const room = getRoom(req.params.roomId);
  if (!room) return res.status(404).json({ error: "Room not found or expired" });
  if (!isAuthorized(room, req)) return res.status(401).json({ error: "Password required" });

  const removed = removeFile(room.id, req.params.fileId);
  if (!removed) return res.status(404).json({ error: "File not found" });

  const filePath = path.join(UPLOADS_DIR, room.id, removed.storedName);
  await fsPromises.rm(filePath, { force: true });

  req.app.get("io").to(room.id).emit("files:updated", room.files);
  res.status(204).end();
});

export default router;
