// Rooms survive restarts and crashes (needs Redis: TEST_REDIS_URL=redis://localhost:6379/15).
//
// Runs the real server as a child process, connects the real browser sync
// engine (client/src/lib/collab.js), then:
//   1. restarts the server gracefully (like a redeploy)
//   2. kills it hard mid-edit (like a crash), before the edit was saved
// and checks that no text is lost and how long recovery takes.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "child_process";
import path from "path";
import { fileURLToPath } from "url";
import { io as connect } from "socket.io-client";
import Redis from "ioredis";
import * as Y from "yjs";
import { REDIS_URL, api, sleep, waitFor, uniqueName } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.join(here, "..");
// The real browser sync engine (needs client/node_modules installed).
let RoomSync;

const PORT = 4300 + Math.floor(Math.random() * 500);
const BASE = `http://localhost:${PORT}`;

function startProcess() {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: serverDir,
    env: {
      ...process.env,
      PORT: String(PORT),
      REDIS_URL,
      S3_BUCKET: "",
      CLIENT_ORIGIN: "http://localhost",
      DOC_FLUSH_MS: "1000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.output = "";
  child.stdout.on("data", (d) => (child.output += d));
  child.stderr.on("data", (d) => (child.output += d));
  return child;
}

async function waitUntilUp(child) {
  const ok = await waitFor(async () => {
    try {
      return (await fetch(`${BASE}/api/health`)).ok;
    } catch {
      return false;
    }
  }, 15000);
  if (!ok) throw new Error(`server did not start:\n${child.output}`);
}

function stopProcess(child, signal) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill(signal);
  });
}

// A headless "browser tab": socket + RoomSync, rejoining after reconnects
// exactly like the Room page does.
function openTab(roomId) {
  const socket = connect(BASE, { transports: ["websocket"], forceNew: true, reconnectionDelay: 500, reconnectionDelayMax: 3000 });
  const sync = new RoomSync({ socket, key: null });
  const tab = { socket, sync, joins: 0, lastJoinAt: 0 };
  socket.on("connect", async () => {
    const res = await new Promise((r) => socket.emit("room:join", { roomId }, r));
    if (!res.ok) return;
    await sync.resync(res.doc);
    tab.joins += 1;
    tab.lastJoinAt = Date.now();
  });
  socket.on("disconnect", () => sync.markDisconnected());
  tab.text = () => sync.text.toString();
  tab.close = async () => {
    await sync.destroy();
    socket.close();
  };
  return tab;
}

describe("rooms survive restarts and crashes (redis)", { skip: !REDIS_URL && "set TEST_REDIS_URL to run" }, () => {
  let child;
  let roomId;
  let writer;

  before(async () => {
    ({ RoomSync } = await import("../../client/src/lib/collab.js"));
    child = startProcess();
    await waitUntilUp(child);
    const { data } = await api(BASE, "POST", "/api/rooms", { name: uniqueName("restart") });
    roomId = data.room.id;
    writer = openTab(roomId);
    assert.ok(await waitFor(() => writer.joins === 1));
  });

  after(async () => {
    await writer?.close();
    if (child) await stopProcess(child, "SIGKILL");
  });

  test("graceful restart (redeploy) keeps the room and its text", { skip: process.platform === "win32" && "no graceful signals on Windows" }, async () => {
    writer.sync.text.insert(0, "saved before restart.");
    await sleep(200); // still inside the 1s batch window: shutdown must flush it

    await stopProcess(child, "SIGTERM");
    child = startProcess();
    await waitUntilUp(child);

    const fresh = openTab(roomId);
    assert.ok(await waitFor(() => fresh.joins === 1, 10000));
    assert.equal(fresh.text(), "saved before restart.");
    await fresh.close();
    assert.ok(await waitFor(() => writer.joins >= 2, 10000), "original tab reconnects by itself");
  });

  test("hard crash mid-edit: nothing lost, recovery time measured", async () => {
    const joinsBefore = writer.joins;
    writer.sync.text.insert(writer.sync.text.length, " typed right before the crash.");
    await sleep(150); // relayed, but NOT yet saved to Redis (1s batch window)

    const killedAt = Date.now();
    await stopProcess(child, "SIGKILL");

    // Prove the edit really was lost on the server side...
    const redis = new Redis(REDIS_URL);
    const saved = new Y.Doc();
    for (const u of await redis.lrangeBuffer(`room:${roomId}:u`, 0, -1)) Y.applyUpdate(saved, u);
    await redis.quit();
    assert.equal(saved.getText("content").toString(), "saved before restart.", "edit should not be in Redis yet");

    // ...and that the browser brings it back.
    child = startProcess();
    await waitUntilUp(child);
    const upAt = Date.now();

    // The tab reconnects and pushes the edit the server never saved.
    assert.ok(await waitFor(() => writer.joins > joinsBefore, 15000), "tab should rejoin after the crash");
    const recoveredAt = writer.lastJoinAt;
    await sleep(1300); // let the re-sent edit be saved

    const fresh = openTab(roomId);
    assert.ok(await waitFor(() => fresh.joins === 1, 10000));
    assert.ok(fresh.text().endsWith("typed right before the crash."), `got: ${fresh.text()}`);
    await fresh.close();

    console.log(
      `# recovery: server back ${upAt - killedAt} ms after the crash, ` +
        `tab resynced ${recoveredAt - upAt} ms later (${recoveredAt - killedAt} ms total)`
    );
  });
});
