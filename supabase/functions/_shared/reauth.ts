// Recent sign-in before an account is deleted.
//
// Deleting an account cannot be undone, so a session that was left signed in
// on a shared or stolen phone must not be enough on its own. delete-account
// asks this module whether the caller signed in within the last ten minutes
// and refuses with REAUTH_REQUIRED otherwise; the app then asks the person to
// sign in again (password with the captcha, or Google) and retries.
//
// Where the time comes from. Supabase Auth puts an `amr` claim (authentication
// method reference) in every access token: one entry per way the session was
// verified, each with the time it happened, in seconds since 1970. The time
// belongs to the sign-in, not to the token, so it stays the same when the
// token is refreshed every hour. `iat` would not do: it is reset by every
// refresh, so a session signed in a month ago would look fresh. The entry
// format is the one the installed auth-js declares (AMREntry in
// @supabase/auth-js lib/types.d.ts); a custom access token hook could turn the
// claim into bare strings with no time, and that reads as "no sign-in time".
//
// Only real sign-ins count. `token_refresh` is not one; an anonymous session
// proves nothing about a person; `email_change` confirms a new address but is
// not a sign-in; and a token issued to a third-party app through Supabase's
// OAuth server (`oauth_provider/authorization_code`) must never be able to
// delete the account. Anything unknown is left out too, so a new method has
// to be added here on purpose before it can delete an account.
//
// Second factors do not count either (review of 10 December 2026). Supabase
// lets a signed-in session enroll a new TOTP factor and verify it at once,
// with no password, and the verification adds a fresh `totp` entry to the same
// session. Counting it let whoever held the session (a shared or stolen
// phone) delete the account without knowing the password. A second factor can
// only ever be required in addition to a first-factor sign-in, never instead.
//
// Every doubt refuses: no token, a token that does not decode, a token for
// another user, no usable time, a time too old, or a time further in the
// future than ordinary clock drift explains.
//
// Pure: no Deno or npm imports, so Node runs it in tests/unit/reauth.test.ts.

/** The error code delete-account answers with. src/lib/reauth.js holds the same string. */
export const REAUTH_REQUIRED = 'reauthentication_required';

/** How recent the sign-in must be: ten minutes. */
export const REAUTH_WINDOW_SECONDS = 10 * 60;

/** How far ahead of this server's clock a sign-in time may be (Auth's clock can run ahead). */
export const CLOCK_SKEW_SECONDS = 60;

/** The sentence the person sees, including on an app build that predates this check. */
export const REAUTH_MESSAGE =
  'For your security, please sign in again before deleting your account. Deleting needs a sign-in from the last 10 minutes.';

/** The AMR methods that are a person proving who they are with a first factor. */
export const SIGN_IN_METHODS: ReadonlySet<string> = new Set([
  'password',
  'otp',
  'magiclink',
  'oauth',
  'recovery',
  'invite',
  'email/signup',
  'sso/saml',
  'web3',
]);

/** Second-factor methods: never a sign-in on their own (see the note at the top). */
export const SECOND_FACTOR_METHODS: ReadonlySet<string> = new Set([
  'totp',
  'mfa/totp',
  'mfa/phone',
  'mfa/webauthn',
]);

export type ReauthReason =
  | 'no_token'
  | 'bad_token'
  | 'other_user'
  | 'no_sign_in_time'
  | 'too_old'
  | 'in_future';

export type ReauthResult =
  | { ok: true; signedInAt: number; age: number }
  | { ok: false; reason: ReauthReason };

/** The token from an `Authorization: Bearer <token>` header, or null. */
export function bearerToken(header: string | null | undefined): string | null {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '');
  return match ? match[1] : null;
}

/**
 * The payload of a JWT, decoded but NOT verified. Only call it on a token
 * Supabase Auth has already accepted (getUser() in helpers.ts sends the same
 * header to Auth, which checks the signature and that the session still
 * exists). Returns null for anything that is not three parts with a JSON
 * object in the middle.
 */
export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
  } catch {
    return null;
  }
}

/** The latest time, in seconds, at which the session was signed in by a counted method; null if none. */
export function lastSignInAt(amr: unknown): number | null {
  if (!Array.isArray(amr)) return null;
  let latest: number | null = null;
  for (const entry of amr) {
    if (!entry || typeof entry !== 'object') continue;
    const { method, timestamp } = entry as { method?: unknown; timestamp?: unknown };
    if (typeof method !== 'string' || !SIGN_IN_METHODS.has(method)) continue;
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) continue;
    if (latest === null || timestamp > latest) latest = timestamp;
  }
  return latest;
}

/**
 * Whether the access token in `authorization` shows a sign-in by `userId`
 * within REAUTH_WINDOW_SECONDS of `nowSeconds`.
 */
export function checkRecentSignIn(
  authorization: string | null | undefined,
  userId: string,
  nowSeconds: number,
): ReauthResult {
  const token = bearerToken(authorization);
  if (!token) return { ok: false, reason: 'no_token' };
  const payload = decodeJwtPayload(token);
  if (!payload) return { ok: false, reason: 'bad_token' };
  if (typeof payload.sub !== 'string' || payload.sub !== userId) return { ok: false, reason: 'other_user' };
  const signedInAt = lastSignInAt(payload.amr);
  if (signedInAt === null) return { ok: false, reason: 'no_sign_in_time' };
  const age = nowSeconds - signedInAt;
  if (age < -CLOCK_SKEW_SECONDS) return { ok: false, reason: 'in_future' };
  if (age > REAUTH_WINDOW_SECONDS) return { ok: false, reason: 'too_old' };
  return { ok: true, signedInAt, age: Math.max(0, age) };
}
