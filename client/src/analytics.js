const POSTHOG_KEY = import.meta.env.VITE_POSTHOG_KEY;
const POSTHOG_HOST = import.meta.env.VITE_POSTHOG_HOST || "https://us.i.posthog.com";

let posthog = null;
let initialized = false;
const queue = [];

// Privacy rules for analytics:
// - Only the named events below are sent. Autocapture and session recording
//   are off, so nothing anyone types, pastes or uploads is ever captured.
// - Room names and codes are never sent (paths are reduced to "/room/:id").
// - File names are never sent, only a rough size bucket.
// - An anonymous id is kept in localStorage so a returning visitor counts once.
// posthog-js is large, so it's only downloaded when a key is configured.
export async function initAnalytics() {
  if (initialized || !POSTHOG_KEY) return;
  initialized = true;
  posthog = (await import("posthog-js")).default;
  posthog.init(POSTHOG_KEY, {
    api_host: POSTHOG_HOST,
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    disable_session_recording: true,
    persistence: "localStorage",
    person_profiles: "identified_only",
  });
  for (const [name, props] of queue.splice(0)) posthog.capture(name, props);
}

function capture(name, props) {
  if (!initialized) return;
  if (posthog) posthog.capture(name, props);
  else queue.push([name, props]);
}

export function trackPageview(pathname) {
  const safePath = pathname.startsWith("/room/") ? "/room/:id" : pathname;
  capture("$pageview", { $current_url: window.location.origin + safePath, $pathname: safePath });
}

export function trackEvent(name, props = {}) {
  capture(name, props);
}

export function sizeBucket(bytes) {
  const mb = bytes / 1048576;
  if (mb < 1) return "<1MB";
  if (mb < 10) return "1-10MB";
  if (mb < 50) return "10-50MB";
  return "50MB+";
}
