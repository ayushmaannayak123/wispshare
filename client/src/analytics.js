import posthog from "posthog-js";

const POSTHOG_KEY = import.meta.env.VITE_POSTHOG_KEY;
const POSTHOG_HOST = import.meta.env.VITE_POSTHOG_HOST || "https://us.i.posthog.com";

let initialized = false;

// Deliberately narrow scope: we only ever want to know "someone visited the
// homepage" or "someone opened a room" — never what they typed or uploaded.
// - session_recording is off entirely (no screen/keystroke capture, ever).
// - autocapture only tracks clicks, not input/textarea content.
// - elements with the "ph-no-capture" class (the text editor, password
//   fields) are excluded from capture as a second layer of protection.
export function initAnalytics() {
  if (initialized || !POSTHOG_KEY) return;
  posthog.init(POSTHOG_KEY, {
    api_host: POSTHOG_HOST,
    autocapture: { dom_event_allowlist: ["click"] },
    disable_session_recording: true,
    capture_pageview: false, // we send pageviews manually on route change instead
    persistence: "memory", // no long-lived tracking cookie/localStorage
  });
  initialized = true;
}

export function trackPageview(path) {
  if (!initialized) return;
  posthog.capture("$pageview", { $current_url: path });
}

export function trackEvent(name, props = {}) {
  if (!initialized) return;
  posthog.capture(name, props);
}
