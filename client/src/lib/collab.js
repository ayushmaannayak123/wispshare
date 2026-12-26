import * as Y from "yjs";
import {
  Awareness,
  encodeAwarenessUpdate,
  applyAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import { encryptBytes, decryptBytes } from "./crypto.js";

// RoomSync keeps one shared Yjs document in step with the server.
//
// - Local edits are batched every 80ms and sent as one update.
// - Remote updates are applied in order (decryption is async, so they go
//   through a promise queue).
// - In encrypted rooms every update is sealed with the room key first, so the
//   server stores and relays bytes it can't read.
// - When the server's update log gets long, this client loads it, merges it
//   into one snapshot and swaps that in ("compaction").
// - Awareness (cursor position, name, colour) rides along the same way but is
//   never stored.

const REMOTE = "remote";
const FLUSH_MS = 80;

const NAMES = [
  "Otter", "Heron", "Lynx", "Moth", "Fox", "Wren", "Koi", "Hare",
  "Finch", "Newt", "Puffin", "Ibis", "Marten", "Gecko", "Panda", "Kestrel",
];
const COLORS = ["#a179d9", "#e08a8a", "#7cc4a4", "#e0b46a", "#6aa8e0", "#d98fc6", "#9fd36a", "#e0866a"];

function randomIdentity() {
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const color = pick(COLORS);
  return { name: `Guest ${pick(NAMES)}`, color, colorLight: `${color}33` };
}

// Server sends the log as one blob: [u32 length][bytes] repeated.
export function unpackUpdates(packed) {
  const bytes = new Uint8Array(packed);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = [];
  let offset = 0;
  while (offset + 4 <= bytes.length) {
    const len = view.getUint32(offset);
    out.push(bytes.subarray(offset + 4, offset + 4 + len));
    offset += 4 + len;
  }
  return out;
}

function emitAck(socket, event, ...args) {
  return new Promise((resolve) => {
    socket.timeout(15000).emit(event, ...args, (err, res) => resolve(err ? { ok: false, error: "timeout" } : res));
  });
}

export class DecryptionError extends Error {}

export class RoomSync {
  constructor({ socket, key, onError }) {
    this.socket = socket;
    this.key = key || null;
    this.onError = onError || (() => {});
    this.doc = new Y.Doc();
    this.text = this.doc.getText("content");
    this.meta = this.doc.getMap("meta");
    this.awareness = new Awareness(this.doc);
    this.awareness.setLocalStateField("user", randomIdentity());

    this.queue = Promise.resolve();
    this.pending = [];
    this.flushTimer = null;
    this.joined = false;
    this.compacting = false;
    this.destroyed = false;
    this.hasLocalEdits = false;

    this.handleDocUpdate = (update, origin) => {
      if (origin === REMOTE) return;
      this.hasLocalEdits = true;
      this.pending.push(update);
      if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), FLUSH_MS);
    };
    this.doc.on("update", this.handleDocUpdate);

    this.handleAwareness = ({ added, updated, removed }, origin) => {
      if (origin === REMOTE) return;
      const changed = added.concat(updated, removed);
      if (changed.includes(this.doc.clientID)) this.sendAwareness();
    };
    this.awareness.on("update", this.handleAwareness);

    // Edits that arrive before the room's saved text has been loaded are held
    // and applied right after it (see resync). Dropping them would lose them.
    this.held = [];
    this.onRemoteUpdate = (data) => {
      if (!this.joined) this.held.push(data);
      else this.enqueue(() => this.applyRemote(data));
    };
    this.onRemoteAwareness = (data) =>
      this.enqueue(async () => {
        try {
          applyAwarenessUpdate(this.awareness, await this.open(data), REMOTE);
        } catch {
          // Ignore awareness we can't read.
        }
      });
    this.onPeerJoined = () => this.sendAwareness();
    // The server couldn't save some edits because the log hit its limit:
    // merging the log into one snapshot makes room again.
    this.onCompactNeeded = () => this.compact();
    socket.on("doc:update", this.onRemoteUpdate);
    socket.on("doc:compact-needed", this.onCompactNeeded);
    socket.on("awareness:update", this.onRemoteAwareness);
    socket.on("presence:joined", this.onPeerJoined);
  }

  enqueue(task) {
    this.queue = this.queue.then(task).catch((err) => {
      if (err instanceof DecryptionError) this.onError("decrypt");
      else console.error("[sync]", err);
    });
    return this.queue;
  }

  async seal(bytes) {
    return this.key ? encryptBytes(this.key, bytes) : bytes;
  }

  async open(data) {
    const bytes = new Uint8Array(data);
    if (!this.key) return bytes;
    try {
      return await decryptBytes(this.key, bytes);
    } catch {
      throw new DecryptionError("Could not decrypt");
    }
  }

  async applyRemote(data) {
    Y.applyUpdate(this.doc, await this.open(data), REMOTE);
  }

  // Called after every successful room:join (first load and reconnects).
  // Applies the server's log, then sends anything we have that the server
  // doesn't (edits made while offline). Throws DecryptionError on a wrong key.
  async resync({ packed, count }) {
    const updates = unpackUpdates(packed);
    const held = this.held;
    this.held = [];
    this.joined = true;
    const serverDoc = new Y.Doc();
    await this.enqueue(async () => {
      for (const raw of updates) {
        const update = await this.open(raw);
        Y.applyUpdate(serverDoc, update);
        Y.applyUpdate(this.doc, update, REMOTE);
      }
      // Live edits that raced the load: the server has them too.
      for (const raw of held) {
        const update = await this.open(raw);
        Y.applyUpdate(serverDoc, update);
        Y.applyUpdate(this.doc, update, REMOTE);
      }
    });
    // enqueue swallows errors, so re-check a decrypt explicitly for the caller.
    if (this.key && updates.length) await this.open(updates[0]);

    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.pending = [];
    const missing = Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(serverDoc));
    serverDoc.destroy();
    if (missing.length > 2) await this.push(missing);
    if (count > 150) this.compact();
    this.sendAwareness();
  }

  async flush() {
    this.flushTimer = null;
    if (!this.pending.length || !this.joined || !this.socket.connected) return;
    const merged = Y.mergeUpdates(this.pending);
    this.pending = [];
    await this.push(merged);
  }

  async push(update) {
    const res = await emitAck(this.socket, "doc:update", await this.seal(update));
    if (res.ok) {
      if (res.compact) this.compact();
      return;
    }
    if (res.compact) {
      // Log is full: a compaction snapshot carries this edit along with everything else.
      const ok = await this.compact();
      if (!ok) this.onError("full");
    } else if (res.retry) {
      setTimeout(() => {
        this.pending.unshift(update);
        this.flush();
      }, 600);
    } else if (res.error === "too-large") {
      this.onError("too-large");
    }
  }

  async compact() {
    if (this.compacting || this.destroyed) return false;
    this.compacting = true;
    try {
      const res = await emitAck(this.socket, "doc:load");
      if (!res.ok || !res.count) return false;
      await this.enqueue(async () => {
        for (const raw of unpackUpdates(res.packed)) await this.applyRemote(raw);
      });
      const snapshot = await this.seal(Y.encodeStateAsUpdate(this.doc));
      const result = await emitAck(this.socket, "doc:compact", { gen: res.gen, count: res.count, snapshot });
      if (!result.ok && result.error === "full") this.onError("full");
      return Boolean(result.ok);
    } finally {
      this.compacting = false;
    }
  }

  async sendAwareness() {
    if (!this.joined || !this.socket.connected || this.destroyed) return;
    const update = encodeAwarenessUpdate(this.awareness, [this.doc.clientID]);
    this.socket.emit("awareness:update", await this.seal(update));
  }

  // Other people currently in the room (name + colour), from awareness.
  peers() {
    const out = [];
    this.awareness.getStates().forEach((state, clientId) => {
      if (clientId !== this.doc.clientID && state.user) out.push({ clientId, ...state.user });
    });
    return out;
  }

  get identity() {
    return this.awareness.getLocalState()?.user;
  }

  markDisconnected() {
    this.joined = false;
  }

  // Encrypted rooms: the key is only known once the join answer says the room is encrypted.
  setKey(key) {
    this.key = key || null;
  }

  async destroy() {
    if (this.destroyed) return;
    await this.flush();
    removeAwarenessStates(this.awareness, [this.doc.clientID], "local");
    this.destroyed = true;
    this.socket.off("doc:update", this.onRemoteUpdate);
    this.socket.off("awareness:update", this.onRemoteAwareness);
    this.socket.off("presence:joined", this.onPeerJoined);
    this.socket.off("doc:compact-needed", this.onCompactNeeded);
    this.awareness.off("update", this.handleAwareness);
    this.doc.off("update", this.handleDocUpdate);
    this.awareness.destroy();
    this.doc.destroy();
  }
}
