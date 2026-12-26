import path from "path";
import { fileURLToPath } from "url";
import { config } from "../config.js";
import { createS3Storage } from "./s3.js";
import { createDiskStorage } from "./disk.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function fileKey(roomId, fileId) {
  return `rooms/${roomId}/${fileId}`;
}

export function roomPrefix(roomId) {
  return `rooms/${roomId}/`;
}

// Picks S3/R2 when S3_BUCKET is set, otherwise the local uploads folder.
export function createStorage() {
  if (config.s3) {
    console.log(`[storage] using S3 bucket "${config.s3.bucket}"`);
    return createS3Storage(config.s3);
  }
  console.warn("[storage] S3_BUCKET not set: storing files on local disk (lost on Render restarts)");
  return createDiskStorage(path.join(__dirname, "..", "..", "uploads"));
}
