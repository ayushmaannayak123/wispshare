import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { createRoom } from "../api.js";

const DURATION_LABELS = {
  "10m": "10 minutes",
  "30m": "30 minutes",
  "1h": "1 hour",
  "24h": "24 hours",
  "7d": "7 days",
  never: "Never",
};

export default function Home() {
  const [duration, setDuration] = useState("24h");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const [joinCode, setJoinCode] = useState("");
  const [joinError, setJoinError] = useState(null);

  const navigate = useNavigate();

  async function handleCreateRoom() {
    setLoading(true);
    setError(null);
    try {
      const room = await createRoom(duration);
      navigate(`/room/${room.id}`);
    } catch (err) {
      setError("Couldn't create a room. Is the server running?");
      setLoading(false);
    }
  }

  function handleJoinRoom(e) {
    e.preventDefault();
    const code = joinCode.trim().toUpperCase();
    if (!code) {
      setJoinError("Enter a room code first.");
      return;
    }
    setJoinError(null);
    // No need to validate against the server here — the room page already
    // handles "doesn't exist / expired" and "password required" states.
    navigate(`/room/${code}`);
  }

  return (
    <div className="page-center">
      <div className="home-column">
        <div className="hero">
        <p className="eyebrow mono">SwiftShare</p>
        <h1>Share anything.<br />One link. No account.</h1>
        <p className="subhead">
          Open a room, paste text or drop a file, send the link. It disappears when you're done.
        </p>

        <button className="btn-primary" onClick={handleCreateRoom} disabled={loading}>
          {loading ? "Creating room…" : "Create room"}
        </button>

        <div className="duration-picker">
          <span className="mono small">expires after</span>
          <select value={duration} onChange={(e) => setDuration(e.target.value)}>
            {Object.entries(DURATION_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>

        {error && <p className="error">{error}</p>}

        <div className="divider">
          <span className="mono small muted">or</span>
        </div>

        <form className="join-form" onSubmit={handleJoinRoom}>
          <input
            type="text"
            className="join-input mono"
            value={joinCode}
            onChange={(e) => setJoinCode(e.target.value)}
            placeholder="ENTER ROOM CODE"
            maxLength={6}
            autoCapitalize="characters"
          />
          <button className="btn-secondary" type="submit">
            Join
          </button>
        </form>
        {joinError && <p className="error">{joinError}</p>}
        </div>

        <div className="about-footer">
          <p>
            SwiftShare is a way to move text or a file from one screen to another without
            creating an account or installing anything. Open a room, paste or drop what you
            need to share, and send the link or the six-character code — whoever has it can
            view and edit instantly, right in the browser.
          </p>
          <p>
            Rooms disappear on their own once the timer runs out, and you can lock one with a
            password at any time. Nothing is kept around longer than it needs to be.
          </p>
        </div>
      </div>
    </div>
  );
}
