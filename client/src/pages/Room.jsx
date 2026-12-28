import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, Link, useNavigate } from "react-router-dom";
import { socket, request } from "../socket.js";
import * as api from "../api.js";
import { RoomSync, DecryptionError } from "../lib/collab.js";
import { importKey, keyFromHash, extractKey } from "../lib/crypto.js";
import { getOwnerToken, setOwnerToken, getAccessToken, setAccessToken } from "../lib/credentials.js";
import { readFileList, uploadFile, downloadFile, downloadAllAsZip, renamePasted } from "../lib/files.js";
import { normalizeName } from "../lib/names.js";
import { trackEvent, sizeBucket } from "../analytics.js";
import Editor from "../components/Editor.jsx";
import FilesPanel from "../components/FilesPanel.jsx";
import Modal from "../components/Modal.jsx";
import ShareModal from "../components/ShareModal.jsx";
import PreviewModal from "../components/PreviewModal.jsx";
import ReportModal from "../components/ReportModal.jsx";
import Countdown from "../components/Countdown.jsx";

const DURATION_LABELS = {
  "10m": "10 minutes",
  "30m": "30 minutes",
  "1h": "1 hour",
  "24h": "24 hours",
  "7d": "7 days",
};

const GONE_MESSAGES = {
  expired: "This room's timer ran out, so it and everything in it are gone.",
  deleted: "The person who created this room deleted it.",
  removed: "This room was removed.",
};

const SYNC_ERRORS = {
  full: "This room's text has hit its 5 MB limit. Remove some text, or upload big chunks as a file.",
  "too-large": "That was too much text to sync at once. Upload it as a file instead.",
};

