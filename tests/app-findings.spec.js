import { test, expect, waitForCaptcha } from './fixtures.js';
import { dubaiWeekStart } from '../src/lib/activityDay.js';

/**
 * The low findings of the 10 December 2026 app audit, fixed on 11 December.
 * Each describe block names its finding; the rules themselves are pinned in
 * tests/unit/app-findings-2026-12-11.test.ts.
 *
 * Nothing here reaches the real project. Every Supabase call is answered by
 * the stub below, and the signed-in tests put a stub session in the browser's
 * storage (or sign in through the form against the stub). Playwright does not
 * intercept cross-origin calls in WebKit, so the stubbed tests run in
 * Chromium only, as in tests/friends.spec.js.
 */

const USER_ID = '00000000-0000-4000-8000-0000000000dd';
const EMAIL = 'stub-findings@example.test';

/** A JWT-shaped session, valid for an hour from `nowMs` (the page's clock). */
function fakeSession(nowMs = Date.now()) {
  const now = Math.floor(nowMs / 1000);
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL,
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: new Date().toISOString(),
  };
  return {
    access_token: [b64({ alg: 'HS256', typ: 'JWT' }),
      b64({ sub: USER_ID, role: 'authenticated', aud: 'authenticated', exp: now + 3600, iat: now }), 'stub-signature'].join('.'),
    token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'stub-refresh-token', user,
  };
}

const PROFILE = {
  id: USER_ID, email: EMAIL, first_name: 'Stub', last_name: 'Findings', onboarding_complete: true,
  role: 'user', account_type: 'regular', total_xp: 540, current_level: 2, total_coins_earned: 0, total_coins_spent: 0,
  current_streak: 0, best_streak: 0, last_workout_day: null, badges: [], owned_accessories: [], connected_apps: [],
  weekly_goal: 3, theme_preference: 'dark', calorie_goal: null,
  // Current shape, so the one-time avatar migration (a profile write) does not run.
  avatar_config: { version: 3, class: 'warrior', body: 'male', skin_tone: 'tan', hair: 'short_black' },
  created_at: '2026-11-01T00:00:00Z',
};

const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * A stand-in for the project. `opts` changes one answer at a time:
 *   profile       fields over PROFILE
 *   userDelayMs   how long GET /auth/v1/user takes
 *   userFails     GET /auth/v1/user fails on the network
 *   logoutDelayMs how long the sign-out call takes
 *   profileWrite  status for a profile PATCH (default 204)
 *   workouts      rows for any GET of /rest/v1/workouts, or (url) => rows
 *   rpc           { name: (body) => [status, answer] | answer }
 *   nowMs         the page's clock, when a test installs a fixed one
 * `seen` records what the page sent.
 */
async function stubSupabase(page, opts = {}) {
  const session = fakeSession(opts.nowMs);
  const seen = { token: 0, writes: [], profilePatches: [], rpc: [] };
  await page.route(/\/(rest|auth|functions|storage)\/v1\//, (route) => {
    const r = route.request();
    if (r.method() !== 'GET' && r.method() !== 'HEAD') seen.writes.push(`${r.method()} ${new URL(r.url()).pathname}`);
    return route.fulfill(json([]));
  });
  await page.route(/\/auth\/v1\/token/, (route) => { seen.token += 1; return route.fulfill(json(session)); });
  await page.route(/\/auth\/v1\/logout/, async (route) => {
    if (opts.logoutDelayMs) await wait(opts.logoutDelayMs);
    return route.fulfill({ status: 204, body: '' });
  });
  await page.route(/\/auth\/v1\/user/, async (route) => {
    if (opts.userDelayMs) await wait(opts.userDelayMs);
    if (opts.userFails) return route.abort('failed');
    return route.fulfill(json(session.user));
  });
  await page.route(/\/rest\/v1\/rpc\/record_app_open/, (route) => route.fulfill(json('2026-12-11')));
  await page.route(/\/rest\/v1\/profiles/, (route) => {
    const r = route.request();
    if (r.method() === 'PATCH') {
      seen.profilePatches.push(r.postDataJSON());
      const status = opts.profileWrite ?? 204;
      return route.fulfill(status === 204
        ? { status, body: '' }
        : json({ code: '23514', details: null, hint: null, message: 'write refused by the stub' }, status));
    }
    return route.fulfill(json({ ...PROFILE, ...opts.profile }));
  });
  await page.route(/\/rest\/v1\/workouts/, (route) => {
    const rows = opts.workouts;
    return route.fulfill(json(typeof rows === 'function' ? rows(new URL(route.request().url())) : (rows ?? [])));
  });
  for (const [name, answer] of Object.entries(opts.rpc ?? {})) {
    await page.route(new RegExp(`/rest/v1/rpc/${name}(\\?|$)`), async (route) => {
      const body = route.request().postDataJSON();
      seen.rpc.push({ name, body });
      const out = await answer(body);
      const [status, payload] = Array.isArray(out) ? out : [200, out];
      return route.fulfill(json(payload, status));
    });
  }
  return seen;
}

