import { describe, test, expect } from "vitest";
import * as Y from "yjs";
import { generateKey, exportKey, importKey, encryptBytes, decryptBytes, encryptJSON, decryptJSON, keyFromHash, extractKey } from "./crypto.js";
import { normalizeName, roomPathFromInput } from "./names.js";
import { unpackUpdates, RoomSync } from "./collab.js";
import { formatBytes, isBlocked, extensionOf, renamePasted } from "./files.js";

describe("end-to-end encryption helpers", () => {
  test("bytes and JSON round-trip with the same key", async () => {
    const key = await generateKey();
    const data = new TextEncoder().encode("secret text");
    const sealed = await encryptBytes(key, data);
    expect(sealed.length).toBe(data.length + 12 + 16); // IV + GCM tag
    expect(new TextDecoder().decode(await decryptBytes(key, sealed))).toBe("secret text");
    expect(await decryptJSON(key, await encryptJSON(key, { name: "a.txt" }))).toEqual({ name: "a.txt" });
  });

  test("the same plaintext encrypts differently each time", async () => {
    const key = await generateKey();
    const a = await encryptBytes(key, new Uint8Array([1, 2, 3]));
    const b = await encryptBytes(key, new Uint8Array([1, 2, 3]));
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
  });

  test("a different key can't decrypt", async () => {
    const sealed = await encryptBytes(await generateKey(), new Uint8Array([9]));
    await expect(decryptBytes(await generateKey(), sealed)).rejects.toThrow();
  });

  test("keys survive the trip through a URL", async () => {
    const encoded = await exportKey(await generateKey());
    expect(encoded).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const back = await importKey(encoded);
    expect(back).not.toBeNull();
    expect(await importKey("too-short")).toBeNull();
    expect(keyFromHash(`#key=${encoded}`)).toBe(encoded);
    expect(extractKey(`https://wisp.app/room/abc#key=${encoded}`)).toBe(encoded);
    expect(extractKey(encoded)).toBe(encoded);
    expect(extractKey("hello")).toBeNull();
  });
});

describe("room names and links", () => {
  test("normalises like the server", () => {
    expect(normalizeName("  My Notes__Here ")).toBe("my-notes-here");
  });
  test("join box understands names, codes and links", () => {
    expect(roomPathFromInput("Ayush Notes")).toBe("/room/ayush-notes");
    expect(roomPathFromInput("k7m2qx")).toBe("/room/k7m2qx");
    expect(roomPathFromInput("https://wisp.app/room/K7M2QX#key=abc")).toBe("/room/k7m2qx#key=abc");
    expect(roomPathFromInput("a")).toBeNull();
  });
});

describe("file helpers", () => {
  test("sizes, extensions, blocked types, pasted names", () => {
    expect(formatBytes(500)).toBe("500 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1048576)).toBe("5.0 MB");
    expect(extensionOf("archive.tar.GZ")).toBe("gz");
    expect(isBlocked("setup.EXE")).toBe(true);
    expect(isBlocked("notes.txt")).toBe(false);
    const pasted = renamePasted(new File(["x"], "image.png", { type: "image/png" }));
    expect(pasted.name).toMatch(/^pasted-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.png$/);
  });
});

// A tiny in-memory stand-in for the server: relays updates between sockets
// and stores them, exactly like the real server does.
function fakeServer() {
  const log = [];
  const sockets = [];
  function makeSocket() {
    const handlers = {};
    const socket = {
      connected: true,
      on: (ev, fn) => ((handlers[ev] ||= []).push(fn)),
      off: (ev, fn) => (handlers[ev] = (handlers[ev] || []).filter((h) => h !== fn)),
      timeout: () => socket,
      emit(ev, ...args) {
        const ack = typeof args[args.length - 1] === "function" ? args.pop() : null;
        if (ev === "doc:update") {
          log.push(new Uint8Array(args[0]));
          for (const other of sockets) if (other !== socket) other.fire("doc:update", args[0]);
          ack?.(null, { ok: true });
        } else if (ev === "doc:load") {
          ack?.(null, { ok: true, packed: pack(log), count: log.length, gen: "0" });
        } else ack?.(null, { ok: true });
      },
      fire: (ev, data) => (handlers[ev] || []).forEach((h) => h(data)),
    };
    sockets.push(socket);
    return socket;
  }
  return { makeSocket, log };
}

function pack(updates) {
  const total = updates.reduce((s, u) => s + 4 + u.length, 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let o = 0;
  for (const u of updates) {
    view.setUint32(o, u.length);
    out.set(u, o + 4);
    o += 4 + u.length;
  }
  return out;
}

describe("RoomSync", () => {
  test("unpacks the server's update log", () => {
    const parts = unpackUpdates(pack([new Uint8Array([1]), new Uint8Array([2, 3])]));
    expect(parts.map((p) => [...p])).toEqual([[1], [2, 3]]);
  });

  test("two tabs converge, including when encrypted", async () => {
    for (const key of [null, await generateKey()]) {
      const server = fakeServer();
      const a = new RoomSync({ socket: server.makeSocket(), key });
      const b = new RoomSync({ socket: server.makeSocket(), key });
      await a.resync({ packed: new Uint8Array(), count: 0 });
      await b.resync({ packed: new Uint8Array(), count: 0 });
      a.text.insert(0, "hello ");
      b.text.insert(0, "world");
      await new Promise((r) => setTimeout(r, 200));
      expect(a.text.toString()).toBe(b.text.toString());
      expect(a.text.toString().length).toBe(11);
      if (key) {
        // The "server" only ever saw ciphertext.
        const joined = server.log.map((u) => Buffer.from(u).toString("latin1")).join("");
        expect(joined.includes("hello")).toBe(false);
      }
      await a.destroy();
      await b.destroy();
    }
  });

  test("edits made while offline are re-sent on resync", async () => {
    const server = fakeServer();
    const socket = server.makeSocket();
    const tab = new RoomSync({ socket, key: null });
    await tab.resync({ packed: new Uint8Array(), count: 0 });
    tab.markDisconnected();
    socket.connected = false;
    tab.text.insert(0, "typed offline");
    await new Promise((r) => setTimeout(r, 150));
    expect(server.log.length).toBe(0);

    socket.connected = true;
    await tab.resync({ packed: pack(server.log), count: server.log.length });
    const check = new Y.Doc();
    for (const u of server.log) Y.applyUpdate(check, u);
    expect(check.getText("content").toString()).toBe("typed offline");
    await tab.destroy();
  });

  test("edits received before the join answer are applied after the saved text", async () => {
    const server = fakeServer();
    const author = new Y.Doc();
    const saved = [];
    author.on("update", (u) => saved.push(u));
    author.getText("content").insert(0, "saved ");
    author.getText("content").insert(6, "and live");
    const live = saved.slice(1);

    const socket = server.makeSocket();
    const tab = new RoomSync({ socket, key: null });
    // The live edit reaches the tab before its join answer (with the saved log) does.
    socket.fire("doc:update", live[0]);
    await tab.resync({ packed: pack(saved.slice(0, 1)), count: 1 });
    expect(tab.text.toString()).toBe("saved and live");
    await tab.destroy();
  });
});

