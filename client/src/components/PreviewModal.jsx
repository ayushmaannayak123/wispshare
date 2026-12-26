import { useEffect, useState } from "react";
import Modal from "./Modal.jsx";
import { fetchFile, mimeFor, extensionOf, formatBytes } from "../lib/files.js";

const TEXT_EXTS = new Set([
  "txt", "md", "csv", "tsv", "log", "json", "xml", "yml", "yaml", "toml", "ini", "env",
  "js", "jsx", "ts", "tsx", "py", "java", "c", "h", "cpp", "hpp", "cs", "go", "rs", "rb",
  "php", "sh", "sql", "css", "scss", "html", "htm", "kt", "swift", "dart", "r", "lua",
]);
const MAX_TEXT_PREVIEW = 1024 * 1024;
const MAX_PREVIEW = 60 * 1024 * 1024;

export function previewKind(file) {
  const type = mimeFor(file);
  const ext = extensionOf(file.name);
  if (type.startsWith("image/")) return "image";
  if (type === "application/pdf") return "pdf";
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  if ((type.startsWith("text/") || TEXT_EXTS.has(ext)) && file.size <= MAX_TEXT_PREVIEW) return "text";
  return null;
}

export function canPreview(file) {
  return !file.broken && file.size <= MAX_PREVIEW && previewKind(file) !== null;
}

// Previews are built from a local Blob, so they also work in encrypted rooms.
// HTML is shown as source text, never rendered.
export default function PreviewModal({ roomId, file, cryptoKey, creds, onDownload, onClose }) {
  const kind = previewKind(file);
  const [url, setUrl] = useState(null);
  const [text, setText] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let objectUrl = null;
    let cancelled = false;
    fetchFile({ roomId, file, key: cryptoKey, creds })
      .then(async (blob) => {
        if (cancelled) return;
        if (kind === "text") setText(await blob.text());
        else {
          objectUrl = URL.createObjectURL(blob);
          setUrl(objectUrl);
        }
      })
      .catch(() => !cancelled && setError("Couldn't load this file."));
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [roomId, file, cryptoKey, creds, kind]);

  return (
    <Modal title={file.name} onClose={onClose} wide>
      <div className="preview-area">
        {error && <p className="error">{error}</p>}
        {!error && !url && text === null && <p className="mono small muted">Loading preview…</p>}
        {url && kind === "image" && <img className="preview-media" src={url} alt={file.name} />}
        {url && kind === "pdf" && <iframe className="preview-frame" src={url} title={file.name} />}
        {url && kind === "video" && <video className="preview-media" src={url} controls />}
        {url && kind === "audio" && <audio src={url} controls />}
        {text !== null && <pre className="preview-text ph-no-capture">{text}</pre>}
      </div>
      <div className="modal-actions">
        <span className="mono small muted grow">{formatBytes(file.size)}</span>
        <button className="btn-primary" onClick={onDownload}>
          Download
        </button>
      </div>
    </Modal>
  );
}
