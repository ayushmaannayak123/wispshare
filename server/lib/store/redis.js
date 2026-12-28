import Redis from "ioredis";

// Redis-backed store. Every key belonging to a room expires at the same moment
// the room does, so Redis cleans up text and metadata on its own. File blobs
// live in object storage and are removed by the cleanup job (lib/cleanup.js).
//
// Keys per room:
//   room:<id>      JSON room object
//   room:<id>:f    hash  fileId -> JSON file metadata
//   room:<id>:u    list  of Yjs document updates (opaque bytes, maybe encrypted)
//   room:<id>:g    compaction generation counter
//   room:<id>:b    total bytes in the update list
// Global:
//   rooms:expiry   sorted set roomId -> expiresAt, drives file cleanup
//   upload:<id>:<fileId>  pending upload, 1h TTL
//   stats:*        usage counters
//   reports        list of abuse reports

// Append a batch of document updates, enforcing size limits atomically.
// Written to be cheap on Upstash, which bills every command inside a script:
// the whole batch goes in with ONE variadic RPUSH, and the bytes counter is
// created alongside the room so its expiry never needs refreshing here.
// About 5 billed commands per batch, however many edits it holds.
// Returns {len, bytes, rejected}, or {-3, 0, 0} if the room is gone.
const APPEND_MANY_LUA = `
local bytes = redis.call('GET', KEYS[2])
if not bytes then return {-3, 0, 0} end
bytes = tonumber(bytes)
local len = redis.call('LLEN', KEYS[1])
local before = len
local maxBytes = tonumber(ARGV[1])
local maxUpdates = tonumber(ARGV[2])
local accepted = {}
local added = 0
local rejected = 0
for i = 3, #ARGV do
  local size = string.len(ARGV[i])
  if len >= maxUpdates or bytes + added + size > maxBytes then
    rejected = rejected + 1
  else
    accepted[#accepted + 1] = ARGV[i]
    len = len + 1
    added = added + size
  end
end
if #accepted > 0 then
  for i = 1, #accepted, 1000 do
    redis.call('RPUSH', KEYS[1], unpack(accepted, i, math.min(i + 999, #accepted)))
  end
  bytes = redis.call('INCRBY', KEYS[2], added)
  if before == 0 then
    redis.call('PEXPIRE', KEYS[1], redis.call('PTTL', KEYS[2]))
  end
end
return {len, bytes, rejected}
`;

// Replace the first <count> updates with one merged snapshot, but only if
// nobody else compacted since the client loaded the list (generation check).
// Returns 1 on success, 0 if stale, -1 if still too big, -3 if the room is gone.
const COMPACT_LUA = `
if redis.call('EXISTS', KEYS[1]) == 0 then return -3 end
local gen = redis.call('GET', KEYS[4]) or '0'
if gen ~= ARGV[1] then return 0 end
local count = tonumber(ARGV[2])
local len = redis.call('LLEN', KEYS[2])
if count < 1 or count > len then return 0 end
local rest = redis.call('LRANGE', KEYS[2], count, -1)
local total = string.len(ARGV[3])
for i = 1, #rest do total = total + string.len(rest[i]) end
if total > tonumber(ARGV[4]) then return -1 end
redis.call('LTRIM', KEYS[2], count, -1)
redis.call('LPUSH', KEYS[2], ARGV[3])
redis.call('SET', KEYS[3], total, 'KEEPTTL')
redis.call('INCR', KEYS[4])
local ttl = redis.call('PTTL', KEYS[1])
if ttl > 0 then
  redis.call('PEXPIRE', KEYS[2], ttl)
  redis.call('PEXPIRE', KEYS[3], ttl)
  redis.call('PEXPIRE', KEYS[4], ttl)
end
return 1
`;

