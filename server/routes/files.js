import express from "express";
import { customAlphabet } from "nanoid";
import { config } from "../lib/config.js";
import { readUploadToken } from "../lib/auth.js";
import { limiter, loadRoom, asyncRoute } from "../lib/http.js";
import { fileKey } from "../lib/storage/index.js";

const genFileId = customAlphabet("abcdefghijkmnpqrstuvwxyz23456789", 10);
const FILE_ID_PATTERN = /^[a-z0-9]{10}$/;

function extensionOf(name) {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

// Upload flow (same for S3 and local disk):
//   1. POST /files/init     -> server checks limits, returns a signed upload URL
//   2. browser PUTs the bytes straight to that URL (R2/S3, or our /blob route)
//   3. POST /files/:id/complete -> server confirms the object exists, then adds
//      it to the room and tells everyone
//
// For end-to-end encrypted rooms the browser encrypts the file and its name
// before step 1, so the server only ever sees ciphertext and a size.
export function filesRouter({ store, storage, stats, io }) {
  const router = express.Router();
  const uploadLimiter = limiter(10, 60, "Too many uploads from this IP. Try again shortly.");

  router.post(
    "/:roomId/files/init",
    uploadLimiter,
    loadRoom(store),
    asyncRoute(async (req, res) => {
      const { room } = res.locals;
      const { size, name, type, encMeta } = req.body ?? {};

      if (!Number.isInteger(size) || size < 0) return res.status(400).json({ error: "Missing file size" });
      // Encryption adds a few bytes (IV + auth tag), so allow a little headroom.
      if (size > config.maxFileBytes + (room.encrypted ? 1024 : 0)) {
        return res.status(413).json({ error: `Files can be at most ${config.maxFileBytes / 1048576} MB.` });
      }

      let meta;
      if (room.encrypted) {
        if (typeof encMeta !== "string" || encMeta.length > 4096) {
          return res.status(400).json({ error: "Encrypted rooms need encrypted file details" });
        }
        meta = { enc: encMeta };
      } else {
        if (typeof name !== "string" || !name.trim() || name.length > 255) {
          return res.status(400).json({ error: "Missing file name" });
        }
        if (config.blockedExtensions.includes(extensionOf(name))) {
          return res.status(415).json({ error: `.${extensionOf(name)} files can't be shared on WispShare.` });
        }
        meta = { name: name.trim(), type: typeof type === "string" ? type.slice(0, 100) : "" };
      }

      const files = await store.listFiles(room.id);
      if (files.length >= config.maxFilesPerRoom) {
        return res.status(400).json({ error: `A room can hold at most ${config.maxFilesPerRoom} files.` });
      }
      const used = files.reduce((sum, f) => sum + f.size, 0);
      if (used + size > config.maxRoomBytes) {
        return res.status(413).json({ error: "This room is out of space. Delete a file or open a new room." });
      }

      const fileId = genFileId();
      await store.setPendingUpload(room.id, fileId, { size, ...meta });
      const upload = await storage.createUpload({ key: fileKey(room.id, fileId), roomId: room.id, fileId, size });
      res.status(201).json({ fileId, upload });
    })
  );

  // Only used by the local-disk driver: receives the raw bytes.
  router.put(
    "/:roomId/files/:fileId/blob",
    asyncRoute(async (req, res) => {
      if (storage.kind !== "disk") return res.status(404).end();
      const { roomId, fileId } = req.params;
      const grant = FILE_ID_PATTERN.test(fileId) ? readUploadToken(req.query.ut, roomId, fileId) : null;
      if (!grant) return res.status(403).json({ error: "Upload link expired" });
      if (!(await store.getPendingUpload(roomId, fileId))) return res.status(404).json({ error: "Unknown upload" });
      try {
        await storage.writeStream(fileKey(roomId, fileId), req, grant.size);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      res.status(200).json({ ok: true });
    })
  );

  router.post(
    "/:roomId/files/:fileId/complete",
    loadRoom(store),
    asyncRoute(async (req, res) => {
      const { room } = res.locals;
      const { fileId } = req.params;
      if (!FILE_ID_PATTERN.test(fileId)) return res.status(404).json({ error: "Unknown upload" });

      const pending = await store.getPendingUpload(room.id, fileId);
      if (!pending) return res.status(404).json({ error: "Upload expired. Try again." });

      const key = fileKey(room.id, fileId);
      const actual = await storage.stat(key);
      if (actual === null) return res.status(400).json({ error: "The file never arrived. Try again." });
      if (actual !== pending.size) {
        await storage.remove(key);
        await store.takePendingUpload(room.id, fileId);
        return res.status(400).json({ error: "Upload size didn't match. Try again." });
      }

      await store.takePendingUpload(room.id, fileId);
      const { size, ...meta } = pending;
      const file = { id: fileId, size, uploadedAt: Date.now(), ...meta };
      if (!(await store.addFile(room.id, file))) return res.status(404).json({ error: "Room not found or expired" });

      stats.track("files_uploaded");
      stats.track("bytes_uploaded", size);
      io.to(room.id).emit("files:updated", await store.listFiles(room.id));
      res.status(201).json(file);
    })
  );

  // Download: redirect to a signed storage URL, or stream from disk.
  router.get(
    "/:roomId/files/:fileId/download",
    loadRoom(store),
    asyncRoute(async (req, res) => {
      const { room } = res.locals;
      const file = await store.getFile(room.id, req.params.fileId);
      if (!file) return res.status(404).json({ error: "File not found" });

      const key = fileKey(room.id, file.id);
      // Encrypted files are decrypted in the browser, so their name isn't known here.
      const filename = file.name || `${file.id}.bin`;
      res.set("Cache-Control", "private, no-store");

      // ?json=1 lets the browser fetch the bytes itself (for previews, zips and
      // decryption) instead of following a redirect across origins.
      const wantsJson = req.query.json === "1";

      if (storage.kind === "disk") {
        if (wantsJson) return res.json({ url: null });
        if ((await storage.stat(key)) === null) return res.status(404).json({ error: "File missing" });
        res.set("Content-Type", "application/octet-stream");
        return res.download(storage.localPath(key), filename);
      }
      const url = await storage.downloadUrl(key, filename);
      if (wantsJson) return res.json({ url });
      res.redirect(302, url);
    })
  );

  router.delete(
    "/:roomId/files/:fileId",
    loadRoom(store),
    asyncRoute(async (req, res) => {
      const { room } = res.locals;
      const removed = await store.removeFile(room.id, req.params.fileId);
      if (!removed) return res.status(404).json({ error: "File not found" });
      await storage.remove(fileKey(room.id, removed.id));
      io.to(room.id).emit("files:updated", await store.listFiles(room.id));
      res.status(204).end();
    })
  );

  return router;
}
