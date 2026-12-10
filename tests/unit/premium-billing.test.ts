// Premium billing (11 December 2026): the two findings held after Phase 27.
//
//   1. No way to cancel Premium. The billing function opens a Stripe Customer
//      Portal session for the caller's own stored customer, with Stripe's
//      default configuration and a return address from the Origin allowlist.
//      Profile shows a button on the web and only text in the store apps.
//   2. The app showed Premium from account_type while the server gated with a
//      live Stripe check. The server's answer (_shared/premium.ts) now has a
//      five-minute per-isolate cache of positive answers, treats a Stripe 429,
//      5xx, network failure or refused key as "Stripe did not answer" (the
//      webhook's record decides) instead of "not Premium", and is what the
//      screens show, through the billing function's status read.
//
// The billing handler runs under Node with Supabase and Stripe faked
// (delete-account-fakes/, as in audit-edge-2026-12-10.test.ts). coach-g's gate
// is tested in premium-coach.test.ts: its harness fakes the same modules
// differently, and a test file is one process. Nothing here touches a network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PREMIUM_CACHE_MAX, PREMIUM_CACHE_TTL_MS, checkPremium, clearPremiumCache, premiumCacheSize, stripeAnswered, verifyPremium,
} from '../../supabase/functions/_shared/premium.ts';
import {
  FAILED_TTL_MS, STATUS_TTL_MS, billingEntry, createPremiumStatusStore, parseStatus, premiumView,
} from '../../src/lib/premiumStatus.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

// ---------------------------------------------------------------- fakes

type Sub = { status: string; customer: unknown };
/** A Stripe client whose retrieve answers from `answer`, counting calls. */
function stripeWith(answer: (id: string) => Sub | Promise<Sub>) {
  const calls: string[] = [];
  return {
    calls,
    subscriptions: {
      async retrieve(id: string) {
        calls.push(id);
        return answer(id);
      },
    },
  };
}
const stripeError = (fields: Record<string, unknown>) => Object.assign(new Error('stripe failed'), fields);
const RATE_LIMITED = stripeError({ type: 'StripeRateLimitError', statusCode: 429, code: 'rate_limit' });
const NO_SUCH_SUB = stripeError({ type: 'StripeInvalidRequestError', statusCode: 404, code: 'resource_missing' });

const PROFILE = { stripe_subscription_id: 'sub_1', stripe_customer_id: 'cus_1', account_type: 'premium' };
const T0 = 1_000_000_000_000;

/** Runs `fn` with console.error captured; returns what it logged. */
async function quietly<T>(fn: () => Promise<T>): Promise<{ value: T; logs: string[] }> {
  const logs: string[] = [];
  const saved = console.error;
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  try {
    return { value: await fn(), logs };
  } finally {
    console.error = saved;
  }
}

// ======================================================= 2. the server's answer

test('premium: no subscription on the profile is not Premium, and Stripe is not asked', async () => {
  clearPremiumCache();
  const stripe = stripeWith(() => { throw new Error('must not be called'); });
  for (const profile of [null, undefined, {}, { stripe_subscription_id: null, account_type: 'premium' }]) {
    assert.deepEqual(await checkPremium(profile, stripe, T0), { premium: false, source: 'none' });
  }
  assert.deepEqual(stripe.calls, []);
});

test('premium: an active or trialing subscription of the profile\'s own customer is Premium', async () => {
  for (const status of ['active', 'trialing']) {
    clearPremiumCache();
    const stripe = stripeWith(() => ({ status, customer: 'cus_1' }));
    assert.deepEqual(await checkPremium(PROFILE, stripe, T0), { premium: true, source: 'stripe' }, status);
  }
  // An expanded customer object counts the same as its id.
  clearPremiumCache();
  assert.equal((await checkPremium(PROFILE, stripeWith(() => ({ status: 'active', customer: { id: 'cus_1' } })), T0)).premium, true);
  // Any other status, or another customer's subscription, is not Premium, whatever the record says.
  for (const sub of [
    { status: 'past_due', customer: 'cus_1' }, { status: 'unpaid', customer: 'cus_1' }, { status: 'canceled', customer: 'cus_1' },
    { status: 'incomplete', customer: 'cus_1' }, { status: 'active', customer: 'cus_other' }, { status: 'active', customer: null },
  ]) {
    clearPremiumCache();
    assert.deepEqual(await checkPremium(PROFILE, stripeWith(() => sub), T0), { premium: false, source: 'stripe' }, JSON.stringify(sub));
  }
});

