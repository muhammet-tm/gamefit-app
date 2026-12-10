import { test, expect, waitForCaptcha } from './fixtures.js';

/**
 * Signed-out visitors to the signed-in screens are sent to /login, and come
 * back to the page they asked for after signing in (11 December 2026). Before
 * this, /dashboard and the other tabs rendered an empty account with
 * placeholder numbers. Nothing here reaches the real project.
 */

const GUARDED = ['/dashboard', '/train', '/coach', '/leaderboard', '/marketplace', '/avatar', '/profile',
  '/monthly-summary', '/onboarding'];

test.describe('signed-in screens, signed out', () => {
  for (const path of GUARDED) {
    test(`${path} sends a signed-out visitor to sign in`, async ({ page }) => {
      await page.goto(path);
      await page.waitForURL(/\/login$/, { timeout: 15_000 });
      await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
      await expect(page.getByText('Welcome back')).toHaveCount(0);
    });
  }

  test('public pages stay reachable signed out', async ({ page }) => {
    for (const path of ['/premium', '/privacy', '/delete-account', '/forgot-password']) {
      await page.goto(path);
      await page.locator('h1').first().waitFor({ state: 'visible', timeout: 15_000 });
      expect(new URL(page.url()).pathname, path).toBe(path);
    }
  });
});

const USER_ID = '00000000-0000-4000-8000-0000000000cc';
const EMAIL = 'stub-guard@example.test';

function fakeSession() {
  const now = Math.floor(Date.now() / 1000);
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

async function stubSupabase(page) {
  const session = fakeSession();
  const seen = { token: 0, writes: [] };
  const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route(/\/(rest|auth|functions|storage)\/v1\//, (route) => {
    const r = route.request();
    if (r.method() !== 'GET' && r.method() !== 'HEAD') seen.writes.push(`${r.method()} ${new URL(r.url()).pathname}`);
    return route.fulfill(json([]));
  });
  await page.route(/\/auth\/v1\/token/, (route) => { seen.token += 1; return route.fulfill(json(session)); });
  await page.route(/\/auth\/v1\/user/, (route) => route.fulfill(json(session.user)));
  await page.route(/\/rest\/v1\/rpc\/record_app_open/, (route) => route.fulfill(json('2026-12-11')));
  await page.route(/\/rest\/v1\/profiles/, (route) => route.fulfill(json({
    id: USER_ID, email: EMAIL, first_name: 'Stub', last_name: 'Guard', onboarding_complete: true,
    role: 'user', account_type: 'regular', total_xp: 120, current_level: 1, total_coins_earned: 0, total_coins_spent: 0,
    current_streak: 0, best_streak: 0, last_workout_day: null, badges: [], owned_accessories: [], connected_apps: [],
    weekly_goal: 3, avatar_config: { version: 3, class: 'warrior', body: 'male', skin_tone: 'tan', hair: 'short_black' },
    created_at: '2026-11-01T00:00:00Z',
  })));
  return seen;
}

test.describe('after signing in', () => {
  test.skip(({ browserName }) => browserName === 'webkit',
    'Playwright does not intercept cross-origin Supabase calls in WebKit');

  test('the visitor lands on the page they asked for, and signed-in pages then open directly', async ({ page }) => {
    const seen = await stubSupabase(page);
    await page.goto('/train');
    await page.waitForURL(/\/login$/);
    await page.getByRole('textbox', { name: 'Email address' }).fill(EMAIL);
    await page.getByLabel('Password', { exact: true }).fill('not-a-real-password');
    await waitForCaptcha(page);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await page.waitForURL(/\/train$/, { timeout: 30_000 });
    expect(seen.token, 'the sign-in call escaped to the real Supabase project').toBeGreaterThan(0);

    await page.goto('/coach');
    await page.waitForTimeout(1500);
    expect(new URL(page.url()).pathname).toBe('/coach');
  });

  test('opening /login directly still lands on the dashboard', async ({ page }) => {
    await stubSupabase(page);
    await page.goto('/login');
    await page.getByRole('textbox', { name: 'Email address' }).fill(EMAIL);
    await page.getByLabel('Password', { exact: true }).fill('not-a-real-password');
    await waitForCaptcha(page);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await page.waitForURL(/\/dashboard$/, { timeout: 30_000 });
  });
});