/** Put the stub session in this browser's storage, as if signed in earlier. */
async function plantSession(page, nowMs = Date.now()) {
  await page.addInitScript((stored) => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function getItem(key) {
      const own = read.call(this, key);
      return own === null && /^sb-[a-z0-9]+-auth-token$/.test(String(key)) ? stored : own;
    };
  }, JSON.stringify(fakeSession(nowMs)));
}

async function signIn(page, seen) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email address' }).fill(EMAIL);
  await page.getByLabel('Password', { exact: true }).fill('not-a-real-password');
  await waitForCaptcha(page);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
  expect(seen.token, 'the sign-in call escaped to the real Supabase project').toBeGreaterThan(0);
}

const path = (page) => new URL(page.url()).pathname;

test.skip(({ browserName }) => browserName === 'webkit',
  'Playwright does not intercept cross-origin Supabase calls in WebKit');

// ===================================================== 9. signed-in users on /login
test.describe('finding 9: a signed-in person is not sent to sign in', () => {
  test('the splash waits for a slow profile load, then opens the app', async ({ page }) => {
    await stubSupabase(page, { userDelayMs: 5000 });
    await plantSession(page);
    await page.goto('/');
    // The old splash decided at 2.5 s, while the profile was still loading,
    // and sent this person to /login.
    await page.waitForTimeout(3500);
    expect(path(page)).toBe('/');
    await page.waitForURL(/\/dashboard$/, { timeout: 15_000 });
    await expect(page.getByRole('heading', { level: 1, name: /Welcome back/ })).toBeVisible();
  });

  test('a profile load that fails on the network still opens the app for a stored session', async ({ page }) => {
    await stubSupabase(page, { userFails: true });
    await plantSession(page);
    await page.goto('/');
    await page.waitForURL(/\/dashboard$/, { timeout: 15_000 });
    await page.waitForTimeout(1000);
    expect(path(page)).toBe('/dashboard');
  });

  test('/login sends a signed-in visitor on to the app', async ({ page }) => {
    await stubSupabase(page);
    await plantSession(page);
    await page.goto('/login');
    await page.waitForURL(/\/dashboard$/, { timeout: 15_000 });
  });

  test('signing out from Profile stays on the sign-in form while the sign-out finishes', async ({ page }) => {
    // The sign-out call takes 6 s, so the session is still stored when /login
    // opens. Without the signedOut marker, /login would send the person
    // straight back to the dashboard until the sign-out landed.
    const seen = await stubSupabase(page, { logoutDelayMs: 6000 });
    await signIn(page, seen);
    await page.goto('/profile');
    await page.getByRole('button', { name: 'Sign Out' }).click();
    await page.getByRole('button', { name: 'Sign Out' }).last().click();
    await page.waitForURL(/\/login$/);
    for (let i = 0; i < 20; i += 1) {
      await page.waitForTimeout(150);
      expect(path(page)).toBe('/login');
    }
    await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
  });
});

