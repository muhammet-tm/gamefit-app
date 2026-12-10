// The low findings of the 10 December 2026 app audit, fixed on 11 December
// (branch fix/app-findings-2026-12-11). Each block names its finding. The
// browser behaviour is in tests/app-findings.spec.js; this file pins the
// rules, which are pure functions, and the wiring that keeps them in use.
//
// Run with: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SPLASH_MAX_MS, SPLASH_MIN_MS, splashTarget } from '../../src/lib/startRoute.js';

const source = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

/** The text from `start` up to the first `end` after it. */
const between = (text: string, start: string, end: string) => {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `could not find ${start}`);
  const to = text.indexOf(end, from + start.length);
  assert.ok(to > from, `could not find ${end} after ${start}`);
  return text.slice(from, to);
};

// ================================================= 9. signed-in users on /login

test('9: the splash waits for its minimum, the stored session and the profile load', () => {
  const base = { minShown: true, capReached: false, profileLoading: false, hasSession: true };
  assert.equal(splashTarget(base), '/dashboard');
  assert.equal(splashTarget({ ...base, hasSession: false }), '/login');
  // Not before the animation has had its time.
  assert.equal(splashTarget({ ...base, minShown: false }), null);
  assert.equal(splashTarget({ ...base, minShown: false, capReached: true }), null);
  // Not while the profile is still loading: the old rule decided here, from a
  // flag that was still false, and sent a signed-in person to /login.
  assert.equal(splashTarget({ ...base, profileLoading: true }), null);
  assert.equal(splashTarget({ ...base, profileLoading: true, hasSession: false }), null);
  // Not before the session has been read.
  assert.equal(splashTarget({ ...base, hasSession: null }), null);
});

test('9: a stalled network cannot hold the splash up, and the session decides, not the profile load', () => {
  const capped = { minShown: true, capReached: true, profileLoading: true };
  assert.equal(splashTarget({ ...capped, hasSession: true }), '/dashboard');
  assert.equal(splashTarget({ ...capped, hasSession: false }), '/login');
  // Session still unknown at the cap: RequireSession on /dashboard finishes the check.
  assert.equal(splashTarget({ ...capped, hasSession: null }), '/dashboard');
  // A profile load that failed on the network ends with loading false; the
  // stored session still says signed in.
  assert.equal(splashTarget({ minShown: true, capReached: false, profileLoading: false, hasSession: true }), '/dashboard');
  assert.equal(SPLASH_MIN_MS, 2500);
  assert.ok(SPLASH_MAX_MS > SPLASH_MIN_MS);
});

