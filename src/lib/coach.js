import { dubaiDay, dubaiHour } from './activityDay.js';

// The AI coach's identity, in one place. The coach is the pup: the same name
// is used in the chat, onboarding, notifications, legal pages and the
// server prompt (supabase/functions/_shared/coach.ts keeps its own copy,
// because Edge Functions cannot import from src/). Owner's pick on
// 2026-11-15; it was "Coach G" before. The Edge Function folder is still
// named coach-g: that is an endpoint path, not something people see.
export const COACH_NAME = 'Coach Gus';

/** The turns the coach function reads; equal to HISTORY_WINDOW on the server (pinned by a unit test). */
export const COACH_HISTORY_WINDOW = 20;

/**
 * The conversation as it is sent to the coach function.
 *
 * The server keeps no chat history; the screen does, and sends it back with
 * each question. A coach turn is only believed if it carries the tag the
 * server issued with that answer (see supabase/functions/_shared/
 * history-tag.ts), so the tag travels with the turn, untouched, next to the
 * text exactly as it was received.
 *
 * Turns the app wrote itself (the greeting, an error message) are marked
 * `local` and left out: the model never said them, and without a tag the
 * server would drop them anyway. A coach turn from before tags existed has
 * no tag and is dropped by the server, so an old conversation simply
 * continues without the coach's earlier answers.
 *
 * Only the last COACH_HISTORY_WINDOW turns are sent: the server reads no
 * further back (HISTORY_WINDOW in supabase/functions/_shared/history-tag.ts),
 * and since 1 December 2026 it refuses a body over 256 KB, which a long
 * conversation sent whole could pass (final audit, the open item on the
 * request size).
 *
 * @param {Array<{ role: string, content: string, tag?: string, local?: boolean }>} messages
 * @returns {Array<{ role: string, content: string, tag?: string }>}
 */
export function toCoachHistory(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((m) => m && !m.local && typeof m.content === 'string' && m.content.length > 0)
    .slice(-COACH_HISTORY_WINDOW)
    .map((m) => (m.role === 'user'
      ? { role: 'user', content: m.content }
      : { role: m.role, content: m.content, ...(typeof m.tag === 'string' ? { tag: m.tag } : {}) }));
}

/**
 * What the coach says on Home, from the player's state. Pure, so it can be
 * tested. Order matters: rest beats everything, then today's workout, then a
 * streak about to break.
 *
 * @returns {{ pose: string, line: string, action: 'train' | 'coach' | null }}
 */
export function coachMoment(user, now = new Date()) {
  const goal = Number(user?.weekly_goal) || 3;
  const week = Number(user?.weekly_workout_count) || 0;
  const streak = Number(user?.current_streak) || 0;
  const last = user?.last_workout_date ? new Date(user.last_workout_date) : null;
  // Days and the evening are Dubai's, the calendar the server counts the
  // streak in (app audit of 10 December 2026, finding 7). The device's own
  // midnight is not when the streak ends for anyone outside UTC+4.
  const today = last && dubaiDay(last) === dubaiDay(now);

  if (!last) {
    return { pose: 'wave', line: 'Log your first workout and your streak starts today.', action: 'train' };
  }
  if (today && week >= goal) {
    return { pose: 'cheer', line: `Weekly target hit: ${week} of ${goal}. Enjoy the rest days.`, action: null };
  }
  if (today) {
    return { pose: 'thumbsUp', line: 'Workout logged. Recovery starts now, so drink some water.', action: null };
  }
  if (week >= goal) {
    return { pose: 'sleep', line: 'Rest day. You already hit this week’s target.', action: null };
  }
  if (streak > 0 && dubaiHour(now) >= 18) {
    return { pose: 'worried', line: `Your ${streak}-day streak ends at midnight UAE time. Ten minutes keeps it alive.`, action: 'train' };
  }
  const left = goal - week;
  return {
    pose: 'point',
    line: left === 1 ? 'One more workout hits this week’s target.' : `${left} workouts to this week’s target. Ready when you are.`,
    action: 'train',
  };
}

/**
 * What the coach says on the workout-complete screen. Pure, like coachMoment.
 * A badge outranks a near rank-up, which outranks the streak, because the
 * rarer event is the one worth naming.
 *
 * @param {{ saveError?: string, streak?: number, badge?: string,
 *           nextRank?: string, toGo?: number, near?: boolean }} s
 * @returns {{ pose: string, line: string }}
 */
export function completionLine({ saveError, streak = 0, badge, nextRank, toGo = 0, near = false } = {}) {
  if (saveError) {
    return { pose: 'sad', line: 'That one did not save. Try again in a moment.' };
  }
  if (badge) {
    return { pose: 'cheer', line: `New badge: ${badge}. That one took real work.` };
  }
  if (near && nextRank && toGo > 0) {
    return { pose: 'point', line: `${toGo.toLocaleString()} XP to ${nextRank}. You are close.` };
  }
  if (streak >= 2) {
    return { pose: 'fistPump', line: `${streak} days in a row. Same time tomorrow?` };
  }
  return { pose: 'thumbsUp', line: 'Day one of your streak. Come back tomorrow to make it two.' };
}
