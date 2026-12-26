// Write-behind buffer for the shared text.
//
// Edits reach other people instantly (the socket relays them straight away),
// but saving them to Redis is batched: at most one Redis call per room per
// `flushMs`. With several people typing, that's the difference between ~12
// Redis commands a second per typist and 1 per room, which keeps WispShare
// inside Upstash's free 500K commands/month.
//
// If the server dies before a batch is saved, nothing is lost for good: every
// browser keeps the full document and, on reconnect, sends whatever the server
// is missing (see RoomSync.resync on the client).

export function createDocWriter(store, { flushMs = 1000, maxBytes, maxUpdates }) {
  const rooms = new Map();

  function state(id) {
    let r = rooms.get(id);
    if (!r) {
      r = { pending: [], pendingBytes: 0, timer: null, len: 0, bytes: 0, known: false, chain: Promise.resolve() };
      rooms.set(id, r);
    }
    return r;
  }

  async function ensureKnown(id, r) {
    if (r.known) return;
    const { len, bytes } = await store.docStats(id);
    r.len = len;
    r.bytes = bytes;
    r.known = true;
  }

  // Runs flushes for one room one at a time.
  function serialize(r, task) {
    const next = r.chain.then(task, task);
    r.chain = next.catch(() => {});
    return next;
  }

  function flush(id) {
    const r = rooms.get(id);
    if (!r) return Promise.resolve({ rejected: 0 });
    if (r.timer) {
      clearTimeout(r.timer);
      r.timer = null;
    }
    return serialize(r, async () => {
      if (!r.pending.length) return { rejected: 0 };
      const batch = r.pending;
      r.pending = [];
      r.pendingBytes = 0;
      const result = await store.appendUpdates(id, batch, { maxBytes, maxUpdates });
      if (result.gone) {
        rooms.delete(id);
        return { rejected: 0, gone: true };
      }
      r.len = result.len;
      r.bytes = result.bytes;
      r.known = true;
      return { rejected: result.rejected };
    });
  }

  return {
    // Queue an update. Returns { ok, full, length } using the room's known size.
    async append(id, update, onRejected) {
      const r = state(id);
      await ensureKnown(id, r);
      const len = r.len + r.pending.length;
      if (len >= maxUpdates || r.bytes + r.pendingBytes + update.length > maxBytes) {
        return { ok: false, full: true, length: len };
      }
      r.pending.push(update);
      r.pendingBytes += update.length;
      if (!r.timer) {
        r.timer = setTimeout(() => {
          r.timer = null;
          flush(id)
            .then((res) => res.rejected && onRejected?.(id))
            .catch((err) => console.error(`[docWriter] flush failed for ${id}:`, err.message));
        }, flushMs);
      }
      return { ok: true, length: len + 1 };
    },

    flush,

    // Everything saved so far plus anything still buffered.
    async load(id) {
      await flush(id);
      const doc = await store.loadDoc(id);
      const r = state(id);
      r.len = doc.updates.length;
      r.bytes = doc.updates.reduce((sum, u) => sum + u.length, 0);
      r.known = true;
      return doc;
    },

    async compact(id, args) {
      await flush(id);
      const result = await store.compactDoc(id, { ...args, maxBytes });
      if (result === 1) state(id).known = false;
      return result;
    },

    forget(id) {
      const r = rooms.get(id);
      if (r?.timer) clearTimeout(r.timer);
      rooms.delete(id);
    },

    // Used on shutdown so a redeploy doesn't drop the last second of edits.
    async flushAll() {
      await Promise.allSettled([...rooms.keys()].map((id) => flush(id)));
    },

    pendingCount() {
      let n = 0;
      for (const r of rooms.values()) n += r.pending.length;
      return n;
    },
  };
}
