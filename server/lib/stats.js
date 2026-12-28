import { visitorId } from "./auth.js";

// Permanent, privacy-friendly usage counters kept in Redis: totals plus one
// counter per day, and an approximate count of unique visitors per day
// (IP addresses are hashed with a daily salt and never stored).
// Read them with: GET /api/admin/stats  (header x-admin-key: <ADMIN_KEY>)

export const STAT_EVENTS = [
  "rooms_created",
  "rooms_named",
  "rooms_encrypted",
  "rooms_burn",
  "rooms_password",
  "room_joins",
  "files_uploaded",
  "bytes_uploaded",
  "reports",
];

export function createStats(store) {
  function safe(promise) {
    promise.catch((err) => console.error("[stats]", err.message));
  }

  return {
    track(event, by = 1) {
      safe(store.incrStat(event, by));
    },
    visitor(ip) {
      safe(store.addVisitor(visitorId(ip)));
    },
    async summary(days = 30) {
      return store.getStats(STAT_EVENTS, days);
    },
  };
}