export default function Room() {
  const { roomId: rawId } = useParams();
  const roomId = normalizeName(rawId);
  const navigate = useNavigate();

  // connecting | ready | locked | need-key | bad-key | not-found | gone | error
  const [status, setStatus] = useState("connecting");
  const [room, setRoom] = useState(null);
  const [files, setFiles] = useState([]);
  const [sync, setSync] = useState(null);
  const [cryptoKey, setCryptoKey] = useState(null);
  const [presence, setPresence] = useState(1);
  const [peers, setPeers] = useState([]);
  const [online, setOnline] = useState(true);
  const [goneReason, setGoneReason] = useState("expired");
  const [lockNotice, setLockNotice] = useState(null);
  const [toast, setToast] = useState(null);
  const [modal, setModal] = useState(null); // share | expiry | password | report | delete | { preview: file }
  const [uploads, setUploads] = useState([]);
  const [zipProgress, setZipProgress] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [creds, setCreds] = useState(() => ({ token: getAccessToken(roomId), ownerToken: getOwnerToken(roomId) }));

  const credsRef = useRef(creds);
  const keyRef = useRef(null);
  const keyStringRef = useRef(null);
  const statusRef = useRef(status);
  const joinRef = useRef(null);
  statusRef.current = status;

  // URLs are case-insensitive: /room/My-Notes becomes /room/my-notes.
  useEffect(() => {
    if (rawId !== roomId) navigate(`/room/${roomId}${window.location.hash}`, { replace: true });
  }, [rawId, roomId, navigate]);

  const updateCreds = useCallback(
    (patch) => {
      const next = { ...credsRef.current, ...patch };
      credsRef.current = next;
      setCreds(next);
      if ("token" in patch) setAccessToken(roomId, patch.token);
      if ("ownerToken" in patch) setOwnerToken(roomId, patch.ownerToken);
    },
    [roomId]
  );

  const showToast = useCallback((message) => {
    setToast(message);
    setTimeout(() => setToast((current) => (current === message ? null : current)), 6000);
  }, []);

  // ---- joining, syncing and live events ----
  useEffect(() => {
    let cancelled = false;
    let localSync = null;

    function teardownSync() {
      if (localSync) localSync.destroy();
      localSync = null;
      setSync(null);
    }

    // Created before joining, so live edits that arrive while the room's saved
    // text is loading are held instead of dropped (see RoomSync.resync).
    function ensureSync() {
      if (localSync) return;
      localSync = new RoomSync({
        socket,
        key: keyRef.current,
        onError: (kind) => {
          if (cancelled) return;
          if (kind === "decrypt") {
            teardownSync();
            keyRef.current = null;
            setCryptoKey(null);
            socket.emit("room:leave");
            setStatus("bad-key");
          } else if (SYNC_ERRORS[kind]) showToast(SYNC_ERRORS[kind]);
        },
      });
    }

    async function join() {
      if (!socket.connected) socket.connect();
      ensureSync();
      const { token, ownerToken } = credsRef.current;
      const res = await request("room:join", { roomId, token, ownerToken }, 75000);
      if (cancelled) return;

      if (!res.ok) {
        if (res.locked) setStatus("locked");
        else if (res.error === "not-found") setStatus(statusRef.current === "ready" ? "gone" : "not-found");
        else setStatus("error");
        return;
      }

      setRoom(res.room);

      // Encrypted rooms need the key from the link's #fragment.
      let key = null;
      if (res.room.encrypted) {
        key = keyRef.current;
        if (!key) {
          const encoded = keyFromHash();
          key = encoded ? await importKey(encoded) : null;
          if (cancelled) return;
          if (!key) {
            socket.emit("room:leave");
            setStatus(encoded ? "bad-key" : "need-key");
            return;
          }
          keyRef.current = key;
          keyStringRef.current = encoded;
          setCryptoKey(key);
        }
      }

      ensureSync(); // may have been torn down while waiting
      localSync.setKey(key);
      try {
        await localSync.resync(res.doc);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof DecryptionError) {
          teardownSync();
          keyRef.current = null;
          setCryptoKey(null);
          socket.emit("room:leave");
          setStatus("bad-key");
          return;
        }
        throw err;
      }
      const list = await readFileList(res.files, key);
      if (cancelled) return;
      setFiles(list);
      setSync(localSync);
      if (statusRef.current !== "ready") trackEvent("room_joined", { encrypted: res.room.encrypted, owner: res.room.isOwner });
      setStatus("ready");
    }
    joinRef.current = () => join().catch((err) => {
      console.error(err);
      if (!cancelled) setStatus("error");
    });

    const onConnect = () => {
      setOnline(true);
      if (statusRef.current === "ready") joinRef.current();
    };
    const onDisconnect = () => {
      setOnline(false);
      localSync?.markDisconnected();
    };
    const onFiles = (list) => readFileList(list, keyRef.current).then((next) => !cancelled && setFiles(next));
    const onRoomUpdated = (next) => setRoom((prev) => ({ ...next, isOwner: prev?.isOwner ?? false }));
    const onPresence = ({ count }) => setPresence(count);
    const onLocked = ({ changed }) => {
      if (credsRef.current.ownerToken) {
        joinRef.current(); // creators skip their own password
        return;
      }
      updateCreds({ token: null });
      setLockNotice(
        changed
          ? "The password for this room was changed. Enter the new one to continue."
          : "This room now has a password. Enter it to continue."
      );
      teardownSync();
      setStatus("locked");
    };
    const onDeleted = ({ reason }) => {
      setGoneReason(reason || "expired");
      teardownSync();
      setStatus("gone");
      if (reason !== "expired") updateCreds({ ownerToken: null, token: null });
    };

    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("files:updated", onFiles);
    socket.on("room:updated", onRoomUpdated);
    socket.on("presence:count", onPresence);
    socket.on("room:locked", onLocked);
    socket.on("room:deleted", onDeleted);

    joinRef.current();

    return () => {
      cancelled = true;
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("files:updated", onFiles);
      socket.off("room:updated", onRoomUpdated);
      socket.off("presence:count", onPresence);
      socket.off("room:locked", onLocked);
      socket.off("room:deleted", onDeleted);
      socket.emit("room:leave");
      teardownSync();
    };
  }, [roomId, updateCreds, showToast]);

  // Show the room as gone the moment its timer runs out (the server confirms within a minute).
  useEffect(() => {
    if (status !== "ready" || !room?.expiresAt) return;
    const timer = setTimeout(() => {
      setGoneReason("expired");
      setStatus("gone");
    }, Math.max(0, room.expiresAt - Date.now()) + 1500);
    return () => clearTimeout(timer);
  }, [status, room?.expiresAt]);

  // Who else is here (names + colours from the editor's awareness).
  useEffect(() => {
    if (!sync) return;
    const update = () => setPeers(sync.peers());
    sync.awareness.on("change", update);
    update();
    return () => sync.awareness.off("change", update);
  }, [sync]);

  // Count the first edit per visit as "text shared".
  useEffect(() => {
    if (!sync) return;
    const onUpdate = (_u, origin) => {
      if (origin === "remote") return;
      trackEvent("text_shared", { encrypted: Boolean(cryptoKey) });
      sync.doc.off("update", onUpdate);
    };
    sync.doc.on("update", onUpdate);
    return () => sync.doc.off("update", onUpdate);
  }, [sync, cryptoKey]);

  // ---- files ----
  const uploadFiles = useCallback(
    async (list) => {
      for (const original of list) {
        const file = renamePasted(original);
        const id = `${Date.now()}-${Math.random()}`;
        setUploads((u) => [...u, { id, name: file.name, progress: 0 }]);
        try {
          await uploadFile({
            roomId,
            file,
            key: keyRef.current,
            creds: credsRef.current,
            onProgress: (progress) => setUploads((u) => u.map((x) => (x.id === id ? { ...x, progress } : x))),
          });
          trackEvent("file_uploaded", {
            size: sizeBucket(file.size),
            kind: (file.type || "other").split("/")[0],
            encrypted: Boolean(keyRef.current),
          });
          setUploads((u) => u.filter((x) => x.id !== id));
        } catch (err) {
          const error = api.errorMessage(err, err.message || "Upload failed");
          setUploads((u) => u.map((x) => (x.id === id ? { ...x, error } : x)));
          setTimeout(() => setUploads((u) => u.filter((x) => x.id !== id)), 7000);
        }
      }
    },
    [roomId]
  );

  // Drop files anywhere on the page, or paste them (screenshots!) from the clipboard.
  useEffect(() => {
    if (status !== "ready") return;
    let depth = 0;
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
    const onEnter = (e) => {
      if (!hasFiles(e)) return;
      depth += 1;
      setDragging(true);
    };
    const onOver = (e) => hasFiles(e) && e.preventDefault();
    const onLeave = (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      depth = 0;
      setDragging(false);
      if (e.dataTransfer.files.length) uploadFiles([...e.dataTransfer.files]);
    };
    const onPaste = (e) => {
      const pasted = [...(e.clipboardData?.files || [])];
      if (!pasted.length) return;
      e.preventDefault();
      e.stopPropagation();
      uploadFiles(pasted);
    };
    window.addEventListener("dragenter", onEnter, true);
    window.addEventListener("dragover", onOver, true);
    window.addEventListener("dragleave", onLeave, true);
    window.addEventListener("drop", onDrop, true);
    window.addEventListener("paste", onPaste, true);
    return () => {
      window.removeEventListener("dragenter", onEnter, true);
      window.removeEventListener("dragover", onOver, true);
      window.removeEventListener("dragleave", onLeave, true);
      window.removeEventListener("drop", onDrop, true);
      window.removeEventListener("paste", onPaste, true);
    };
  }, [status, uploadFiles]);

  const handleDownload = useCallback(
    async (file) => {
      try {
        await downloadFile({ roomId, file, key: keyRef.current, creds: credsRef.current });
        trackEvent("file_downloaded", { encrypted: Boolean(keyRef.current) });
      } catch {
        showToast("Couldn't download that file.");
      }
    },
    [roomId, showToast]
  );

  async function handleDownloadAll() {
    setZipProgress(0);
    try {
      await downloadAllAsZip({ roomId, files, key: keyRef.current, creds: credsRef.current, onProgress: setZipProgress });
      trackEvent("zip_downloaded", { count: files.length });
    } catch {
      showToast("Couldn't build the zip. Try downloading files one by one.");
    } finally {
      setZipProgress(null);
    }
  }

  async function handleDelete(file) {
    try {
      await api.deleteFile(roomId, file.id, credsRef.current);
    } catch (err) {
      showToast(api.errorMessage(err, "Couldn't delete that file."));
    }
  }

  const shareLink = useMemo(() => {
    const base = `${window.location.origin}/room/${roomId}`;
    return keyStringRef.current ? `${base}#key=${keyStringRef.current}` : base;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, cryptoKey]);

  // ---- screens other than the room itself ----
  if (status === "not-found") {
    return (
      <CenterCard title="This room doesn't exist (or it already expired)">
        <p className="subhead">Rooms delete themselves when their timer runs out.</p>
        <div className="row-gap">
          <Link className="btn-primary" to={`/?name=${encodeURIComponent(roomId)}`}>
            Create “{roomId}”
          </Link>
          <Link className="btn-secondary" to="/">
            Home
          </Link>
        </div>
      </CenterCard>
    );
  }

  if (status === "gone") {
    return (
      <CenterCard title="This room is gone">
        <p className="subhead">{GONE_MESSAGES[goneReason] || GONE_MESSAGES.expired}</p>
        <Link className="btn-primary" to="/">
          Create a new room
        </Link>
      </CenterCard>
    );
  }

  if (status === "error") {
    return (
      <CenterCard title="Couldn't connect">
        <p className="subhead">The server didn't answer. It may be waking up; give it a moment.</p>
        <button
          className="btn-primary"
          onClick={() => {
            setStatus("connecting");
            joinRef.current();
          }}
        >
          Try again
        </button>
      </CenterCard>
    );
  }

  if (status === "locked") {
    return (
      <PasswordGate
        roomId={roomId}
        notice={lockNotice}
        onUnlocked={(token) => {
          updateCreds({ token });
          setLockNotice(null);
          setStatus("connecting");
          joinRef.current();
        }}
      />
    );
  }

  if (status === "need-key" || status === "bad-key") {
    return (
      <KeyGate
        roomId={roomId}
        wrongKey={status === "bad-key"}
        onKey={(encoded) => {
          window.history.replaceState(null, "", `#key=${encoded}`);
          keyRef.current = null;
          setStatus("connecting");
          joinRef.current();
        }}
      />
    );
  }

  if (status !== "ready" || !sync || !room) {
    return (
      <div className="page-center">
        <p className="mono small muted">
          <span className="pulse-dot" /> Connecting…
        </p>
      </div>
    );
  }

  const canSetPassword = room.isOwner || room.locked;

  return (
    <div className="room">
      {dragging && (
        <div className="drop-overlay" aria-hidden="true">
          <div>
            <p className="drop-title">Drop to share</p>
            <p className="mono small muted">{cryptoKey ? "Files are encrypted before they leave this device." : "Anyone in the room can download them."}</p>
          </div>
        </div>
      )}

      <div className="top-bar">
        <Link to="/" className="brand">
          Wisp<span>Share</span>
        </Link>
        <div className="top-actions">
          {!online && <span className="pill warn">Reconnecting…</span>}
          <PresencePill count={presence} peers={peers} me={sync.identity} />
          <button className="btn-secondary" onClick={() => setModal("share")}>
            Share
          </button>
        </div>
      </div>

      <header className="room-header">
        <div className="room-title">
          <span className="mono small muted">{room.named ? "Room" : "Room code"}</span>
          <h2 className="mono">{roomId}</h2>
          <div className="badges">
            {room.locked && <span className="badge">🔒 password</span>}
            {room.encrypted && (
              <span className="badge signal" title="Only people with the full link can read this room">
                end-to-end encrypted
              </span>
            )}
            {room.burn && <span className="badge danger">burn after reading</span>}
          </div>
        </div>
        <span className="mono small muted">
          <Countdown expiresAt={room.expiresAt} />
        </span>
      </header>

      {room.burn && (
        <div className={`notice-box${room.burnTriggered ? " danger" : ""}`}>
          {room.burnTriggered ? (
            <>
              Someone has opened this room. It self-destructs in{" "}
              <strong>
                <Countdown expiresAt={room.expiresAt} prefix="" />
              </strong>
              .
            </>
          ) : room.isOwner ? (
            "Burn after reading is on: once someone else opens this room, it deletes itself 5 minutes later."
          ) : (
            "This room deletes itself shortly after being opened."
          )}
        </div>
      )}

      {toast && (
        <div className="toast" role="status">
          {toast}
          <button className="icon-btn" onClick={() => setToast(null)} aria-label="Dismiss">
            ✕
          </button>
        </div>
      )}

      <section className="editor-section">
        <Editor sync={sync} placeholderText="Start typing or paste something. It syncs live with everyone in this room…" />
      </section>

      <FilesPanel
        files={files}
        uploads={uploads}
        zipProgress={zipProgress}
        onPickFiles={uploadFiles}
        onPreview={(file) => setModal({ preview: file })}
        onDownload={handleDownload}
        onDelete={handleDelete}
        onDownloadAll={handleDownloadAll}
      />

      <footer className="action-bar">
        <button className="action-btn" onClick={() => setModal("expiry")}>
          <span className="action-icon">⏱</span>
          Set expiry
          <span className="action-sub">
            <Countdown expiresAt={room.expiresAt} />
          </span>
        </button>
        <button
          className="action-btn"
          onClick={() => setModal("password")}
          disabled={!canSetPassword}
          title={canSetPassword ? undefined : "Only the room's creator can add a password"}
        >
          <span className="action-icon">🔒</span>
          {room.locked ? "Edit password" : "Set password"}
          <span className="action-sub">{room.locked ? "protected" : canSetPassword ? "no password" : "creator only"}</span>
        </button>
        <button className="action-btn" onClick={() => setModal("share")}>
          <span className="action-icon">▦</span>
          QR code
          <span className="action-sub">open on your phone</span>
        </button>
        {room.isOwner && (
          <button className="action-btn danger" onClick={() => setModal("delete")}>
            <span className="action-icon">🗑</span>
            Delete room
            <span className="action-sub">for everyone, now</span>
          </button>
        )}
      </footer>

      <p className="room-footer mono small muted">
        {room.encrypted
          ? "Encrypted in your browser. The server can't read this room."
          : "Anyone with the link or name can open this room."}{" "}
        <Link className="link" to="/privacy">
          Privacy
        </Link>{" "}
        ·{" "}
        <button className="link" onClick={() => setModal("report")}>
          Report
        </button>
      </p>

      {modal === "share" && (
        <ShareModal
          roomId={roomId}
          named={room.named}
          link={shareLink}
          encrypted={room.encrypted}
          locked={room.locked}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "expiry" && <ExpiryModal room={room} creds={creds} onClose={() => setModal(null)} />}
      {modal === "password" && (
        <PasswordModal
          room={room}
          creds={creds}
          onSaved={(token) => updateCreds({ token })}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "report" && <ReportModal roomId={roomId} onClose={() => setModal(null)} />}
      {modal === "delete" && (
        <DeleteModal
          roomId={roomId}
          creds={creds}
          onDeleted={() => {
            updateCreds({ ownerToken: null, token: null });
            navigate("/");
          }}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.preview && (
        <PreviewModal
          roomId={roomId}
          file={modal.preview}
          cryptoKey={cryptoKey}
          creds={creds}
          onDownload={() => handleDownload(modal.preview)}
          onClose={() => setModal(null)}
        />
      )}
    </div>
  );
}

// ---------- small pieces ----------

function CenterCard({ title, children }) {
  return (
    <div className="page-center">
      <div className="hero">
        <Link to="/" className="brand" style={{ display: "inline-block", marginBottom: "2rem" }}>
          Wisp<span>Share</span>
        </Link>
        <h1 style={{ fontSize: "1.9rem" }}>{title}</h1>
        {children}
      </div>
    </div>
  );
}

function PresencePill({ count, peers, me }) {
  const others = Math.max(count - 1, 0);
  const names = [me ? `${me.name} (you)` : "You", ...peers.map((p) => p.name)];
  return (
    <span className="pill presence" title={names.join("\n")} aria-label={`${count} ${count === 1 ? "person" : "people"} here`}>
      <span className="dots" aria-hidden="true">
        {me && <span className="dot" style={{ background: me.color }} />}
        {peers.slice(0, 4).map((p) => (
          <span key={p.clientId} className="dot" style={{ background: p.color }} />
        ))}
      </span>
      {others === 0 ? "just you" : `${count} here`}
    </span>
  );
}

function PasswordGate({ roomId, notice, onUnlocked }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { token } = await api.unlockRoom(roomId, password);
      onUnlocked(token);
    } catch (err) {
      setError(api.errorMessage(err, "Incorrect password"));
      setBusy(false);
    }
  }

  return (
    <CenterCard title="This room is password-protected">
      <form onSubmit={submit}>
        <p className="eyebrow mono">{roomId}</p>
        {notice ? <div className="notice-box">{notice}</div> : <p className="subhead">Enter the password to open it.</p>}
        <input
          type="password"
          className="password-input ph-no-capture"
          style={{ margin: "1rem 0" }}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Password"
          aria-label="Room password"
          autoFocus
        />
        <button className="btn-primary" type="submit" disabled={busy || !password}>
          {busy ? "Checking…" : "Unlock room"}
        </button>
        {error && <p className="error">{error}</p>}
      </form>
    </CenterCard>
  );
}

