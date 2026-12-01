// Keeps sign-in tokens out of monitoring and analytics.
//
// The web client signs in with the implicit flow (src/api/supabase-options.js),
// so for a moment after a sign-in, sign-up confirmation, or password-reset link
// the address bar holds the access and refresh tokens in its fragment, and
// query strings can carry one-time codes. Sentry records the page URL and the
// navigation and fetch breadcrumbs of every report, and PostHog records the
// current URL and the referrer of every page view. Without a filter, either can
// receive a live session token (security audit run 3, 1 December 2026).
//
// Pure: no imports, so the unit tests can load it without Vite or the SDKs.

/** A URL, absolute or relative, without its query and fragment. Other values pass through. */
export function scrubUrl(value) {
  return typeof value === 'string' ? value.split(/[?#]/)[0] : value;
}

const BREADCRUMB_URL_KEYS = ['url', 'from', 'to'];

/**
 * Sentry beforeBreadcrumb: navigation (from, to) and fetch or XHR (url)
 * breadcrumbs lose their query and fragment, and console breadcrumbs are
 * dropped, because a logged message can quote user text or a URL.
 */
export function scrubSentryBreadcrumb(breadcrumb) {
  if (breadcrumb?.category === 'console') return null;
  const data = breadcrumb?.data;
  if (data) {
    for (const key of BREADCRUMB_URL_KEYS) {
      if (typeof data[key] === 'string') data[key] = scrubUrl(data[key]);
    }
  }
  return breadcrumb;
}

/** Sentry beforeSend: the request block and any breadcrumbs already attached. */
export function scrubSentryEvent(event) {
  const request = event?.request;
  if (request) {
    if (typeof request.url === 'string') request.url = scrubUrl(request.url);
    delete request.query_string;
    delete request.cookies;
    if (request.headers) {
      for (const key of Object.keys(request.headers)) {
        if (key.toLowerCase() === 'referer') request.headers[key] = scrubUrl(request.headers[key]);
      }
    }
  }
  if (Array.isArray(event?.breadcrumbs)) {
    event.breadcrumbs = event.breadcrumbs.map(scrubSentryBreadcrumb).filter(Boolean);
  }
  return event;
}

/** PostHog before_send: every absolute URL among the event's properties and person properties. */
export function scrubPosthogEvent(event) {
  if (!event) return event;
  for (const bag of [event.properties, event.$set, event.$set_once]) {
    if (!bag || typeof bag !== 'object') continue;
    for (const [key, value] of Object.entries(bag)) {
      if (typeof value === 'string' && /^https?:\/\//i.test(value)) bag[key] = scrubUrl(value);
    }
  }
  return event;
}
