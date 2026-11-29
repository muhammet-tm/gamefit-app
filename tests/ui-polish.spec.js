import { test, expect, waitForCaptcha } from './fixtures.js';

/**
 * Interface defects found while capturing the release d1de16b for the book
 * chapter, and their fixes (branch fix/ui-polish-d1de16b):
 *
 * - the Avatar tab was wider than the phone, which pushed the bottom
 *   navigation off the right and bottom edges;
 * - the meal sheets left an undimmed strip at the top of the screen;
 * - a Premium account was shown its own plans as locked;
 * - coin figures had no unit; the calorie ring did not group digits;
 * - the plan rating buttons broke their labels over two lines;
 * - the Premium hero offered leaderboards, which are free;
 * - Home and the Avatar screen named the same rank differently.
 *
 * Signed in, in Chromium only, against a stubbed Supabase (the approach of
 * release-candidate.spec.js; WebKit does not honour these cross-origin stubs).
 * Nothing reaches the live project, and each test checks that the sign-in
 * stub fired.
 */

const USER_ID = '00000000-0000-4000-8000-0000000000dd';
const EMAIL = 'stub-polish@example.test';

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

const ESTIMATE = { meal_name: 'Grilled chicken with rice', calories: 540, protein_g: 42, carbs_g: 55, fat_g: 14, health_score: 8, notes: '' };
const PLAN = 'Day 1: squats, 3 sets of 12.\n\nThis is general guidance only, not medical advice.';

/**
 * Level 2, so four of the five ranks on the Avatar rank path are locked: each
 * locked card carries the visually hidden ", locked" that once widened the page.
 */