test('premium: a positive answer is cached for five minutes per isolate; a negative one is not', async () => {
  clearPremiumCache();
  assert.equal(PREMIUM_CACHE_TTL_MS, 5 * 60 * 1000);
  const stripe = stripeWith(() => ({ status: 'active', customer: 'cus_1' }));
  assert.equal((await checkPremium(PROFILE, stripe, T0)).source, 'stripe');
  // A loop of requests from one account asks Stripe once.
  for (let i = 1; i <= 50; i += 1) {
    assert.deepEqual(await checkPremium(PROFILE, stripe, T0 + i * 1000), { premium: true, source: 'cache' });
  }
  assert.equal(stripe.calls.length, 1);
  // Expired: Stripe is asked again.
  assert.equal((await checkPremium(PROFILE, stripe, T0 + PREMIUM_CACHE_TTL_MS)).source, 'stripe');
  assert.equal(stripe.calls.length, 2);

  // The cache is keyed by subscription and customer: a new subscription, or
  // the same id under another customer, is asked about afresh.
  assert.equal((await checkPremium({ ...PROFILE, stripe_subscription_id: 'sub_2' }, stripeWith(() => ({ status: 'active', customer: 'cus_1' })), T0)).source, 'stripe');
  assert.deepEqual(await checkPremium({ ...PROFILE, stripe_customer_id: 'cus_2' }, stripeWith(() => ({ status: 'active', customer: 'cus_1' })), T0),
    { premium: false, source: 'stripe' });

  // Not Premium is asked every time, so a card fixed in the portal counts at once.
  clearPremiumCache();
  let status = 'past_due';
  const changing = stripeWith(() => ({ status, customer: 'cus_1' }));
  assert.equal((await checkPremium(PROFILE, changing, T0)).premium, false);
  status = 'active';
  assert.deepEqual(await checkPremium(PROFILE, changing, T0 + 1), { premium: true, source: 'stripe' });
  assert.equal(changing.calls.length, 2);
});

test('premium: the cache holds at most PREMIUM_CACHE_MAX answers and drops the oldest first', async () => {
  clearPremiumCache();
  const stripe = stripeWith(() => ({ status: 'active', customer: 'cus_1' }));
  for (let i = 0; i < PREMIUM_CACHE_MAX + 10; i += 1) {
    await checkPremium({ ...PROFILE, stripe_subscription_id: `sub_${i}` }, stripe, T0);
  }
  assert.equal(premiumCacheSize(), PREMIUM_CACHE_MAX);
  const before = stripe.calls.length;
  assert.equal((await checkPremium({ ...PROFILE, stripe_subscription_id: 'sub_0' }, stripe, T0)).source, 'stripe', 'the oldest was dropped');
  assert.equal((await checkPremium({ ...PROFILE, stripe_subscription_id: `sub_${PREMIUM_CACHE_MAX + 9}` }, stripe, T0)).source, 'cache');
  assert.equal(stripe.calls.length, before + 1);
  clearPremiumCache();
  assert.equal(premiumCacheSize(), 0);
});