function keys(id) {
  return {
    room: `room:${id}`,
    files: `room:${id}:f`,
    updates: `room:${id}:u`,
    gen: `room:${id}:g`,
    bytes: `room:${id}:b`,
  };
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

const STAT_DAY_TTL_S = 400 * 24 * 60 * 60;

export function createRedisStore(url) {
  const redis = new Redis(url, {
    maxRetriesPerRequest: 3,
    // Upstash and most hosted Redis use TLS via rediss:// which ioredis handles.
  });
  redis.on("error", (err) => console.error("[redis]", err.message));
  redis.defineCommand("wispAppendMany", { numberOfKeys: 2, lua: APPEND_MANY_LUA });
  redis.defineCommand("wispCompact", { numberOfKeys: 4, lua: COMPACT_LUA });

  async function setRoomExpiry(id, expiresAt) {
    const k = keys(id);
    await redis
      .multi()
      .pexpireat(k.files, expiresAt)
      .pexpireat(k.updates, expiresAt)
      .pexpireat(k.gen, expiresAt)
      .pexpireat(k.bytes, expiresAt)
      .zadd("rooms:expiry", expiresAt, id)
      .exec();
  }

  return {
    kind: "redis",
    redis,

    async ping() {
      return (await redis.ping()) === "PONG";
    },

    async close() {
      await redis.quit();
    },

    // ---- rooms ----
    async createRoom(room) {
      const ok = await redis.set(keys(room.id).room, JSON.stringify(room), "PXAT", room.expiresAt, "NX");
      if (!ok) return false;
      // Clear anything a previous room with the same name might have left behind.
      const k = keys(room.id);
      await redis
        .pipeline()
        .del(k.files, k.updates, k.gen)
        .set(k.bytes, 0, "PXAT", room.expiresAt)
        .zadd("rooms:expiry", room.expiresAt, room.id)
        .exec();
      return true;
    },

    async getRoom(id) {
      const raw = await redis.get(keys(id).room);
      if (!raw) return null;
      const room = JSON.parse(raw);
      return room.expiresAt > Date.now() ? room : null;
    },

    async roomExists(id) {
      return Boolean(await this.getRoom(id));
    },

    async saveRoom(room) {
      const ok = await redis.set(keys(room.id).room, JSON.stringify(room), "PXAT", room.expiresAt, "XX");
      if (!ok) return null;
      await setRoomExpiry(room.id, room.expiresAt);
      return room;
    },

    async purgeRoom(id) {
      const k = keys(id);
      await redis.multi().del(k.room, k.files, k.updates, k.gen, k.bytes).zrem("rooms:expiry", id).exec();
    },

    async listExpiredRoomIds(now, limit = 100) {
      return redis.zrangebyscore("rooms:expiry", "-inf", now, "LIMIT", 0, limit);
    },

    async forgetExpiry(id) {
      await redis.zrem("rooms:expiry", id);
    },

    // ---- files ----
    async listFiles(id) {
      const all = await redis.hvals(keys(id).files);
      return all.map((v) => JSON.parse(v)).sort((a, b) => a.uploadedAt - b.uploadedAt);
    },

    async getFile(id, fileId) {
      const raw = await redis.hget(keys(id).files, fileId);
      return raw ? JSON.parse(raw) : null;
    },

    async addFile(id, file) {
      const room = await this.getRoom(id);
      if (!room) return false;
      const k = keys(id);
      await redis.multi().hset(k.files, file.id, JSON.stringify(file)).pexpireat(k.files, room.expiresAt).exec();
      return true;
    },

    async removeFile(id, fileId) {
      const file = await this.getFile(id, fileId);
      if (file) await redis.hdel(keys(id).files, fileId);
      return file;
    },

    async setPendingUpload(id, fileId, data) {
      await redis.set(`upload:${id}:${fileId}`, JSON.stringify(data), "PX", 60 * 60 * 1000);
    },

    async getPendingUpload(id, fileId) {
      const raw = await redis.get(`upload:${id}:${fileId}`);
      return raw ? JSON.parse(raw) : null;
    },

    async takePendingUpload(id, fileId) {
      const raw = await redis.getdel(`upload:${id}:${fileId}`);
      return raw ? JSON.parse(raw) : null;
    },

    // ---- shared document ----
    async appendUpdates(id, updates, { maxBytes, maxUpdates }) {
      const k = keys(id);
      const [len, bytes, rejected] = await redis.wispAppendMany(k.updates, k.bytes, maxBytes, maxUpdates, ...updates);
      if (len === -3) return { gone: true };
      return { len, bytes, rejected };
    },

    async docStats(id) {
      const k = keys(id);
      const [[, len], [, bytes]] = await redis.pipeline().llen(k.updates).get(k.bytes).exec();
      return { len: len || 0, bytes: Number(bytes || 0) };
    },

    async loadDoc(id) {
      const k = keys(id);
      const [[, updates], [, gen]] = await redis.multi().lrangeBuffer(k.updates, 0, -1).get(k.gen).exec();
      return { updates: updates || [], gen: gen || "0" };
    },

    async compactDoc(id, { gen, count, snapshot, maxBytes }) {
      const k = keys(id);
      return redis.wispCompact(k.room, k.updates, k.bytes, k.gen, String(gen), count, snapshot, maxBytes);
    },

    // ---- misc ----
    async getOrCreateSecret(name, make) {
      const key = `secret:${name}`;
      await redis.set(key, make(), "NX");
      return redis.get(key);
    },

    async incrStat(event, by = 1) {
      const dayKey = `stats:day:${today()}:${event}`;
      await redis
        .pipeline()
        .incrby(`stats:total:${event}`, by)
        .incrby(dayKey, by)
        .expire(dayKey, STAT_DAY_TTL_S)
        .exec();
    },

    async addVisitor(visitor) {
      const dayKey = `stats:day:${today()}:visitors`;
      await redis.pipeline().pfadd(dayKey, visitor).expire(dayKey, STAT_DAY_TTL_S).exec();
    },

    async getStats(events, days) {
      const totals = {};
      const totalValues = await redis.mget(events.map((e) => `stats:total:${e}`));
      events.forEach((e, i) => (totals[e] = Number(totalValues[i] || 0)));

      const daily = [];
      for (let i = 0; i < days; i++) {
        const day = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
        const values = await redis.mget(events.map((e) => `stats:day:${day}:${e}`));
        const visitors = await redis.pfcount(`stats:day:${day}:visitors`);
        const row = { day, visitors };
        events.forEach((e, j) => (row[e] = Number(values[j] || 0)));
        daily.push(row);
      }
      return { totals, daily };
    },

    async addReport(report) {
      await redis.multi().lpush("reports", JSON.stringify(report)).ltrim("reports", 0, 999).exec();
    },

    async listReports(limit = 100) {
      const raw = await redis.lrange("reports", 0, limit - 1);
      return raw.map((r) => JSON.parse(r));
    },
  };
}
