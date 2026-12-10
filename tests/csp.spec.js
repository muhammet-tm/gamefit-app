import { test, expect } from '@playwright/test';
import { waitForCaptcha } from './fixtures.js';
import { CSP_BASE_URL, IS_LOCAL, LOCAL_REPORT_PATH } from './support/servers.js';
import {
  CSP_REPORT_URL, SUPABASE_ORIGIN, headerValue, injectCspMeta, metaPolicy, nativePolicy, readVercelConfig, webPolicy,
} from '../scripts/csp-policy.mjs';

/**
 * The content security policy, enforced by a real browser on the real build.
 *
 * The rest of the suite runs on `vite preview`, which sends no CSP header, so
 * a policy that blocked the app's own requests would pass every other test
 * and break the live site. This spec runs on tests/support/vercel-headers-server.mjs,
 * which serves the same build with every header in vercel.json (its report
 * endpoint pointed at itself, so no report reaches the hosted project), and
 * asserts that the key screens load with zero violations: no
 * `securitypolicyviolation` event and no CSP message in the console.
 *
 * The second half serves each page as the native shells see it: no header,
 * and the policy as the meta element `npm run build:native` writes (same
 * function, scripts/csp-policy.mjs). The real shells load from
 * capacitor://localhost and https://localhost, which a desktop browser cannot
 * be; 'self' is what the policy says about the app's own files in both.
 *
 * Signed-in screens use a session planted in storage (the pattern of
 * tests/friends.spec.js). In Chromium the Supabase calls are answered by
 * routes; in WebKit Playwright does not intercept them and the project
 * refuses the stub token. Either way the policy decides first, so a blocked
 * call is a violation here whatever happens to it afterwards.
 */

const vercel = readVercelConfig();
const LOCAL_SINK = `${CSP_BASE_URL}${LOCAL_REPORT_PATH}`;
const SERVED_POLICY = webPolicy(vercel).replaceAll(CSP_REPORT_URL, LOCAL_SINK);
const SERVED_ENDPOINTS = headerValue(vercel, 'Reporting-Endpoints').replaceAll(CSP_REPORT_URL, LOCAL_SINK);
const NATIVE_POLICY = nativePolicy(vercel);

/** Chromium: "Refused to load ... violates the following Content Security Policy directive". WebKit: "Refused to ... Content Security Policy". */
const CSP_CONSOLE = /content[- ]security[- ]policy|refused to (load|connect|execute|apply|frame|create|evaluate|display)/i;

test.skip(!IS_LOCAL, 'needs the local server that applies vercel.json headers; a deployed environment would receive the test violations as reports');
test.use({ baseURL: CSP_BASE_URL });

/** Records every violation the page sees, every CSP console message, and every request to the project. */
async function watchPolicy(page) {
  const seen = { violations: [], console: [], projectRequests: 0 };
  await page.exposeFunction('__gamefitCspViolation', (v) => { seen.violations.push(v); });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__gamefitCspViolation({
        directive: e.effectiveDirective,
        blocked: e.blockedURI,
        source: e.sourceFile,
        line: e.lineNumber,
        page: location.pathname,
      });
    }, { capture: true });
  });
  page.on('console', (msg) => {
    if (CSP_CONSOLE.test(msg.text())) seen.console.push(`${msg.type()}: ${msg.text()}`);
  });
  page.on('request', (request) => {
    if (request.url().startsWith(`${SUPABASE_ORIGIN}/`)) seen.projectRequests += 1;
  });
  return seen;
}

/**
 * Waits for the page to finish loading: fonts, lazy chunks, the captcha frame.
 * In Chromium the Turnstile frame keeps the network busy, so "networkidle"
 * never comes on the captcha pages; the cap keeps those tests from waiting
 * for nothing.
 */
