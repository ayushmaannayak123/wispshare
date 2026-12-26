import express from "express";
import { config, DURATIONS_MS } from "../lib/config.js";
import {
  newRoom,
  publicRoom,
  normalizeName,
  nameProblem,
  randomCode,
  listDurations,
} from "../lib/rooms.js";
import { hashPassword, verifyPassword, issueAccessToken, issueOwnerToken } from "../lib/auth.js";
import { limiter, loadRoom, asyncRoute } from "../lib/http.js";
import { removeRoomEverywhere } from "../lib/cleanup.js";
import { kickFromRoom } from "../sockets/roomSocket.js";

const REPORT_REASONS = ["malware", "illegal", "phishing", "spam", "other"];

export function roomsRouter({ store, storage, stats, io, writer }) {
  const router = express.Router();

  const createLimiter = limiter(10, config.createLimitPer10Min, "Too many rooms created from this IP. Try again shortly.");
  const lookupLimiter = limiter(1, 120, "Slow down a little and try again.");
  const unlockLimiter = limiter(15, 10, "Too many attempts. Try again later.");
  const reportLimiter = limiter(60, 10, "Too many reports from this IP.");

  // Is a name valid and free? Used by the name field on the home page.
  router.get(
    "/check/:name",
    lookupLimiter,
    asyncRoute(async (req, res) => {
      const name = normalizeName(req.params.name);
      const problem = nameProblem(name);
      if (problem) return res.json({ name, valid: false, available: false, reason: problem });
      const taken = await store.roomExists(name);
      res.json({ name, valid: true, available: !taken, reason: taken ? "That name is taken right now." : null });
    })
  );

  // Create a room: custom name or random code, plus optional settings.
  router.post(
    "/",
    createLimiter,
    asyncRoute(async (req, res) => {
      const { name, duration, encrypted, burn, password } = req.body ?? {};
      const wantsName = typeof name === "string" && name.trim() !== "";

      let passwordHash = null;
      if (typeof password === "string" && password.trim()) {
        if (password.trim().length < 4) {
          return res.status(400).json({ error: "Password must be at least 4 characters" });
        }
        passwordHash = hashPassword(password.trim());
      }

      const settings = { duration, encrypted, burn, passwordHash };
      let room = null;

      if (wantsName) {
        const id = normalizeName(name);
        const problem = nameProblem(id);
        if (problem) return res.status(400).json({ error: problem, field: "name" });
        const candidate = newRoom({ id, named: true, ...settings });
        if (!(await store.createRoom(candidate))) {
          return res.status(409).json({ error: "That name is taken right now. Try another.", field: "name" });
        }
        room = candidate;
      } else {
        for (let attempt = 0; attempt < 8 && !room; attempt++) {
          const candidate = newRoom({ id: randomCode(), named: false, ...settings });
          if (await store.createRoom(candidate)) room = candidate;
        }
        if (!room) throw new Error("Could not allocate a room code");
      }

      stats.track("rooms_created");
      if (room.named) stats.track("rooms_named");
      if (room.encrypted) stats.track("rooms_encrypted");
      if (room.burn) stats.track("rooms_burn");
      if (room.passwordHash) stats.track("rooms_password");
      stats.visitor(req.ip);

      res.status(201).json({
        room: publicRoom(room, true),
        ownerToken: issueOwnerToken(room),
        token: room.passwordHash ? issueAccessToken(room) : null,
        durations: listDurations(),
      });
    })
  );

  // Public info about a room (never its content). Works even when locked so
  // the client can show the right gate.
  router.get("/:roomId", lookupLimiter, loadRoom(store, { requireAuth: false }), (req, res) => {
    const { room, access } = res.locals;
    res.json({ ...publicRoom(room, access.isOwner), authorized: access.authorized });
  });

  // Exchange the room password for an access token.
  router.post(
    "/:roomId/unlock",
    unlockLimiter,
    loadRoom(store, { requireAuth: false }),
    (req, res) => {
      const { room } = res.locals;
      if (!room.passwordHash) return res.json({ token: null, locked: false });
      const { password } = req.body ?? {};
      if (!verifyPassword(typeof password === "string" ? password.trim() : "", room.passwordHash)) {
        return res.status(401).json({ error: "Incorrect password" });
      }
      res.json({ token: issueAccessToken(room), locked: true });
    }
  );

  // Set, change or remove the password.
  // - No password yet: only the room's creator may add one. (Named rooms are
  //   guessable, so a stranger must not be able to lock the creator out.)
  // - Password already set: anyone who knows it may change or remove it.
  router.post(
    "/:roomId/password",
    loadRoom(store, { requireAuth: false }),
    asyncRoute(async (req, res) => {
      const { room, access } = res.locals;
      if (!room.passwordHash && !access.isOwner) {
        return res.status(403).json({ error: "Only the person who created this room can add a password." });
      }
      if (room.passwordHash && !access.authorized) {
        return res.status(401).json({ error: "Current password required to change it" });
      }

      const { password } = req.body ?? {};
      const trimmed = typeof password === "string" ? password.trim() : "";
      const wasLocked = Boolean(room.passwordHash);

      if (!trimmed) {
        room.passwordHash = null;
      } else if (trimmed.length < 4) {
        return res.status(400).json({ error: "Password must be at least 4 characters" });
      } else {
        room.passwordHash = hashPassword(trimmed);
      }
      room.passwordVersion += 1;
      if (!(await store.saveRoom(room))) return res.status(404).json({ error: "Room not found or expired" });

      if (room.passwordHash) {
        // Everyone else in the room gets pushed to the password screen now.
        kickFromRoom(io, room.id, req.headers["x-socket-id"], { changed: wasLocked });
      }
      io.to(room.id).emit("room:updated", publicRoom(room));
      res.json({ locked: Boolean(room.passwordHash), token: room.passwordHash ? issueAccessToken(room) : null });
    })
  );

  // Change when the room expires. Once burn-after-reading has been triggered,
  // the countdown can only be shortened, never extended.
  router.patch(
    "/:roomId/expiry",
    loadRoom(store),
    asyncRoute(async (req, res) => {
      const { room } = res.locals;
      const { duration } = req.body ?? {};
      if (!DURATIONS_MS[duration]) return res.status(400).json({ error: "Invalid duration" });
      const next = Date.now() + DURATIONS_MS[duration];
      if (room.burnTriggered && next > room.expiresAt) {
        return res.status(400).json({ error: "This room is self-destructing and can't be extended." });
      }
      room.expiresAt = next;
      if (!(await store.saveRoom(room))) return res.status(404).json({ error: "Room not found or expired" });
      io.to(room.id).emit("room:updated", publicRoom(room));
      res.json({ expiresAt: room.expiresAt });
    })
  );

  // Delete the room right now. Creator only.
  router.delete(
    "/:roomId",
    loadRoom(store, { requireAuth: false }),
    asyncRoute(async (req, res) => {
      const { room, access } = res.locals;
      if (!access.isOwner) return res.status(403).json({ error: "Only the room's creator can delete it." });
      await removeRoomEverywhere({ id: room.id, store, storage, io, writer, reason: "deleted" });
      res.status(204).end();
    })
  );

  // Report a room for abuse. Reports are listed at GET /api/admin/reports.
  router.post(
    "/:roomId/report",
    reportLimiter,
    loadRoom(store, { requireAuth: false }),
    asyncRoute(async (req, res) => {
      const { reason, details } = req.body ?? {};
      if (!REPORT_REASONS.includes(reason)) return res.status(400).json({ error: "Pick a reason" });
      await store.addReport({
        roomId: res.locals.room.id,
        reason,
        details: typeof details === "string" ? details.slice(0, 1000) : "",
        at: Date.now(),
      });
      stats.track("reports");
      console.warn(`[report] room ${res.locals.room.id} reported for ${reason}`);
      res.status(201).json({ ok: true });
    })
  );

  return router;
}
