import { test, expect, waitForCaptcha } from './fixtures.js';

/**
 * What the release candidate of 30 November 2026 changed in behaviour, beyond
 * colours and names (those are measured by scripts/measure/axe-scan.cjs):
 *
 * - the onboarding pickers are spin buttons a keyboard can set;
 * - picking a meal type in Add Meal closes only the picker;
 * - typing on Avatar Coach no longer throws (the send button named an
 *   undefined variable);
 * - the Premium page and sheet state the real AI limits.
 *
 * Signed in, in Chromium only, against a stubbed Supabase (the approach of
 * friends.spec.js and audit-round.spec.js; WebKit does not honour these
 * cross-origin stubs). Nothing reaches the live project, and each test checks
 * that the sign-in stub fired.
 */

const USER_ID = '00000000-0000-4000-8000-0000000000cc';
const EMAIL = 'stub-release@example.test';

function fakeSession() {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL,
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: new Date().toISOString(),
  };
  return {
    access_token: [b64({ alg: 'HS256', typ: 'JWT' }), b64({ sub: USER_ID, role: 'authenticated', aud: 'authenticated', exp: now + 3600, iat: now }), 'stub-signature'].join('.'),
    token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'stub-refresh-token', user,
  };
}

const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function stubSupabase(page, { accountType = 'regular' } = {}) {
  const session = fakeSession();
  const seen = { token: 0, coach: [] };
  await page.route(/\/(rest|auth|functions|storage)\/v1\//, (route) => route.fulfill(json([])));
  await page.route(/\/auth\/v1\/token/, (route) => { seen.token += 1; return route.fulfill(json(session)); });
  await page.route(/\/auth\/v1\/user/, (route) => route.fulfill(json(session.user)));
  await page.route(/\/rest\/v1\/profiles/, (route) => route.fulfill(json({
    id: USER_ID, email: EMAIL, first_name: 'Stub', last_name: 'Release', onboarding_complete: true, role: 'user',
    account_type: accountType, ai_requests_this_month: 0, total_xp: 400, current_level: 1, total_coins_earned: 0,
    total_coins_spent: 0, current_streak: 0, best_streak: 0, badges: [], owned_accessories: [], connected_apps: [],
    avatar_config: {}, weekly_goal: 3, created_at: new Date().toISOString(),
  })));
  await page.route(/\/rest\/v1\/rpc\/get_workout_stats/, (route) => route.fulfill(json({ stats: { strength: 40, endurance: 30, agility: 20, recovery: 10 } })));
  await page.route(/\/functions\/v1\/coach-g/, (route) => {
    seen.coach.push(route.request().postDataJSON());
    return route.fulfill(json({ reply: 'Recovery is your lowest stat.', tag: 'stub' }));
  });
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

test.describe('release candidate, signed in against a stubbed backend', () => {
  test.skip(({ browserName }) => browserName === 'webkit', 'Playwright does not intercept cross-origin Supabase calls in WebKit');

  test('onboarding: one h1, and the age picker is a spin button the keyboard sets', async ({ page }) => {
    const seen = await stubSupabase(page);
    await signIn(page, seen);
    await page.goto('/onboarding');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/step 1 of 10/);

    await page.getByRole('button', { name: 'MALE', exact: true }).click();
    await page.getByRole('button', { name: /^NEXT/ }).click();
    await page.getByRole('radio').first().click();
    await page.getByRole('button', { name: /^NEXT/ }).click();

    // Nothing is chosen until the person chooses (13 December 2026: the
    // picker used to start at 22). The first arrow press takes the number in
    // the frame, 25; after that the arrows move as before.
    const age = page.getByRole('spinbutton', { name: 'Age' });
    await expect(age).not.toHaveAttribute('aria-valuenow');
    await expect(age).toHaveAttribute('aria-valuetext', 'Not chosen');
    await age.focus();
    await page.keyboard.press('ArrowDown');
    await expect(age).toHaveAttribute('aria-valuenow', '25');
    await page.keyboard.press('ArrowDown');
    await expect(age).toHaveAttribute('aria-valuenow', '26');
    await expect(age).toHaveAttribute('aria-valuetext', '26 yrs');
    await page.keyboard.press('PageDown');
    await expect(age).toHaveAttribute('aria-valuenow', '36');
    // The minimum must stay put once scrolling has settled: before the top
    // padding was a snap point, mandatory snapping moved 16 on to 17.
    await page.keyboard.press('Home');
    await page.waitForTimeout(1000);
    await expect(age).toHaveAttribute('aria-valuenow', '16');
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(500);
    await expect(age).toHaveAttribute('aria-valuenow', '16');
    await page.getByRole('button', { name: 'Previous step' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Choose your athlete' })).toBeVisible();
  });

  test('Add Meal: picking a meal type closes the picker and keeps the sheet', async ({ page }) => {
    const seen = await stubSupabase(page);
    await signIn(page, seen);
    await page.goto('/coach');
    await page.getByRole('button', { name: 'Nutrition', exact: true }).click();
    await page.getByRole('button', { name: /Add Meal Manually/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Add Meal' });
    await expect(sheet).toBeVisible();

    await sheet.getByRole('button', { name: 'Meal type: Breakfast' }).click();
    const picker = page.getByRole('dialog', { name: 'Meal Type' });
    await expect(picker.getByRole('button', { name: 'Breakfast', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await picker.getByRole('button', { name: 'Lunch', exact: true }).click();

    await expect(picker).toHaveCount(0);
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Meal type: Lunch' })).toBeVisible();
  });

  test('Avatar Coach: typing a question keeps the screen up, and the send button is named', async ({ page }) => {
    const seen = await stubSupabase(page);
    await signIn(page, seen);
    await page.goto('/avatar-coach');
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    const send = page.getByRole('button', { name: 'Send message' });
    await expect(send).toBeDisabled();
    await page.getByRole('textbox', { name: /about your training/ }).fill('What should I train today?');
    await expect(send).toBeEnabled();
    await send.click();
    await expect(page.getByText('Recovery is your lowest stat.')).toBeVisible();
    expect(seen.coach).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test('the Premium page and the Premium sheet state the real limits', async ({ page }) => {
    const seen = await stubSupabase(page);
    await signIn(page, seen);

    await page.goto('/premium');
    await expect(page.getByText('100 AI Coaching Requests a Day')).toBeVisible();
    await expect(page.getByText(/Up to 30 photo analyses a day/)).toBeVisible();
    await expect(page.locator('main')).not.toContainText(/Advanced Analytics|Exclusive Avatar Items/);
    await expect(page.locator('main')).not.toContainText(/unlimited/i);

    await page.goto('/coach');
    await page.getByRole('button', { name: 'Nutrition', exact: true }).click();
    await page.getByRole('button', { name: /Snap a Photo/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Unlock your full potential' });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText('100/day');
    await expect(sheet).toContainText('30/day');
    await expect(sheet).not.toContainText(/unlimited/i);
    await sheet.getByRole('button', { name: 'Close' }).click();
    await expect(sheet).toHaveCount(0);
  });
});
