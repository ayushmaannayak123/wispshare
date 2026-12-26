// Shared helpers for the server tests.
// Every test boots its own API instance on a random port.
//   - default: in-memory store + temp folder for files (no setup needed)
//   - TEST_REDIS_URL=redis://localhost:6379/15 also runs the suites against Redis
import fs from "fs";
import os from "os";
import path from "path";
import { io as connect } from "socket.io-client";

process.env.ADMIN_KEY = process.env.ADMIN_KEY || "test-admin";

const { createMemoryStore } = await import("../lib/store/memory.js");
const { createRedisStore } = await import("../lib/store/redis.js");
const { createDiskStorage } = await import("../lib/storage/disk.js");
const { initAuth } = await import("../lib/auth.js");
const { createApp } = await import("../app.js");

export const ADMIN_KEY = process.env.ADMIN_KEY;
export const REDIS_URL = process.env.TEST_REDIS_URL || null;

// Backends to run each suite against.
export const BACKENDS = REDIS_URL ? ["memory", "redis"] : ["memory"];

export async function startServer(backend = "memory", options = {}) {
  const store = backend === "redis" ? createRedisStore(REDIS_URL) : createMemoryStore();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-test-"));
  const storage = createDiskStorage(dir);
  await initAuth(store);
  const wisp = createApp({
    store,
    storage,
    options: { quiet: true, cleanup: false, docFlushMs: 30, clientOrigins: ["http://localhost"], ...options },
  });
  const port = await wisp.listen(0);
  const base = `http://localhost:${port}`;

  const sockets = [];
  return {
    base,
    store,
    wisp,
    socket() {
      const s = connect(base, { transports: ["websocket"], forceNew: true });
      sockets.push(s);
      return s;
    },
    async stop() {
      sockets.forEach((s) => s.close());
      await wisp.close();
      await store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function api(base, method, route, body, headers = {}) {
  const res = await fetch(base + route, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

export function emit(socket, event, ...args) {
  return new Promise((resolve) => socket.emit(event, ...args, resolve));
}

export function once(socket, event, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), timeoutMs);
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(fn, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(50);
  }
  return false;
}

export function uniqueName(prefix = "t") {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

// Same framing as the server's packUpdates.
export function unpack(packed) {
  const buf = Buffer.from(packed);
  const out = [];
  let o = 0;
  while (o + 4 <= buf.length) {
    const len = buf.readUInt32BE(o);
    out.push(buf.subarray(o + 4, o + 4 + len));
    o += 4 + len;
  }
  return out;
}
