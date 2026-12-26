import { roomPrefix } from "./storage/index.js";

// Redis expires room data by itself, but uploaded files live in object storage
// and need deleting explicitly. Every minute, find rooms past their expiry,
// delete their files, purge leftovers, and tell anyone still connected.
// (Also add a lifecycle rule on the bucket as a safety net: see README.)

export async function removeRoomEverywhere({ id, store, storage, io, reason }) {
  await storage.removePrefix(roomPrefix(id));
  await store.purgeRoom(id);
  if (io) {
    io.to(id).emit("room:deleted", { reason });
    io.in(id).socketsLeave(id);
  }
}

export function startCleanupJob({ store, storage, io, intervalMs = 60 * 1000 }) {
  let running = false;

  async function sweep() {
    if (running) return;
    running = true;
    try {
      const ids = await store.listExpiredRoomIds(Date.now());
      for (const id of ids) {
        // A new room may have taken this name since; only remove truly expired ones.
        if (await store.getRoom(id)) {
          continue;
        }
        try {
          await removeRoomEverywhere({ id, store, storage, io, reason: "expired" });
          console.log(`[cleanup] expired room removed: ${id}`);
        } catch (err) {
          console.error(`[cleanup] failed for ${id}:`, err.message);
        }
      }
    } catch (err) {
      console.error("[cleanup] sweep failed:", err.message);
    } finally {
      running = false;
    }
  }

  sweep();
  return setInterval(sweep, intervalMs);
}
