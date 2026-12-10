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
