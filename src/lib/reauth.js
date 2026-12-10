// Signing in again before deleting the account.
//
// The server decides: the delete-account Edge Function refuses with the code
// below unless the caller signed in within the last 10 minutes (see
// supabase/functions/_shared/reauth.ts). This module only helps the screen
// answer that refusal. It imports nothing, so Node can test it.

/** The error code delete-account answers with; tests/unit/reauth.test.ts pins it to the server's. */
export const REAUTH_REQUIRED = 'reauthentication_required';

/** The window the server allows, in minutes, for the sentence on screen. */
export const REAUTH_WINDOW_MINUTES = 10;

/** True when an error from invokeFunction() is the server asking for a fresh sign-in. */
export function isReauthRequired(err) {
  return err?.code === REAUTH_REQUIRED;
}

/**
 * Which ways of signing in again to offer, from the auth user (session.user).
 *
 * An account made with Google has no password, so it must be offered Google
 * and nothing else; an email account is offered its password, and Google too
 * if it has linked one. When the record says nothing usable, both are offered
 * rather than none, so nobody is left without a way to finish.
 */
export function signInOptions(authUser) {
  const meta = authUser?.app_metadata ?? {};
  const providers = new Set([
    ...(Array.isArray(meta.providers) ? meta.providers : []),
    ...(typeof meta.provider === 'string' ? [meta.provider] : []),
    ...(Array.isArray(authUser?.identities) ? authUser.identities.map((i) => i?.provider) : []),
  ]);
  const password = providers.has('email');
  const google = providers.has('google');
  if (!password && !google) return { password: true, google: true };
  return { password, google };
}

// A Google sign-in leaves the page. This marker brings the person back to the
// deletion they started, for as long as the server would accept the sign-in,
// and only for the account that started it: someone who picks a different
// Google account on the way is not shown a deletion sheet for that account.
const PENDING_DELETION_KEY = 'gamefit.pending-deletion';
export const PENDING_DELETION_TTL_MS = REAUTH_WINDOW_MINUTES * 60 * 1000;

/** Note that `userId` is deleting their account and went to sign in with Google. `storage` is sessionStorage. */
export function rememberPendingDeletion(storage, userId, now = Date.now()) {
  try { storage?.setItem(PENDING_DELETION_KEY, JSON.stringify({ at: now, userId })); } catch { /* storage unavailable */ }
}

/**
 * True while `userId` has a deletion waiting that started less than
 * PENDING_DELETION_TTL_MS ago. It is read, not consumed: the screen can mount
 * twice while a sign-in settles, and both mounts must reopen the sheet. Clear
 * it with clearPendingDeletion() when the sheet is closed or the account is
 * gone. A marker that is stale, unreadable, or another account's is removed.
 */
export function hasPendingDeletion(storage, userId, now = Date.now()) {
  let raw = null;
  try { raw = storage?.getItem(PENDING_DELETION_KEY) ?? null; } catch { return false; }
  if (raw === null) return false;
  let marker = null;
  try { marker = JSON.parse(raw); } catch { /* unreadable */ }
  const at = Number(marker?.at);
  const fresh = Number.isFinite(at) && now >= at && now - at <= PENDING_DELETION_TTL_MS;
  const mine = typeof userId === 'string' && userId !== '' && marker?.userId === userId;
  if (!fresh || !mine) clearPendingDeletion(storage);
  return fresh && mine;
}

/** True when any deletion is waiting for a Google sign-in, whoever started it (the native return path). */
export function anyPendingDeletion(storage) {
  try { return storage?.getItem(PENDING_DELETION_KEY) != null; } catch { return false; }
}

export function clearPendingDeletion(storage) {
  try { storage?.removeItem(PENDING_DELETION_KEY); } catch { /* storage unavailable */ }
}

/** The sentence for a failed password sign-in. */
export function reauthErrorMessage(error) {
  if (error?.message === 'Invalid login credentials') return 'Wrong password. Please try again.';
  return error?.message || 'Could not sign you in. Please try again.';
}

// ------------------------------------------------- setting a new password

/**
 * How long after the reset link is opened the new-password form stays open.
 * The link itself expires on the server (an hour by default); this bounds the
 * session the link created, which otherwise keeps refreshing for days.
 */
export const RECOVERY_WINDOW_MINUTES = 30;

/** The payload of a JWT, or null. The signature is not checked here: Auth checks it on every call. */
function jwtPayload(accessToken) {
  const part = typeof accessToken === 'string' ? accessToken.split('.')[1] : undefined;
  if (!part) return null;
  try {
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')));
    return payload && typeof payload === 'object' ? payload : null;
  } catch {
    return null;
  }
}

/**
 * True when this session came from a password-reset link opened in the last
 * RECOVERY_WINDOW_MINUTES (review of 10 December 2026).
 *
 * /reset-password used to show its form to any signed-in session, so whoever
 * held an unlocked phone could set a new password without knowing the old one
 * and lock the owner out. A reset link is proof of the mailbox: Supabase marks
 * the session it creates with a `recovery` entry in the token's `amr` claim,
 * with the time the link was opened. Any other session is turned away here.
 *
 * This closes the path through the app's screen. A caller holding the raw
 * token can still call Auth directly; Supabase's "Secure password change"
 * setting is the server half (owner step 2b in the revision notes).
 */
export function isRecentRecoverySession(session, nowSeconds = Math.floor(Date.now() / 1000)) {
  const payload = jwtPayload(session?.access_token);
  const amr = payload?.amr;
  if (!Array.isArray(amr)) return false;
  const opened = amr
    .filter((entry) => entry && entry.method === 'recovery')
    .map((entry) => entry.timestamp)
    .filter((t) => typeof t === 'number' && Number.isFinite(t) && t > 0);
  if (!opened.length) return false;
  // Measured on the server's clock where possible: `iat` (when Auth issued
  // this token) against the time the link was opened, both server times. A
  // phone whose clock is minutes slow would otherwise turn every reset link
  // away. A session that has refreshed since carries a later iat, so a
  // recovery session kept for days still fails.
  const reference = typeof payload.iat === 'number' && Number.isFinite(payload.iat) ? payload.iat : nowSeconds;
  const age = reference - Math.max(...opened);
  return age >= -60 && age <= RECOVERY_WINDOW_MINUTES * 60;
}
