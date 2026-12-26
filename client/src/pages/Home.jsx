import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { createRoom, checkName, errorMessage } from "../api.js";
import { generateKey, exportKey, cryptoAvailable } from "../lib/crypto.js";
import { setOwnerToken, setAccessToken } from "../lib/credentials.js";
import { normalizeName, roomPathFromInput } from "../lib/names.js";
import { trackEvent } from "../analytics.js";

const DURATION_LABELS = {
  "10m": "10 minutes",
  "30m": "30 minutes",
  "1h": "1 hour",
  "24h": "24 hours",
  "7d": "7 days",
};

// Live "is this name free?" check, debounced so we don't call the API per keystroke.
function useNameCheck(name, enabled) {
  const [state, setState] = useState({ status: "idle" });

  useEffect(() => {
    if (!enabled || !name) {
      setState({ status: "idle" });
      return;
    }
    let cancelled = false;
    setState({ status: "checking" });
    const timer = setTimeout(async () => {
      try {
        const res = await checkName(name);
        if (cancelled) return;
        if (!res.valid) setState({ status: "invalid", message: res.reason });
        else if (!res.available) setState({ status: "taken", message: res.reason });
        else setState({ status: "ok", message: "Available" });
      } catch {
        if (!cancelled) setState({ status: "idle" });
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [name, enabled]);

  return state;
}

export default function Home() {
  const [params] = useSearchParams();
  const prefill = normalizeName(params.get("name") || "");
  const navigate = useNavigate();

  const [mode, setMode] = useState(prefill ? "name" : "random"); // random | name
  const [nameInput, setNameInput] = useState(prefill);
  const [duration, setDuration] = useState("24h");
  const [encrypted, setEncrypted] = useState(false);
  const [burn, setBurn] = useState(false);
  const [usePassword, setUsePassword] = useState(false);
  const [password, setPassword] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState(null);

  const [joinInput, setJoinInput] = useState("");
  const [joinError, setJoinError] = useState(null);

  const name = normalizeName(nameInput);
  const nameCheck = useNameCheck(name, mode === "name");
  const nameBlocked = mode === "name" && (!name || nameCheck.status === "invalid" || nameCheck.status === "taken");
  const passwordBlocked = usePassword && password.trim().length < 4;

  async function handleCreate(e) {
    e.preventDefault();
    if (nameBlocked || passwordBlocked) return;
    setCreating(true);
    setError(null);
    try {
      let keyString = null;
      if (encrypted) {
        if (!cryptoAvailable()) throw new Error("This browser can't encrypt. Turn encryption off or use a newer browser.");
        keyString = await exportKey(await generateKey());
      }
      const result = await createRoom({
        name: mode === "name" ? name : undefined,
        duration,
        encrypted,
        burn,
        password: usePassword ? password.trim() : undefined,
      });
      const id = result.room.id;
      setOwnerToken(id, result.ownerToken);
      if (result.token) setAccessToken(id, result.token);
      trackEvent("room_created", { named: mode === "name", duration, encrypted, burn, password: usePassword });
      navigate(`/room/${id}${keyString ? `#key=${keyString}` : ""}`);
    } catch (err) {
      setError(errorMessage(err, err.message?.startsWith("This browser") ? err.message : "Couldn't create a room. The server may be waking up; try again in a moment."));
      setCreating(false);
    }
  }

  function handleJoin(e) {
    e.preventDefault();
    const path = roomPathFromInput(joinInput);
    if (!path) {
      setJoinError("Enter a room name, a code, or paste a WispShare link.");
      return;
    }
    setJoinError(null);
    navigate(path);
  }

  return (
    <div className="page-center">
      <div className="home-column">
        <div className="hero">
          <p className="eyebrow mono">WispShare</p>
          <h1>
            Share anything.
            <br />
            One link. No account.
          </h1>
          <p className="subhead">
            Open a room, paste text or drop a file, send the link. It disappears when you're done.
          </p>

          <form className="create-card" onSubmit={handleCreate}>
            <div className="segmented" role="radiogroup" aria-label="How to name the room">
              <button
                type="button"
                role="radio"
                aria-checked={mode === "random"}
                className={mode === "random" ? "active" : ""}
                onClick={() => setMode("random")}
              >
                Random code
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={mode === "name"}
                className={mode === "name" ? "active" : ""}
                onClick={() => setMode("name")}
              >
                Choose a name
              </button>
            </div>

            {mode === "name" ? (
              <div className="name-field">
                <div className={`name-input-wrap status-${nameCheck.status}`}>
                  <span className="mono small muted name-prefix">/room/</span>
                  <input
                    className="name-input mono"
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder="ayush-notes"
                    maxLength={40}
                    autoFocus={!prefill}
                    aria-label="Room name"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </div>
                <p className={`field-note small mono status-${nameCheck.status}`} aria-live="polite">
                  {nameCheck.status === "checking" && "Checking…"}
                  {nameCheck.status === "ok" && `✓ ${name} is available`}
                  {(nameCheck.status === "invalid" || nameCheck.status === "taken") && nameCheck.message}
                  {nameCheck.status === "idle" && "Letters, numbers and hyphens. Easy names are easy to guess, so add a password for anything private."}
                </p>
              </div>
            ) : (
              <p className="field-note small mono">You'll get a short code like <span className="mono signal">k7m2qx</span> that's easy to type on another device.</p>
            )}

            <div className="option-grid">
              <label className="option">
                <span className="mono small muted">expires after</span>
                <select value={duration} onChange={(e) => setDuration(e.target.value)} className="mini-select">
                  {Object.entries(DURATION_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <Toggle checked={usePassword} onChange={setUsePassword} label="Password" hint="Ask for a password to open" />
              <Toggle
                checked={encrypted}
                onChange={setEncrypted}
                label="End-to-end encrypt"
                hint="Only people with the full link can read it. Not even the server can."
              />
              <Toggle checked={burn} onChange={setBurn} label="Burn after reading" hint="Deletes itself 5 min after someone else opens it" />
            </div>

            {usePassword && (
              <input
                type="password"
                className="password-input ph-no-capture"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Room password (min 4 characters)"
                aria-label="Room password"
              />
            )}

            <button className="btn-primary create-btn" type="submit" disabled={creating || nameBlocked || passwordBlocked}>
              {creating ? "Creating room…" : mode === "name" && name ? `Create /room/${name}` : "Create room"}
            </button>
            {error && <p className="error">{error}</p>}
          </form>

          <div className="divider">
            <span className="mono small muted">or join one</span>
          </div>

          <form className="join-form" onSubmit={handleJoin}>
            <input
              type="text"
              className="join-input mono"
              value={joinInput}
              onChange={(e) => setJoinInput(e.target.value)}
              placeholder="room name, code or link"
              aria-label="Room name, code or link"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
            <button className="btn-secondary" type="submit">
              Join
            </button>
          </form>
          {joinError && <p className="error">{joinError}</p>}
        </div>

        <div className="about-footer">
          <div className="privacy-note">
            <p className="mono small signal">Your stuff stays yours</p>
            <p>
              We don't read, scan or keep what you share. Rooms and their files are deleted for good when the timer runs
              out, there are no accounts, and analytics never see your text, files or room names. Turn on end-to-end
              encryption and even our server only ever holds scrambled bytes.{" "}
              <Link className="link" to="/privacy">
                Read the privacy notes
              </Link>
            </p>
          </div>
          <p>
            WispShare moves text or files from one screen to another without an account or an install. Open a room,
            paste or drop what you need, and send the link, a QR code, or the room's name. Whoever has it can view and
            edit live, right in the browser, together.
          </p>
        </div>
      </div>
    </div>
  );
}

function Toggle({ checked, onChange, label, hint }) {
  return (
    <label className={`option toggle${checked ? " on" : ""}`} title={hint}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch" aria-hidden="true" />
      <span>
        <span className="option-label">{label}</span>
        <span className="option-hint">{hint}</span>
      </span>
    </label>
  );
}
