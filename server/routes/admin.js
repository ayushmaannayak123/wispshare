import express from "express";
import crypto from "crypto";
import { config } from "../lib/config.js";
import { asyncRoute } from "../lib/http.js";
import { normalizeName, isValidRoomId } from "../lib/rooms.js";
import { removeRoomEverywhere } from "../lib/cleanup.js";

// Private endpoints for you, the owner of the deployment.
// Disabled unless ADMIN_KEY is set. Send it as the x-admin-key header:
//   curl -H "x-admin-key: $ADMIN_KEY" https://your-api.onrender.com/api/admin/stats
export function adminRouter({ store, storage, stats, io, writer }) {
  const router = express.Router();

  router.use((req, res, next) => {
    if (!config.adminKey) return res.status(404).end();
    const given = Buffer.from(String(req.headers["x-admin-key"] || ""));
    const expected = Buffer.from(config.adminKey);
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
      return res.status(401).json({ error: "Bad admin key" });
    }
    next();
  });

  // Usage numbers: totals since launch plus one row per day.
  router.get(
    "/stats",
    asyncRoute(async (req, res) => {
      const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
      res.json(await stats.summary(days));
    })
  );

  router.get(
    "/reports",
    asyncRoute(async (_req, res) => {
      res.json(await store.listReports(100));
    })
  );

  // Take down a reported room immediately.
  router.delete(
    "/rooms/:roomId",
    asyncRoute(async (req, res) => {
      const id = normalizeName(req.params.roomId);
      if (!isValidRoomId(id)) return res.status(400).json({ error: "Bad room id" });
      await removeRoomEverywhere({ id, store, storage, io, writer, reason: "removed" });
      res.status(204).end();
    })
  );

  return router;
}