function KeyGate({ roomId, wrongKey, onKey }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState(null);

  function submit(e) {
    e.preventDefault();
    const encoded = extractKey(value);
    if (!encoded) {
      setError("That doesn't look like a WispShare link or key.");
      return;
    }
    onKey(encoded);
  }

  return (
    <CenterCard title={wrongKey ? "That key doesn't open this room" : "This room is end-to-end encrypted"}>
      <form onSubmit={submit}>
        <p className="eyebrow mono">{roomId}</p>
        <p className="subhead">
          {wrongKey
            ? "The link you used has a different or damaged key. Ask for the full link again."
            : "Its contents can only be read with the secret key that's part of the full share link (after the #). Paste that link here."}
        </p>
        <input
          className="text-input mono ph-no-capture"
          style={{ margin: "0 0 1rem" }}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="https://…/room/name#key=…"
          aria-label="Share link or key"
          autoFocus
        />
        <button className="btn-primary" type="submit" disabled={!value.trim()}>
          Open room
        </button>
        {error && <p className="error">{error}</p>}
      </form>
    </CenterCard>
  );
}

function ExpiryModal({ room, creds, onClose }) {
  const [choice, setChoice] = useState("24h");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.updateExpiry(room.id, choice, creds);
      onClose();
    } catch (err) {
      setError(api.errorMessage(err, "Couldn't update the timer."));
      setBusy(false);
    }
  }

  return (
    <Modal title="Set expiry" onClose={onClose}>
      <p className="modal-subtext">
        The room and everything in it is deleted when the timer runs out. The new timer starts now and updates for
        everyone in the room.
      </p>
      <select className="select-full" value={choice} onChange={(e) => setChoice(e.target.value)} aria-label="Expires after">
        {Object.entries(DURATION_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      {room.burnTriggered && <p className="hint">This room is self-destructing, so you can only shorten its timer.</p>}
      {error && <p className="error">{error}</p>}
      <div className="modal-actions">
        <button className="btn-secondary" onClick={onClose}>
          Cancel
        </button>
        <button className="btn-primary" onClick={save} disabled={busy}>
          {busy ? "Updating…" : "Update"}
        </button>
      </div>
    </Modal>
  );
}

function PasswordModal({ room, creds, onSaved, onClose }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function save(value) {
    setBusy(true);
    setError(null);
    try {
      const result = await api.setRoomPassword(room.id, value, creds, socket.id);
      onSaved(result.token);
      onClose();
    } catch (err) {
      setError(api.errorMessage(err, "Couldn't update the password."));
      setBusy(false);
    }
  }

  return (
    <Modal title={room.locked ? "Edit password" : "Set password"} onClose={onClose}>
      <p className="modal-subtext">
        {room.locked
          ? "Everyone else in the room will need to enter the new password."
          : "Once set, people need this password to open the room. You won't be asked, since you created it."}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save(password);
        }}
      >
        <input
          type="password"
          className="password-input ph-no-capture"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="New password (min 4 characters)"
          aria-label="New password"
          autoFocus
        />
        {error && <p className="error">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={busy || password.trim().length < 4}>
            {busy ? "Saving…" : room.locked ? "Update" : "Set"}
          </button>
        </div>
      </form>
      {room.locked && (
        <button className="link danger" style={{ marginTop: "1rem" }} onClick={() => save("")} disabled={busy}>
          Remove password
        </button>
      )}
    </Modal>
  );
}

function DeleteModal({ roomId, creds, onDeleted, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function remove() {
    setBusy(true);
    try {
      await api.deleteRoom(roomId, creds);
      trackEvent("room_deleted");
      onDeleted();
    } catch (err) {
      setError(api.errorMessage(err, "Couldn't delete the room."));
      setBusy(false);
    }
  }

  return (
    <Modal title="Delete this room?" onClose={onClose}>
      <p className="modal-subtext">
        The text and every file are deleted right away, and anyone still in the room is shown that it's gone. This
        can't be undone.
      </p>
      {error && <p className="error">{error}</p>}
      <div className="modal-actions">
        <button className="btn-secondary" onClick={onClose}>
          Cancel
        </button>
        <button className="btn-danger" onClick={remove} disabled={busy}>
          {busy ? "Deleting…" : "Delete room"}
        </button>
      </div>
    </Modal>
  );
}
