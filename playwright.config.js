import { defineConfig, devices } from '@playwright/test';
import { BASE_URL, CSP_BASE_URL, CSP_PORT, E2E_PORT as PORT, IS_LOCAL } from './tests/support/servers.js';

/**
 * Playwright configuration for GameFit.
 *
 * Tests run against the PRODUCTION build (`vite preview`), not the dev server.
 * The two differ in the ways that matter here: the dev server does not code
 * split, does not run the SEO-file generation plugin, and does not substitute
 * VITE_SITE_URL into index.html. Testing the dev server would pass while the
 * thing users receive was broken.
 */
const isCI = !!process.env.CI;

export default defineConfig({
  testDir: './tests',
  // tests/unit/ holds Node test-runner files (`npm run test:unit`). Playwright's
  // default pattern matches `*.test.ts`, so without this it imports them while
  // collecting specs, and `node:test` then runs them inside the Playwright
  // process on every e2e run (even `--list`), outside either runner's report.
  // Verified by listing with and without this line.
  testIgnore: '**/tests/unit/**',
  // Fail the build if a test was accidentally committed with .only on it.
  forbidOnly: isCI,
  // One retry locally to absorb genuine flake; two in CI where machines are
  // slower and noisier. A test that only passes on retry still shows as
  // flaky in the report rather than silently green.
  retries: isCI ? 2 : 1,
  workers: isCI ? 2 : undefined,
  reporter: isCI
    ? [['github'], ['html', { open: 'never' }], ['list']]
    : [['html', { open: 'never' }], ['list']],
  timeout: 45_000,
  expect: { timeout: 10_000 },

  use: {
    baseURL: BASE_URL,
    // Keep a trace for anything that fails, so a CI failure can be replayed
    // locally in the trace viewer instead of guessed at from a log line.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: isCI ? 'retain-on-failure' : 'off',
    actionTimeout: 15_000,
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      // GameFit is mobile-first and this is where most of its users are.
      name: 'mobile-safari',
      use: { ...devices['iPhone 13'] },
    },
  ],

  // Only start a server when pointing at localhost. Set E2E_BASE_URL to run
  // the same suite against a deployed environment.
  //
  // Two servers over the same build. Playwright starts them in this order and
  // runs no test until both answer, so the second never serves a stale build
  // to a test (it also reads dist/ on every request).
  webServer: IS_LOCAL
    ? [{
        command: `npm run build && npm run preview -- --port ${PORT} --strictPort`,
        // Set through Playwright's env rather than inline in the command,
        // because `VAR=value cmd` is not valid syntax in the Windows shell
        // that spawns this.
        //
        // 1x00000000000000000000AA is Cloudflare's documented always-passes
        // test site key: it resolves instantly, shows no challenge, and skips
        // the domain allowlist. So the suite exercises the real form path
        // without depending on a live captcha service. Supabase still holds
        // the production secret, so a token minted here would not verify —
        // which is fine, because every unauthenticated test asserts a failure
        // path anyway.
        env: {
          ...process.env,
          VITE_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
        },
        url: BASE_URL,
        // Never reuse: a stale `vite preview` left running from an earlier
        // build serves old output, and the suite passes against code that is
        // not the code under test. Better to fail loudly on a port clash.
        reuseExistingServer: false,
        timeout: 180_000,
        stdout: 'pipe',
        stderr: 'pipe',
      }, {
        // The same dist/ with every header in vercel.json applied, which
        // `vite preview` does not send. Only tests/csp.spec.js uses it.
        command: `node tests/support/vercel-headers-server.mjs --port ${CSP_PORT}`,
        url: `${CSP_BASE_URL}/`,
        reuseExistingServer: false,
        timeout: 180_000,
        stdout: 'pipe',
        stderr: 'pipe',
      }]
    : undefined,
});
