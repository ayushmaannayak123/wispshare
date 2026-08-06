import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { getExpiredRooms, deleteRoom } from "./roomStore.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UPLOADS_DIR = path.join(__dirname, "..", "uploads");

async function deleteRoomFiles(room) {
  const roomDir = path.join(UPLOADS_DIR, room.id);
  await fs.rm(roomDir, { recursive: true, force: true });
}

export function startCleanupJob(intervalMs = 60 * 1000) {
  const timer = setInterval(async () => {
    const expired = getExpiredRooms();
    for (const room of expired) {
      await deleteRoomFiles(room);
      deleteRoom(room.id);
      console.log(`[cleanup] expired room removed: ${room.id}`);
    }
  }, intervalMs);
  return timer;
}
