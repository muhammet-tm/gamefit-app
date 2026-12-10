import { test, expect, waitForCaptcha } from './fixtures.js';

/**
 * A new account whose email was confirmed by link, against a stubbed backend
 * (nothing here reaches the real project).
 *
 * Until 10 December 2026 such an account signed in, landed on the dashboard,
 * never saw onboarding, and lost the name, age and goal typed on the sign-up
 * form: with "Confirm email" on, sign-up returns no session, so the form had
 * nothing to write them with. The rules are unit-tested in
 * tests/unit/signup-onboarding.test.ts; this checks the screens use them.
 */

const USER_ID = '00000000-0000-4000-8000-0000000000cc';
const EMAIL = 'stub-signup@example.test';
const PENDING = { first_name: 'Aisha', last_name: 'Khan', age: 27, fitness_goal: 'Build Muscle' };

function fakeSession() {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL,
    app_metadata: { provider: 'email' },
    // What the sign-up form stored with the account.
    user_metadata: { full_name: 'Aisha Khan', signup_profile: PENDING },
    created_at: new Date().toISOString(),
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
  const seen = { token: 0, profileWrites: [], userWrites: [] };
  const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route(/\/(rest|auth|functions|storage)\/v1\//, (route) => route.fulfill(json([])));
  await page.route(/\/auth\/v1\/token/, (route) => { seen.token += 1; return route.fulfill(json(session)); });
  await page.route(/\/auth\/v1\/user/, (route) => {
    const r = route.request();
    if (r.method() === 'PUT') seen.userWrites.push(r.postDataJSON());
    return route.fulfill(json(session.user));
  });
  await page.route(/\/rest\/v1\/rpc\/record_app_open/, (route) => route.fulfill(json('2026-12-10')));
  await page.route(/\/rest\/v1\/profiles/, (route) => {
    const r = route.request();
    if (r.method() === 'PATCH') {
      seen.profileWrites.push(r.postDataJSON());
      return route.fulfill({ status: 204, body: '' });
    }
    // The row the new-user trigger creates: full name only, nothing else.
    return route.fulfill(json({
      id: USER_ID, email: EMAIL, full_name: 'Aisha Khan',
      first_name: null, last_name: null, age: null, fitness_goal: null,
      onboarding_complete: false, role: 'user', account_type: 'regular',
      total_xp: 0, current_level: 1, total_coins_earned: 0, total_coins_spent: 0,
      current_streak: 0, best_streak: 0, last_workout_day: null,
      badges: [], owned_accessories: [], connected_apps: [], weekly_goal: 3,
      avatar_config: { version: 3, class: 'warrior', body: 'male', skin_tone: 'tan', hair: 'short_black' },
      created_at: '2026-12-10T00:00:00Z',
    }));
  });
  return seen;
}

test.describe('a new account signing in after confirming its email', () => {
  test.skip(
    ({ browserName }) => browserName === 'webkit',
    'Playwright does not intercept cross-origin Supabase calls in WebKit',
  );

  test('is taken to onboarding with the sign-up details saved', async ({ page }) => {
    const seen = await stubSupabase(page);
    await page.goto('/login?verified=1');
    await page.getByRole('textbox', { name: 'Email address' }).fill(EMAIL);
    await page.getByLabel('Password', { exact: true }).fill('not-a-real-password');
    await waitForCaptcha(page);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();

    await page.waitForURL(/\/onboarding/, { timeout: 30_000 });
    expect(seen.token, 'the sign-in call escaped to the real Supabase project').toBeGreaterThan(0);

    // The details were written to the profile, then cleared from the account.
    await expect.poll(() => seen.profileWrites).toContainEqual(PENDING);
    // supabase-js adds its own PKCE fields to this body, so match the data only.
    await expect.poll(() => seen.userWrites.map((body) => body.data)).toContainEqual({ signup_profile: null });

    // The wizard starts from the saved age instead of its default of 22.
    await page.getByRole('button', { name: /^MALE/ }).click();
    await page.getByRole('button', { name: /NEXT/ }).click();
    await page.getByRole('radiogroup', { name: 'Choose your athlete' }).getByRole('radio').first().click();
    await page.getByRole('button', { name: /NEXT/ }).click();
    await expect(page.getByRole('spinbutton', { name: 'Age' })).toHaveAttribute('aria-valuenow', '27');
  });

  test('is sent back to onboarding until it is finished', async ({ page }) => {
    await stubSupabase(page);
    await page.goto('/login');
    await page.getByRole('textbox', { name: 'Email address' }).fill(EMAIL);
    await page.getByLabel('Password', { exact: true }).fill('not-a-real-password');
    await waitForCaptcha(page);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await page.waitForURL(/\/onboarding/, { timeout: 30_000 });

    // Until 11 December 2026 this was once per session, and the dashboard
    // opened on the second visit, leaving the account off the global and
    // weekly boards. The wizard now keeps its answers when the save fails
    // (tests/app-findings.spec.js), so the gate can keep sending it back.
    await page.goto('/dashboard');
    await page.waitForURL(/\/onboarding/, { timeout: 15_000 });
    await expect(page.getByRole('button', { name: /^MALE/ })).toBeVisible();
  });
});