test('premium: when Stripe does not answer (429, 5xx, network, refused key) the webhook\'s record decides, and is not cached', async () => {
  const failures = [
    RATE_LIMITED,
    stripeError({ type: 'StripeRateLimitError', statusCode: 429, code: 'lock_timeout' }),
    stripeError({ type: 'StripeAPIError', statusCode: 500 }),
    stripeError({ type: 'StripeAPIError', statusCode: 503 }),
    stripeError({ type: 'StripeConnectionError' }),
    stripeError({ type: 'StripeAuthenticationError', statusCode: 401 }),
    stripeError({ type: 'StripePermissionError', statusCode: 403 }),
    new TypeError('fetch failed'),
    'not even an error',
  ];
  for (const failure of failures) {
    assert.equal(stripeAnswered(failure), false, String((failure as { type?: string }).type ?? failure));
    clearPremiumCache();
    const stripe = stripeWith(() => { throw failure; });
    const premium = await quietly(() => checkPremium(PROFILE, stripe, T0));
    assert.deepEqual(premium.value, { premium: true, source: 'record' });
    const regular = await quietly(() => checkPremium({ ...PROFILE, account_type: 'regular' }, stripe, T0));
    assert.deepEqual(regular.value, { premium: false, source: 'record' });
    assert.equal(premiumCacheSize(), 0, 'a fallback answer is not cached');
    // The log names the failure's class, never an id or a message.
    assert.equal(premium.logs.length, 1);
    assert.match(premium.logs[0], /^premium: Stripe did not answer \(.*\); the webhook's record decided \(premium\)$/);
    assert.doesNotMatch(premium.logs.join('\n'), /sub_1|cus_1|stripe failed/);
  }
});

test('premium: a subscription Stripe does not know is not Premium even when the record says so', async () => {
  for (const answer of [
    NO_SUCH_SUB,
    stripeError({ type: 'StripeInvalidRequestError', statusCode: 400 }),
    stripeError({ code: 'resource_missing' }),
  ]) {
    assert.equal(stripeAnswered(answer), true);
    clearPremiumCache();
    const result = await quietly(() => checkPremium(PROFILE, stripeWith(() => { throw answer; }), T0));
    assert.deepEqual(result.value, { premium: false, source: 'stripe' });
    assert.deepEqual(result.logs, []);
  }
});

test('premium: a cached positive answer survives a Stripe rate limit without asking Stripe', async () => {
  clearPremiumCache();
  let fail = false;
  const stripe = stripeWith(() => { if (fail) throw RATE_LIMITED; return { status: 'active', customer: 'cus_1' }; });
  await checkPremium(PROFILE, stripe, T0);
  fail = true;
  // Even with the record saying regular (a late webhook), the fresh positive answer stands.
  assert.deepEqual(await checkPremium({ ...PROFILE, account_type: 'regular' }, stripe, T0 + 60_000), { premium: true, source: 'cache' });
  assert.equal(stripe.calls.length, 1);
});

test('premium: verifyPremium is checkPremium\'s yes or no, and helpers.ts re-exports both', async () => {
  clearPremiumCache();
  assert.equal(await verifyPremium(PROFILE, stripeWith(() => ({ status: 'active', customer: 'cus_1' }))), true);
  clearPremiumCache();
  assert.equal(await verifyPremium(PROFILE, stripeWith(() => { throw NO_SUCH_SUB; })), false);
  clearPremiumCache();
  assert.equal((await quietly(() => verifyPremium(PROFILE, stripeWith(() => { throw RATE_LIMITED; })))).value, true);
  clearPremiumCache();
  assert.match(source('supabase/functions/_shared/helpers.ts'), /export \{ checkPremium, verifyPremium \} from '\.\/premium\.ts';/);
  assert.match(source('supabase/functions/coach-g/index.ts'), /const isPremium = await verifyPremium\(profile, stripe\);/);
});

// ================================================ 1. the billing function

const USER = '00000000-0000-4000-8000-00000000cccc';
const EMAIL = 'payer@example.com';
const ORIGIN = 'https://gamefit-app.vercel.app';
const FAKE_ENV: Record<string, string> = {
  SUPABASE_URL: 'http://supabase.invalid',
  SUPABASE_ANON_KEY: 'test-anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  STRIPE_SECRET_KEY: 'sk_test_never_logged',
};
type Handler = (req: Request) => Promise<Response>;
let billingHandler: Handler | null = null;

async function loadBilling(): Promise<Handler> {
  if (billingHandler) return billingHandler;
  const g = globalThis as Record<string, unknown>;
  const fake = (file: string) => pathToFileURL(path.join(HERE, 'delete-account-fakes', file)).href;
  const hooks = `
    const FAKES = ${JSON.stringify({ 'npm:@supabase/supabase-js': fake('supabase.mjs'), 'npm:stripe': fake('stripe.mjs') })};
    export async function resolve(specifier, context, nextResolve) {
      for (const prefix of Object.keys(FAKES)) {
        if (specifier === prefix || specifier.startsWith(prefix + '@')) return { url: FAKES[prefix], shortCircuit: true };
      }
      return nextResolve(specifier, context);
    }`;
  register(`data:text/javascript,${encodeURIComponent(hooks)}`);
  g.__deleteAccount = { env: FAKE_ENV, trace: [] };
  let captured: Handler | null = null;
  g.Deno = { serve: (h: Handler) => { captured = h; }, env: { get: (key: string) => FAKE_ENV[key] } };
  await import(pathToFileURL(path.join(HERE, '../../supabase/functions/billing/index.ts')).href);
  assert.equal(typeof captured, 'function', 'billing calls Deno.serve on import');
  billingHandler = captured!;
  return billingHandler;
}

type Call = {
  method?: string;
  body?: unknown;
  rawBody?: string;
  origin?: string | null;
  user?: { id: string; email?: string } | null;
  profile?: Record<string, unknown> | null;
  profileError?: { message: string; code?: string } | null;
  stripe?: Record<string, unknown>;
};

async function billing(opts: Call = {}) {
  const h = await loadBilling();
  const state: Record<string, unknown> & { trace: unknown[][] } = {
    env: FAKE_ENV,
    trace: [],
    user: opts.user === undefined ? { id: USER, email: EMAIL } : opts.user,
    profile: opts.profile ?? null,
    profileError: opts.profileError ?? null,
    stripe: opts.stripe ?? {},
  };
  (globalThis as Record<string, unknown>).__deleteAccount = state;
  const method = opts.method ?? 'POST';
  const headers = new Headers({ Authorization: 'Bearer test-jwt' });
  if (opts.origin !== null) headers.set('Origin', opts.origin ?? ORIGIN);
  if (method !== 'GET') headers.set('Content-Type', 'application/json');
  const body = method === 'GET' ? undefined : (opts.rawBody ?? JSON.stringify(opts.body ?? {}));
  const { value: res, logs } = await quietly(() => h(new Request('http://localhost/functions/v1/billing', { method, headers, body })));
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: JSON.parse(text), trace: state.trace, logs };
}