// ============================================================ 10. calorie goal
test.describe('finding 10: the calorie goal is kept', () => {
  async function openNutrition(page) {
    await page.goto('/coach');
    await page.getByRole('button', { name: 'Nutrition', exact: true }).click();
    return page.getByRole('button', { name: /^Edit calorie goal/ });
  }

  async function setGoal(page, value) {
    const edit = page.getByRole('button', { name: /^Edit calorie goal/ });
    await edit.click();
    const field = page.getByRole('spinbutton', { name: 'Daily calorie goal (kcal)' });
    await field.fill(String(value));
    await field.press('Enter');
  }

  test('a new goal survives switching Coach tabs, and is written to the profile', async ({ page }) => {
    const seen = await stubSupabase(page);
    await plantSession(page);
    await expect(await openNutrition(page)).toHaveAccessibleName('Edit calorie goal, 2,000 kcal');
    await setGoal(page, 2200);
    await expect(page.getByRole('button', { name: 'Edit calorie goal, 2,200 kcal' })).toBeVisible();
    await expect.poll(() => seen.profilePatches).toEqual([{ calorie_goal: 2200 }]);

    // The tab is mounted again on every switch; it used to start from the old goal.
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await page.getByRole('button', { name: 'Nutrition', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Edit calorie goal, 2,200 kcal' })).toBeVisible();
  });

  test('a refused save puts the old goal back and says so', async ({ page }) => {
    const seen = await stubSupabase(page, { profileWrite: 400 });
    await plantSession(page);
    await openNutrition(page);
    await setGoal(page, 2200);
    await expect(page.getByRole('alert')).toHaveText('Your goal was not saved. Check your connection and try again.');
    await expect(page.getByRole('button', { name: 'Edit calorie goal, 2,000 kcal' })).toBeVisible();
    expect(seen.profilePatches).toEqual([{ calorie_goal: 2200 }]);
  });

  test('a goal outside 800 to 8,000 kcal is not sent, and the range is shown', async ({ page }) => {
    const seen = await stubSupabase(page);
    await plantSession(page);
    await openNutrition(page);
    await setGoal(page, 500);
    await expect(page.getByRole('alert')).toHaveText('Set a goal between 800 and 8,000 kcal');
    await expect(page.getByRole('button', { name: 'Edit calorie goal, 2,000 kcal' })).toBeVisible();
    await page.waitForTimeout(500);
    expect(seen.profilePatches).toEqual([]);
  });
});

// ======================================================== 11. monthly summary
test.describe('finding 11: the Monthly Summary shows the month it names', () => {
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const now = new Date();
  const thisMonth = { month: now.getMonth() + 1, year: now.getFullYear() };
  const lastMonth = thisMonth.month === 1
    ? { month: 12, year: thisMonth.year - 1 }
    : { month: thisMonth.month - 1, year: thisMonth.year };
  const label = (m) => `${MONTHS[m.month - 1]} ${m.year}`;
  const stats = (workouts) => ({
    stats: {
      totalWorkouts: workouts, totalXP: workouts * 100, totalCaloriesBurned: workouts * 200,
      totalDuration: workouts * 30, totalMealCalories: 0, averageCaloriesPerDay: 0,
    },
    breakdown: {}, bestDay: null,
  });
  const workoutsTile = (page) => page.getByText('Workouts', { exact: true }).locator('xpath=../following-sibling::p[1]');
  const isMonth = (body, m) => body.p_month === m.month && body.p_year === m.year;

  test('a failed first load says so and offers a retry, instead of "No workouts"', async ({ page }) => {
    let calls = 0;
    await stubSupabase(page, {
      rpc: { get_monthly_stats: () => { calls += 1; return calls === 1 ? [500, { message: 'stub outage' }] : stats(4); } },
    });
    await plantSession(page);
    await page.goto('/monthly-summary');
    await expect(page.getByRole('alert')).toContainText(`Your ${label(thisMonth)} summary could not be loaded.`);
    await expect(page.getByText(/No workouts logged/)).toHaveCount(0);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(workoutsTile(page)).toHaveText('4');
  });

  test('a failed month does not keep the previous month\'s figures under its name', async ({ page }) => {
    await stubSupabase(page, {
      rpc: { get_monthly_stats: (body) => (isMonth(body, thisMonth) ? stats(5) : [500, { message: 'stub outage' }]) },
    });
    await plantSession(page);
    await page.goto('/monthly-summary');
    await expect(workoutsTile(page)).toHaveText('5');
    await page.getByRole('button', { name: 'Previous month' }).click();
    await expect(page.getByText(label(lastMonth), { exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toContainText(`Your ${label(lastMonth)} summary could not be loaded.`);
    await expect(workoutsTile(page)).toHaveCount(0);
  });

  test('an older answer that arrives last does not replace the month on screen', async ({ page }) => {
    // Last month answers after 3 s; this month at once.
    await stubSupabase(page, {
      rpc: {
        get_monthly_stats: async (body) => {
          if (!isMonth(body, lastMonth)) return stats(5);
          await wait(3000);
          return stats(7);
        },
      },
    });
    await plantSession(page);
    await page.goto('/monthly-summary');
    await expect(workoutsTile(page)).toHaveText('5');
    // Back a month, and forward again before that answer arrives.
    await page.getByRole('button', { name: 'Previous month' }).click();
    await page.getByRole('button', { name: 'Next month' }).click();
    await expect(workoutsTile(page)).toHaveText('5');
    await page.waitForTimeout(3500);
    await expect(page.getByText(label(thisMonth), { exact: true })).toBeVisible();
    await expect(workoutsTile(page)).toHaveText('5');
  });
});

// ================================================================ 13. this week
test.describe('finding 13: "This week" counts training days since Monday (Dubai)', () => {
  const weekStart = dubaiWeekStart(new Date()).getTime();
  const at = (ms) => new Date(weekStart + ms).toISOString();
  const HOUR = 3_600_000;
  const row = (createdAt, i) => ({
    id: `w${i}`, user_id: USER_ID, exercise_type: 'Running', duration_min: 30, intensity_level: 'Medium',
    xp_earned: 90, coins_earned: 9, notes: '', created_at: createdAt,
  });
  const thisWeekTile = (page) => page.getByText('This week', { exact: true }).locator('xpath=preceding-sibling::p[1]');

  test('two workouts on one day are one day, and last Sunday is not this week', async ({ page }) => {
    // Monday 01:00 and 02:00 in Dubai, and Sunday 23:00 the night before:
    // all inside a rolling seven days, which used to count 3.
    await stubSupabase(page, { workouts: [at(2 * HOUR), at(HOUR), at(-HOUR)].map(row) });
    await plantSession(page);
    await page.goto('/dashboard');
    await expect(thisWeekTile(page)).toHaveText('1 / 3');
  });

  test('a full page of this week\'s workouts reads the rest of the week before counting', async ({ page }) => {
    // The newest 20 are all on Wednesday; the full week also has Monday and Tuesday.
    const page20 = Array.from({ length: 20 }, (_, i) => at(2 * 24 * HOUR + (20 - i) * 60_000));
    const week = [...page20, at(24 * HOUR + HOUR), at(HOUR)];
    const asked = [];
    await stubSupabase(page, {
      workouts: (url) => {
        asked.push(url.search);
        return (url.searchParams.get('select') === 'created_at' ? week : page20).map(row);
      },
    });
    await plantSession(page);
    await page.goto('/dashboard');
    await expect(thisWeekTile(page)).toHaveText('3 / 3');
    expect(asked.some((q) => /created_at=gte\./.test(q) && /user_id=eq\./.test(q))).toBe(true);
  });
});

// ======================================================= 14/15. leaderboard
const boardEntry = (n, xp, extra = {}) => ({
  user_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  display_name: `Player ${n}`, total_xp: xp, current_level: 3, avatar_tier: 1,
  avatar_config: { version: 3, class: 'warrior', body: 'male' }, equipped_kit: {}, rank: n, ...extra,
});
const fullBoard = () => Array.from({ length: 50 }, (_, i) => boardEntry(i + 1, 5000 - i * 10));

test.describe('finding 14: the weekly "Top N%" is a share of this week\'s players', () => {
  test('the share uses the total sent with the weekly board', async ({ page }) => {
    const me = boardEntry(60, 100, { user_id: USER_ID, display_name: 'Stub Findings' });
    await stubSupabase(page, {
      rpc: {
        // After 20261211150001 the weekly answer counts this week's players (80),
        // not everyone who has ever played (400).
        get_leaderboard: (body) => ({
          entries: fullBoard(), me, total_players: body.p_scope === 'weekly' ? 80 : 400,
        }),
      },
    });
    await plantSession(page);
    await page.goto('/leaderboard');
    await expect(page.getByText('#60 · Top 15%')).toBeVisible();
    await page.getByRole('button', { name: 'This Week' }).click();
    await expect(page.getByText('#60 · Top 75%')).toBeVisible();
  });
});

// ============================================== 15. missing from the boards
test.describe('finding 15: an unfinished account is not left off the boards in silence', () => {
  async function walkToLastStep(page) {
    await page.getByRole('button', { name: /^MALE/ }).click();
    const next = page.getByRole('button', { name: /NEXT/ });
    await next.click();
    await page.getByRole('radiogroup', { name: 'Choose your athlete' }).getByRole('radio').first().click();
    await next.click(); // athlete
    // Age, weight and height wait for an answer (13 December 2026); the
    // first arrow press takes the number in the frame.
    for (const name of ['Age', 'Weight', 'Height']) {
      await page.getByRole('spinbutton', { name }).focus();
      await page.keyboard.press('ArrowDown');
      await next.click();
    }
    await page.getByRole('button', { name: /Lose weight and get lean/ }).click();
    await next.click();
    await page.getByRole('button', { name: /I've never worked out/ }).click();
    await next.click();
    await page.getByRole('button', { name: /3 days \/ week/ }).click();
    await next.click();
    await next.click(); // meet your athlete
    await expect(page.getByRole('button', { name: "Let's Go!" })).toBeVisible();
  }

  test('a failed save keeps the wizard on its last step and says so; trying again finishes', async ({ page }) => {
    const opts = { profile: { onboarding_complete: false }, profileWrite: 400 };
    const seen = await stubSupabase(page, opts);
    await plantSession(page);
    await page.goto('/dashboard');
    await page.waitForURL(/\/onboarding$/, { timeout: 15_000 });
    await walkToLastStep(page);

    await page.getByRole('button', { name: "Let's Go!" }).click();
    await expect(page.getByRole('alert')).toHaveText('Your answers were not saved. Check your connection and try again.');
    expect(path(page)).toBe('/onboarding');
    expect(seen.profilePatches.at(-1)).toMatchObject({ onboarding_complete: true, weekly_goal: 3 });

    opts.profileWrite = 204;
    await page.getByRole('button', { name: "Let's Go!" }).click();
    await page.waitForURL(/\/dashboard$/, { timeout: 15_000 });
    await expect(page.getByRole('heading', { level: 1, name: /Welcome back/ })).toBeVisible();
  });

  test('the leaderboard tells an unfinished account why it is not on the board', async ({ page }) => {
    await stubSupabase(page, {
      profile: { onboarding_complete: false },
      rpc: { get_leaderboard: () => ({ entries: fullBoard().slice(0, 5), me: null, total_players: 5 }) },
    });
    await plantSession(page);
    await page.goto('/leaderboard');
    const note = page.getByRole('region', { name: 'You are not on the board yet' });
    await expect(note).toContainText('finished setting up their profile');
    await note.getByRole('link', { name: 'Finish setting up' }).click();
    await page.waitForURL(/\/onboarding$/);
  });

  test('an onboarded player with no workout this week is told how to join the weekly board', async ({ page }) => {
    await stubSupabase(page, {
      rpc: { get_leaderboard: () => ({ entries: fullBoard().slice(0, 5), me: null, total_players: 5 }) },
    });
    await plantSession(page);
    await page.goto('/leaderboard');
    await expect(page.getByRole('region', { name: 'You are not on the board yet' })).toContainText('Log your first workout');
    await page.getByRole('button', { name: 'This Week' }).click();
    await expect(page.getByRole('region', { name: "You are not on this week's board yet" }))
      .toContainText('Log a workout this week to join it.');
  });
});

// ================================================================ 16. theme
test.describe('finding 16: the theme switch is remembered', () => {
  const isDark = (page) => page.evaluate(() => document.documentElement.classList.contains('dark'));

  test('a switch to light survives a reload and is written to the profile', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    const seen = await stubSupabase(page);
    await plantSession(page);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { level: 1, name: /Welcome back/ })).toBeVisible();
    expect(await isDark(page)).toBe(true);

    await page.getByRole('button', { name: 'Switch to light theme' }).click();
    expect(await isDark(page)).toBe(false);
    await expect.poll(() => seen.profilePatches).toContainEqual({ theme_preference: 'light' });

    // It used to come back dark on every launch.
    await page.reload();
    await expect(page.getByRole('button', { name: 'Switch to dark theme' })).toBeVisible();
    expect(await isDark(page)).toBe(false);
  });

  test('a light choice saved on the profile applies on a new device', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await stubSupabase(page, { profile: { theme_preference: 'light' } });
    await plantSession(page);
    await page.goto('/dashboard');
    await expect(page.getByRole('button', { name: 'Switch to dark theme' })).toBeVisible();
    expect(await isDark(page)).toBe(false);
  });

  test('the column default (dark) does not overrule a light device', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await stubSupabase(page, { profile: { theme_preference: 'dark' } });
    await plantSession(page);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { level: 1, name: /Welcome back/ })).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByRole('button', { name: 'Switch to dark theme' })).toBeVisible();
  });
});

