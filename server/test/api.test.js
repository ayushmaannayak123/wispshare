import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { BACKENDS, ADMIN_KEY, startServer, api, emit, once, sleep, waitFor, uniqueName, unpack } from "./helpers.js";

for (const backend of BACKENDS) {
  describe(`API and real-time (${backend})`, () => {
    let srv;
    before(async () => {
      srv = await startServer(backend);
    });
    after(async () => {
      await srv.stop();
    });

    test("name check, creation and duplicates", async () => {
      const name = uniqueName("named");
      let r = await api(srv.base, "GET", `/api/rooms/check/${name}`);
      assert.deepEqual([r.data.valid, r.data.available], [true, true]);

      r = await api(srv.base, "POST", "/api/rooms", { name: ` ${name.toUpperCase()} `, duration: "1h" });
      assert.equal(r.status, 201);
      assert.equal(r.data.room.id, name);
      assert.ok(r.data.ownerToken);

      r = await api(srv.base, "POST", "/api/rooms", { name, duration: "1h" });
      assert.equal(r.status, 409);
      r = await api(srv.base, "GET", `/api/rooms/check/${name}`);
      assert.equal(r.data.available, false);

      r = await api(srv.base, "POST", "/api/rooms", {});
      assert.match(r.data.room.id, /^[a-z2-9]{6}$/);
      assert.equal(r.data.room.named, false);
    });

    test("two people edit the same text live", async () => {
      const { data } = await api(srv.base, "POST", "/api/rooms", { name: uniqueName("live") });
      const id = data.room.id;
      const a = srv.socket();
      const b = srv.socket();
      assert.ok((await emit(a, "room:join", { roomId: id, ownerToken: data.ownerToken })).room.isOwner);
      assert.ok((await emit(b, "room:join", { roomId: id })).ok);

      const docA = new Y.Doc();
      const docB = new Y.Doc();
      b.on("doc:update", (u) => Y.applyUpdate(docB, new Uint8Array(u)));
      docA.on("update", (u) => a.emit("doc:update", u, () => {}));
      docA.getText("content").insert(0, "hello world");
      assert.ok(await waitFor(() => docB.getText("content").toString() === "hello world"));

      // A third person joining later gets the saved text.
      await sleep(80);
      const c = srv.socket();
      const joined = await emit(c, "room:join", { roomId: id });
      const docC = new Y.Doc();
      for (const u of unpack(joined.doc.packed)) Y.applyUpdate(docC, u);
      assert.equal(docC.getText("content").toString(), "hello world");
    });

    test("an edit made while someone is joining still reaches them", async () => {
      // Regression test for a race: the joiner used to be added to the room only
      // after the saved text was loaded, so edits arriving mid-load were lost.
      const { data } = await api(srv.base, "POST", "/api/rooms", {});
      const id = data.room.id;
      const typist = srv.socket();
      await emit(typist, "room:join", { roomId: id });
      const doc = new Y.Doc();
      doc.getText("content").insert(0, "before ");
      await emit(typist, "doc:update", Y.encodeStateAsUpdate(doc));
      await sleep(80);

      // Make loading slow, and type during the load.
      const realLoad = srv.store.loadDoc.bind(srv.store);
      let typed;
      srv.store.loadDoc = async (roomId) => {
        const result = await realLoad(roomId);
        const sv = Y.encodeStateVector(doc);
        doc.getText("content").insert(doc.getText("content").length, "during");
        typed = emit(typist, "doc:update", Y.encodeStateAsUpdate(doc, sv));
        await sleep(150);
        return result;
      };
      const joiner = srv.socket();
      const live = [];
      joiner.on("doc:update", (u) => live.push(new Uint8Array(u)));
      const joined = await emit(joiner, "room:join", { roomId: id });
      srv.store.loadDoc = realLoad;
      await typed;
      await sleep(50);

      const seen = new Y.Doc();
      for (const u of unpack(joined.doc.packed)) Y.applyUpdate(seen, u);
      for (const u of live) Y.applyUpdate(seen, u);
      assert.equal(seen.getText("content").toString(), "before during");
    });

    test("presence count follows joins and leaves", async () => {
      const { data } = await api(srv.base, "POST", "/api/rooms", {});
      const a = srv.socket();
      await emit(a, "room:join", { roomId: data.room.id });
      let count = 1;
      a.on("presence:count", (p) => (count = p.count));
      const b = srv.socket();
      await emit(b, "room:join", { roomId: data.room.id });
      assert.ok(await waitFor(() => count === 2));
      b.close();
      assert.ok(await waitFor(() => count === 1));
    });

    test("long edit logs get compacted", async () => {
      const { data } = await api(srv.base, "POST", "/api/rooms", {});
      const s = srv.socket();
      await emit(s, "room:join", { roomId: data.room.id });
      const doc = new Y.Doc();
      let asked = false;
      for (let i = 0; i < 310; i++) {
        const before = Y.encodeStateVector(doc);
        doc.getText("content").insert(doc.getText("content").length, "x");
        const ack = await emit(s, "doc:update", Y.encodeStateAsUpdate(doc, before));
        if (ack.compact) asked = true;
        if (i % 35 === 34) await sleep(1000); // stay under the per-socket rate limit
      }
      assert.ok(asked, "server should ask for compaction past 300 updates");

      const load = await emit(s, "doc:load");
      assert.equal(load.count, 310);
      const merged = new Y.Doc();
      for (const u of unpack(load.packed)) Y.applyUpdate(merged, u);
      const snapshot = Y.encodeStateAsUpdate(merged);
      assert.ok((await emit(s, "doc:compact", { gen: load.gen, count: load.count, snapshot })).ok);
      assert.ok((await emit(s, "doc:compact", { gen: load.gen, count: load.count, snapshot })).stale);

      const after = await emit(s, "doc:load");
      assert.equal(after.count, 1);
      const check = new Y.Doc();
      for (const u of unpack(after.packed)) Y.applyUpdate(check, u);
      assert.equal(check.getText("content").toString(), "x".repeat(310));
    });

    test("passwords: creator-only first password, kicks others, unlock", async () => {
      const { data } = await api(srv.base, "POST", "/api/rooms", {});
      const id = data.room.id;
      let r = await api(srv.base, "POST", `/api/rooms/${id}/password`, { password: "hunter22" });
      assert.equal(r.status, 403);

      const guest = srv.socket();
      await emit(guest, "room:join", { roomId: id });
      const kicked = once(guest, "room:locked");
      r = await api(srv.base, "POST", `/api/rooms/${id}/password`, { password: "hunter22" }, { "x-owner-token": data.ownerToken });
      assert.equal(r.status, 200);
      await kicked;
      assert.equal((await emit(guest, "room:join", { roomId: id })).locked, true);

      assert.equal((await api(srv.base, "POST", `/api/rooms/${id}/unlock`, { password: "nope" })).status, 401);
      r = await api(srv.base, "POST", `/api/rooms/${id}/unlock`, { password: "hunter22" });
      assert.ok((await emit(guest, "room:join", { roomId: id, token: r.data.token })).ok);
    });

    test("file upload, download, size checks and blocked types", async () => {
      const { data } = await api(srv.base, "POST", "/api/rooms", {});
      const id = data.room.id;
      const body = Buffer.from("file body ".repeat(500));

      let r = await api(srv.base, "POST", `/api/rooms/${id}/files/init`, { size: body.length, name: "notes.txt", type: "text/plain" });
      assert.equal(r.status, 201);
      const { fileId, upload } = r.data;
      const put = await fetch(srv.base + upload.url, { method: "PUT", headers: upload.headers, body });
      assert.ok(put.ok);
      r = await api(srv.base, "POST", `/api/rooms/${id}/files/${fileId}/complete`, {});
      assert.equal(r.data.name, "notes.txt");

      const dl = await fetch(`${srv.base}/api/rooms/${id}/files/${fileId}/download`);
      assert.equal(Buffer.from(await dl.arrayBuffer()).toString(), body.toString());
      assert.match(dl.headers.get("content-disposition"), /notes\.txt/);

      r = await api(srv.base, "POST", `/api/rooms/${id}/files/init`, { size: 10, name: "setup.EXE" });
      assert.equal(r.status, 415);

      r = await api(srv.base, "POST", `/api/rooms/${id}/files/init`, { size: 5, name: "small.txt" });
      const tooBig = await fetch(srv.base + r.data.upload.url, { method: "PUT", headers: r.data.upload.headers, body });
      assert.equal(tooBig.ok, false);

      assert.equal((await api(srv.base, "DELETE", `/api/rooms/${id}/files/${fileId}`)).status, 204);
    });

    test("expiry limits and burn after reading", async () => {
      const { data } = await api(srv.base, "POST", "/api/rooms", { duration: "1h" });
      assert.equal((await api(srv.base, "PATCH", `/api/rooms/${data.room.id}/expiry`, { duration: "never" })).status, 400);
      const r = await api(srv.base, "PATCH", `/api/rooms/${data.room.id}/expiry`, { duration: "7d" });
      assert.ok(r.data.expiresAt > Date.now() + 6 * 86400000);

      const burn = await api(srv.base, "POST", "/api/rooms", { burn: true });
      const owner = srv.socket();
      assert.equal((await emit(owner, "room:join", { roomId: burn.data.room.id, ownerToken: burn.data.ownerToken })).room.burnTriggered, false);
      const viewer = srv.socket();
      const joined = await emit(viewer, "room:join", { roomId: burn.data.room.id });
      assert.equal(joined.room.burnTriggered, true);
      assert.ok(joined.room.expiresAt < Date.now() + 6 * 60 * 1000);
      assert.equal((await api(srv.base, "PATCH", `/api/rooms/${burn.data.room.id}/expiry`, { duration: "24h" })).status, 400);
    });

    test("only the creator can delete a room; everyone is told", async () => {
      const { data } = await api(srv.base, "POST", "/api/rooms", {});
      const viewer = srv.socket();
      await emit(viewer, "room:join", { roomId: data.room.id });
      assert.equal((await api(srv.base, "DELETE", `/api/rooms/${data.room.id}`)).status, 403);
      const told = once(viewer, "room:deleted");
      assert.equal((await api(srv.base, "DELETE", `/api/rooms/${data.room.id}`, null, { "x-owner-token": data.ownerToken })).status, 204);
      assert.equal((await told).reason, "deleted");
      assert.equal((await api(srv.base, "GET", `/api/rooms/${data.room.id}`)).status, 404);
    });

    test("reports, stats and admin auth", async () => {
      const { data } = await api(srv.base, "POST", "/api/rooms", {});
      assert.equal((await api(srv.base, "POST", `/api/rooms/${data.room.id}/report`, { reason: "malware" })).status, 201);
      assert.equal((await api(srv.base, "GET", "/api/admin/stats", null, { "x-admin-key": "wrong" })).status, 401);
      await sleep(50);
      const r = await api(srv.base, "GET", "/api/admin/stats", null, { "x-admin-key": ADMIN_KEY });
      assert.ok(r.data.totals.rooms_created >= 1);
      assert.ok(r.data.daily[0].visitors >= 1);
      const reports = await api(srv.base, "GET", "/api/admin/reports", null, { "x-admin-key": ADMIN_KEY });
      assert.ok(reports.data.some((x) => x.roomId === data.room.id));
    });

    test("malformed socket messages don't crash the server", async () => {
      const s = srv.socket();
      for (const event of ["room:join", "doc:update", "doc:load", "doc:compact", "awareness:update"]) {
        for (const payload of [null, 7, "text", [], {}]) s.emit(event, payload);
      }
      assert.deepEqual(await emit(s, "room:join", null), { ok: false, error: "not-found" });
      assert.equal((await api(srv.base, "GET", "/api/health")).data.ok, true);
    });

    test("health check doesn't need the database", async () => {
      const r = await api(srv.base, "GET", "/api/health");
      assert.equal(r.data.ok, true);
      assert.equal((await api(srv.base, "GET", "/api/health/deep")).status, 200);
    });
  });
}
