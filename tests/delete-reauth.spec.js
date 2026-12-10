import { test, expect, waitForCaptcha } from './fixtures.js';

/**
 * Deleting an account needs a sign-in from the last 10 minutes (10 December
 * 2026). The server is the authority (supabase/functions/_shared/reauth.ts,
 * tested in tests/unit/reauth.test.ts); this spec covers the screen's half:
 * when delete-account answers `reauthentication_required`, the delete sheet
 * asks the person to sign in again and retries with that sign-in.
 *
 * Chromium only, against a stubbed Supabase (the approach of
 * audit-round.spec.js; WebKit does not honour these cross-origin stubs).
 * Nothing here reaches the live project, and each test asserts its stubs fired.
 */

const USER_ID = '00000000-0000-4000-8000-0000000000dd';
const EMAIL = 'stub-reauth@example.test';
const REFUSAL = 'For your security, please sign in again before deleting your account. Deleting needs a sign-in from the last 10 minutes.';

const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

/** A session as Supabase Auth returns it. `label` tells the stubs which sign-in a later request carries. */
function fakeSession(label, appMetadata) {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL,
    app_metadata: appMetadata, user_metadata: {}, created_at: new Date().toISOString(),
  };
  return {
    access_token: [b64({ alg: 'HS256', typ: 'JWT' }), b64({ sub: USER_ID, role: 'authenticated', aud: 'authenticated', exp: now + 3600, iat: now, label }), 'stub-signature'].join('.'),
    token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: `stub-refresh-${label}`, user,
  };
}

/**
 * A stand-in for Supabase. The first password sign-in is the app's own
 * (session "app"); a later one is the sign-in asked for before deleting
 * (session "reauth"). delete-account refuses the "app" session, as the server
 * does for a sign-in older than 10 minutes, and deletes for any other.
 */
