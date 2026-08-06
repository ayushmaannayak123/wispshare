import "dotenv/config";
import express from "express";
import http from "http";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { Server } from "socket.io";

import roomsRouter from "./routes/rooms.js";
import uploadRouter from "./routes/upload.js";
import { registerRoomSocket } from "./sockets/roomSocket.js";
import { startCleanupJob } from "./lib/cleanup.js";

const PORT = process.env.PORT || 4000;
const CLIENT_ORIGINS = (process.env.CLIENT_ORIGIN || "http://localhost:5173")
  .split(",")
  .map((s) => s.trim());

const app = express();

// Most hosts (Render, Railway, etc.) put the app behind a reverse proxy.
// This makes req.ip reflect the real client IP so rate limiting works correctly.
app.set("trust proxy", 1);

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: CLIENT_ORIGINS, methods: ["GET", "POST"] },
});

app.set("io", io);
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(cors({ origin: CLIENT_ORIGINS }));
app.use(express.json());

// Room creation: generous but bounded, so one person can't script-spam empty rooms.
const createRoomLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many rooms created from this IP. Try again shortly." },
});

// Uploads: bounded per IP to limit abuse/storage exhaustion on a free-tier disk.
const uploadLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many uploads from this IP. Try again shortly." },
});

app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.post("/api/rooms", createRoomLimiter);
app.post("/api/rooms/:roomId/files", uploadLimiter);

app.use("/api/rooms", roomsRouter);
app.use("/api/rooms", uploadRouter);

// Catch-all error handler — never leak stack traces to clients.
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: "Something went wrong." });
});

registerRoomSocket(io);
startCleanupJob();

server.listen(PORT, () => {
  console.log(`SwiftShare server listening on port ${PORT}`);
  console.log(`Allowed origins: ${CLIENT_ORIGINS.join(", ")}`);
});

// Graceful shutdown so in-flight uploads/requests aren't dropped mid-write on redeploy.
process.on("SIGTERM", () => {
  console.log("SIGTERM received, shutting down gracefully");
  server.close(() => process.exit(0));
});
