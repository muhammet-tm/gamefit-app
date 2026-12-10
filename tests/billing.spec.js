import { test, expect } from './fixtures.js';

/**
 * Managing Premium from the Profile screen (11 December 2026).
 *
 * - "Manage subscription" opens the Stripe Customer Portal through the
 *   billing function; the old "Manage" was a span that did nothing.
 * - Profile shows Premium as the server sees it (the billing function's
 *   status read), and the webhook's record (account_type) only when that
 *   read cannot be had.
 * - In the store apps there is no portal button, only a sentence.
 *
 * The server half is tested in tests/unit/premium-billing.test.ts. Here the
 * session is planted in storage and every Supabase call is stubbed, so
 * nothing reaches the live project or Stripe. Chromium only: WebKit does not
 * honour these cross-origin stubs (see friends.spec.js), so the calls would
 * escape to the real project. (Checked 11 December 2026: even with the
 * project URL pointed at the preview server, so the calls are same-origin,
 * WebKit's route.fulfill delivers 2xx answers but not 4xx or 5xx ones, which
 * reach the preview server instead.)
 */

const USER_ID = '00000000-0000-4000-8000-0000000000b1';
const EMAIL = 'stub-billing@example.test';
const PORTAL_URL = 'https://billing.stripe.com/p/session/test_stub';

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

/**
 * record:  profiles.account_type, written only by the webhook
 * status:  what GET /functions/v1/billing answers: a body, or a status code
 *          number for a failure
 * portal:  what POST { action: 'portal' } answers: [status, body]
 * native:  pretend to be the Android shell (Capacitor's custom-platform hook,
 *          which keeps the web implementations of its plugins)
 */
async function stubSupabase(page, { record = 'premium', status, portal = [200, { url: PORTAL_URL }], native = false } = {}) {
  const session = fakeSession();
  const seen = { statusReads: [], portalCalls: [], writes: [] };
  await page.route(/\/(rest|auth|functions|storage)\/v1\//, (route) => {
    const r = route.request();
    if (r.method() !== 'GET' && r.method() !== 'HEAD') seen.writes.push(`${r.method()} ${new URL(r.url()).pathname}`);
    return route.fulfill(json([]));
  });
  await page.route(/\/auth\/v1\/user/, (route) => route.fulfill(json(session.user)));
  await page.route(/\/rest\/v1\/rpc\/record_app_open/, (route) => route.fulfill(json('2026-12-11')));
  await page.route(/\/rest\/v1\/profiles/, (route) => route.fulfill(json({
    id: USER_ID, email: EMAIL, first_name: 'Stub', last_name: 'Billing', onboarding_complete: true, role: 'user',
    account_type: record, total_xp: 400, current_level: 2, total_coins_earned: 0, total_coins_spent: 0,
    current_streak: 0, best_streak: 1, last_workout_day: null, badges: [], owned_accessories: [], connected_apps: [],
    weekly_goal: 3, avatar_config: { version: 3, class: 'warrior', body: 'male', skin_tone: 'tan', hair: 'short_black' },
    created_at: '2026-11-01T00:00:00Z',
  })));
  await page.route(/\/functions\/v1\/billing/, (route) => {
    const r = route.request();
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 200, body: 'ok' });
    if (r.method() === 'GET') {
      seen.statusReads.push(r.url());
      if (typeof status === 'number') return route.fulfill(json({ error: 'stubbed failure' }, status));
      return route.fulfill(json(status ?? { premium: record === 'premium', source: 'stripe', manageable: record === 'premium', meta: { version: 1 } }));
    }
    seen.writes.push(`${r.method()} ${new URL(r.url()).pathname}`);
    seen.portalCalls.push(r.postDataJSON());
    if (typeof portal[1] === 'string') return route.fulfill({ status: portal[0], contentType: 'text/html', body: portal[1] });
    return route.fulfill(json(portal[1], portal[0]));
  });
  // The portal itself: a page of our own, so the test never reaches Stripe.
  await page.route('https://billing.stripe.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Stub portal</title><h1>Stub portal</h1>' }));
  await page.addInitScript(({ stored, asNative }) => {
    if (asNative) window.CapacitorCustomPlatform = { name: 'android', plugins: {} };
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function getItem(key) {
      const own = read.call(this, key);
      return own === null && /^sb-[a-z0-9]+-auth-token$/.test(String(key)) ? stored : own;
    };
  }, { stored: JSON.stringify(session), asNative: native });
  return seen;
}

const manageButton = (page) => page.getByRole('button', { name: /Manage subscription/ });
const account = (page) => page.getByRole('heading', { name: 'Account' }).locator('xpath=../..');

