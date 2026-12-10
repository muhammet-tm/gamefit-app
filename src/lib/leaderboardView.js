// Why the signed-in player is missing from the global board, so the screen
// can say so (app audit of 10 December 2026, finding 15).
//
// get_leaderboard() ranks only players who finished onboarding, and the
// weekly board only those with a workout since Monday (Dubai time). A player
// outside those sets got no row, no pinned rank and no explanation, which
// read as a broken board. The exclusion itself is deliberate and stays: an
// unfinished profile has no name or avatar chosen yet.
//
// Kept free of imports so the unit tests can load it in plain Node.

/**
 * @param {object} s
 * @param {'global' | 'friends'} s.view
 * @param {'alltime' | 'weekly'} s.scope
 * @param {boolean} s.settled  the answer on screen is for this board and period,
 *                             and it neither failed nor is still loading
 * @param {object | null} s.me  the player's entry in that answer
 * @param {number} s.entriesCount  rows on that board; an empty board already
 *                             says "log a workout", so only the onboarding
 *                             reason is added to it
 * @param {object} s.user       the signed-in profile from the context
 * @returns {null | 'onboarding' | 'weekly' | 'alltime'}
 */
export function boardAbsence({ view, scope, settled, me, entriesCount, user }) {
  // The friends board always includes the player.
  if (view !== 'global' || !settled || me) return null;
  // joined_at is the profile row's created_at: without it the profile did not
  // load, and onboarding_complete is only the default false.
  if (!user?.joined_at) return null;
  if (!user.onboarding_complete) return 'onboarding';
  if (!entriesCount) return null;
  return scope === 'weekly' ? 'weekly' : 'alltime';
}

/** The words for each reason. */
export const ABSENCE_COPY = {
  onboarding: {
    title: 'You are not on the board yet',
    body: 'The leaderboard shows players who have finished setting up their profile. It takes about a minute.',
    action: 'Finish setting up',
  },
  weekly: {
    title: 'You are not on this week\'s board yet',
    body: 'Log a workout this week to join it. The board starts again every Monday, UAE time.',
  },
  alltime: {
    title: 'You are not on the board yet',
    body: 'Log your first workout to earn XP and join it.',
  },
};
