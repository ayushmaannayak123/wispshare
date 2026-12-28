// Mirrors the server's rules (server/lib/rooms.js) for instant feedback.

export function normalizeName(input) {
  return (input || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-{2,}/g, "-");
}

// Accepts a room name, a code, or a pasted share link. Returns "/room/<id>#..." or null.
export function roomPathFromInput(input) {
  const raw = (input || "").trim();
  if (!raw) return null;
  const match = /\/room\/([^/?#\s]+)([^\s]*)/.exec(raw);
  if (match) {
    const hash = match[2].includes("#") ? match[2].slice(match[2].indexOf("#")) : "";
    return `/room/${normalizeName(decodeURIComponent(match[1]))}${hash}`;
  }
  const name = normalizeName(raw);
  return /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(name) ? `/room/${name}` : null;
}
