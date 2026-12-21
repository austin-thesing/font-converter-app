// The main site’s PostHog project and its Accept or Decline choice (analytics-consent.ts in dxd-2026).
// Nothing loads anywhere but on designxdevelop.com, or before the visitor accepts.
const consent = "dxd_analytics_consent";
const token = "phc_lRuck8njtuIVNj4ZTqzfsTMIYV2sk2xDIGZdjxFikAy";
const host = "https://the.designxdevelop.com";
const onSite = location.hostname === "designxdevelop.com";

interface PostHog {
  init(token: string, options: Record<string, unknown>): void;
  capture(event: string, properties: Record<string, unknown>): void;
}
type Properties = Record<string, string | number | string[]>;

function choice() {
  const cookie = document.cookie.split("; ").find((item) => item.startsWith(`${consent}=`));
  if (cookie) return cookie.slice(consent.length + 1);
  try {
    return localStorage.getItem(consent); // where the site used to keep it
  } catch {
    return null;
  }
}
const accepted = () => choice() === "accepted";

let ready: Promise<PostHog> | undefined;

function load() {
  ready = new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = `${host}/static/array.js`;
    script.crossOrigin = "anonymous";
    script.onload = () => {
      const { posthog } = window as unknown as { posthog: PostHog };
      posthog.init(token, {
        api_host: host,
        person_profiles: "identified_only",
        capture_pageview: true,
        capture_pageleave: true,
        // These would send font names and specimen text, which stay in the browser.
        autocapture: false,
        capture_dead_clicks: false,
        disable_session_recording: true,
        // The choice can change in another tab while this page is open.
        before_send: (event: unknown) => (accepted() ? event : null),
      });
      resolve(posthog);
    };
    document.head.append(script);
  });
}

/** Counts and formats only. Never pass a file name or anything a person typed. */
export function track(event: string, properties: Properties) {
  void ready?.then((posthog) => posthog.capture(event, properties));
}

if (onSite) {
  const banner = document.querySelector("#consent") as HTMLElement;
  banner.hidden = choice() !== null;
  for (const button of banner.querySelectorAll("button"))
    button.onclick = () => {
      // biome-ignore lint/suspicious/noDocumentCookie: Safari and Firefox lack the Cookie Store API for this.
      document.cookie = `${consent}=${button.value}; Domain=designxdevelop.com; Path=/; Max-Age=31536000; SameSite=Lax; Secure`;
      banner.hidden = true;
      if (accepted()) load();
    };
  if (accepted()) load();
}