async function openProfile(page) {
  await page.goto('/profile');
  await expect(page.getByRole('heading', { name: 'Account' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Stub Billing' })).toBeVisible();
}

test.describe('managing Premium from Profile, against a stubbed backend', () => {
  test.skip(({ browserName }) => browserName === 'webkit',
    'Playwright does not intercept cross-origin Supabase calls in WebKit');

  test('a subscriber opens the Stripe portal for their own account and lands on it', async ({ page, consoleErrors }) => {
    const seen = await stubSupabase(page);
    await openProfile(page);
    await expect(account(page).getByText('Premium Active')).toBeVisible();
    await expect(page.getByText('PRO', { exact: true })).toBeVisible();
    // The old row's dead "Manage" span is gone; this one is a real button.
    await expect(page.getByText('Manage →')).toHaveCount(0);
    await expect(manageButton(page)).toBeVisible();
    await expect(manageButton(page)).toContainText('Cancel, change your card, or see invoices');

    await manageButton(page).click();
    await page.waitForURL(PORTAL_URL);
    await expect(page.getByRole('heading', { name: 'Stub portal' })).toBeVisible();
    // The app sends only the action: the server picks the customer and the return address.
    expect(seen.portalCalls).toEqual([{ action: 'portal' }]);
    // The status read is a GET: the only call to billing that is not a read
    // is the button's own.
    expect(seen.statusReads.length).toBeGreaterThan(0);
    expect(seen.writes.filter((w) => w.includes('/functions/v1/billing'))).toEqual(['POST /functions/v1/billing']);
    expect(consoleErrors).toEqual([]);
  });

  test('the server\'s answer wins over the record: a past-due account is not shown as Premium, and can still manage billing', async ({ page }) => {
    await stubSupabase(page, { record: 'premium', status: { premium: false, source: 'stripe', manageable: true, meta: { version: 1 } } });
    await openProfile(page);
    await expect(account(page).getByRole('button', { name: 'Upgrade to Premium' })).toBeVisible();
    await expect(account(page).getByText('Premium Active')).toHaveCount(0);
    await expect(page.getByText('PRO', { exact: true })).toHaveCount(0);
    await expect(manageButton(page)).toBeVisible();
  });

  test('a late webhook does not hide Premium the server already confirms', async ({ page }) => {
    await stubSupabase(page, { record: 'regular', status: { premium: true, source: 'stripe', manageable: true, meta: { version: 1 } } });
    await openProfile(page);
    await expect(account(page).getByText('Premium Active')).toBeVisible();
    await expect(manageButton(page)).toBeVisible();
  });

  test('when the status read fails, the record is shown (display only)', async ({ page }) => {
    for (const [record, active] of [['premium', true], ['regular', false]]) {
      const seen = await stubSupabase(page, { record, status: 503 });
      await openProfile(page);
      await expect.poll(() => seen.statusReads.length).toBeGreaterThan(0);
      await expect(account(page).getByText('Premium Active')).toHaveCount(active ? 1 : 0);
      await expect(account(page).getByRole('button', { name: 'Upgrade to Premium' })).toHaveCount(active ? 0 : 1);
      await expect(manageButton(page)).toHaveCount(active ? 1 : 0);
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });

  test('an account with nothing to manage is offered the upgrade and no portal', async ({ page }) => {
    const seen = await stubSupabase(page, { record: 'regular', status: { premium: false, source: 'none', manageable: false, meta: { version: 1 } } });
    await openProfile(page);
    await expect.poll(() => seen.statusReads.length).toBeGreaterThan(0);
    await expect(account(page).getByRole('button', { name: 'Upgrade to Premium' })).toBeVisible();
    await expect(manageButton(page)).toHaveCount(0);
    await expect(page.getByText('Manage your subscription on the GameFit website.')).toHaveCount(0);
  });

  test('when Stripe has no portal settings saved, the reason is shown and the page stays', async ({ page }) => {
    const message = 'Subscription management is not available yet. Please try again later, or contact support to change or cancel your subscription.';
    const seen = await stubSupabase(page, { portal: [503, { error: 'Portal not configured', code: 'portal_not_configured', message }] });
    await openProfile(page);
    await manageButton(page).click();
    await expect(page.getByRole('alert')).toHaveText(message);
    expect(new URL(page.url()).pathname).toBe('/profile');
    await expect(manageButton(page)).toBeEnabled();
    expect(seen.portalCalls).toEqual([{ action: 'portal' }]);
  });

  test('a failure that is not the function\'s own answer shows a plain sentence, not the client library\'s', async ({ page }) => {
    await stubSupabase(page, { portal: [502, '<html><body>Bad gateway</body></html>'] });
    await openProfile(page);
    await manageButton(page).click();
    await expect(page.getByRole('alert')).toHaveText('Could not open subscription management. Please try again.');
    await expect(page.getByText(/non-2xx/)).toHaveCount(0);
  });

  test('an answer that is not an https address is not followed', async ({ page }) => {
    await stubSupabase(page, { portal: [200, { url: 'javascript:alert(1)' }] });
    await openProfile(page);
    await manageButton(page).click();
    await expect(page.getByRole('alert')).toHaveText('Could not open subscription management. Please try again.');
    expect(new URL(page.url()).pathname).toBe('/profile');
  });

  test('in the store apps there is no portal button and no link, only a sentence', async ({ page }) => {
    const seen = await stubSupabase(page, { native: true });
    await openProfile(page);
    await expect(account(page).getByText('Premium Active')).toBeVisible();
    await expect(page.getByText('Manage your subscription on the GameFit website.')).toBeVisible();
    await expect(manageButton(page)).toHaveCount(0);
    await expect(account(page).getByRole('link')).toHaveCount(0);
    expect(seen.portalCalls).toEqual([]);
    // The Premium page keeps its own store-app rule.
    await page.goto('/premium');
    await expect(page.getByRole('heading', { level: 1, name: "You're Premium!" })).toBeVisible();
  });
});