async function stubSupabase(page, { accountType = 'premium', workouts = [] } = {}) {
  const session = fakeSession();
  const seen = { token: 0, coach: [] };
  await page.route(/\/(rest|auth|functions|storage)\/v1\//, (route) => route.fulfill(json([])));
  await page.route(/\/auth\/v1\/token/, (route) => { seen.token += 1; return route.fulfill(json(session)); });
  await page.route(/\/auth\/v1\/user/, (route) => route.fulfill(json(session.user)));
  await page.route(/\/rest\/v1\/profiles/, (route) => route.fulfill(json({
    id: USER_ID, email: EMAIL, first_name: 'Stub', last_name: 'Polish', onboarding_complete: true, role: 'user',
    account_type: accountType, ai_requests_this_month: 0, total_xp: 540, current_level: 2, total_coins_earned: 1540,
    total_coins_spent: 0, current_streak: 0, best_streak: 1, badges: [], owned_accessories: [], connected_apps: [],
    avatar_config: {}, weekly_goal: 3, created_at: new Date().toISOString(),
  })));
  await page.route(/\/rest\/v1\/workouts/, (route) => route.fulfill(json(workouts)));
  await page.route(/\/storage\/v1\/object\/meal-photos\//, (route) => route.fulfill(json({ Key: 'meal-photos/x' })));
  await page.route(/\/storage\/v1\/object\/sign\/meal-photos\//, (route) => route.fulfill(json({ statusCode: '400', message: 'no signed url in this test' }, 400)));
  await page.route(/\/functions\/v1\/coach-g/, (route) => {
    const body = route.request().postDataJSON();
    seen.coach.push(body);
    if (body.type === 'meal_analysis') return route.fulfill(json({ analysis: ESTIMATE, meta: { version: 1 } }));
    return route.fulfill(json({ reply: PLAN, meta: { version: 1 } }));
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

/** Two animation frames, so layout and Chrome's viewport fit have both run. */
const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/**
 * The page fits the phone. Both halves are needed: in mobile emulation Chrome
 * widens the layout viewport to fit content that overflows it, so a page
 * that is too wide shows up as innerWidth > the phone's width, while
 * scrollWidth and innerWidth agree with each other (436 and 436 on d1de16b).
 */
async function expectFits(page, width, height, where) {
  await settle(page);
  const m = await page.evaluate(() => {
    const nav = document.querySelector('nav').getBoundingClientRect();
    return {
      innerWidth, innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      navRight: nav.right, navBottom: nav.bottom,
    };
  });
  expect(m.innerWidth, `${where}: the layout viewport grew past the phone's width`).toBe(width);
  expect(m.scrollWidth, `${where}: the page is wider than the viewport`).toBeLessThanOrEqual(m.innerWidth);
  expect(m.navRight, `${where}: the bottom nav runs off the right edge`).toBeLessThanOrEqual(width);
  expect(m.navBottom, `${where}: the bottom nav runs off the bottom edge`).toBeLessThanOrEqual(height);
}

test.describe('interface polish of d1de16b, signed in against a stubbed backend', () => {
  test.skip(({ browserName }) => browserName === 'webkit', 'Playwright does not intercept cross-origin Supabase calls in WebKit');

  for (const [width, height] of [[390, 844], [430, 932]]) {
    test.describe(`on a ${width} px phone`, () => {
      test.use({ viewport: { width, height }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

      test('the Avatar and Kit Bag tabs fit the screen, and the rank path still scrolls by keyboard', async ({ page }) => {
        const seen = await stubSupabase(page);
        await signIn(page, seen);
        await page.goto('/avatar');
        const row = page.getByRole('region', { name: 'Rank path' });
        await expect(row.getByText('Elite', { exact: true })).toBeAttached();
        await expectFits(page, width, height, 'Avatar tab');

        // The row is still the sideways scroller, and the keyboard moves it.
        const sizes = await row.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
        expect(sizes.sw, 'the rank path no longer overflows, so this test no longer covers it').toBeGreaterThan(sizes.cw);
        await row.focus();
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowRight');
        await expect.poll(() => row.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
        await expectFits(page, width, height, 'Avatar tab, rank path scrolled');

        await page.getByRole('button', { name: 'Shop', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Kit Bag' })).toBeVisible();
        await expectFits(page, width, height, 'Kit Bag tab');
      });
    });
  }

  test.describe('on a 390 px phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

    test('the meal sheets dim the whole screen, from the top edge down', async ({ page }) => {
      const seen = await stubSupabase(page);
      await signIn(page, seen);
      await page.goto('/coach');
      await page.getByRole('button', { name: 'Nutrition', exact: true }).click();
      // The ring groups its digits like the goal beside it.
      await expect(page.getByText('2,000', { exact: true })).toHaveCount(2);

      const backdropOf = (dialog) => dialog.evaluate((el) => {
        const b = el.parentElement;
        const r = b.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, marginTop: getComputedStyle(b).marginTop, innerHeight };
      });

      await page.getByRole('button', { name: /Add Meal Manually/ }).click();
      const addMeal = page.getByRole('dialog', { name: 'Add Meal' });
      await expect(addMeal).toBeVisible();
      let b = await backdropOf(addMeal);
      expect(b, 'the Add Meal backdrop starts below the top edge').toMatchObject({ top: 0, marginTop: '0px' });
      expect(b.bottom).toBe(b.innerHeight);
      await addMeal.getByRole('button', { name: 'Close' }).click();
      await expect(addMeal).toHaveCount(0);

      const photo = await page.evaluate(async () => {
        const c = document.createElement('canvas');
        c.width = 32;
        c.height = 24;
        c.getContext('2d').fillRect(0, 0, 16, 12);
        const bytes = new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer());
        let s = '';
        for (const x of bytes) s += String.fromCharCode(x);
        return btoa(s);
      });
      await page.getByTestId('meal-photo-input').setInputFiles({ name: 'meal.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(photo, 'base64') });
      const estimate = page.getByRole('dialog', { name: 'Check the estimate' });
      await expect(estimate).toBeVisible();
      expect(seen.coach.map((c) => c.type)).toEqual(['meal_analysis']);
      b = await backdropOf(estimate);
      expect(b, 'the meal estimate backdrop starts below the top edge').toMatchObject({ top: 0, marginTop: '0px' });
      expect(b.bottom).toBe(b.innerHeight);
    });

    test('a plan\'s rating buttons keep each label on one line', async ({ page }) => {
      const seen = await stubSupabase(page);
      await signIn(page, seen);
      await page.goto('/coach');
      await page.getByRole('button', { name: /Generate Plan/ }).click();
      await expect(page.getByText('Rate this plan:')).toBeVisible();
      for (const name of ['Too Easy', 'Just Right', 'Too Hard']) {
        const lines = await page.getByRole('button', { name, exact: true }).evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.bottom))).size;
        });
        expect(lines, `"${name}" breaks over ${lines} lines`).toBe(1);
      }
    });
  });

  test('a Premium account is not shown the Premium plans as locked', async ({ page }) => {
    const seen = await stubSupabase(page, { accountType: 'premium' });
    await signIn(page, seen);
    await page.goto('/coach');
    await expect(page.getByRole('button', { name: /Generate Plan/ })).toBeVisible();
    await expect(page.getByText('Premium Plans')).toHaveCount(0);
    await expect(page.getByText('Marathon Training')).toHaveCount(0);
  });

  test('a free account sees the Premium plans as locked', async ({ page }) => {
    const seen = await stubSupabase(page, { accountType: 'regular' });
    await signIn(page, seen);
    await page.goto('/coach');
    await expect(page.getByText('Premium Plans')).toBeVisible();
    await expect(page.getByText('Marathon Training')).toBeVisible();
  });

  test('coin figures carry their unit, and Home and the Avatar screen name the rank alike', async ({ page }) => {
    const seen = await stubSupabase(page, {
      workouts: [{
        id: '00000000-0000-4000-8000-0000000000e1', user_id: USER_ID, exercise_type: 'Running', duration_min: 120,
        intensity_level: 'High', xp_earned: 1080, coins_earned: 108, notes: '', created_at: new Date().toISOString(),
      }],
    });
    await signIn(page, seen);
    // Home: the rank, the grouped coin tile, and the Recent Activity row.
    await expect(page.getByRole('main').getByText('Beginner I', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('1,540', { exact: true })).toBeVisible();
    await expect(page.getByText('+1,080 XP', { exact: true })).toBeVisible();
    await expect(page.getByText('+108 coins', { exact: true })).toBeVisible();

    await page.goto('/avatar');
    await expect(page.getByRole('main').getByText('Beginner I', { exact: true }).first()).toBeVisible();

    // Log Workout's preview names coins as it names XP.
    await page.goto('/train');
    await expect(page.getByText(/^\+[\d,]+ XP$/)).toBeVisible();
    await expect(page.getByText(/^\+[\d,]+ coins?$/)).toBeVisible();
  });

  test('the Premium hero names only what Premium adds, under a crown in the gold fill', async ({ page }) => {
    const seen = await stubSupabase(page, { accountType: 'regular' });
    await signIn(page, seen);
    await page.goto('/premium');
    const hero = page.getByRole('heading', { name: 'Unlock Your Full Potential' }).locator('..');
    await expect(hero).toContainText('meal-photo analysis');
    await expect(hero).toContainText('PRO badge');
    await expect(hero).not.toContainText(/leaderboard/i);
    // #F4B044, the gold fill, in either theme.
    await expect(hero.locator('svg').first()).toHaveCSS('color', 'rgb(244, 176, 68)');
  });
});
