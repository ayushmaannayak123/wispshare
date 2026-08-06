import { useEffect, useRef, useState, useCallback } from "react";
import { useParams, Link } from "react-router-dom";
import { socket } from "../socket.js";
import {
  getRoom,
  uploadFile,
  downloadFileUrl,
  deleteFile,
  unlockRoom,
  setRoomPassword,
  updateExpiry,
} from "../api.js";

const SYNC_DEBOUNCE_MS = 200;

const DURATION_LABELS = {
  "10m": "10 minutes",
  "30m": "30 minutes",
  "1h": "1 hour",
  "24h": "24 hours",
  "7d": "7 days",
  never: "Never",
};

function tokenKey(roomId) {
  return `wispshare_token_${roomId}`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatExpiry(expiresAt) {
  if (!expiresAt) return "never";
  const ms = expiresAt - Date.now();
  if (ms <= 0) return "expired";
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

// Small reusable modal — backdrop click closes it.
function Modal({ onClose, children }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

export default function Room() {
  const { roomId } = useParams();

  // "connecting" | "locked" | "ready" | "not-found"
  const [status, setStatus] = useState("connecting");
  const [text, setText] = useState("");
  const [files, setFiles] = useState([]);
  const [expiresAt, setExpiresAt] = useState(null);
  const [locked, setLocked] = useState(false);
  const [token, setToken] = useState(() => sessionStorage.getItem(tokenKey(roomId)));

  const [uploadProgress, setUploadProgress] = useState(null);
  const [copied, setCopied] = useState(false);

  // Password gate form state
  const [passwordInput, setPasswordInput] = useState("");
  const [unlockError, setUnlockError] = useState(null);
  const [unlocking, setUnlocking] = useState(false);
  // Shown above the password gate right after a password was set/changed,
  // so re-entry isn't a confusing silent lockout.
  const [lockNotice, setLockNotice] = useState(null);

  // Modals
  const [expiryModalOpen, setExpiryModalOpen] = useState(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [durationChoice, setDurationChoice] = useState("24h");
  const [newPassword, setNewPassword] = useState("");
  const [modalError, setModalError] = useState(null);
  const [savingModal, setSavingModal] = useState(false);

  const debounceRef = useRef(null);

  // The countdown text only recalculates on re-render, and nothing else
  // forces a re-render when the room sits idle (no typing, no file
  // activity) — so without this, "expires in Xm" just freezes on-screen
  // even though the room is still actually counting down server-side.
  // eslint-disable-next-line no-unused-vars
  const [, tick] = useState(0);
  useEffect(() => {
    const interval = setInterval(() => tick((n) => n + 1), 30 * 1000);
    return () => clearInterval(interval);
  }, []);

  function persistToken(newToken) {
    setToken(newToken);
    if (newToken) sessionStorage.setItem(tokenKey(roomId), newToken);
    else sessionStorage.removeItem(tokenKey(roomId));
  }

  const connectToRoom = useCallback(
    (currentToken) => {
      socket.connect();
      socket.emit("room:join", { roomId, token: currentToken }, (ack) => {
        if (!ack.ok) {
          if (ack.locked) {
            setLocked(true);
            setStatus("locked");
          } else {
            setStatus("not-found");
          }
          return;
        }
        setText(ack.text);
        setFiles(ack.files);
        setExpiresAt(ack.expiresAt);
        setStatus("ready");
      });
    },
    [roomId]
  );

  useEffect(() => {
    let cancelled = false;

    async function init() {
      try {
        const room = await getRoom(roomId, token);
        if (cancelled) return;
        setLocked(Boolean(room.locked));
        connectToRoom(token);
      } catch (err) {
        if (cancelled) return;
        if (err.response?.status === 401 && err.response.data?.locked) {
          setLocked(true);
          setStatus("locked");
        } else {
          setStatus("not-found");
        }
      }
    }
    init();

    function onTextUpdated(newText) {
      setText(newText);
    }
    function onFilesUpdated(newFiles) {
      setFiles(newFiles);
    }
    function onExpiryUpdated(newExpiresAt) {
      setExpiresAt(newExpiresAt);
    }
    // Fired at everyone in the room EXCEPT whoever just set/changed the
    // password — pushes them straight into the password gate.
    function onRoomLocked({ changed }) {
      persistToken(null);
      setLocked(true);
      setLockNotice(
        changed
          ? "Password for this room was updated. Please enter the new password to access the room."
          : "This room now requires a password. Please enter it to access the room."
      );
      setStatus("locked");
      socket.disconnect();
    }

    socket.on("text:updated", onTextUpdated);
    socket.on("files:updated", onFilesUpdated);
    socket.on("expiry:updated", onExpiryUpdated);
    socket.on("room:locked", onRoomLocked);

    return () => {
      cancelled = true;
      socket.off("text:updated", onTextUpdated);
      socket.off("files:updated", onFilesUpdated);
      socket.off("expiry:updated", onExpiryUpdated);
      socket.off("room:locked", onRoomLocked);
      socket.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  const handleTextChange = useCallback(
    (e) => {
      const newText = e.target.value;
      setText(newText);
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        socket.emit("text:update", { roomId, text: newText });
      }, SYNC_DEBOUNCE_MS);
    },
    [roomId]
  );

  async function handleUnlock(e) {
    e.preventDefault();
    setUnlocking(true);
    setUnlockError(null);
    try {
      const result = await unlockRoom(roomId, passwordInput);
      persistToken(result.token);
      const room = await getRoom(roomId, result.token);
      setLocked(Boolean(room.locked));
      setLockNotice(null);
      setPasswordInput("");
      connectToRoom(result.token);
    } catch (err) {
      setUnlockError(err.response?.data?.error || "Incorrect password");
    } finally {
      setUnlocking(false);
    }
  }

  async function handleFileSelect(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadProgress(0);
    try {
      await uploadFile(roomId, file, token, setUploadProgress);
    } catch {
      alert("Upload failed. The room may have expired.");
    } finally {
      setUploadProgress(null);
      e.target.value = "";
    }
  }

  async function handleDeleteFile(fileId) {
    await deleteFile(roomId, fileId, token);
  }

  function handleCopyLink() {
    navigator.clipboard.writeText(window.location.href);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  async function handleSaveExpiry() {
    setSavingModal(true);
    setModalError(null);
    try {
      const result = await updateExpiry(roomId, durationChoice, token);
      setExpiresAt(result.expiresAt);
      setExpiryModalOpen(false);
    } catch (err) {
      setModalError(err.response?.data?.error || "Couldn't update the timer.");
    } finally {
      setSavingModal(false);
    }
  }

  // Setting/changing a password now keeps YOUR session authenticated — you
  // already proved you know the new password by typing it. Everyone else
  // currently in the room gets pushed to the gate via the room:locked
  // socket event handled above, not by anything in this function.
  async function handleSavePassword() {
    setSavingModal(true);
    setModalError(null);
    try {
      const result = await setRoomPassword(roomId, newPassword, token, socket.id);
      setNewPassword("");
      setPasswordModalOpen(false);
      persistToken(result.token);
      setLocked(Boolean(result.locked));
    } catch (err) {
      setModalError(err.response?.data?.error || "Couldn't update the password.");
    } finally {
      setSavingModal(false);
    }
  }

  async function handleRemovePassword() {
    setSavingModal(true);
    setModalError(null);
    try {
      await setRoomPassword(roomId, "", token, socket.id);
      persistToken(null);
      setLocked(false);
      setPasswordModalOpen(false);
      setNewPassword("");
    } catch (err) {
      setModalError(err.response?.data?.error || "Couldn't remove the password.");
    } finally {
      setSavingModal(false);
    }
  }

  if (status === "not-found") {
    return (
      <div className="page-center">
        <p className="mono">This room doesn't exist or has expired.</p>
        <Link className="btn-secondary" to="/">
          Create a new room
        </Link>
      </div>
    );
  }

  if (status === "locked") {
    return (
      <div className="page-center">
        <form className="hero" onSubmit={handleUnlock}>
          <p className="eyebrow mono">Room {roomId}</p>
          <h1 style={{ fontSize: "1.8rem" }}>This room is password-protected</h1>
          {lockNotice ? (
            <div className="notice-box">{lockNotice}</div>
          ) : (
            <p className="subhead">Enter the password to view and edit it.</p>
          )}
          <input
            type="password"
            className="password-input"
            style={{ margin: "1rem 0" }}
            value={passwordInput}
            onChange={(e) => setPasswordInput(e.target.value)}
            placeholder="Password"
            autoFocus
          />
          <button className="btn-primary" type="submit" disabled={unlocking}>
            {unlocking ? "Checking…" : "Unlock room"}
          </button>
          {unlockError && <p className="error">{unlockError}</p>}
        </form>
      </div>
    );
  }

  if (status !== "ready") {
    return (
      <div className="page-center">
        <p className="mono small muted">Connecting…</p>
      </div>
    );
  }

  return (
    <div className="room">
      <div className="top-bar">
        <Link to="/" className="brand">
          Wisp<span>Share</span>
        </Link>
        <button className="btn-secondary" onClick={handleCopyLink}>
          {copied ? "Copied" : "Copy link"}
        </button>
      </div>

      <header className="room-header">
        <div>
          <span className="mono small muted">Room Code</span>
          <h2 className="mono">
            {roomId} {locked && <span className="lock-badge" title="Password protected">🔒</span>}
          </h2>
        </div>
        <span className="mono small muted">expires in {formatExpiry(expiresAt)}</span>
      </header>

      <section className="editor-section">
        <textarea
          className="editor"
          value={text}
          onChange={handleTextChange}
          placeholder="Start typing — synced instantly with anyone who has this link or code…"
          spellCheck={false}
        />
      </section>

      <section className="files-section">
        <div className="files-header">
          <h3 className="mono">Files</h3>
          <label className="btn-secondary upload-btn">
            {uploadProgress !== null ? `Uploading… ${uploadProgress}%` : "Upload file"}
            <input type="file" hidden onChange={handleFileSelect} />
          </label>
        </div>

        {files.length === 0 ? (
          <p className="mono small muted" style={{ marginBottom: "1.5rem" }}>
            No files yet.
          </p>
        ) : (
          <ul className="file-list">
            {files.map((f) => (
              <li key={f.id} className="file-row">
                <span className="file-name">{f.originalName}</span>
                <span className="mono small muted">{formatBytes(f.size)}</span>
                <a className="link" href={downloadFileUrl(roomId, f.id, token)}>
                  Download
                </a>
                <button className="link danger" onClick={() => handleDeleteFile(f.id)}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className="action-bar">
        <button
          className="action-btn"
          onClick={() => {
            setDurationChoice("24h");
            setModalError(null);
            setExpiryModalOpen(true);
          }}
        >
          <span className="action-icon">⏱</span>
          Set Expiry
          <span className="action-sub">expires in {formatExpiry(expiresAt)}</span>
        </button>

        <button
          className="action-btn"
          onClick={() => {
            setNewPassword("");
            setModalError(null);
            setPasswordModalOpen(true);
          }}
        >
          <span className="action-icon">🔒</span>
          {locked ? "Edit Password" : "Set Password"}
          <span className="action-sub">{locked ? "protected" : "no password"}</span>
        </button>
      </footer>

      {expiryModalOpen && (
        <Modal onClose={() => setExpiryModalOpen(false)}>
          <h3>Set Expiry</h3>
          <p className="modal-subtext">
            Changes when this room disappears — updates instantly for anyone currently viewing it.
          </p>
          <select
            className="select-full"
            value={durationChoice}
            onChange={(e) => setDurationChoice(e.target.value)}
          >
            {Object.entries(DURATION_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          {modalError && <p className="error">{modalError}</p>}
          <div className="modal-actions">
            <button className="btn-secondary" onClick={() => setExpiryModalOpen(false)}>
              Cancel
            </button>
            <button className="btn-primary" onClick={handleSaveExpiry} disabled={savingModal}>
              {savingModal ? "Updating…" : "Update"}
            </button>
          </div>
        </Modal>
      )}

      {passwordModalOpen && (
        <Modal onClose={() => setPasswordModalOpen(false)}>
          <h3>{locked ? "Edit Password" : "Set Password"}</h3>
          <p className="modal-subtext">
            {locked
              ? "Changing the password will require everyone — including you — to re-enter it."
              : "Once set, only people with this password can open the room."}
          </p>
          <input
            type="password"
            className="password-input"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="New password (min 4 characters)"
            autoFocus
          />
          {modalError && <p className="error">{modalError}</p>}
          <div className="modal-actions">
            <button className="btn-secondary" onClick={() => setPasswordModalOpen(false)}>
              Cancel
            </button>
            <button
              className="btn-primary"
              onClick={handleSavePassword}
              disabled={savingModal || newPassword.trim().length < 4}
            >
              {savingModal ? "Saving…" : locked ? "Update" : "Set"}
            </button>
          </div>
          {locked && (
            <button
              className="link danger"
              style={{ marginTop: "1rem", display: "block" }}
              onClick={handleRemovePassword}
              disabled={savingModal}
            >
              Remove password
            </button>
          )}
        </Modal>
      )}
    </div>
  );
}
