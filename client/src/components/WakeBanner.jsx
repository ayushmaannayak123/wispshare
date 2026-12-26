import { useEffect, useState } from "react";
import { checkHealth } from "../api.js";

// The free Render plan puts the server to sleep after 15 idle minutes and the
// first request then takes 30-60 seconds. Instead of a page that looks broken,
// show what's happening.
export default function WakeBanner() {
  const [state, setState] = useState("checking"); // checking | waking | down | ok

  useEffect(() => {
    let done = false;
    const slow = setTimeout(() => !done && setState("waking"), 2500);
    checkHealth()
      .then(() => setState("ok"))
      .catch(() => setState("down"))
      .finally(() => {
        done = true;
        clearTimeout(slow);
      });
    return () => clearTimeout(slow);
  }, []);

  if (state === "waking") {
    return (
      <div className="wake-banner" role="status">
        <span className="pulse-dot" /> Waking up the server. This takes up to a minute after it's been idle.
      </div>
    );
  }
  if (state === "down") {
    return (
      <div className="wake-banner error-banner" role="alert">
        Can't reach the WispShare server right now. Try again in a minute.
      </div>
    );
  }
  return null;
}