async function settle(page) {
  await page.waitForLoadState('load');
  await page.waitForLoadState('networkidle', { timeout: 6_000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

const heading = (page) => page.locator('h1').first().waitFor({ state: 'visible', timeout: 15_000 });

const PUBLIC_PAGES = [
  // The splash sends a signed-out visitor to /login.
  { path: '/', ready: async (page) => { await page.waitForURL(/\/login$/, { timeout: 15_000 }); await waitForCaptcha(page); } },
  // The Turnstile script, its frame and its calls (always-passes test key).
  { path: '/login', ready: waitForCaptcha },
  { path: '/register', ready: waitForCaptcha },
  { path: '/premium', ready: heading },
  { path: '/privacy', ready: heading },
];

const SIGNED_IN_PAGES = ['/dashboard', '/train', '/coach', '/leaderboard', '/avatar', '/profile'];

// ------------------------------------------------------------ stub session
const USER_ID = '00000000-0000-4000-8000-0000000000dd';
const EMAIL = 'stub-csp@example.test';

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

async function plantSession(page) {
  const session = fakeSession();
  const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route(/\/(rest|auth|functions|storage)\/v1\//, (route) => route.fulfill(json([])));
  await page.route(/\/auth\/v1\/user/, (route) => route.fulfill(json(session.user)));
  await page.route(/\/rest\/v1\/profiles/, (route) => route.fulfill(json({
    id: USER_ID, email: EMAIL, first_name: 'Stub', last_name: 'Policy', onboarding_complete: true,
    role: 'user', account_type: 'regular', total_xp: 120, current_level: 1, total_coins_earned: 0, total_coins_spent: 0,
    current_streak: 0, best_streak: 0, last_workout_day: null, badges: [], owned_accessories: [], connected_apps: [],
    weekly_goal: 3, avatar_config: { version: 3, class: 'warrior', body: 'male', skin_tone: 'tan', hair: 'short_black' },
    created_at: '2026-11-01T00:00:00Z',
  })));
  await page.route(/\/rest\/v1\/rpc\//, (route) => route.fulfill(json(null)));
  await page.addInitScript((stored) => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function getItem(key) {
      const own = read.call(this, key);
      return own === null && /^sb-[a-z0-9]+-auth-token$/.test(String(key)) ? stored : own;
    };
  }, JSON.stringify(session));
}

/** Serves every page the way the native shells load it: no CSP header, the policy as a meta element. */
async function serveAsNativeShell(page) {
  await page.route((url) => url.origin === CSP_BASE_URL, async (route) => {
    if (!route.request().isNavigationRequest()) return route.fallback();
    const response = await route.fetch();
    const headers = { ...response.headers() };
    delete headers['content-security-policy'];
    delete headers['reporting-endpoints'];
    delete headers['content-length'];
    return route.fulfill({ response, headers, body: injectCspMeta(await response.text(), NATIVE_POLICY) });
  });
}

/** Provokes two violations no app code would: another Supabase project, by fetch and by image. */
async function requestAnotherProject(page) {
  await page.evaluate(async () => {
    await fetch('https://attacker-project.supabase.co/rest/v1/profiles').catch(() => {});
    await new Promise((resolve) => {
      const img = new Image();
      img.onload = resolve;
      img.onerror = resolve;
      img.src = 'https://attacker-project.supabase.co/storage/v1/object/x.png';
    });
  });
}

// ===================================================================
// The web app, with the headers from vercel.json
// ===================================================================

test.describe('web: the policy from vercel.json', () => {
  test('the server sends the vercel.json policy and the web build has no meta policy', async ({ page, request }) => {
    const response = await page.goto('/privacy');
    const headers = response.headers();
    expect(headers['content-security-policy']).toBe(SERVED_POLICY);
    expect(headers['reporting-endpoints']).toBe(SERVED_ENDPOINTS);
    expect(headers['content-security-policy-report-only']).toBeUndefined();
    // Only the report destination differs from production.
    expect(SERVED_POLICY.replaceAll(LOCAL_SINK, CSP_REPORT_URL)).toBe(webPolicy(vercel));
    const html = await (await request.get('/')).text();
    expect(html).toContain('<div id="root">');
    expect(metaPolicy(html), 'the web build must not carry a meta policy').toBeNull();
  });

  test('a request to another Supabase project is blocked and seen', async ({ page }) => {
    const seen = await watchPolicy(page);
    await page.goto('/privacy');
    await heading(page);
    await requestAnotherProject(page);
    await expect.poll(() => seen.violations.map((v) => v.directive).sort()).toEqual(['connect-src', 'img-src']);
    for (const v of seen.violations) expect(v.blocked).toMatch(/^https:\/\/attacker-project\.supabase\.co/);
    // The console check below is live: the browser does log a blocked request.
    expect(seen.console.length).toBeGreaterThan(0);
  });

  for (const { path, ready } of PUBLIC_PAGES) {
    test(`${path} loads with no violation`, async ({ page }) => {
      const seen = await watchPolicy(page);
      const response = await page.goto(path);
      expect(response.headers()['content-security-policy']).toBe(SERVED_POLICY);
      await ready(page);
      await settle(page);
      expect(seen.violations, 'securitypolicyviolation events').toEqual([]);
      expect(seen.console, 'CSP console messages').toEqual([]);
    });
  }

  for (const path of SIGNED_IN_PAGES) {
    test(`${path}, signed in, loads with no violation`, async ({ page }) => {
      const seen = await watchPolicy(page);
      await plantSession(page);
      await page.goto(path);
      await page.locator('nav').first().waitFor({ state: 'visible', timeout: 20_000 });
      expect(new URL(page.url()).pathname).toBe(path);
      await settle(page);
      expect(seen.violations, 'securitypolicyviolation events').toEqual([]);
      expect(seen.console, 'CSP console messages').toEqual([]);
      // The pinned origin was used and allowed, not merely unused.
      expect(seen.projectRequests).toBeGreaterThan(0);
    });
  }
});

// ===================================================================
// The native shells: no header, the policy as a meta element
// ===================================================================

test.describe('native shell: the policy as a meta element', () => {
  // The shells never register the service worker (public/sw-register.js), and
  // a worker would answer navigations before the route below could.
  test.use({ serviceWorkers: 'block' });

  test('the page carries the native policy and no header', async ({ page }) => {
    await serveAsNativeShell(page);
    const response = await page.goto('/privacy');
    expect(response.headers()['content-security-policy']).toBeUndefined();
    const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    expect(policy).toBe(NATIVE_POLICY);
  });

  test('the meta policy blocks another Supabase project', async ({ page }) => {
    const seen = await watchPolicy(page);
    await serveAsNativeShell(page);
    await page.goto('/privacy');
    await heading(page);
    await requestAnotherProject(page);
    await expect.poll(() => seen.violations.map((v) => v.directive).sort()).toEqual(['connect-src', 'img-src']);
  });

  for (const { path, ready } of PUBLIC_PAGES.filter((p) => p.path !== '/')) {
    test(`${path} loads with no violation`, async ({ page }) => {
      const seen = await watchPolicy(page);
      await serveAsNativeShell(page);
      await page.goto(path);
      await ready(page);
      await settle(page);
      expect(seen.violations, 'securitypolicyviolation events').toEqual([]);
      expect(seen.console, 'CSP console messages').toEqual([]);
    });
  }

  for (const path of ['/dashboard', '/coach']) {
    test(`${path}, signed in, loads with no violation`, async ({ page }) => {
      const seen = await watchPolicy(page);
      await plantSession(page);
      await serveAsNativeShell(page);
      await page.goto(path);
      await page.locator('nav').first().waitFor({ state: 'visible', timeout: 20_000 });
      await settle(page);
      expect(seen.violations, 'securitypolicyviolation events').toEqual([]);
      expect(seen.console, 'CSP console messages').toEqual([]);
      expect(seen.projectRequests).toBeGreaterThan(0);
    });
  }
});
