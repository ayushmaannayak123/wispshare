import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { pipeline } from "stream/promises";
import { Transform } from "stream";
import { issueUploadToken } from "../auth.js";

// Local-disk storage for development. Uploads go through the API server
// (PUT /api/rooms/:id/files/:fileId/blob) with a short-lived signed token, so the
// browser flow is identical to the S3 one. Free Render disks are wiped on
// restart, so set S3_* variables in production.

export function createDiskStorage(rootDir) {
  fs.mkdirSync(rootDir, { recursive: true });

  function fullPath(key) {
    const resolved = path.resolve(rootDir, key);
    if (!resolved.startsWith(path.resolve(rootDir) + path.sep)) throw new Error("Bad storage key");
    return resolved;
  }

  return {
    kind: "disk",

    async createUpload({ roomId, fileId, size }) {
      const ut = issueUploadToken(roomId, fileId, size);
      return {
        url: `/api/rooms/${roomId}/files/${fileId}/blob?ut=${encodeURIComponent(ut)}`,
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
      };
    },

    // Streams the request body to disk, refusing anything larger than maxBytes.
    async writeStream(key, readable, maxBytes) {
      const target = fullPath(key);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      let seen = 0;
      const limiter = new Transform({
        transform(chunk, _enc, cb) {
          seen += chunk.length;
          if (seen > maxBytes) cb(new Error("File is larger than declared"));
          else cb(null, chunk);
        },
      });
      try {
        await pipeline(readable, limiter, fs.createWriteStream(target));
      } catch (err) {
        await fsp.rm(target, { force: true });
        throw err;
      }
      return seen;
    },

    async stat(key) {
      try {
        return (await fsp.stat(fullPath(key))).size;
      } catch {
        return null;
      }
    },

    localPath(key) {
      return fullPath(key);
    },

    async remove(key) {
      await fsp.rm(fullPath(key), { force: true });
    },

    async removePrefix(prefix) {
      await fsp.rm(fullPath(prefix), { recursive: true, force: true });
    },
  };
}
