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

// What the sign-up form stored with the account.
const EMAIL_SIGNUP = { provider: 'email', metadata: { full_name: 'Aisha Khan', signup_profile: PENDING } };
// A Google sign-in: there is no sign-up form, so no age and no signup_profile.
const GOOGLE_SIGNIN = { provider: 'google', metadata: { full_name: 'Aisha Khan', name: 'Aisha Khan' } };

function fakeSession(account = EMAIL_SIGNUP) {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL,
    app_metadata: { provider: account.provider, providers: [account.provider] },
    user_metadata: account.metadata,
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

async function stubSupabase(page, session = fakeSession()) {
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

/** Put the session in this browser's storage, as a Google sign-in leaves it. */
async function plantSession(page, session) {
  await page.addInitScript((stored) => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function getItem(key) {
      const own = read.call(this, key);
      return own === null && /^sb-[a-z0-9]+-auth-token$/.test(String(key)) ? stored : own;
    };
  }, JSON.stringify(session));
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

    // The wizard starts from the saved age, already chosen.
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

/**
 * An account that never gave an age at sign-up: Google sign-in asks for none.
 *
 * Until 13 December 2026 the wizard started age, weight and height at 22, 70
 * and 170, and NEXT passed all three untouched. A 16- or 17-year-old who
 * signed in with Google and tapped through was saved as a 22-year-old with a
 * BMI of 24.2, so the coach's under-18 and low-BMI rules
 * (supabase/functions/_shared/coach-guard.ts) could never apply to them.
 */
test.describe('an account with no age from sign-up (Google)', () => {
  test.skip(
    ({ browserName }) => browserName === 'webkit',
    'Playwright does not intercept cross-origin Supabase calls in WebKit',
  );

  test('cannot pass age, weight or height without choosing, and saves what was chosen', async ({ page }) => {
    const session = fakeSession(GOOGLE_SIGNIN);
    const seen = await stubSupabase(page, session);
    await plantSession(page, session);
    await page.goto('/onboarding');

    const next = page.getByRole('button', { name: /NEXT/ });
    await page.getByRole('button', { name: /^MALE/ }).click();
    await next.click();
    await page.getByRole('radiogroup', { name: 'Choose your athlete' }).getByRole('radio').first().click();
    await next.click();

    // Age: nothing chosen, and positioning the list on mount does not choose
    // one either (its scroll events are ignored until the person acts).
    const age = page.getByRole('spinbutton', { name: 'Age' });
    await expect(age).toHaveAttribute('aria-valuetext', 'Not chosen');
    await page.waitForTimeout(800);
    await expect(age).toHaveAttribute('aria-valuetext', 'Not chosen');
    await expect(age).not.toHaveAttribute('aria-valuenow');
    await expect(next).toBeDisabled();
    await expect(page.getByText('Scroll or tap a number to choose.')).toBeVisible();
    // Choose 17, the case the under-18 rule exists for.
    await age.focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    await expect(age).toHaveAttribute('aria-valuenow', '17');
    await expect(next).toBeEnabled();
    await next.click();

    // Weight: same rule, and no BMI line yet (it needs a height).
    const weight = page.getByRole('spinbutton', { name: 'Weight' });
    await expect(weight).toHaveAttribute('aria-valuetext', 'Not chosen');
    await expect(next).toBeDisabled();
    await expect(page.getByText(/Your BMI is/)).toHaveCount(0);
    await weight.focus();
    await page.keyboard.press('Home'); // 30
    await page.keyboard.press('PageDown'); // 40
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
    await expect(weight).toHaveAttribute('aria-valuenow', '45');
    await next.click();

    // Height: same rule; the BMI line appears once both are known.
    const height = page.getByRole('spinbutton', { name: 'Height' });
    await expect(height).toHaveAttribute('aria-valuetext', 'Not chosen');
    await expect(next).toBeDisabled();
    await height.focus();
    await page.keyboard.press('ArrowDown'); // the number in the frame
    await expect(height).toHaveAttribute('aria-valuenow', '170');
    await expect(page.getByText(/Your BMI is 15\.6/)).toContainText('Underweight');
    await next.click();

    await page.getByRole('button', { name: /Become more consistent/ }).click();
    await next.click();
    await page.getByRole('button', { name: /I've never worked out/ }).click();
    await next.click();
    await page.getByRole('button', { name: /3 days \/ week/ }).click();
    await next.click();
    await next.click(); // meet your athlete
    expect(seen.profileWrites, 'nothing is written before the last step').toEqual([]);
    await page.getByRole('button', { name: "Let's Go!" }).click();

    // The values the person chose, not 22, 70 and 170.
    await expect.poll(() => seen.profileWrites.find((w) => w.onboarding_complete)).toMatchObject({
      age: 17, weight_kg: 45, height_cm: 170, bmi: 15.6, onboarding_complete: true,
    });
  });
});