// ============================================================ 17. Finish Early
test.describe('finding 17: Finish Early logs the time actually trained', () => {
  const logAnswer = (body) => ({
    workout: {
      id: 'w-logged', user_id: USER_ID, exercise_type: body.p_exercise_type, duration_min: body.p_duration_min,
      intensity_level: body.p_intensity, xp_earned: body.p_duration_min * 3, coins_earned: 0,
      total_xp_after: 540 + body.p_duration_min * 3, notes: '', created_at: new Date().toISOString(),
    },
    user: { total_xp: 540 + body.p_duration_min * 3, current_level: 2, avatar_tier: 1, coins: 0, current_streak: 1,
      last_workout_day: '2026-12-11', best_streak: 1 },
    new_badges: [], level_up: null,
  });

  async function startTimer(page) {
    await page.goto('/train');
    await page.getByRole('button', { name: 'Start Workout' }).click();
    await expect(page.getByRole('button', { name: 'Finish Early' })).toBeVisible();
  }

  test('stopping a 45-minute session after 5 and a half minutes logs 5 minutes, and says 5', async ({ page }) => {
    await page.clock.install();
    const seen = await stubSupabase(page, { rpc: { log_workout: logAnswer } });
    await plantSession(page);
    await startTimer(page);
    await page.clock.fastForward('05:30');
    await page.getByRole('button', { name: 'Finish Early' }).click();
    await expect.poll(() => seen.rpc.filter((c) => c.name === 'log_workout').length).toBe(1);
    expect(seen.rpc.find((c) => c.name === 'log_workout').body).toMatchObject({ p_duration_min: 5 });
    await expect(page.getByText('5 min', { exact: true })).toBeVisible();
    await expect(page.getByText('45 min', { exact: true })).toHaveCount(0);
  });

  test('under a minute, Finish Early logs nothing and the timer keeps going', async ({ page }) => {
    await page.clock.install();
    const seen = await stubSupabase(page, { rpc: { log_workout: logAnswer } });
    await plantSession(page);
    await startTimer(page);
    await page.clock.fastForward('00:40');
    await page.getByRole('button', { name: 'Finish Early' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'at least 1 minute' }))
      .toHaveText('Workouts must be at least 1 minute. Keep going, or cancel.');
    await expect(page.getByRole('button', { name: 'Finish Early' })).toBeVisible();
    expect(seen.rpc.filter((c) => c.name === 'log_workout')).toEqual([]);
  });
});