const portal = (opts: Call = {}) => billing({ body: { action: 'portal' }, ...opts });
const status = (opts: Call = {}) => billing({ method: 'GET', ...opts });
const stripeCalls = (trace: unknown[][]) => trace.filter(([what]) => String(what).startsWith('stripe.'));
const portalParams = (trace: unknown[][]) => trace.find(([what]) => what === 'stripe.billingPortal.sessions.create')?.[1] as Record<string, unknown> | undefined;
const SUBSCRIBER = { account_type: 'premium', stripe_customer_id: 'cus_A', stripe_subscription_id: 'sub_A' };
const NOT_CONFIGURED = stripeError({
  type: 'StripeInvalidRequestError', statusCode: 400,
  message: 'No configuration provided and your test mode default configuration has not been created. Provide a configuration or create your default by saving your customer portal settings in test mode at https://dashboard.stripe.com/test/settings/billing/portal.',
});

test('billing: a caller without a session gets 401, and nothing is read', async () => {
  for (const call of [portal, status]) {
    const res = await call({ user: null, profile: SUBSCRIBER });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error: 'Unauthorized' });
    assert.deepEqual(res.trace.filter(([what]) => what !== 'auth.getUser'), [], 'no profile read, no Stripe call');
  }
});

test('billing: the portal opens for the caller\'s own stored customer, with the default configuration and an allowlisted return address', async () => {
  const res = await portal({
    profile: SUBSCRIBER,
    // A client cannot choose the customer or the return address.
    body: { action: 'portal', customer: 'cus_SOMEONE_ELSE', return_url: 'https://evil.example/steal', configuration: 'bpc_evil' },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { url: 'https://billing.stripe.com/p/session/test_1' });
  assert.deepEqual(portalParams(res.trace), { customer: 'cus_A', return_url: `${ORIGIN}/profile` });
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
  // Only the session is created: no configuration is read, made or changed.
  assert.deepEqual(stripeCalls(res.trace).map(([what]) => what), ['stripe.billingPortal.sessions.create']);
  // The session URL and the customer are not logged.
  assert.doesNotMatch(res.logs.join('\n'), /billing\.stripe\.com|cus_A|sk_test/);
});

test('billing: the return address comes from the Origin allowlist, never from an unchecked value', async () => {
  for (const [origin, expected] of [
    ['http://localhost:4201', 'http://localhost:4201/profile'],
    ['https://gamefit-app-git-main-team.vercel.app', 'https://gamefit-app-git-main-team.vercel.app/profile'],
    ['https://evil.example', 'https://gamefit.online/profile'],
    ['http://gamefit-app.vercel.app', 'https://gamefit.online/profile'],
    [null, 'https://gamefit.online/profile'],
  ] as const) {
    const res = await portal({ profile: SUBSCRIBER, origin });
    assert.equal(res.status, 200, String(origin));
    assert.equal(portalParams(res.trace)?.return_url, expected, String(origin));
  }
});

test('billing: an account with no Stripe customer gets a clear 404, not a 500', async () => {
  for (const profile of [null, { account_type: 'regular', stripe_customer_id: null, stripe_subscription_id: null }]) {
    const res = await portal({ profile });
    assert.equal(res.status, 404, JSON.stringify(profile));
    assert.deepEqual(res.body, {
      error: 'No billing account', code: 'no_customer', message: 'There is no Premium subscription on this account to manage.',
    });
    assert.deepEqual(stripeCalls(res.trace), [], 'Stripe is not asked');
  }
  // A stored customer Stripe no longer has (deleted, or from the other mode) reads the same.
  const gone = await portal({ profile: SUBSCRIBER, stripe: { portalError: stripeError({ type: 'StripeInvalidRequestError', statusCode: 400, code: 'resource_missing', param: 'customer' }) } });
  assert.equal(gone.status, 404);
  assert.equal(gone.body.code, 'no_customer');
});

test('billing: with no default portal configuration saved in Stripe, 503 and a clear message', async () => {
  const res = await portal({ profile: SUBSCRIBER, stripe: { portalError: NOT_CONFIGURED } });
  assert.equal(res.status, 503);
  assert.deepEqual(res.body, {
    error: 'Portal not configured',
    code: 'portal_not_configured',
    message: 'Subscription management is not available yet. Please try again later, or contact support to change or cancel your subscription.',
  });
  assert.ok(res.logs.some((l) => /save the portal settings in the Stripe dashboard/.test(l)), 'the owner step is in the log');
  // Nothing tries to create a configuration instead.
  assert.deepEqual(stripeCalls(res.trace).map(([what]) => what), ['stripe.billingPortal.sessions.create']);
  assert.doesNotMatch(source('supabase/functions/billing/index.ts'), /configurations\.(create|update)|configuration:/);
});

test('billing: Stripe failures are generic and retryable; no message or id is logged', async () => {
  for (const [portalError, code] of [
    [RATE_LIMITED, 503],
    [stripeError({ type: 'StripeAPIError', statusCode: 500 }), 503],
    [stripeError({ type: 'StripeConnectionError' }), 503],
    [stripeError({ type: 'StripeAuthenticationError', statusCode: 401, message: 'Invalid API Key provided: sk_test_***' }), 500],
  ] as const) {
    const res = await portal({ profile: SUBSCRIBER, stripe: { portalError } });
    assert.equal(res.status, code, String((portalError as { type?: string }).type));
    assert.equal(res.body.message, 'Could not open subscription management. Please try again.');
    assert.doesNotMatch(res.logs.join('\n'), /stripe failed|Invalid API Key|sk_test|cus_A/);
  }
});

test('billing: requests that are not a known action are refused before anything is read', async () => {
  for (const [opts, code] of [
    [{ body: { action: 'refund' } }, 400],
    [{ body: {} }, 400],
    [{ body: ['portal'] }, 400],
    [{ rawBody: '{not json' }, 400],
    [{ rawBody: JSON.stringify({ action: 'portal', pad: 'x'.repeat(20 * 1024) }) }, 413],
    [{ method: 'PUT', body: { action: 'portal' } }, 405],
    [{ method: 'DELETE' }, 405],
  ] as const) {
    const res = await billing({ profile: SUBSCRIBER, ...opts });
    assert.equal(res.status, code, JSON.stringify(opts).slice(0, 60));
    assert.deepEqual(res.trace.filter(([what]) => what !== 'auth.getUser'), [], 'nothing read');
  }
});

test('billing: a profile that cannot be read is 503 for both actions, with no Stripe call', async () => {
  for (const call of [portal, status]) {
    const res = await call({ profileError: { message: 'connection reset', code: '08006' } });
    assert.equal(res.status, 503);
    assert.deepEqual(stripeCalls(res.trace), []);
    assert.doesNotMatch(res.logs.join('\n'), /connection reset/);
  }
});

test('billing: status is the server\'s live answer, the same one coach-g gates with', async () => {
  clearPremiumCache();
  // No subscription: not Premium, nothing to manage, Stripe not asked.
  const none = await status({ profile: { account_type: 'regular', stripe_customer_id: null, stripe_subscription_id: null } });
  assert.equal(none.status, 200);
  assert.deepEqual(none.body, { premium: false, source: 'none', manageable: false, meta: { version: 1 } });
  assert.equal(none.headers.get('cache-control'), 'no-store');
  assert.deepEqual(stripeCalls(none.trace), []);

  // Active: Premium. The record agrees here, but Stripe's answer is what counts.
  const active = await status({ profile: SUBSCRIBER, stripe: { subscriptions: [{ id: 'sub_A', customer: 'cus_A', status: 'active' }] } });
  assert.deepEqual(active.body, { premium: true, source: 'stripe', manageable: true, meta: { version: 1 } });

  // Past due: the record still says premium (a failed payment does not change
  // it), the server refuses Premium, and the app now shows what the server
  // does, with the portal still offered to fix the card or cancel.
  clearPremiumCache();
  const pastDue = await status({ profile: SUBSCRIBER, stripe: { subscriptions: [{ id: 'sub_A', customer: 'cus_A', status: 'past_due' }] } });
  assert.deepEqual(pastDue.body, { premium: false, source: 'stripe', manageable: true, meta: { version: 1 } });

  // Stripe rate limited: the record decides, and the answer says so.
  clearPremiumCache();
  const limited = await status({ profile: SUBSCRIBER, stripe: { retrieveError: RATE_LIMITED } });
  assert.deepEqual(limited.body, { premium: true, source: 'record', manageable: true, meta: { version: 1 } });

  // POST { action: 'status' } answers the same as GET.
  clearPremiumCache();
  const posted = await billing({ body: { action: 'status' }, profile: SUBSCRIBER, stripe: { subscriptions: [{ id: 'sub_A', customer: 'cus_A', status: 'active' }] } });
  assert.deepEqual(posted.body, active.body);
});

test('billing: status reuses a positive answer from the same isolate', async () => {
  clearPremiumCache();
  const stripe = { subscriptions: [{ id: 'sub_A', customer: 'cus_A', status: 'active' }] };
  const first = await status({ profile: SUBSCRIBER, stripe });
  const second = await status({ profile: SUBSCRIBER, stripe });
  assert.equal(first.body.source, 'stripe');
  assert.equal(second.body.source, 'cache');
  assert.deepEqual(stripeCalls(second.trace), [], 'the second read does not ask Stripe');
  clearPremiumCache();
});

test('billing: config.toml requires a Supabase session for the function', () => {
  const config = source('supabase/config.toml');
  assert.match(config, /\[functions\.billing\][^[]*?verify_jwt = true/);
});

// ============================================== the app: what the screens show

test('app: a status answer is parsed only when it is one', () => {
  assert.deepEqual(parseStatus({ premium: true, source: 'stripe', manageable: true, meta: { version: 1 } }),
    { premium: true, source: 'stripe', manageable: true });
  assert.deepEqual(parseStatus({ premium: false }), { premium: false, source: 'stripe', manageable: false });
  // What the e2e stubs and a broken or missing function answer: not a status.
  for (const body of [null, undefined, [], {}, '', 'ok', { premium: 'true' }, { error: 'Unauthorized' }]) {
    assert.equal(parseStatus(body), null, JSON.stringify(body));
  }
});

test('app: the server\'s answer wins; the record is shown only without one', () => {
  const live = (premium: boolean, manageable = premium, source = 'stripe') => ({ premium, manageable, source });
  // The server refuses a past-due account the record still calls premium.
  assert.deepEqual(premiumView(live(false, true), 'premium'), { isPremium: false, manageable: true, from: 'server' });
  // A late webhook: the server already says Premium.
  assert.deepEqual(premiumView(live(true), 'regular'), { isPremium: true, manageable: true, from: 'server' });
  // The server's own fallback is still the server's answer.
  assert.deepEqual(premiumView(live(true, true, 'record'), 'premium'), { isPremium: true, manageable: true, from: 'server' });
  // No answer (offline, a timeout, an error, still loading): the record, display only.
  assert.deepEqual(premiumView(null, 'premium'), { isPremium: true, manageable: true, from: 'record' });
  assert.deepEqual(premiumView(null, 'regular'), { isPremium: false, manageable: false, from: 'record' });
  assert.deepEqual(premiumView(null, undefined), { isPremium: false, manageable: false, from: 'record' });
});

test('app: the store asks once per account, reuses the answer, and never lets an older answer win', async () => {
  let clock = 0;
  const answers: Array<() => Promise<unknown>> = [];
  let calls = 0;
  const store = createPremiumStatusStore(() => { calls += 1; return (answers.shift() ?? (async () => ({ premium: true })))(); }, { now: () => clock });
  let notified = 0;
  store.subscribe(() => { notified += 1; });

  assert.equal(store.get('u1:premium'), null);
  const [a, b] = await Promise.all([store.load('u1:premium'), store.load('u1:premium')]);
  assert.equal(calls, 1, 'two screens opening together ask once');
  assert.deepEqual(a, b);
  assert.deepEqual(store.get('u1:premium'), { premium: true, source: 'stripe', manageable: false });
  assert.equal(store.get('u2:premium'), null, 'another account never sees this answer');
  assert.equal(notified, 1);

  clock += STATUS_TTL_MS - 1;
  await store.load('u1:premium');
  assert.equal(calls, 1, 'reused within the minute');
  clock += 1;
  await store.load('u1:premium');
  assert.equal(calls, 2, 'asked again after it');

  // A failure is held briefly (the record is shown), then asked again.
  answers.push(async () => { throw new Error('offline'); });
  await store.load('u1:premium', { force: true });
  assert.equal(store.get('u1:premium'), null);
  clock += FAILED_TTL_MS - 1;
  await store.load('u1:premium');
  assert.equal(calls, 3);
  clock += 1;
  await store.load('u1:premium');
  assert.equal(calls, 4);
  assert.deepEqual(store.get('u1:premium')?.premium, true);

  // The record changes (the webhook landed) while the old question is out:
  // the old answer arrives last and is dropped.
  let release: (v: unknown) => void = () => {};
  answers.push(() => new Promise((resolve) => { release = resolve; }));
  answers.push(async () => ({ premium: true, manageable: true }));
  const old = store.load('u1:regular');
  await store.load('u1:premium', { force: true });
  release({ premium: false });
  await old;
  assert.equal(store.get('u1:regular'), null);
  assert.deepEqual(store.get('u1:premium'), { premium: true, source: 'stripe', manageable: true });
  assert.equal(await store.load(null as unknown as string), null, 'no account, no question');
});

test('app: the store apps get text, never the portal button; the web gets the button', () => {
  assert.equal(billingEntry({ native: false, premium: true, manageable: true }), 'portal');
  assert.equal(billingEntry({ native: false, premium: false, manageable: true }), 'portal', 'a past-due payer can still fix or cancel');
  assert.equal(billingEntry({ native: true, premium: true, manageable: true }), 'website');
  assert.equal(billingEntry({ native: true, premium: false, manageable: true }), 'website');
  for (const native of [true, false]) {
    assert.equal(billingEntry({ native, premium: false, manageable: false }), 'none');
  }

  const profile = source('src/pages/Profile.jsx');
  assert.match(profile, /const manageEntry = billingEntry\(\{ native: hidePurchases, premium: isPremium, manageable \}\);/);
  assert.match(profile, /import \{ hidePurchases \} from '@\/lib\/platform';/);
  // The portal is called from the button's handler only, and the button exists only on the web.
  const portalCall = profile.indexOf("invokeFunction('billing', { action: 'portal' })");
  assert.ok(portalCall > profile.indexOf('const openPortal = async () => {'));
  assert.equal(profile.split("invokeFunction('billing'").length - 1, 1);
  const web = profile.slice(profile.indexOf("{manageEntry === 'portal' && ("), profile.indexOf("{manageEntry === 'website' && ("));
  assert.match(web, /<button type="button" onClick=\{openPortal\}/);
  // The store-app branch is a sentence: no button, no link, no navigation.
  const native = profile.slice(profile.indexOf("{manageEntry === 'website' && ("), profile.indexOf('{portalError && ('));
  assert.match(native, /Manage your subscription on the GameFit website\./);
  assert.doesNotMatch(native, /<button|<a |href|onClick|navigate|https?:/);
  // The old dead "Manage" span is gone.
  assert.doesNotMatch(profile, /Manage →/);
  // Only the function's own sentence is shown; a library message never is.
  assert.match(profile, /setPortalError\(err\?\.error && err\?\.message \? err\.message : tryAgain\);/);
  // Only an https address is followed.
  assert.match(profile, /res\.url\.startsWith\('https:\/\/'\)\) \{\s*window\.location\.assign\(res\.url\);/);
});

test('app: every screen that shows Premium follows the server\'s answer', () => {
  const screens = ['src/pages/Profile.jsx', 'src/pages/Premium.jsx', 'src/pages/Coach.jsx', 'src/pages/Marketplace.jsx', 'src/components/gamefit/NutritionTab.jsx'];
  for (const file of screens) {
    const text = source(file);
    assert.match(text, /const \{ isPremium(, manageable)? \} = usePremium\(\);/, file);
    assert.doesNotMatch(text, /account_type === 'premium'/, file);
  }
  // Nowhere else in the app decides Premium from the record.
  const hook = source('src/hooks/usePremium.js');
  assert.match(hook, /invokeFunction\('billing', undefined, undefined, \{ method: 'GET', timeout: 10_000 \}\)/);
  assert.match(hook, /const key = user\.id \? `\$\{user\.id\}:\$\{user\.account_type\}` : null;/);
  // A GET carries no body, so the status read writes nothing.
  assert.match(source('src/api/supabase.js'), /const request = options\.method === 'GET' \? \{ method: 'GET' \} : \{ body \};/);
});
