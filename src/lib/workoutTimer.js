// How many minutes a timed workout logs (app audit of 10 December 2026,
// finding 17).
//
// "Finish Early" used to log the whole planned duration, and its XP and
// coins: stopping a 60-minute session after 5 minutes logged 60. The owner
// decided on 11 December 2026 that it logs the time actually trained, in
// whole minutes. Below the minimum a workout may have (1 minute, the same in
// workoutDurationSchema and in log_workout), nothing is logged and the
// screen says so.
//
// Kept free of imports so the unit tests can load it in plain Node.

/**
 * Whole minutes trained since `startedAt`, never more than planned.
 * Reaching the end of the timer gives exactly the planned minutes.
 *
 * @param {number} startedAt   Date.now() when the timer started
 * @param {number} plannedMin  the validated planned duration
 * @param {number} now         Date.now()
 */
export function minutesTrained(startedAt, plannedMin, now = Date.now()) {
  const planned = Math.max(0, Math.floor(Number(plannedMin) || 0));
  const elapsed = Math.floor((now - startedAt) / 60_000);
  if (!Number.isFinite(elapsed)) return 0;
  return Math.max(0, Math.min(planned, elapsed));
}
