// Sends a signed-in person who has not finished onboarding to the wizard.
//
// Every sign-in path ends on /dashboard: the password form, the Google
// redirect, the native deep-link callback, and the splash screen. Until
// 10 December 2026 nothing on that path checked onboarding_complete, so a
// person who confirmed their email by link and then signed in skipped the
// wizard entirely and met a profile of defaults.
//
// The redirect happens on every visit to the dashboard until onboarding is
// complete (app audit of 10 December 2026, finding 15). It used to happen
// once per browser session, because the wizard swallowed a failed save and
// went on to the dashboard: a gate that fired every time would have sent the
// person back to step one with their answers gone. The wizard now stays on
// its last step, with the answers, until the save succeeds, so the once-only
// rule only served to leave an unfinished account off the global and weekly
// boards (which rank onboarded players only) for the rest of the session.

/** True when the dashboard should hand over to /onboarding now. */
export function shouldOpenOnboarding({ loading, isAuthenticated, user }) {
  if (loading || !isAuthenticated || !user?.id) return false;
  // joined_at is the profile row's created_at, which is never null. Without
  // it the profile did not load, and a profile that did not load says
  // nothing about onboarding: an onboarded player must not be sent to the
  // wizard, whose last step would overwrite their answers.
  if (!user.joined_at) return false;
  return !user.onboarding_complete;
}
