import rateLimit from "express-rate-limit";
import { getAccess } from "./auth.js";
import { isValidRoomId, normalizeName } from "./rooms.js";

// Small helpers shared by the route files.

export function limiter(windowMinutes, limit, error) {
  return rateLimit({
    windowMs: windowMinutes * 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error },
  });
}

export function credentials(req) {
  return {
    token: req.headers["x-room-token"] || req.query.token || null,
    ownerToken: req.headers["x-owner-token"] || req.query.owner || null,
  };
}

// Wraps async route handlers so thrown errors reach the error middleware.
export const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Loads :roomId, checks access, and stores { room, access } on res.locals.
// Responds 404/401 itself when needed.
export function loadRoom(store, { requireAuth = true } = {}) {
  return asyncRoute(async (req, res, next) => {
    const id = normalizeName(req.params.roomId);
    const room = isValidRoomId(id) ? await store.getRoom(id) : null;
    if (!room) return res.status(404).json({ error: "Room not found or expired" });
    const access = getAccess(room, credentials(req));
    if (requireAuth && !access.authorized) {
      return res.status(401).json({ locked: true, error: "Password required" });
    }
    res.locals.room = room;
    res.locals.access = access;
    next();
  });
}
