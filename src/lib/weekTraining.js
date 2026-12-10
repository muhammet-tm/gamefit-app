// Loads the workouts needed to count "This week" on the dashboard. The rule
// itself (training days in the current Dubai week) is in activityDay.js,
// which is import-free and unit-tested; this file is only the database read.
import { supabase } from '@/api/supabase';
import { dubaiWeekStart, pageCoversWeek, trainingDaysThisWeek } from '@/lib/activityDay';

// log_workout accepts at most 10 workouts a Dubai day, so a week holds 70.
const MOST_IN_A_WEEK = 70;

/**
 * @param {string} userId
 * @param {Array<{ created_at: string }>} recentRows  the newest workouts, newest first
 * @param {number} pageSize  how many rows were asked for, so a full page can be told apart
 * @returns {Promise<number>}  training days this week
 */
export async function trainingDaysForWeek(userId, recentRows, pageSize, now = new Date()) {
  const times = (recentRows ?? []).map((w) => w.created_at);
  if (!userId || pageCoversWeek(times, pageSize, now)) return trainingDaysThisWeek(times, now);
  try {
    const { data, error } = await supabase.from('workouts').select('created_at')
      .eq('user_id', userId)
      .gte('created_at', dubaiWeekStart(now).toISOString())
      .order('created_at', { ascending: false })
      .limit(MOST_IN_A_WEEK);
    if (error || !Array.isArray(data)) return trainingDaysThisWeek(times, now);
    return trainingDaysThisWeek(data.map((w) => w.created_at), now);
  } catch {
    // The page alone is a lower bound, which is better than nothing.
    return trainingDaysThisWeek(times, now);
  }
}
