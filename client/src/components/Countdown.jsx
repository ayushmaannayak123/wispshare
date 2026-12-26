import { useEffect, useState } from "react";

export function formatRemaining(expiresAt, now = Date.now()) {
  const ms = expiresAt - now;
  if (ms <= 0) return "expired";
  const s = Math.floor(ms / 1000);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

// Live "expires in" text. Ticks every second in the last hour, else every 30s.
export default function Countdown({ expiresAt, prefix = "expires in " }) {
  const [now, setNow] = useState(Date.now());
  const remaining = expiresAt - now;

  useEffect(() => {
    const interval = remaining < 3600 * 1000 ? 1000 : 30 * 1000;
    const timer = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(timer);
  }, [remaining < 3600 * 1000]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <span className={remaining < 5 * 60 * 1000 ? "urgent" : undefined}>
      {prefix}
      {formatRemaining(expiresAt, now)}
    </span>
  );
}
