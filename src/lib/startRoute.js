// Where the splash screen sends someone, and when (app audit of 10 December
// 2026, finding 9).
//
// The splash used to decide after a fixed 2.5 seconds from `isAuthenticated`.
// That flag is false until the profile has loaded, and it stays false when
// the load fails on the network, because getMe() asks Auth (getUser), which
// answers "no user" when the request fails. On a slow connection a signed-in
// person therefore landed on /login.
//
// Now the splash waits for the profile load, up to a cap so a stalled network
// cannot hold it up, and decides from the session stored in this browser
// (getSession), the same signal RequireSession uses. The data stays protected
// by row-level security whatever this decides.
//
// Kept free of imports so the unit tests can load it in plain Node.

/** The splash is shown at least this long; its animation is built for it. */
export const SPLASH_MIN_MS = 2500;

/** After this long the splash stops waiting for the profile load. */
export const SPLASH_MAX_MS = 8000;

/**
 * @param {object} s
 * @param {boolean} s.minShown        SPLASH_MIN_MS has passed
 * @param {boolean} s.capReached      SPLASH_MAX_MS has passed
 * @param {boolean} s.profileLoading  the context is still loading the profile
 * @param {boolean | null} s.hasSession  whether this browser holds a session;
 *                                    null until it has been read
 * @returns {'/dashboard' | '/login' | null}  null means keep the splash up
 */
export function splashTarget({ minShown, capReached, profileLoading, hasSession }) {
  if (!minShown) return null;
  if (hasSession === null || hasSession === undefined) {
    // Reading the session normally takes no time at all; it waits on the
    // network only to refresh an expired token. At the cap, hand over to
    // /dashboard, where RequireSession finishes the same check.
    return capReached ? '/dashboard' : null;
  }
  if (profileLoading && !capReached) return null;
  return hasSession ? '/dashboard' : '/login';
}
