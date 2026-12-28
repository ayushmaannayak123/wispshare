import express from "express";
import http from "http";
import cors from "cors";
import helmet from "helmet";
import { Server } from "socket.io";

import { config } from "./lib/config.js";
import { createStats } from "./lib/stats.js";
import { createDocWriter } from "./lib/docWriter.js";
import { requestLogger } from "./lib/requestLogger.js";
import { startCleanupJob } from "./lib/cleanup.js";
import { roomsRouter } from "./routes/rooms.js";
import { filesRouter } from "./routes/files.js";
import { adminRouter } from "./routes/admin.js";
import { registerRoomSocket } from "./sockets/roomSocket.js";

// Builds the whole API (HTTP + Socket.IO) around a store and a storage driver.
// server.js uses it for real; the tests use it to boot isolated instances.
export function createApp({ store, storage, options = {} }) {
  const settings = { ...config, ...options };
  const stats = createStats(store);
  const writer = createDocWriter(store, {
    flushMs: settings.docFlushMs,
    maxBytes: settings.maxDocBytes,
    maxUpdates: settings.maxDocUpdates,
  });

  const app = express();
  // Render and most hosts sit behind a proxy; this makes req.ip the real client IP.
  app.set("trust proxy", 1);

  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: settings.clientOrigins, methods: ["GET", "POST"] },
    maxHttpBufferSize: 2 * 1024 * 1024,
  });

  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(cors({ origin: settings.clientOrigins }));
  if (!settings.quiet) app.use(requestLogger);
  app.use(express.json({ limit: "64kb" }));

  // Cheap liveness check: never touches Redis, so uptime pingers and Render's
  // own health checks don't eat into Upstash's free command quota.
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, store: store.kind, storage: storage.kind, uptime: Math.round(process.uptime()) });
  });

  // Full check including Redis, cached for a minute.
  let deep = { at: 0, ok: false };
  app.get("/api/health/deep", async (_req, res) => {
    if (Date.now() - deep.at > 60 * 1000) {
      let ok = false;
      try {
        ok = await store.ping();
      } catch {
        ok = false;
      }
      deep = { at: Date.now(), ok };
    }
    res.status(deep.ok ? 200 : 503).json({ ok: deep.ok, store: store.kind, storage: storage.kind });
  });

  const ctx = { store, storage, stats, io, writer };
  app.use("/api/rooms", roomsRouter(ctx));
  app.use("/api/rooms", filesRouter(ctx));
  app.use("/api/admin", adminRouter(ctx));
  app.use("/api", (_req, res) => res.status(404).json({ error: "Not found" }));

  // Catch-all error handler: never leak stack traces to clients.
  app.use((err, _req, res, _next) => {
    console.error(err);
    if (res.headersSent) return;
    res.status(500).json({ error: "Something went wrong." });
  });

  registerRoomSocket(io, ctx);
  const cleanupTimer = settings.cleanup === false ? null : startCleanupJob({ ...ctx, intervalMs: settings.cleanupIntervalMs });

  return {
    app,
    server,
    io,
    ctx,
    listen(port = settings.port) {
      return new Promise((resolve) => server.listen(port, () => resolve(server.address().port)));
    },
    // Saves buffered edits, then closes sockets and the HTTP server.
    async close() {
      if (cleanupTimer) clearInterval(cleanupTimer);
      await writer.flushAll();
      io.close();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
