// Which bottom-navigation tab a path belongs to.
//
// Kept free of imports so tests/unit/tab-routes.test.mjs can load it in plain
// Node. The provider in TabStackNavigation.jsx reads it on every route change.

/** The tabs in the bottom navigation, by the first segment of their path. */
export const NAV_TABS = ['dashboard', 'train', 'coach', 'avatar', 'profile'];

/**
 * The tab a path belongs to, or null when it belongs to none.
 *
 * '/train' and '/train/anything' are the Train tab. '/leaderboard',
 * '/premium', '/monthly-summary' and every other path that is not one of the
 * five tabs return null, so the caller keeps whichever tab was active before
 * (those screens are opened from a tab, and the tab they came from stays lit).
 *
 * @param {string} pathname  location.pathname, e.g. '/coach'
 * @returns {string | null}
 */
export function tabForPath(pathname) {
  if (typeof pathname !== 'string') return null;
  const first = pathname.split(/[?#]/)[0].split('/').filter(Boolean)[0];
  return first && NAV_TABS.includes(first) ? first : null;
}
