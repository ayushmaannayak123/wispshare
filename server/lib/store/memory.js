// In-memory store with exactly the same behaviour as the Redis store.
// Used automatically when REDIS_URL isn't set: handy for local development,
// but everything is lost when the process restarts.

function today() {
  return new Date().toISOString().slice(0, 10);
}

function blank() {
  return { files: new Map(), updates: [], gen: 0, bytes: 0 };
}

export function createMemoryStore() {
  const rooms = new Map(); // id -> room object
  const data = new Map(); // id -> { files, updates, gen, bytes }
  const expiry = new Map(); // id -> expiresAt
  const pending = new Map(); // "id:fileId" -> { data, expiresAt }
  const secrets = new Map();
  const counters = new Map();
  const visitors = new Map(); // day -> Set
  const reports = [];

  function live(id) {
    const room = rooms.get(id);
    if (!room) return null;
    if (room.expiresAt <= Date.now()) {
      rooms.delete(id);
      data.delete(id);
      return null;
    }
    return room;
  }

  function bucket(id) {
    if (!data.has(id)) data.set(id, blank());
    return data.get(id);
  }

  return {
    kind: "memory",

    async ping() {
      return true;
    },

    async close() {},

    async createRoom(room) {
      if (live(room.id)) return false;
      rooms.set(room.id, structuredClone(room));
      data.set(room.id, blank());
      expiry.set(room.id, room.expiresAt);
      return true;
    },

    async getRoom(id) {
      const room = live(id);
      return room ? structuredClone(room) : null;
    },

    async roomExists(id) {
      return Boolean(live(id));
    },

    async saveRoom(room) {
      if (!live(room.id)) return null;
      rooms.set(room.id, structuredClone(room));
      expiry.set(room.id, room.expiresAt);
      return room;
    },

    async purgeRoom(id) {
      rooms.delete(id);
      data.delete(id);
      expiry.delete(id);
    },

    async listExpiredRoomIds(now, limit = 100) {
      const ids = [];
      for (const [id, at] of expiry) {
        if (at <= now) ids.push(id);
        if (ids.length >= limit) break;
      }
      return ids;
    },

    async forgetExpiry(id) {
      expiry.delete(id);
    },

    async listFiles(id) {
      if (!live(id)) return [];
      return [...bucket(id).files.values()].sort((a, b) => a.uploadedAt - b.uploadedAt);
    },

    async getFile(id, fileId) {
      if (!live(id)) return null;
      return bucket(id).files.get(fileId) || null;
    },

    async addFile(id, file) {
      if (!live(id)) return false;
      bucket(id).files.set(file.id, file);
      return true;
    },

    async removeFile(id, fileId) {
      if (!live(id)) return null;
      const files = bucket(id).files;
      const file = files.get(fileId) || null;
      files.delete(fileId);
      return file;
    },

    async setPendingUpload(id, fileId, value) {
      pending.set(`${id}:${fileId}`, { value, expiresAt: Date.now() + 60 * 60 * 1000 });
    },

    async getPendingUpload(id, fileId) {
      const entry = pending.get(`${id}:${fileId}`);
      if (!entry || entry.expiresAt < Date.now()) return null;
      return entry.value;
    },

    async takePendingUpload(id, fileId) {
      const value = await this.getPendingUpload(id, fileId);
      pending.delete(`${id}:${fileId}`);
      return value;
    },

    async appendUpdates(id, updates, { maxBytes, maxUpdates }) {
      if (!live(id)) return { gone: true };
      const doc = bucket(id);
      let rejected = 0;
      for (const update of updates) {
        if (doc.updates.length >= maxUpdates || doc.bytes + update.length > maxBytes) {
          rejected += 1;
          continue;
        }
        doc.updates.push(Buffer.from(update));
        doc.bytes += update.length;
      }
      return { len: doc.updates.length, bytes: doc.bytes, rejected };
    },

    async docStats(id) {
      if (!live(id)) return { len: 0, bytes: 0 };
      const doc = bucket(id);
      return { len: doc.updates.length, bytes: doc.bytes };
    },

    async loadDoc(id) {
      if (!live(id)) return { updates: [], gen: "0" };
      const doc = bucket(id);
      return { updates: [...doc.updates], gen: String(doc.gen) };
    },

    async compactDoc(id, { gen, count, snapshot, maxBytes }) {
      if (!live(id)) return -3;
      const doc = bucket(id);
      if (String(doc.gen) !== String(gen)) return 0;
      if (count < 1 || count > doc.updates.length) return 0;
      const rest = doc.updates.slice(count);
      const total = snapshot.length + rest.reduce((sum, u) => sum + u.length, 0);
      if (total > maxBytes) return -1;
      doc.updates = [Buffer.from(snapshot), ...rest];
      doc.bytes = total;
      doc.gen += 1;
      return 1;
    },

    async getOrCreateSecret(name, make) {
      if (!secrets.has(name)) secrets.set(name, make());
      return secrets.get(name);
    },

    async incrStat(event, by = 1) {
      for (const key of [`total:${event}`, `${today()}:${event}`]) {
        counters.set(key, (counters.get(key) || 0) + by);
      }
    },

    async addVisitor(visitor) {
      const day = today();
      if (!visitors.has(day)) visitors.set(day, new Set());
      visitors.get(day).add(visitor);
    },

    async getStats(events, days) {
      const totals = {};
      for (const e of events) totals[e] = counters.get(`total:${e}`) || 0;
      const daily = [];
      for (let i = 0; i < days; i++) {
        const day = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
        const row = { day, visitors: visitors.get(day)?.size || 0 };
        for (const e of events) row[e] = counters.get(`${day}:${e}`) || 0;
        daily.push(row);
      }
      return { totals, daily };
    },

    async addReport(report) {
      reports.unshift(report);
      reports.length = Math.min(reports.length, 1000);
    },

    async listReports(limit = 100) {
      return reports.slice(0, limit);
    },
  };
}
