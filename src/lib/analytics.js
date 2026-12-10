// Product analytics (PostHog) + error monitoring (Sentry).
// Both are opt-in via env: without keys everything is a silent no-op, so
// local dev and preview builds send nothing.
import * as Sentry from '@sentry/react';
import { scrubPosthogEvent, scrubSentryBreadcrumb, scrubSentryEvent } from './scrub-url.js';

const POSTHOG_KEY = import.meta.env.VITE_POSTHOG_KEY;
const POSTHOG_HOST = import.meta.env.VITE_POSTHOG_HOST || 'https://eu.i.posthog.com';
const SENTRY_DSN = import.meta.env.VITE_SENTRY_DSN;

let posthog = null;

export async function initAnalytics() {
  if (SENTRY_DSN) {
    Sentry.init({
      dsn: SENTRY_DSN,
      environment: import.meta.env.MODE,
      tracesSampleRate: 0.1,
      // No query string or fragment leaves the device: after a sign-in the
      // fragment holds session tokens (see scrub-url.js).
      beforeSend: scrubSentryEvent,
      beforeSendTransaction: scrubSentryEvent,
      beforeBreadcrumb: scrubSentryBreadcrumb,
    });
  }
  if (POSTHOG_KEY) {
    const mod = await import('posthog-js');
    posthog = mod.default;
    posthog.init(POSTHOG_KEY, {
      api_host: POSTHOG_HOST,
      capture_pageview: true,
      persistence: 'localStorage',
      autocapture: false, // explicit events only — keeps data clean
      before_send: scrubPosthogEvent, // URLs without query or fragment (scrub-url.js)
      // before_send filters only what is sent. PostHog also keeps the first
      // page's address in localStorage ($initial_person_info, and the session
      // entry URL), read from location.href, which after a sign-in can still
      // hold the session tokens in its fragment. This strips the fragment
      // before anything is stored (posthog-js 1.404: getPersonInfo).
      disable_capture_url_hashes: true,
      // Replay would record every screen, body measurements included. Off in
      // code, whatever the PostHog project settings say.
      disable_session_recording: true,
    });
  }
}

/** Track a product event. Events are the funnel: signup → first workout → upgrade. */
export function track(event, properties = {}) {
  try {
    posthog?.capture(event, properties);
  } catch { /* analytics must never break the app */ }
}

export function identify(userId, traits = {}) {
  try {
    posthog?.identify(userId, traits);
    if (SENTRY_DSN) Sentry.setUser({ id: userId });
  } catch { /* ignore */ }
}

/**
 * Report an error an error boundary caught (the app root's, in main.jsx). A
 * boundary stops the error from reaching window.onerror, so without this a
 * caught crash would never reach Sentry. Only the error object is sent, never
 * props or user text, and without a DSN it does nothing, like the rest of this
 * module (final audit of 1 December 2026, n16).
 */
export function captureError(error) {
  try {
    if (SENTRY_DSN) Sentry.captureException(error);
  } catch { /* monitoring must never break the app */ }
}

export function resetAnalytics() {
  try {
    posthog?.reset();
    if (SENTRY_DSN) Sentry.setUser(null);
  } catch { /* ignore */ }
}
