// Which sign-in links this browser accepts (security audit of 10 December 2026).
//
// The web client uses Supabase's implicit flow (./supabase-options.js), in
// which a sign-in comes back as tokens in the URL fragment:
// ...#access_token=...&refresh_token=... On every page load the client library
// takes ANY such fragment, checks only that the token is valid, and replaces
// the stored session with it. So a link an attacker made from their own
// account (gamefit-app.vercel.app/dashboard#access_token=<theirs>...) silently
// signed the person who opened it into the attacker's account, and the
// workouts, body weight and coach chats they then entered went to the
// attacker ("login CSRF").
//
// The library lets the app decide which URLs count (`detectSessionInUrl` as a
// function). This module is that decision, as a pure function. A fragment
// with tokens is taken only when all of these hold:
//
//   - it does not replace a different signed-in user: if this browser already
//     holds a session, the link's token must belong to the same user;
//   - an email link lands where the app sends that kind of link: a password
//     reset (type=recovery) on /reset-password, a confirmation on /login;
//   - a Google return (no type) lands on /dashboard or /profile, in a tab that
//     started a Google sign-in in the last 10 minutes (a marker this module
//     sets in sessionStorage just before leaving for Google).
//
// What remains: a person with no session in this browser can still be signed
// in by a crafted confirmation link, because an email link opened from a mail
// app cannot carry a marker from the tab that asked for it. Closing that needs
// email templates that send a token hash for the app to verify (owner step in
// the revision notes). A fragment with no tokens (an error such as an expired
// link) is handled exactly as before.
//
// Imports nothing and reads storage only through the objects it is given, so
// Node can test it.

/** sessionStorage key: this tab started a Google sign-in, and when. */
export const OAUTH_MARKER_KEY = 'gamefit-oauth-started';
/** How long the marker stays good: the round trip through Google, with room for a slow sign-in. */
export const OAUTH_MARKER_TTL_MS = 10 * 60 * 1000;

/** Where each kind of email link is sent (ForgotPassword.jsx, Login.jsx and Register.jsx). */
const EMAIL_LINK_PATHS = {
  recovery: '/reset-password',
  signup: '/login',
  email: '/login',
  magiclink: '/login',
  invite: '/login',
  email_change: '/login',
};
/** Where a web Google sign-in returns (GOOGLE_RETURN_PATHS in src/lib/platform.js). */
const OAUTH_RETURN_PATHS = new Set(['/dashboard', '/profile']);

/** Call just before leaving for Google, in the tab that will come back. */
export function rememberOAuthStart(session, now = Date.now()) {
  try { session?.setItem(OAUTH_MARKER_KEY, String(now)); } catch { /* storage unavailable */ }
}

/** True once, for a marker set in the last OAUTH_MARKER_TTL_MS; the marker is removed either way. */
function takeOAuthMarker(session, now) {
  let started = NaN;
  try {
    started = Number(session?.getItem(OAUTH_MARKER_KEY));
    session?.removeItem(OAUTH_MARKER_KEY);
  } catch { /* storage unavailable: no marker */ }
  return Number.isFinite(started) && started > 0 && now - started >= 0 && now - started <= OAUTH_MARKER_TTL_MS;
}

/** The `sub` claim of a JWT, unverified (Auth verifies the token itself), or null. */
export function tokenSubject(accessToken) {
  const part = typeof accessToken === 'string' ? accessToken.split('.')[1] : undefined;
  if (!part) return null;
  try {
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')));
    return typeof payload?.sub === 'string' && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}

/** The user id of the session this browser holds, or null when it holds none. */
export function storedUserId(local, storageKey) {
  let raw = null;
  try { raw = local?.getItem(storageKey) ?? null; } catch { return null; }
  if (!raw) return null;
  try {
    const stored = JSON.parse(raw);
    const id = stored?.user?.id ?? tokenSubject(stored?.access_token);
    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  }
}

/**
 * The decision, for `detectSessionInUrl`.
 *
 * @param {{ url: URL, params: Record<string, string>, local?: Storage, session?: Storage,
 *           storageKey: string, now?: number }} input
 * @returns {boolean} true to let the client library take the session from the URL
 */
export function acceptSessionFromUrl({ url, params, local, session, storageKey, now = Date.now() }) {
  // No tokens: an error fragment (expired or reused link), handled as before.
  if (!params?.access_token) return Boolean(params?.error || params?.error_description || params?.error_code);

  const subject = tokenSubject(params.access_token);
  if (!subject) return false;
  const current = storedUserId(local, storageKey);
  if (current && current !== subject) return false;

  const path = (url?.pathname ?? '').replace(/\/+$/, '') || '/';
  if (params.type) return EMAIL_LINK_PATHS[params.type] === path;
  return OAUTH_RETURN_PATHS.has(path) && takeOAuthMarker(session, now);
}

/**
 * The function to pass as `auth.detectSessionInUrl` on the web. A refused
 * fragment is removed from the address bar, so the tokens in it are not left
 * in the URL, the history entry, or anything that reads the location later.
 */
export function makeSessionUrlGuard({ storageKey, win = globalThis.window } = {}) {
  return (url, params) => {
    const accepted = acceptSessionFromUrl({
      url, params, storageKey, local: win?.localStorage, session: win?.sessionStorage,
    });
    if (!accepted && params?.access_token) {
      try { win?.history?.replaceState(win.history.state, '', `${url.pathname}${url.search}`); } catch { /* best effort */ }
    }
    return accepted;
  };
}

/** The key supabase-js stores the session under, from the project URL (its own default). */
export function defaultAuthStorageKey(projectUrl) {
  try {
    return `sb-${new URL(projectUrl).hostname.split('.')[0]}-auth-token`;
  } catch {
    return null;
  }
}