async function stubSupabase(page, { appMetadata = { provider: 'email', providers: ['email'] } } = {}) {
  const sessions = { app: fakeSession('app', appMetadata), reauth: fakeSession('reauth', appMetadata), google: fakeSession('google', appMetadata) };
  const labelOf = (authorization) => Object.keys(sessions).find((k) => authorization === `Bearer ${sessions[k].access_token}`) ?? 'unknown';
  const seen = { signIns: [], deletes: [], logouts: [], authorize: [] };

  await page.route(/\/(rest|auth|functions|storage)\/v1\//, (route) => route.fulfill(json([])));
  await page.route(/\/auth\/v1\/token/, (route) => {
    const body = route.request().postDataJSON();
    seen.signIns.push(body);
    if (body.password === 'wrong-password') {
      return route.fulfill(json({ code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' }, 400));
    }
    return route.fulfill(json(seen.signIns.length === 1 ? sessions.app : sessions.reauth));
  });
  await page.route(/\/auth\/v1\/user/, (route) => route.fulfill(json(sessions.app.user)));
  await page.route(/\/auth\/v1\/logout/, (route) => {
    seen.logouts.push({ session: labelOf(route.request().headers().authorization), url: route.request().url() });
    return route.fulfill({ status: 204, body: '' });
  });
  await page.route(/\/auth\/v1\/authorize/, (route) => {
    seen.authorize.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Google</title><p>Stub Google sign-in</p>' });
  });
  await page.route(/\/rest\/v1\/profiles/, (route) => route.fulfill(json({
    id: USER_ID, email: EMAIL, first_name: 'Stub', last_name: 'Reauth', onboarding_complete: true, role: 'user',
    account_type: 'regular', total_xp: 0, current_level: 1, total_coins_earned: 0, total_coins_spent: 0,
    current_streak: 0, best_streak: 0, badges: [], owned_accessories: [], connected_apps: [], avatar_config: {},
    weekly_goal: 3, created_at: new Date().toISOString(),
  })));
  await page.route(/\/functions\/v1\/delete-account/, (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 200, body: 'ok' });
    const session = labelOf(request.headers().authorization);
    seen.deletes.push({ session, body: request.postDataJSON() });
    return session === 'app'
      ? route.fulfill(json({ error: REFUSAL, code: 'reauthentication_required' }, 403))
      : route.fulfill(json({ deleted: true }));
  });
  return { seen, sessions };
}

async function signIn(page, seen) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email address' }).fill(EMAIL);
  await page.getByLabel('Password', { exact: true }).fill('not-a-real-password');
  await waitForCaptcha(page);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
  expect(seen.signIns, 'the sign-in call escaped to the real Supabase project').toHaveLength(1);
}

/** Profile → Delete Account → Delete Forever, which the stub refuses. Returns the sheet. */
async function deleteAndGetRefused(page, seen) {
  await page.goto('/profile');
  await page.getByRole('button', { name: 'Delete Account', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Delete Account?' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: 'Delete Forever' }).click();
  await expect(sheet.getByRole('heading', { name: 'Sign in again to delete' })).toBeVisible();
  expect(seen.deletes).toEqual([{ session: 'app', body: { confirm: 'DELETE' } }]);
  return sheet;
}

test.describe('deleting an account asks for a recent sign-in', () => {
  test.skip(({ browserName }) => browserName === 'webkit', 'Playwright does not intercept cross-origin Supabase calls in WebKit');

  test('refused for an old sign-in: the sheet asks for the password, a wrong one is explained, the right one deletes', async ({ page }) => {
    const { seen } = await stubSupabase(page);
    await signIn(page, seen);
    const sheet = await deleteAndGetRefused(page, seen);

    // An email account is asked for its password only, on the same screen.
    await expect(page).toHaveURL(/\/profile$/);
    await expect(sheet.getByText('For your security, deleting your account needs a sign-in from the last 10 minutes.')).toBeVisible();
    await expect(sheet.getByText(EMAIL)).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Continue with Google' })).toHaveCount(0);
    await expect(sheet.getByRole('button', { name: 'Delete Forever' })).toHaveCount(0);
    const password = sheet.getByLabel('Password', { exact: true });
    await expect(password).toBeVisible();

    // A wrong password: explained, nothing deleted, the spent captcha replaced.
    await password.fill('wrong-password');
    await waitForCaptcha(page);
    await sheet.getByRole('button', { name: 'Sign in and delete' }).click();
    await expect(sheet.getByRole('alert')).toHaveText('Wrong password. Please try again.');
    expect(seen.deletes).toHaveLength(1);
    expect(seen.signIns).toHaveLength(2);
    expect(seen.signIns[1]).toMatchObject({ email: EMAIL, password: 'wrong-password' });
    const firstCaptcha = seen.signIns[1].gotrue_meta_security?.captcha_token;
    expect(firstCaptcha, 'the sign-in carried a captcha token').toBeTruthy();

    // The right password: the retry carries the new sign-in, and the account is gone.
    await password.fill('correct-password');
    await waitForCaptcha(page);
    await sheet.getByRole('button', { name: 'Sign in and delete' }).click();
    await page.waitForURL(/\/login/, { timeout: 15_000 });
    expect(seen.signIns).toHaveLength(3);
    expect(seen.signIns[2]).toMatchObject({ email: EMAIL, password: 'correct-password' });
    expect(seen.signIns[2].gotrue_meta_security?.captcha_token).toBeTruthy();
    expect(seen.deletes).toEqual([
      { session: 'app', body: { confirm: 'DELETE' } },
      { session: 'reauth', body: { confirm: 'DELETE' } },
    ]);
    // The second sign-in never replaced the app's session: the app signs out its own.
    expect(seen.logouts.map((l) => l.session)).not.toContain('reauth');
  });

  test('refused for a Google-only account: the sheet offers Google, which comes back to Profile to finish', async ({ page }) => {
    const { seen, sessions } = await stubSupabase(page, { appMetadata: { provider: 'google', providers: ['google'] } });
    await signIn(page, seen);
    const sheet = await deleteAndGetRefused(page, seen);

    // No password to ask for: Google is the only way offered.
    await expect(sheet.getByLabel('Password', { exact: true })).toHaveCount(0);
    await expect(sheet.getByText('Your account signs in with Google.', { exact: false })).toBeVisible();
    const appOrigin = new URL(page.url()).origin;
    await sheet.getByRole('button', { name: 'Continue with Google' }).click();
    await expect.poll(() => seen.authorize.length).toBe(1);
    const authorize = new URL(seen.authorize[0]);
    expect(authorize.searchParams.get('provider')).toBe('google');
    expect(authorize.searchParams.get('redirect_to'), 'Google returns to Profile, not the dashboard').toBe(`${appOrigin}/profile`);

    // Google sends the person back to Profile with a new session in the URL.
    const google = sessions.google;
    await page.goto(`/profile#access_token=${google.access_token}&expires_at=${google.expires_at}&expires_in=3600&refresh_token=${google.refresh_token}&token_type=bearer`);
    const back = page.getByRole('dialog', { name: 'Delete Account?' });
    await expect(back).toBeVisible();
    await expect(back.getByRole('status')).toHaveText('You are back from signing in. Tap Delete Forever to finish deleting your account.');
    expect(seen.deletes, 'nothing is deleted just by coming back').toHaveLength(1);

    await back.getByRole('button', { name: 'Delete Forever' }).click();
    await page.waitForURL(/\/login/, { timeout: 15_000 });
    expect(seen.deletes).toEqual([
      { session: 'app', body: { confirm: 'DELETE' } },
      { session: 'google', body: { confirm: 'DELETE' } },
    ]);
  });
});
