// What the Monthly Summary shows for the month on screen (app audit of 10
// December 2026, finding 11).
//
// The screen used to keep one `stats` value and replace it when an answer
// arrived. A failed fetch left the previous month's figures on screen under
// the new month's name; a failed first load read as "No workouts logged";
// and with quick taps through the months an older answer that arrived last
// replaced the newer one.
//
// Now every answer carries the month it is for, and the screen only shows an
// answer for the month it is on. "No workouts" is said only when the server
// answered with a count of zero.
//
// Kept free of imports so the unit tests can load it in plain Node.

/**
 * @param {{ month: number, year: number }} shown  the month on screen
 * @param {null | { month: number, year: number, error?: boolean, stats?: any }} answer
 *        the latest answer the screen accepted
 * @returns {'loading' | 'error' | 'empty' | 'stats'}
 */
export function monthlyView(shown, answer) {
  if (!answer || answer.month !== shown.month || answer.year !== shown.year) return 'loading';
  if (answer.error) return 'error';
  const total = answer.stats?.stats?.totalWorkouts;
  // get_monthly_stats always returns its stats object; anything else is not
  // an answer to trust, and must not read as an empty month.
  if (typeof total !== 'number') return 'error';
  return total === 0 ? 'empty' : 'stats';
}
