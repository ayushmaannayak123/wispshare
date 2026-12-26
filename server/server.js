import "dotenv/config";
import { config } from "./lib/config.js";
import { createStore } from "./lib/store/index.js";
import { createStorage } from "./lib/storage/index.js";
import { initAuth } from "./lib/auth.js";
import { createApp } from "./app.js";

const store = createStore();
const storage = createStorage();
await initAuth(store);

const wisp = createApp({ store, storage });
const port = await wisp.listen(config.port);
console.log(`WispShare server listening on port ${port}`);
console.log(`Allowed origins: ${config.clientOrigins.join(", ")}`);
if (!config.adminKey) console.log("[admin] ADMIN_KEY not set: /api/admin is disabled");

// Graceful shutdown (redeploys, Docker stop, Ctrl+C): save the last batch of
// edits to Redis before exiting.
let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received, saving pending edits and shutting down`);
  setTimeout(() => process.exit(0), 10000).unref();
  try {
    await wisp.close();
    await store.close();
  } catch (err) {
    console.error("shutdown error:", err.message);
  }
  process.exit(0);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
