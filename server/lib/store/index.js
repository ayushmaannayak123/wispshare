import { config } from "../config.js";
import { createRedisStore } from "./redis.js";
import { createMemoryStore } from "./memory.js";

// Picks Redis when REDIS_URL is set, otherwise falls back to memory.
export function createStore() {
  if (config.redisUrl) {
    console.log("[store] using Redis");
    return createRedisStore(config.redisUrl);
  }
  console.warn("[store] REDIS_URL not set: using in-memory store (rooms vanish on restart)");
  return createMemoryStore();
}
