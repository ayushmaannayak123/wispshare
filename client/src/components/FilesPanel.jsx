import { useState } from "react";
import { formatBytes } from "../lib/files.js";
import { canPreview } from "./PreviewModal.jsx";

function fileIcon(file) {
  const type = file.type || "";
  if (file.broken) return "⚠";
  if (type.startsWith("image/")) return "🖼";
  if (type === "application/pdf") return "📄";
  if (type.startsWith("video/")) return "🎞";
  if (type.startsWith("audio/")) return "🎵";
  if (/zip|rar|7z|tar|gzip/.test(type)) return "🗜";
  return "📎";
}

// File list + upload button. Drag-and-drop and paste are handled by the Room
// page so you can drop anywhere on it.
export default function FilesPanel({
  files,
  uploads,
  zipProgress,
  onPickFiles,
  onPreview,
  onDownload,
  onDelete,
  onDownloadAll,
}) {
  const [confirmingDelete, setConfirmingDelete] = useState(null);

  return (
    <section className="files-section" aria-label="Files">
      <div className="files-header">
        <h3 className="mono">Files {files.length > 0 && <span className="muted">({files.length})</span>}</h3>
        <div className="files-actions">
          {files.length > 1 && (
            <button className="btn-secondary" onClick={onDownloadAll} disabled={zipProgress !== null}>
              {zipProgress !== null ? `Zipping… ${zipProgress}%` : "Download all (.zip)"}
            </button>
          )}
          <label className="btn-secondary upload-btn">
            Upload files
            <input
              type="file"
              multiple
              hidden
              onChange={(e) => {
                onPickFiles([...e.target.files]);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      </div>

      {uploads.length > 0 && (
        <ul className="upload-list">
          {uploads.map((u) => (
            <li key={u.id} className={`upload-row${u.error ? " failed" : ""}`}>
              <span className="file-name">{u.name}</span>
              {u.error ? (
                <span className="error small">{u.error}</span>
              ) : (
                <span className="progress" aria-label={`${u.progress}% uploaded`}>
                  <span style={{ width: `${u.progress}%` }} />
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {files.length === 0 ? (
        <p className="drop-hint mono small muted">Drop files anywhere, paste a screenshot, or use Upload files.</p>
      ) : (
        <ul className="file-list">
          {files.map((f) => (
            <li key={f.id} className="file-row">
              <span className="file-icon" aria-hidden="true">
                {fileIcon(f)}
              </span>
              {canPreview(f) ? (
                <button className="file-name as-link" onClick={() => onPreview(f)} title="Preview">
                  {f.name}
                </button>
              ) : (
                <span className="file-name">{f.name}</span>
              )}
              <span className="mono small muted nowrap">{formatBytes(f.size)}</span>
              {canPreview(f) && (
                <button className="link hide-narrow" onClick={() => onPreview(f)}>
                  Preview
                </button>
              )}
              {!f.broken && (
                <button className="link" onClick={() => onDownload(f)}>
                  Download
                </button>
              )}
              {confirmingDelete === f.id ? (
                <span className="confirm-inline">
                  <button
                    className="link danger"
                    onClick={() => {
                      setConfirmingDelete(null);
                      onDelete(f);
                    }}
                  >
                    Confirm
                  </button>
                  <button className="link muted" onClick={() => setConfirmingDelete(null)}>
                    Keep
                  </button>
                </span>
              ) : (
                <button className="link danger" onClick={() => setConfirmingDelete(f.id)}>
                  Delete
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
