// Central place for every setting the server reads from the environment.
// Everything has a sensible default so `npm run dev` works with zero setup:
// no REDIS_URL means rooms live in memory, no S3_BUCKET means files go to disk.

const MB = 1024 * 1024;

function num(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function list(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export const config = {
  port: num("PORT", 4000),
  isProduction: process.env.NODE_ENV === "production",
  clientOrigins: list("CLIENT_ORIGIN", ["http://localhost:5173"]),

  redisUrl: process.env.REDIS_URL || null,

  s3: process.env.S3_BUCKET
    ? {
        bucket: process.env.S3_BUCKET,
        endpoint: process.env.S3_ENDPOINT || undefined,
        // Address browsers use for signed URLs, if different from the one the
        // server uses (Docker: server talks to http://minio:9000, browsers to
        // http://localhost:9000).
        publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || process.env.S3_ENDPOINT || undefined,
        region: process.env.S3_REGION || "auto",
        accessKeyId: process.env.S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
        forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
      }
    : null,

  // Rooms one IP can create per 10 minutes (raise it for load tests).
  createLimitPer10Min: num("CREATE_LIMIT_PER_10MIN", 30),

  // Secrets
  tokenSecret: process.env.ROOM_TOKEN_SECRET || null,
  adminKey: process.env.ADMIN_KEY || null,

  // Files
  maxFileBytes: num("MAX_FILE_MB", 100) * MB,
  maxRoomBytes: num("MAX_ROOM_MB", 500) * MB,
  maxFilesPerRoom: num("MAX_FILES_PER_ROOM", 50),
  blockedExtensions: list("BLOCKED_EXTENSIONS", [
    "exe", "msi", "scr", "pif", "com", "bat", "cmd", "vbs", "vbe",
    "jse", "wsf", "wsh", "cpl", "hta", "lnk",
  ]).map((e) => e.toLowerCase().replace(/^\./, "")),

  // Shared text document (Yjs updates)
  maxDocBytes: num("MAX_DOC_MB", 5) * MB,
  maxDocUpdates: 10000,
  compactThreshold: 300, // ask a client to compact once the update log grows past this
  maxUpdateBytes: 1.5 * MB,
  // Edits are relayed to other people instantly but saved to Redis in batches,
  // at most once per room per this many ms (keeps Upstash's free quota happy).
  docFlushMs: num("DOC_FLUSH_MS", 2000),

  // How often to look for expired rooms whose files need deleting.
  cleanupIntervalMs: num("CLEANUP_INTERVAL_S", 300) * 1000,

  // Burn after reading: how long a room survives after someone other than the
  // creator first opens it.
  burnWindowMs: num("BURN_WINDOW_MIN", 5) * 60 * 1000,
};

export const DURATIONS_MS = {
  "10m": 10 * 60 * 1000,
  "30m": 30 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

export const DEFAULT_DURATION = "24h";
