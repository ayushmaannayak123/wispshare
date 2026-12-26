import "dotenv/config";
import express from "express";
import http from "http";
import cors from "cors";
import helmet from "helmet";
import { Server } from "socket.io";

import { config } from "./lib/config.js";
import { createStore } from "./lib/store/index.js";
import { createStorage } from "./lib/storage/index.js";
import { initAuth } from "./lib/auth.js";
import { createStats } from "./lib/stats.js";
import { requestLogger } from "./lib/requestLogger.js";
import { startCleanupJob } from "./lib/cleanup.js";
import { roomsRouter } from "./routes/rooms.js";
import { filesRouter } from "./routes/files.js";
import { adminRouter } from "./routes/admin.js";
import { registerRoomSocket } from "./sockets/roomSocket.js";

const store = createStore();
const storage = createStorage();
await initAuth(store);
const stats = createStats(store);

const app = express();
// Render and most hosts sit behind a proxy; this makes req.ip the real client IP.
app.set("trust proxy", 1);

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: config.clientOrigins, methods: ["GET", "POST"] },
  maxHttpBufferSize: 2 * 1024 * 1024,
});

app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(cors({ origin: config.clientOrigins }));
app.use(requestLogger);
app.use(express.json({ limit: "64kb" }));

// Health check: also used by the frontend to detect a sleeping server, and by
// an uptime pinger to keep the free Render instance awake.
app.get("/api/health", async (_req, res) => {
  let storeOk = false;
  try {
    storeOk = await store.ping();
  } catch {
    storeOk = false;
  }
  res.status(storeOk ? 200 : 503).json({ ok: storeOk, store: store.kind, storage: storage.kind });
});

const ctx = { store, storage, stats, io };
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
startCleanupJob(ctx);

server.listen(config.port, () => {
  console.log(`WispShare server listening on port ${config.port}`);
  console.log(`Allowed origins: ${config.clientOrigins.join(", ")}`);
  if (!config.adminKey) console.log("[admin] ADMIN_KEY not set: /api/admin is disabled");
});

// Graceful shutdown so in-flight requests aren't dropped on redeploy.
process.on("SIGTERM", () => {
  console.log("SIGTERM received, shutting down gracefully");
  io.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 10000).unref();
});