// ================================================== 7. calendar in Dubai days
test.describe('finding 7: the streak calendar and the coach use Dubai days', () => {
  // A phone in Los Angeles. At 15:00 UTC on 11 December 2026 it is 07:00
  // there and 19:00 in Dubai.
  test.use({ timezoneId: 'America/Los_Angeles' });
  const NOW = Date.parse('2026-12-11T15:00:00Z');
  const workout = (createdAt, i) => ({
    id: `w${i}`, user_id: USER_ID, exercise_type: 'Running', duration_min: 30, intensity_level: 'Medium',
    xp_earned: 90, coins_earned: 9, notes: '', created_at: createdAt,
  });

  test('a workout at 01:30 Dubai time lights that Dubai day, and the evening warning is UAE time', async ({ page }) => {
    await page.clock.install({ time: NOW });
    await stubSupabase(page, {
      nowMs: NOW,
      profile: { current_streak: 3, best_streak: 3, last_workout_day: '2026-12-10' },
      // 14:00 on 10 December, and 01:30 on 5 December in Dubai (still the
      // 4th in Los Angeles, where the old calendar lit the 4th).
      workouts: ['2026-12-10T10:00:00Z', '2026-12-04T21:30:00Z'].map(workout),
    });
    await plantSession(page, NOW);
    await page.goto('/dashboard');

    const card = page.getByRole('heading', { level: 2, name: /day streak/ })
      .locator('xpath=ancestor::div[contains(@class, "rounded-2xl") and contains(@class, "p-4")][1]');
    await expect(card.getByText('December 2026', { exact: true })).toBeVisible();
    const days = card.locator('.grid.grid-cols-7').nth(1).locator(':scope > div');
    // December 2026 starts on a Tuesday: one blank cell, then day 1.
    const cell = (day) => days.nth(day);
    await expect(cell(5).locator('svg')).toHaveCount(1);
    await expect(cell(4)).toHaveText('4');
    await expect(cell(10).locator('svg')).toHaveCount(1);
    // Today is the 11th in Dubai: ringed, and the 12th is still to come.
    await expect(cell(11)).toHaveCSS('border-top-color', 'rgb(255, 107, 0)');
    await expect(cell(12)).toHaveCSS('border-top-style', 'dashed');

    // 07:00 on the device, 19:00 in Dubai: the streak is at risk tonight, UAE time.
    await expect(page.getByText('Your 3-day streak ends at midnight UAE time. Ten minutes keeps it alive.')).toBeVisible();
  });
});
