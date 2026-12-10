// Sends a signed-in person who has not finished onboarding to the wizard.
//
// Every sign-in path ends on /dashboard: the password form, the Google
// redirect, the native deep-link callback, and the splash screen. Until
// 10 December 2026 nothing on that path checked onboarding_complete, so a
// person who confirmed their email by link and then signed in skipped the
// wizard entirely and met a profile of defaults.
//
// The redirect happens once per browser session and per account. Onboarding
// saves optimistically and reverts on a failed write, so a gate that fired on
// every visit would bounce someone whose save had failed straight back to
// step one, with their answers gone.

const KEY_PREFIX = 'gf_onboarding_prompted:';

/** True when the dashboard should hand over to /onboarding now. */
export function shouldOpenOnboarding({ loading, isAuthenticated, user }, storage) {
  if (loading || !isAuthenticated || !user?.id) return false;
  if (user.onboarding_complete) return false;
  try {
    if (storage?.getItem(KEY_PREFIX + user.id)) return false;
  } catch (_) { /* storage unavailable: still redirect, once per page load */ }
  return true;
}

/** Records that this session already offered the wizard to this account. */
export function markOnboardingOpened(userId, storage) {
  try {
    storage?.setItem(KEY_PREFIX + userId, '1');
  } catch (_) { /* private mode or quota: the redirect may repeat once */ }
}