test('9: the splash reads the stored session and the profile load, not isAuthenticated', () => {
  const splash = source('src/pages/Splash.jsx');
  assert.match(splash, /supabase\.auth\.getSession\(\)/);
  assert.match(splash, /const \{ loading \} = useGameFit\(\);/);
  assert.doesNotMatch(splash, /navigate\(isAuthenticated/);
  assert.doesNotMatch(splash, /getUser\(|getMe\(/);
  assert.match(splash, /splashTarget\(\{ minShown, capReached, profileLoading: loading, hasSession \}\)/);
  assert.doesNotMatch(splash, /\}, 2500\);/, 'no fixed timer decides on its own');
});

test('9: /login sends a signed-in visitor on, except straight after a sign-out', () => {
  const login = source('src/pages/Login.jsx');
  const effect = between(login, 'const justSignedOut = location.state?.signedOut === true;', '}, []);');
  assert.match(effect, /if \(justSignedOut\) return undefined;/);
  assert.match(effect, /supabase\.auth\.getSession\(\)/);
  assert.match(effect, /if \(live && data\?\.session\) navigate\(returnTo, \{ replace: true \}\);/);
  assert.doesNotMatch(effect, /getUser\(|getMe\(/, 'an offline phone must not be treated as signed out');
  // The Profile sign-out does not wait for signOut() to finish, so it says so.
  const profile = source('src/pages/Profile.jsx');
  const logout = between(profile, 'const handleLogout = () => {', '\n  };');
  assert.match(logout, /navigate\('\/login', \{ replace: true, state: \{ signedOut: true \} \}\);/);
});

// ============================================================ 10. calorie goal

test('10: the calorie goal accepts what the database CHECK accepts, and says the range otherwise', async () => {
  const { calorieGoalSchema, CALORIE_GOAL_MIN, CALORIE_GOAL_MAX, validate } = await import('../../src/lib/validation.js');
  assert.equal(CALORIE_GOAL_MIN, 800);
  assert.equal(CALORIE_GOAL_MAX, 8000);
  // profiles.calorie_goal: check (calorie_goal between 800 and 8000).
  const schema = source('supabase/migrations/20260706120001_schema.sql');
  assert.match(schema, /calorie_goal integer check \(calorie_goal is null or calorie_goal between 800 and 8000\)/);
  assert.deepEqual(validate(calorieGoalSchema, '2200'), { ok: true, data: 2200 });
  for (const ok of [800, 8000, ' 1800 ']) assert.equal(validate(calorieGoalSchema, ok).ok, true, String(ok));
  for (const bad of [799, 8001, '500', 0, -1, 2000.5, 'abc']) {
    const res = validate(calorieGoalSchema, bad);
    assert.equal(res.ok, false, String(bad));
  }
  assert.equal(validate(calorieGoalSchema, 500).message, 'Set a goal between 800 and 8,000 kcal');
});

test('10: the Nutrition tab saves the goal through updateUser and reads it back from the profile', () => {
  const tab = source('src/components/gamefit/NutritionTab.jsx');
  // No private copy of the goal that a remount would reset.
  assert.doesNotMatch(tab, /useState\(user\.calorie_goal/);
  assert.doesNotMatch(tab, /setCalorieGoal/);
  assert.match(tab, /const calorieGoal = user\.calorie_goal \|\| DEFAULT_GOALS\.calories;/);
  // Not the raw profile write, and not a swallowed error.
  assert.doesNotMatch(tab, /updateProfile/);
  assert.doesNotMatch(tab, /calorie_goal[^\n]*\.catch\(\(\) => \{\}\)/);
  const save = between(tab, 'const saveGoal = async () => {', '\n  };');
  assert.match(save, /validate\(calorieGoalSchema, goalInput\)/);
  assert.match(save, /await updateUser\(\{ calorie_goal: res\.data \}\);/);
  assert.match(save, /setGoalError\('Your goal was not saved\. Check your connection and try again\.'\);/);
  assert.match(tab, /role="alert"[^>]*\n?[^>]*>\{goalError\}/);
});

// ======================================================== 11. monthly summary

test('11: only an answer for the month on screen is shown, and only a zero count reads as empty', async () => {
  const { monthlyView } = await import('../../src/lib/monthlySummary.js');
  const dec = { month: 12, year: 2026 };
  const counted = (n: number) => ({ stats: { totalWorkouts: n } });
  assert.equal(monthlyView(dec, null), 'loading');
  assert.equal(monthlyView(dec, { month: 12, year: 2026, stats: counted(3) }), 'stats');
  assert.equal(monthlyView(dec, { month: 12, year: 2026, stats: counted(0) }), 'empty');
  // November's answer under December's name: the old screen showed it.
  assert.equal(monthlyView(dec, { month: 11, year: 2026, stats: counted(3) }), 'loading');
  assert.equal(monthlyView(dec, { month: 12, year: 2025, stats: counted(3) }), 'loading');
  // A failure is a failure, not "No workouts".
  assert.equal(monthlyView(dec, { month: 12, year: 2026, error: true }), 'error');
  assert.equal(monthlyView(dec, { month: 12, year: 2026, stats: null }), 'error');
  assert.equal(monthlyView(dec, { month: 12, year: 2026, stats: {} }), 'error');
});

test('11: the screen labels each answer with its month and lets only the newest request answer', () => {
  const page = source('src/pages/MonthlySummary.jsx');
  assert.doesNotMatch(page, /setStats\(/, 'no unlabelled stats value');
  assert.match(page, /if \(request === latest\.current\) setAnswer\(\{ month, year, stats: res \}\);/);
  assert.match(page, /if \(request === latest\.current\) setAnswer\(\{ month, year, error: true \}\);/);
  assert.match(page, /const view = monthlyView\(\{ month, year \}, answer\);/);
  assert.match(page, /view === 'error' \?/);
  assert.match(page, /Try again/);
});

// ================================================================ 13. this week

test('13: the Dubai week starts on Monday 00:00 Dubai time, which is Sunday 20:00 UTC', async () => {
  const { dubaiWeekStart } = await import('../../src/lib/activityDay.js');
  // Thursday 11 December 2026, midday in Dubai.
  assert.equal(dubaiWeekStart(new Date('2026-12-11T08:00:00Z')).toISOString(), '2026-12-06T20:00:00.000Z');
  // Monday 00:30 in Dubai is still Sunday in UTC, and already the new week.
  assert.equal(dubaiWeekStart(new Date('2026-12-06T20:30:00Z')).toISOString(), '2026-12-06T20:00:00.000Z');
  // Sunday 23:59 in Dubai belongs to the week before.
  assert.equal(dubaiWeekStart(new Date('2026-12-06T19:59:00Z')).toISOString(), '2026-11-29T20:00:00.000Z');
  // Across a month and a year.
  assert.equal(dubaiWeekStart(new Date('2027-01-01T10:00:00Z')).toISOString(), '2026-12-27T20:00:00.000Z');
});

test('13: "This week" counts training days since Monday, not workouts in a rolling 7 days', async () => {
  const { trainingDaysThisWeek } = await import('../../src/lib/activityDay.js');
  const now = new Date('2026-12-11T08:00:00Z'); // Thursday in Dubai
  assert.equal(trainingDaysThisWeek([], now), 0);
  // Two workouts on Tuesday (Dubai) are one training day.
  assert.equal(trainingDaysThisWeek(['2026-12-08T05:00:00Z', '2026-12-08T15:00:00Z'], now), 1);
  // 21:00 UTC on Tuesday is already Wednesday in Dubai: two days.
  assert.equal(trainingDaysThisWeek(['2026-12-08T05:00:00Z', '2026-12-08T21:00:00Z'], now), 2);
  // Last Saturday and Sunday (Dubai) are inside a rolling 7 days but not this week.
  assert.equal(trainingDaysThisWeek(['2026-12-05T10:00:00Z', '2026-12-06T19:00:00Z'], now), 0);
  // Monday 00:10 Dubai counts; Sunday 23:50 Dubai does not.
  assert.equal(trainingDaysThisWeek(['2026-12-06T20:10:00Z', '2026-12-06T19:50:00Z'], now), 1);
  assert.equal(trainingDaysThisWeek([null, 'not a date'] as unknown as string[], now), 0);
});

test('13: a full page whose oldest row is this week asks for the rest of the week', async () => {
  const { pageCoversWeek } = await import('../../src/lib/activityDay.js');
  const now = new Date('2026-12-11T08:00:00Z');
  const thisWeek = Array.from({ length: 20 }, () => '2026-12-10T06:00:00Z');
  assert.equal(pageCoversWeek(thisWeek.slice(0, 19), 20, now), true, 'fewer rows than asked for: that is all of them');
  assert.equal(pageCoversWeek(thisWeek, 20, now), false, 'a full page inside the week may be missing older rows');
  assert.equal(pageCoversWeek([...thisWeek.slice(0, 19), '2026-12-01T06:00:00Z'], 20, now), true);
});

test('13: logging a second workout on the same Dubai day adds no training day', async () => {
  const { addTrainingDay } = await import('../../src/lib/activityDay.js');
  const now = new Date('2026-12-11T08:00:00Z'); // 2026-12-11 in Dubai
  assert.equal(addTrainingDay(2, '2026-12-11', now), 2);
  assert.equal(addTrainingDay(2, '2026-12-10', now), 3);
  assert.equal(addTrainingDay(0, null, now), 1);
  assert.equal(addTrainingDay(undefined, null, now), 1);
});

test('13: the context counts through the week rule, both on load and when a workout is logged', () => {
  const ctx = source('src/lib/GameFitContext.jsx');
  assert.doesNotMatch(ctx, /7 \* 24 \* 60 \* 60 \* 1000/, 'no rolling seven days');
  assert.match(ctx, /const weeklyCount = await trainingDaysForWeek\(me\.id, rows, 20\);\s*\n\s*if \(stale\(\)\) return;/);
  assert.match(ctx, /weekly_workout_count: addTrainingDay\(prev\.weekly_workout_count, prev\.last_workout_day\),/);
  // The page size passed matches the query it describes.
  assert.match(ctx, /\.order\('created_at', \{ ascending: false \}\)\.limit\(20\)/);
  const loader = source('src/lib/weekTraining.js');
  assert.match(loader, /\.eq\('user_id', userId\)/);
  assert.match(loader, /\.gte\('created_at', dubaiWeekStart\(now\)\.toISOString\(\)\)/);
});

// ======================================================= 14. weekly Top N%

test('14: the weekly "Top N%" divides by the total that came with the weekly answer', () => {
  const page = source('src/pages/Leaderboard.jsx');
  // The share uses the answer for the board and period on screen ...
  assert.match(page, /const topPct = myEntry && fresh && data\.total_players > 0\s*\n\s*\? Math\.max\(1, Math\.round\(\(myEntry\.rank \/ data\.total_players\) \* 100\)\)/);
  assert.match(page, /total_players: res\?\.total_players \|\| 0,/);
  // ... and the server now sends the weekly count for the weekly board
  // (tests/unit/weekly-board-sql.test.mjs runs it).
  const sql = source('supabase/migrations/20261211150001_weekly_board_total.sql');
  assert.match(sql, /'total_players', coalesce\(v_total, 0\)/);
});

// ============================================== 15. missing from the boards

test('15: the dashboard keeps sending an unfinished account to onboarding, but not on a failed profile load', async () => {
  const { shouldOpenOnboarding } = await import('../../src/lib/onboardingGate.js');
  const user = { id: 'u1', onboarding_complete: false, joined_at: '2026-12-01T00:00:00Z' };
  const state = { loading: false, isAuthenticated: true, user };
  assert.equal(shouldOpenOnboarding(state), true);
  assert.equal(shouldOpenOnboarding(state), true, 'no once-per-session memory');
  assert.equal(shouldOpenOnboarding({ ...state, user: { ...user, joined_at: null } }), false);
  assert.equal(shouldOpenOnboarding({ ...state, user: { ...user, onboarding_complete: true } }), false);
  const dashboard = source('src/pages/Dashboard.jsx');
  assert.doesNotMatch(dashboard, /markOnboardingOpened|sessionStorage/);
  assert.match(dashboard, /if \(!shouldOpenOnboarding\(\{ loading, isAuthenticated, user \}\)\) return;/);
});

test('15: a failed onboarding save is said, and the wizard stays on its last step', () => {
  const page = source('src/pages/Onboarding.jsx');
  const save = between(page, 'const saveProfile = async () => {', '\n  };');
  assert.match(save, /await updateUser\(profileData\);\s*\n\s*return true;/);
  assert.match(save, /catch \(_\) \{\s*\n\s*return false;/);
  assert.doesNotMatch(save, /keep going/);
  const finish = between(page, 'const finish = async () => {', '\n  };');
  assert.match(finish, /if \(!saved\) \{\s*\n\s*setSaveError\(SAVE_FAILED\);\s*\n\s*return;\s*\n\s*\}\s*\n\s*navigate\('\/dashboard', \{ replace: true \}\);/);
  const strava = between(page, 'const connectStrava = async () => {', '\n  };');
  assert.match(strava, /if \(!\(await saveProfile\(\)\)\) \{/);
  assert.match(page, /<p role="alert"[^>]*>\s*\n?\s*\{saveError\}/);
});

test('15: the leaderboard says why the player is missing from the global board', async () => {
  const { boardAbsence, ABSENCE_COPY } = await import('../../src/lib/leaderboardView.js');
  const done = { onboarding_complete: true, joined_at: '2026-12-01T00:00:00Z' };
  const open = { onboarding_complete: false, joined_at: '2026-12-01T00:00:00Z' };
  const base = { view: 'global', scope: 'alltime', settled: true, me: null, entriesCount: 12, user: done };
  assert.equal(boardAbsence(base), 'alltime');
  assert.equal(boardAbsence({ ...base, scope: 'weekly' }), 'weekly');
  assert.equal(boardAbsence({ ...base, user: open }), 'onboarding');
  assert.equal(boardAbsence({ ...base, user: open, scope: 'weekly', entriesCount: 0 }), 'onboarding');
  // Nothing to explain: on the board, or on the friends board, or not loaded yet.
  assert.equal(boardAbsence({ ...base, me: { rank: 3 } }), null);
  assert.equal(boardAbsence({ ...base, view: 'friends' }), null);
  assert.equal(boardAbsence({ ...base, settled: false }), null);
  // An empty board already says "log a workout".
  assert.equal(boardAbsence({ ...base, entriesCount: 0 }), null);
  // A profile that did not load proves nothing about onboarding.
  assert.equal(boardAbsence({ ...base, user: { onboarding_complete: false, joined_at: null } }), null);
  assert.equal(ABSENCE_COPY.onboarding.action, 'Finish setting up');
  const page = source('src/pages/Leaderboard.jsx');
  assert.match(page, /boardAbsence\(\{ view, scope, settled: !showLoading && !error, me: myEntry, entriesCount: entries\.length, user \}\)/);
  assert.match(page, /<Link to="\/onboarding"/);
});

// ================================================================ 16. theme

test('16: the stored choice wins, then a profile saying light, then the device setting', async () => {
  const { initialTheme, themeAfterLoad } = await import('../../src/lib/theme.js');
  assert.equal(initialTheme({ stored: 'light', prefersDark: true }), 'light');
  assert.equal(initialTheme({ stored: null, prefersDark: true }), 'dark');
  assert.equal(initialTheme({ stored: null, prefersDark: false }), 'light');
  assert.equal(initialTheme({ stored: 'purple', prefersDark: undefined }), 'dark');

  assert.equal(themeAfterLoad({ stored: 'dark', profileTheme: 'light', current: 'dark' }), 'dark');
  // A light choice made on another device.
  assert.equal(themeAfterLoad({ stored: null, profileTheme: 'light', current: 'dark' }), 'light');
  // 'dark' is also the column default, so it does not overrule the device.
  assert.equal(themeAfterLoad({ stored: null, profileTheme: 'dark', current: 'light' }), 'light');
  assert.equal(themeAfterLoad({ stored: null, profileTheme: undefined, current: 'dark' }), 'dark');
});

test('16: the stored theme survives a broken or odd storage', async () => {
  const { readStoredTheme, storeTheme, THEME_KEY } = await import('../../src/lib/theme.js');
  const items = new Map<string, string>();
  const storage = { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => { items.set(k, v); } };
  assert.equal(readStoredTheme(storage), null);
  storeTheme(storage, 'light');
  assert.equal(items.get(THEME_KEY), 'light');
  assert.equal(readStoredTheme(storage), 'light');
  storeTheme(storage, 'sepia');
  assert.equal(readStoredTheme(storage), 'light', 'only dark or light is stored');
  items.set(THEME_KEY, 'sepia');
  assert.equal(readStoredTheme(storage), null);
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.equal(readStoredTheme(broken), null);
  assert.doesNotThrow(() => storeTheme(broken, 'dark'));
  assert.equal(readStoredTheme(null), null);
});

test('16: the switch stores the choice and writes it to the profile', () => {
  const ctx = source('src/lib/GameFitContext.jsx');
  const toggle = between(ctx, 'const toggleTheme = useCallback(() => {', '}, [theme, isAuthenticated]);');
  assert.match(toggle, /storeTheme\(deviceStorage\(\), next\);/);
  assert.match(toggle, /updateProfile\(\{ theme_preference: next \}\)/);
  assert.doesNotMatch(toggle, /\.catch\(\(\) => \{\}\)/, 'a failed write is logged, not swallowed');
  assert.match(ctx, /initialTheme\(\{\s*\n\s*stored: readStoredTheme\(deviceStorage\(\)\),/);
  assert.match(ctx, /setTheme\(t => themeAfterLoad\(\{/);
});

// ============================================================ 17. Finish Early

test('17: a workout logs the whole minutes trained, and the planned time when the timer runs out', async () => {
  const { minutesTrained } = await import('../../src/lib/workoutTimer.js');
  const start = 1_765_440_000_000;
  const min = 60_000;
  assert.equal(minutesTrained(start, 60, start + 5 * min + 59_000), 5, 'whole minutes, rounded down');
  assert.equal(minutesTrained(start, 60, start + 60 * min), 60, 'the timer ran out');
  assert.equal(minutesTrained(start, 60, start + 90 * min), 60, 'never more than planned (a phone asleep past the end)');
  assert.equal(minutesTrained(start, 60, start + 59_999), 0);
  assert.equal(minutesTrained(start, 60, start - 5 * min), 0, 'a clock set back is not negative time');
  assert.equal(minutesTrained(Number.NaN, 60, start), 0);
});

test('17: Finish Early below the shortest workout logs nothing and says so', async () => {
  const { validate, workoutDurationSchema } = await import('../../src/lib/validation.js');
  // The same minimum the server's log_workout applies (1 to 600 minutes).
  assert.equal(validate(workoutDurationSchema, 0).ok, false);
  assert.equal(validate(workoutDurationSchema, 1).ok, true);
  const train = source('src/pages/Train.jsx');
  const early = between(train, 'const finishEarly = () => {', '\n  };');
  assert.match(early, /validate\(workoutDurationSchema, minutesTrained\(startedAtRef\.current, plannedRef\.current\)\)/);
  assert.match(early, /setEarlyNote\(`\$\{check\.message\}\. Keep going, or cancel\.`\);\s*\n\s*return;/);
  assert.match(early, /finishWorkout\(\);/);
  assert.match(train, /<button onClick=\{finishEarly\}/);
  // The completion screen shows what was logged.
  assert.match(train, /duration=\{confirmed\?\.duration_min \?\? xpGain\.minutes\}/);
  assert.doesNotMatch(train, /duration=\{activeDuration\}/);
  const finish = between(train, 'const finishWorkout = () => {', '\n  };');
  assert.match(finish, /const xp = calcXP\(minutes, intensity\);/);
});

// ================================================== 7. calendar in Dubai days

test('7: the calendar month runs from Dubai midnight to Dubai midnight', async () => {
  const { dubaiMonthWindow, dubaiToday, monthGrid } = await import('../../src/lib/streakCalendar.js');
  const [start, end] = dubaiMonthWindow(2026, 11); // December 2026
  assert.equal(start.toISOString(), '2026-11-30T20:00:00.000Z');
  assert.equal(end.toISOString(), '2026-12-31T20:00:00.000Z');
  // 21:00 UTC on 30 November is already 1 December in Dubai.
  assert.deepEqual(dubaiToday(new Date('2026-11-30T21:00:00Z')), { year: 2026, month: 11, day: 1 });
  assert.deepEqual(dubaiToday(new Date('2026-11-30T19:59:00Z')), { year: 2026, month: 10, day: 30 });
  assert.deepEqual(monthGrid(2026, 11), { daysInMonth: 31, firstWeekday: 1, label: 'December 2026' });
  assert.equal(monthGrid(2028, 1).daysInMonth, 29);
});

test('7: a workout lights the Dubai day the server counted, not the device\'s', async () => {
  const { activeDubaiDays } = await import('../../src/lib/streakCalendar.js');
  const days = activeDubaiDays([
    '2026-12-04T21:30:00Z', // 01:30 on 5 December in Dubai (the 4th in UTC and in London)
    '2026-12-10T19:00:00Z', // 23:00 on 10 December in Dubai
    '2026-11-30T20:30:00Z', // 00:30 on 1 December in Dubai
    '2026-12-31T20:30:00Z', // 1 January 2027 in Dubai: not this month
    'not a date',
  ], 2026, 11);
  assert.deepEqual([...days].sort((a, b) => a - b), [1, 5, 10]);
});

test('7: the month arrows stop at the current Dubai month', async () => {
  const { shiftMonth } = await import('../../src/lib/streakCalendar.js');
  const now = new Date('2026-12-11T08:00:00Z');
  assert.deepEqual(shiftMonth({ year: 2026, month: 11 }, 1, now), { year: 2026, month: 11 });
  assert.deepEqual(shiftMonth({ year: 2026, month: 11 }, -1, now), { year: 2026, month: 10 });
  assert.deepEqual(shiftMonth({ year: 2026, month: 0 }, -1, now), { year: 2025, month: 11 });
  assert.deepEqual(shiftMonth({ year: 2026, month: 10 }, 1, now), { year: 2026, month: 11 });
  // At 21:00 UTC on 31 December it is already January in Dubai.
  assert.deepEqual(shiftMonth({ year: 2026, month: 11 }, 1, new Date('2026-12-31T21:00:00Z')), { year: 2027, month: 0 });
});

test('7: the calendar and the coach read Dubai days, not the device\'s', () => {
  const cal = source('src/components/gamefit/StreakCalendar.jsx');
  assert.doesNotMatch(cal, /getDate\(\)|getMonth\(\)|getFullYear\(\)|getDay\(\)/, 'no device-time-zone calendar fields');
  assert.match(cal, /dubaiMonthWindow\(view\.year, view\.month\)/);
  assert.match(cal, /activeDubaiDays\(/);
  const coach = source('src/lib/coach.js');
  assert.doesNotMatch(coach, /getHours\(\)|getDate\(\)/);
  assert.match(coach, /ends at midnight UAE time/);
});
