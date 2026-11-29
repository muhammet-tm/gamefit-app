import { test, expect, waitForCaptcha } from './fixtures.js';

/**
 * Two things only a browser shows, against a stubbed backend (nothing here
 * reaches the real project, and nothing is written):
 *
 * 1. A streak that lapsed reads 0. profiles.current_streak is only rewritten
 *    by the next workout, so a profile can say 1 four months after its last
 *    workout. The app used to show "1 day streak" and have the coach say the
 *    streak "ends at midnight". The rule itself is unit-tested in
 *    tests/unit/activity-day.test.mjs (liveStreak).
 * 2. The bottom navigation marks the tab of the URL that was opened. It used
 *    to start at Home and change only on a tap, so /train opened by link or
 *    reload showed Home as the current tab.
 */

const USER_ID = '00000000-0000-4000-8000-0000000000bb';
const EMAIL = 'stub-streak@example.test';

function fakeSession() {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL,
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: new Date().toISOString(),
  };
  return {
    access_token: [
      b64({ alg: 'HS256', typ: 'JWT' }),
      b64({ sub: USER_ID, role: 'authenticated', aud: 'authenticated', exp: now + 3600, iat: now }),
      'stub-signature',
    ].join('.'),
    token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'stub-refresh-token', user,
  };
}

async function stubSupabase(page) {
  const session = fakeSession();
  const seen = { token: 0, writes: [] };
  const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  // Anything not named below: reads get an empty answer, writes are recorded.
  await page.route(/\/(rest|auth|functions|storage)\/v1\//, (route) => {
    const r = route.request();
    if (r.method() !== 'GET' && r.method() !== 'HEAD') seen.writes.push(`${r.method()} ${new URL(r.url()).pathname}`);
    return route.fulfill(json([]));
  });
  await page.route(/\/auth\/v1\/token/, (route) => { seen.token += 1; return route.fulfill(json(session)); });
  await page.route(/\/auth\/v1\/user/, (route) => route.fulfill(json(session.user)));
  await page.route(/\/rest\/v1\/rpc\/record_app_open/, (route) => route.fulfill(json('2026-11-29')));
  await page.route(/\/rest\/v1\/profiles/, (route) => route.fulfill(json({
    id: USER_ID, email: EMAIL, first_name: 'Stub', last_name: 'Streak', onboarding_complete: true,
    role: 'user', account_type: 'regular', total_xp: 540, current_level: 2,
    total_coins_earned: 0, total_coins_spent: 0,
    // The stored count from the last workout, in July 2026.
    current_streak: 1, best_streak: 3, last_workout_day: '2026-07-20',
    badges: [], owned_accessories: [], connected_apps: [], weekly_goal: 3,
    // Current shape, so the one-time avatar migration (a profile write) does not run.
    avatar_config: { version: 3, class: 'warrior', body: 'male', skin_tone: 'tan', hair: 'short_black' },
    created_at: '2026-05-01T00:00:00Z',
  })));
  await page.route(/\/rest\/v1\/workouts/, (route) => route.fulfill(json([{
    id: 'w1', user_id: USER_ID, exercise_type: 'Running', duration_min: 30, intensity_level: 'Medium',
    xp_earned: 90, coins_earned: 9, notes: '', created_at: '2026-07-20T06:00:00Z',
  }])));
  return seen;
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

const currentTab = (page) => page.getByRole('navigation').locator('button[aria-current="page"]');

test.describe('streak and bottom navigation, signed in against a stubbed backend', () => {
  test.skip(
    ({ browserName }) => browserName === 'webkit',
    'Playwright does not intercept cross-origin Supabase calls in WebKit',
  );

  test('a streak whose last workout was months ago reads 0, and the coach does not warn about it', async ({ page }) => {
    const seen = await stubSupabase(page);
    await signIn(page, seen);

    await expect(page.getByRole('heading', { level: 2, name: /day streak/ })).toHaveText(/^0\s*day streak$/);
    await expect(page.getByText(/streak ends at midnight/)).toHaveCount(0);

    await page.goto('/profile');
    await expect(page.getByText('Current Streak').locator('xpath=following-sibling::p[1]')).toHaveText('0 days');
    // The best streak is history and is not touched.
    await expect(page.getByText('Best Streak').locator('xpath=following-sibling::p[1]')).toHaveText('3 days');
    expect(seen.writes, 'nothing may be written').toEqual([]);
  });

  test('opening a tab by URL marks that tab, and in-app navigation keeps it in step', async ({ page }) => {
    const seen = await stubSupabase(page);
    await signIn(page, seen);
    await expect(currentTab(page)).toHaveText('Home');

    for (const [path, label, heading] of [
      ['/train', 'Train', 'Log Workout'],
      ['/coach', 'Coach', 'Coach Gus'],
      ['/avatar', 'Avatar', 'My Avatar'],
    ]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
      await expect(currentTab(page)).toHaveText(label);
      await expect(currentTab(page)).toHaveCount(1);
    }

    // A reload keeps the tab.
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'My Avatar' })).toBeVisible();
    await expect(currentTab(page)).toHaveText('Avatar');

    // A button that is not the nav moves the highlight too, and Back moves it back.
    await page.goto('/dashboard');
    await page.getByRole('button', { name: 'Log a workout' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Log Workout' })).toBeVisible();
    await expect(currentTab(page)).toHaveText('Train');
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1, name: /Welcome back/ })).toBeVisible();
    await expect(currentTab(page)).toHaveText('Home');
    expect(seen.writes, 'nothing may be written').toEqual([]);
  });
});
