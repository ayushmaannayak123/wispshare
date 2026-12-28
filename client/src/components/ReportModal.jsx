import { useState } from "react";
import Modal from "./Modal.jsx";
import { reportRoom, errorMessage } from "../api.js";
import { trackEvent } from "../analytics.js";

const REASONS = {
  malware: "Malware or a harmful file",
  phishing: "Phishing or a scam",
  illegal: "Illegal content",
  spam: "Spam",
  other: "Something else",
};

export default function ReportModal({ roomId, onClose }) {
  const [reason, setReason] = useState("malware");
  const [details, setDetails] = useState("");
  const [state, setState] = useState("idle"); // idle | sending | sent
  const [error, setError] = useState(null);

  async function submit(e) {
    e.preventDefault();
    setState("sending");
    setError(null);
    try {
      await reportRoom(roomId, reason, details);
      trackEvent("room_reported", { reason });
      setState("sent");
    } catch (err) {
      setError(errorMessage(err, "Couldn't send the report. Try again."));
      setState("idle");
    }
  }

  if (state === "sent") {
    return (
      <Modal title="Report sent" onClose={onClose}>
        <p className="modal-subtext">Thanks. This room will be reviewed and removed if it breaks the rules.</p>
        <div className="modal-actions">
          <button className="btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Report this room" onClose={onClose}>
      <form onSubmit={submit}>
        <p className="modal-subtext">Tell us what's wrong. Reports are anonymous.</p>
        <select className="select-full" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason">
          {Object.entries(REASONS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <textarea
          className="text-input"
          style={{ marginTop: "0.75rem", minHeight: 90, resize: "vertical" }}
          maxLength={1000}
          placeholder="Anything else we should know (optional)"
          value={details}
          onChange={(e) => setDetails(e.target.value)}
        />
        {error && <p className="error">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={state === "sending"}>
            {state === "sending" ? "Sending…" : "Send report"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
