import { useEffect, useState } from "react";
import QRCode from "qrcode";
import Modal from "./Modal.jsx";
import { trackEvent } from "../analytics.js";

// Link + room code + QR code, so a phone can join by pointing its camera.
export default function ShareModal({ roomId, named, link, encrypted, locked, onClose }) {
  const [qr, setQr] = useState(null);
  const [copied, setCopied] = useState(null);

  useEffect(() => {
    trackEvent("qr_opened");
    QRCode.toDataURL(link, {
      margin: 1,
      width: 480,
      errorCorrectionLevel: "M",
      color: { dark: "#0d0c11", light: "#f1eef6" },
    }).then(setQr);
  }, [link]);

  async function copy(value, what) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(what);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      setCopied("failed");
    }
  }

  return (
    <Modal title="Share this room" onClose={onClose}>
      <div className="qr-wrap">{qr ? <img src={qr} alt="QR code for this room's link" /> : <div className="qr-placeholder" />}</div>
      <p className="modal-subtext center">Scan with a phone camera to open the room there.</p>

      <label className="field-label mono small muted">Link</label>
      <div className="copy-row">
        <input className="text-input mono" readOnly value={link} onFocus={(e) => e.target.select()} />
        <button className="btn-secondary" onClick={() => copy(link, "link")}>
          {copied === "link" ? "Copied" : "Copy"}
        </button>
      </div>

      <label className="field-label mono small muted">Room {named ? "name" : "code"}</label>
      <div className="copy-row">
        <input className="text-input mono" readOnly value={roomId} onFocus={(e) => e.target.select()} />
        <button className="btn-secondary" onClick={() => copy(roomId, "code")}>
          {copied === "code" ? "Copied" : "Copy"}
        </button>
      </div>

      {encrypted && (
        <p className="hint">
          This room is end-to-end encrypted. The secret key is in the link after the <span className="mono">#</span>, so
          share the full link or QR code. The name alone won't open it.
        </p>
      )}
      {locked && <p className="hint">People will also need the room password.</p>}
      {copied === "failed" && <p className="error">Couldn't copy. Select the text and copy it manually.</p>}
    </Modal>
  );
}
