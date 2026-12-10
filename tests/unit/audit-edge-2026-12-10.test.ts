// Edge Function fixes from the security review of 10 December 2026.
//
// The real create-checkout, delete-account and strava-auth handlers run under
// Node with Supabase and Stripe faked (delete-account-fakes/, the same fakes
// tests/unit/reauth.test.ts uses) and with fetch stubbed, so nothing here
// touches a network.
//
//   1. create-checkout gives every session a customer (stored, by email, or
//      new), expires that customer's other open sessions, and refuses a second
//      subscription while any customer of the account has one that may charge.
//   2. create-checkout takes only flat prices billed every single month or year.
//   3. delete-account refuses (503) when the profile cannot be read, instead of
//      treating the failure as "no subscription".
//   4. delete-account reads its body with the small size cap.
//   5. delete-account walks nested folders of the meal-photo bucket.
//   6. strava-auth gives up on Strava after 15 seconds.
//   7. strava-auth asks the database before every call to Strava and answers
//      429 past 10 calls per user in 15 minutes (held migrations of
//      11 December 2026; the count itself is tested in
//      held-migrations-2026-12-11.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

const USER = '00000000-0000-4000-8000-00000000aaaa';
const OTHER = '00000000-0000-4000-8000-00000000bbbb';
const EMAIL = 'athlete@example.com';
const ORIGIN = 'https://gamefit-app.vercel.app';
const ACTIVE_MESSAGE = 'You already have an active Premium subscription.';

const FAKE_ENV: Record<string, string> = {
  SUPABASE_URL: 'http://supabase.invalid',
  SUPABASE_ANON_KEY: 'test-anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  STRIPE_SECRET_KEY: 'test-stripe-key',
};

type Fn = 'create-checkout' | 'delete-account' | 'strava-auth';
type Handler = (req: Request) => Promise<Response>;
type Trace = unknown[][];

const handlers = new Map<Fn, Handler>();
let hooked = false;

async function load(name: Fn): Promise<Handler> {
  const loaded = handlers.get(name);
  if (loaded) return loaded;
  const g = globalThis as Record<string, unknown>;
  if (!hooked) {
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
    hooked = true;
  }
  let captured: Handler | null = null;
  g.Deno = { serve: (h: Handler) => { captured = h; }, env: { get: (key: string) => FAKE_ENV[key] } };
  await import(pathToFileURL(path.join(HERE, `../../supabase/functions/${name}/index.ts`)).href);
  assert.equal(typeof captured, 'function', `${name} calls Deno.serve on import`);
  handlers.set(name, captured!);
  return captured!;
}

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const nowSeconds = () => Math.floor(Date.now() / 1000);
/** An access token as Supabase Auth shapes it, for a sign-in `age` seconds ago. Auth checks the signature, so none is real. */
const signedIn = (age: number) => `Bearer ${b64url({ alg: 'ES256', typ: 'JWT' })}.${b64url({
  sub: USER, role: 'authenticated', iat: nowSeconds(), exp: nowSeconds() + 3600, amr: [{ method: 'password', timestamp: nowSeconds() - age }],
})}.c2lnbmF0dXJl`;

type Call = {
  user?: { id: string; email?: string } | null;
  profile?: Record<string, unknown> | null;
  profileError?: { message: string; code?: string } | null;
  stripe?: Record<string, unknown>;
  storageObjects?: string[];
  storageError?: { message: string } | null;
  rpcResult?: { data: unknown; error: { message: string } | null };
  authorization?: string | null;
  body?: unknown;
  rawBody?: string;
};

// create-checkout caches its price lookup for five minutes per warm instance;
// each call moves the clock on so every call reads the prices it is given.
let clock = 0;

async function call(name: Fn, opts: Call = {}) {
  const h = await load(name);
  const state: Record<string, unknown> & { trace: Trace } = {
    env: FAKE_ENV,
    trace: [],
    user: opts.user === undefined ? { id: USER, email: EMAIL } : opts.user,
    profile: opts.profile ?? null,
    profileError: opts.profileError ?? null,
    stripe: opts.stripe,
    storageObjects: opts.storageObjects,
    storageError: opts.storageError ?? null,
    rpcResult: opts.rpcResult,
    authorization: opts.authorization,
  };
  (globalThis as Record<string, unknown>).__deleteAccount = state;
  const headers = new Headers({ 'Content-Type': 'application/json', Origin: ORIGIN });
  if (opts.authorization) headers.set('Authorization', opts.authorization);
  const body = opts.rawBody ?? JSON.stringify(opts.body ?? {});

  const logs: string[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error, now: Date.now };
  const keep = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  console.log = keep;
  console.warn = keep;
  console.error = keep;
  if (name === 'create-checkout') {
    clock += 10 * 60 * 1000;
    const offset = clock;
    Date.now = () => saved.now() + offset;
  }
  try {
    const res = await h(new Request(`http://localhost/functions/v1/${name}`, { method: 'POST', headers, body }));
    return { status: res.status, body: await res.json(), trace: state.trace, logs, state };
  } finally {
    console.log = saved.log;
    console.warn = saved.warn;
    console.error = saved.error;
    Date.now = saved.now;
  }
}

const touched = (trace: Trace) => trace.map(([what]) => what).filter((what) => what !== 'auth.getUser');
const sessionParams = (trace: Trace) => trace.find(([what]) => what === 'stripe.checkout.sessions.create')?.[1] as Record<string, unknown> | undefined;

// ============================================== 1. one subscription per account

const PRICES = [
  { id: 'price_month', currency: 'aed', recurring: { interval: 'month', usage_type: 'licensed', interval_count: 1 } },
  { id: 'price_year', currency: 'aed', recurring: { interval: 'year', usage_type: 'licensed', interval_count: 1 } },
];
const checkout = (opts: Call & { plan?: string } = {}) => call('create-checkout', { body: { plan: opts.plan ?? 'monthly' }, ...opts });

test('create-checkout: a stored customer is reused, and the session names it instead of an email', async () => {
  const res = await checkout({
    profile: { stripe_customer_id: 'cus_A' },
    stripe: { customers: [{ id: 'cus_A', email: EMAIL }], prices: PRICES },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { url: 'https://checkout.stripe.com/c/pay/cs_test_1', meta: { version: 2 } });
  const params = sessionParams(res.trace)!;
  assert.equal(params.customer, 'cus_A');
  assert.ok(!('customer_email' in params), 'Stripe refuses customer and customer_email together');
  assert.equal(params.client_reference_id, USER);
  assert.deepEqual(params.metadata, { plan: 'monthly', user_id: USER });
  assert.deepEqual(params.line_items, [{ price: 'price_month', quantity: 1 }]);
  // The stored customer and the email lookup name the same customer: its subscriptions are listed once.
  assert.equal(res.trace.filter(([what]) => what === 'stripe.subscriptions.list').length, 1);
});

test('create-checkout: an account with no customer anywhere gets a new one, and the session names it', async () => {
  for (const profile of [null, { stripe_customer_id: null }]) {
    const stripe = { prices: PRICES };
    const res = await checkout({ profile, stripe });
    assert.equal(res.status, 200, JSON.stringify(profile));
    assert.deepEqual(res.trace.find(([what]) => what === 'stripe.customers.list'), ['stripe.customers.list', EMAIL]);
    const create = res.trace.find(([what]) => what === 'stripe.customers.create');
    assert.deepEqual(create?.[1], { email: EMAIL, metadata: { user_id: USER } });
    // Two simultaneous first clicks get one customer: Stripe replays the first answer for the same key.
    assert.deepEqual(create?.[2], { idempotencyKey: `gamefit-customer-${USER}` });
    const params = sessionParams(res.trace)!;
    assert.match(String(params.customer), /^cus_created_\d+$/);
    assert.ok(!('customer_email' in params), 'every session has a customer now');
  }
});

test('create-checkout: without a stored customer, the customer with the account\'s email is reused', async () => {
  const res = await checkout({ profile: { stripe_customer_id: null }, stripe: { customers: [{ id: 'cus_mail', email: EMAIL }], prices: PRICES } });
  assert.equal(res.status, 200);
  assert.equal(sessionParams(res.trace)!.customer, 'cus_mail');
  assert.ok(!touched(res.trace).includes('stripe.customers.create'), 'no second customer');
});

test('create-checkout: the customer\'s other open sessions are expired before the new one is created', async () => {
  const sessions = [
    { id: 'cs_tab_a', customer: 'cus_A', status: 'open' },
    { id: 'cs_paid', customer: 'cus_A', status: 'complete' },
    { id: 'cs_someone', customer: 'cus_B', status: 'open' },
  ];
  const res = await checkout({
    profile: { stripe_customer_id: 'cus_A' },
    stripe: { customers: [{ id: 'cus_A', email: EMAIL }], sessions, prices: PRICES },
  });
  assert.equal(res.status, 200);
  const steps = touched(res.trace);
  assert.deepEqual(res.trace.find(([what]) => what === 'stripe.checkout.sessions.list'), ['stripe.checkout.sessions.list', 'cus_A', 'open']);
  assert.deepEqual(res.trace.filter(([what]) => what === 'stripe.checkout.sessions.expire'), [['stripe.checkout.sessions.expire', 'cs_tab_a']]);
  assert.ok(steps.indexOf('stripe.checkout.sessions.expire') < steps.indexOf('stripe.checkout.sessions.create'), 'expired first');
  assert.deepEqual(sessions.map((s) => s.status), ['expired', 'complete', 'open'], 'only this customer\'s open session');
});

test('create-checkout: when an open session cannot be expired, no new session is created (503)', async () => {
  const res = await checkout({
    profile: { stripe_customer_id: 'cus_A' },
    stripe: { customers: [{ id: 'cus_A', email: EMAIL }], sessions: [{ id: 'cs_tab_a', customer: 'cus_A', status: 'open' }], failExpire: true, prices: PRICES },
  });
  assert.equal(res.status, 503);
  assert.deepEqual(res.body, { error: 'Could not start checkout. Please try again.' });
  assert.equal(sessionParams(res.trace), undefined);
  assert.ok(res.logs.some((l) => l.includes('open sessions not expired')));
});

test('create-checkout: active, trialing, past_due and incomplete subscriptions on the stored customer are refused with 409', async () => {
  for (const status of ['active', 'trialing', 'past_due', 'incomplete']) {
    const res = await checkout({
      profile: { stripe_customer_id: 'cus_A' },
      stripe: { customers: [{ id: 'cus_A', email: EMAIL }], subscriptions: [{ id: 'sub_1', customer: 'cus_A', status }], prices: PRICES },
    });
    assert.equal(res.status, 409, status);
    assert.equal(typeof res.body.error, 'string', 'the shape the app shows');
    if (status === 'active' || status === 'trialing') assert.equal(res.body.error, ACTIVE_MESSAGE, status);
    else assert.match(res.body.error, /waiting on a payment that your card issuer may still complete, so a second one was not started\. Please try again in a few days, or contact support\./, status);
    assert.equal(sessionParams(res.trace), undefined, `${status}: no session`);
    assert.ok(!touched(res.trace).includes('stripe.prices.list'), `${status}: refused before anything else`);
    assert.ok(!touched(res.trace).includes('stripe.customers.create'), `${status}: no customer created`);
  }
});

test('create-checkout: an unpaid subscription (Stripe stopped retrying) does not lock the account out', async () => {
  const res = await checkout({
    profile: { stripe_customer_id: 'cus_A' },
    stripe: { customers: [{ id: 'cus_A', email: EMAIL }], subscriptions: [{ id: 'sub_1', customer: 'cus_A', status: 'unpaid' }], prices: PRICES },
  });
  assert.equal(res.status, 200);
  assert.equal(sessionParams(res.trace)!.customer, 'cus_A');
});

test('create-checkout: a checkout the webhook has not bound yet is found by email, on another customer, and refused', async () => {
  // A slow webhook, a second tab, or the app and the website: the profile has
  // no customer yet, but Stripe has one with the account's email and a live subscription.
  const res = await checkout({
    profile: { stripe_customer_id: null },
    stripe: {
      customers: [{ id: 'cus_new', email: EMAIL }, { id: 'cus_someone', email: 'someone@example.com' }],
      subscriptions: [{ id: 'sub_new', customer: 'cus_new', status: 'active' }],
      prices: PRICES,
    },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, ACTIVE_MESSAGE);
  assert.equal(sessionParams(res.trace), undefined);

  // Same when the stored customer is clean but another customer with the email bills.
  const both = await checkout({
    profile: { stripe_customer_id: 'cus_A' },
    stripe: {
      customers: [{ id: 'cus_A', email: 'old@example.com' }, { id: 'cus_new', email: EMAIL }],
      subscriptions: [{ id: 'sub_old', customer: 'cus_A', status: 'canceled' }, { id: 'sub_new', customer: 'cus_new', status: 'trialing' }],
      prices: PRICES,
    },
  });
  assert.equal(both.status, 409);
  assert.deepEqual(both.trace.filter(([what]) => what === 'stripe.subscriptions.list').map(([, customer]) => customer), ['cus_A', 'cus_new']);
});

test('create-checkout: ended subscriptions do not block a new one', async () => {
  const res = await checkout({
    profile: { stripe_customer_id: 'cus_A' },
    stripe: {
      customers: [{ id: 'cus_A', email: EMAIL }],
      subscriptions: [{ id: 'sub_1', customer: 'cus_A', status: 'canceled' }, { id: 'sub_2', customer: 'cus_A', status: 'incomplete_expired' }],
      prices: PRICES,
    },
  });
  assert.equal(res.status, 200);
  assert.equal(sessionParams(res.trace)!.customer, 'cus_A');
});

test('create-checkout: a stored customer Stripe no longer has (deleted, or from the other mode) is not reused', async () => {
  for (const customers of [[], [{ id: 'cus_A', email: EMAIL, deleted: true }]]) {
    const res = await checkout({ profile: { stripe_customer_id: 'cus_A' }, stripe: { customers, prices: PRICES } });
    assert.equal(res.status, 200, JSON.stringify(customers));
    const params = sessionParams(res.trace)!;
    assert.match(String(params.customer), /^cus_created_\d+$/, 'a new customer, not the stale one');
    assert.ok(!('customer_email' in params));
  }
});

test('create-checkout: a profile that cannot be read starts nothing', async () => {
  const res = await checkout({
    profileError: { message: 'canceling statement due to statement timeout', code: '57014' },
    stripe: { prices: PRICES },
  });
  assert.equal(res.status, 503);
  assert.deepEqual(res.body, { error: 'Could not start checkout. Please try again.' });
  assert.deepEqual(touched(res.trace), ['from'], 'no Stripe call, no session');
});

// ============================================================== 2. price discovery

test('create-checkout: only a flat price billed every single month or year is taken as a plan', async () => {
  const noise = [
    { id: 'price_metered', currency: 'aed', recurring: { interval: 'month', usage_type: 'metered', interval_count: 1 } },
    { id: 'price_quarterly', currency: 'aed', recurring: { interval: 'month', usage_type: 'licensed', interval_count: 3 } },
    { id: 'price_two_years', currency: 'aed', recurring: { interval: 'year', usage_type: 'licensed', interval_count: 2 } },
  ];
  const monthly = await checkout({ plan: 'monthly', stripe: { prices: [...noise, ...PRICES] } });
  assert.deepEqual(sessionParams(monthly.trace)!.line_items, [{ price: 'price_month', quantity: 1 }]);
  const yearly = await checkout({ plan: 'yearly', stripe: { prices: [...PRICES, ...noise] } });
  assert.deepEqual(sessionParams(yearly.trace)!.line_items, [{ price: 'price_year', quantity: 1 }]);
  // With only those prices there is no plan to sell.
  const none = await checkout({ plan: 'monthly', stripe: { prices: noise } });
  assert.equal(none.status, 503);
  assert.equal(sessionParams(none.trace), undefined);
});

// ===================================================== 3. a profile read that fails

const remove = (opts: Call = {}) => call('delete-account', { authorization: signedIn(20), body: { confirm: 'DELETE' }, ...opts });

test('delete-account: a profile read that fails answers 503, and nothing is cancelled, erased or deleted', async () => {
  const res = await remove({
    profile: { id: USER, stripe_subscription_id: 'sub_123' },
    profileError: { message: 'canceling statement due to statement timeout', code: '57014' },
    storageObjects: [`${USER}/meal.jpg`],
  });
  assert.equal(res.status, 503);
  assert.match(res.body.error, /nothing was deleted/);
  assert.deepEqual(touched(res.trace), ['from'], 'no Stripe cancel, no storage, no deleteUser');
  assert.deepEqual(res.state.storageObjects, [`${USER}/meal.jpg`]);
  assert.ok(res.logs.some((l) => l.includes('profile not read')));
});

test('delete-account: no profile row means no subscription, and the account is deleted', async () => {
  const res = await remove({ profile: null });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { deleted: true });
  assert.deepEqual(touched(res.trace), ['from', 'storage.list', 'auth.admin.deleteUser']);
});

test('delete-account: a profile with a subscription still cancels it before anything is erased', async () => {
  const res = await remove({ profile: { id: USER, stripe_subscription_id: 'sub_123' } });
  assert.equal(res.status, 200);
  assert.deepEqual(touched(res.trace), ['from', 'stripe.subscriptions.cancel', 'storage.list', 'auth.admin.deleteUser']);
});

// ================================================================ 4. body size

test('delete-account: an oversized body is refused with 413 before the sign-in check, and nothing is touched', async () => {
  const big = { confirm: 'DELETE', padding: 'x'.repeat(20 * 1024) };
  const res = await remove({ body: big, authorization: signedIn(3600) });
  assert.equal(res.status, 413, 'not 403: the body is checked with the confirmation, before the sign-in');
  assert.deepEqual(res.body, { error: 'This request is too large.' });
  assert.deepEqual(touched(res.trace), []);
  // No session still comes first.
  const anonymous = await remove({ body: big, authorization: null, user: null });
  assert.equal(anonymous.status, 401);
});

test('delete-account: a body that is missing, not JSON, or not an object is still "Confirmation required"', async () => {
  for (const rawBody of ['', 'not json', 'null', '[]', '"DELETE"', '{"confirm":"delete"}']) {
    const res = await remove({ rawBody, authorization: signedIn(3600) });
    assert.equal(res.status, 400, rawBody);
    assert.deepEqual(res.body, { error: 'Confirmation required' }, rawBody);
    assert.deepEqual(touched(res.trace), [], rawBody);
  }
});

// ===================================================== 5. nested meal photos

test('delete-account: photos in nested folders are removed, and nothing outside the account is listed or removed', async () => {
  const mine = [`${USER}/top.jpg`, `${USER}/a/b.jpg`, `${USER}/a/c/d.jpg`, `${USER}/z/e.jpg`];
  const theirs = [`${OTHER}/x.jpg`, `${OTHER}/a/y.jpg`];
  const res = await remove({ storageObjects: [...mine, ...theirs] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.state.storageObjects, theirs);
  const removed = res.trace.filter(([what]) => what === 'storage.remove').flatMap(([, , paths]) => paths as string[]);
  assert.deepEqual([...removed].sort(), [...mine].sort());
  const listed = res.trace.filter(([what]) => what === 'storage.list').map(([, , prefix]) => prefix as string);
  assert.ok(listed.every((p) => p === USER || p.startsWith(`${USER}/`)), listed.join(', '));
  assert.ok(listed.includes(`${USER}/a/c`), 'the walk went two folders down');
  assert.ok(res.logs.some((l) => l.includes('Removed 4 meal photo(s)')));
});

test('delete-account: folders of more than one page are read in full and removed in batches of 100', async () => {
  const mine = [
    ...Array.from({ length: 250 }, (_, i) => `${USER}/${String(i).padStart(4, '0')}.jpg`),
    ...Array.from({ length: 120 }, (_, i) => `${USER}/old/${String(i).padStart(4, '0')}.jpg`),
  ];
  const res = await remove({ storageObjects: mine });
  assert.equal(res.status, 200);
  assert.deepEqual(res.state.storageObjects, []);
  const batches = res.trace.filter(([what]) => what === 'storage.remove').map(([, , paths]) => (paths as string[]).length);
  assert.ok(batches.every((n) => n <= 100), batches.join(','));
  assert.equal(batches.reduce((a, b) => a + b, 0), 370);
});

test('delete-account: the walk stops at five folder levels, says so, and still deletes the account', async () => {
  const deep = `${USER}/1/2/3/4/5/6/deep.jpg`;
  const res = await remove({ storageObjects: [`${USER}/1/2/3/4/5/at-the-limit.jpg`, deep] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.state.storageObjects, [deep]);
  assert.ok(res.logs.some((l) => l.includes('stopped at a limit')), res.logs.join('\n'));
  assert.deepEqual(res.trace.at(-1), ['auth.admin.deleteUser', USER]);
});

test('delete-account: the walk stops at 10,000 objects, says so, and still deletes the account', async () => {
  const mine = Array.from({ length: 10_050 }, (_, i) => `${USER}/${String(i).padStart(5, '0')}.jpg`);
  const res = await remove({ storageObjects: mine });
  assert.equal(res.status, 200);
  assert.equal((res.state.storageObjects as string[]).length, 50);
  assert.ok(res.logs.some((l) => l.includes('stopped at a limit') && l.includes('10000')), res.logs.join('\n'));
});

test('delete-account: storage that cannot be listed does not stop the deletion (best effort, as before)', async () => {
  const res = await remove({ storageError: { message: 'storage unavailable' } });
  assert.equal(res.status, 200);
  assert.ok(res.logs.some((l) => l.includes('Photo cleanup failed: storage unavailable')));
  assert.deepEqual(res.trace.at(-1), ['auth.admin.deleteUser', USER]);
});

// ===================================================== 6. Strava timeouts

test('strava-auth: every call to Strava carries a 15-second timeout, and a timeout answers the generic error', async () => {
  const src = source('supabase/functions/strava-auth/index.ts');
  const fetches = src.match(/\bfetch\(/g) ?? [];
  assert.equal(fetches.length, 3);
  assert.equal((src.match(/signal: AbortSignal\.timeout\(STRAVA_TIMEOUT_MS\)/g) ?? []).length, fetches.length);
  assert.match(src, /const STRAVA_TIMEOUT_MS = 15_000;/);

  const signals = AbortSignal as unknown as { timeout: (ms: number) => AbortSignal };
  const realTimeout = signals.timeout.bind(AbortSignal);
  const realFetch = globalThis.fetch;
  const asked: number[] = [];
  const seen: { url: string; signal: AbortSignal | null | undefined }[] = [];
  // A Strava that never answers. The timeout is asked for at 15 s and fires
  // at once here; without a signal this fetch would hang the test instead.
  // Fired from a plain setTimeout, not AbortSignal.timeout(1): that timer is
  // unref'd, so with only this fetch pending Node can end the test run first
  // ("Promise resolution is still pending"), which is what CI did on Linux.
  signals.timeout = (ms: number) => {
    asked.push(ms);
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), 1);
    return controller.signal;
  };
  globalThis.fetch = ((url: string, init?: RequestInit) => new Promise((_, reject) => {
    seen.push({ url: String(url), signal: init?.signal });
    const signal = init?.signal;
    if (!signal) return reject(new Error('fetch without a timeout'));
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  })) as typeof fetch;
  try {
    const later = nowSeconds() + 3600;
    const cases: [string, Call][] = [
      ['exchange', { body: { action: 'exchange', code: 'abc' } }],
      ['refresh', { body: { action: 'activities' }, profile: { access_token: 'a', refresh_token: 'r', expires_at: 0 } }],
      ['activities', { body: { action: 'activities' }, profile: { access_token: 'a', refresh_token: 'r', expires_at: later } }],
    ];
    for (const [label, opts] of cases) {
      asked.length = 0;
      seen.length = 0;
      const res = await call('strava-auth', opts);
      assert.equal(res.status, 500, label);
      assert.deepEqual(res.body, { error: 'Something went wrong. Please try again.' }, label);
      assert.deepEqual(asked, [15_000], label);
      assert.equal(seen.length, 1, label);
      assert.ok(seen[0].url.startsWith('https://www.strava.com/'), label);
      assert.equal((seen[0].signal?.reason as Error | undefined)?.name, 'TimeoutError', label);
      assert.ok(res.logs.some((l) => l.startsWith('strava-auth error:')), label);
    }
  } finally {
    signals.timeout = realTimeout;
    globalThis.fetch = realFetch;
  }
});

// ===================================================== 7. Strava per-user limit

const THROTTLED = { error: 'Too many Strava requests. Please wait a few minutes and try again.' };

/** The three paths that call Strava: a code exchange, a token refresh, an activity list. */
const stravaCases = (): [string, Call][] => {
  const later = nowSeconds() + 3600;
  return [
    ['exchange', { body: { action: 'exchange', code: 'abc' } }],
    ['refresh', { body: { action: 'activities' }, profile: { access_token: 'a', refresh_token: 'r', expires_at: 0 } }],
    ['activities', { body: { action: 'activities' }, profile: { access_token: 'a', refresh_token: 'r', expires_at: later } }],
  ];
};

/** Run `fn` with fetch replaced; each call to it is also recorded in the fake's trace, so its order against rpc() shows. */
async function withStrava(answer: (url: string) => Promise<Response>, fn: () => Promise<void>) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((url: string) => {
    ((globalThis as Record<string, unknown>).__deleteAccount as { trace: Trace }).trace.push(['fetch', String(url)]);
    return answer(String(url));
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = realFetch;
  }
}

const strava = (trace: Trace) => trace.filter(([what]) => what === 'rpc' || what === 'fetch');
const ASK = ['rpc', 'consume_strava_call', { p_user_id: USER }];

test('strava-auth: the limit is asked immediately before every call to Strava', () => {
  const src = source('supabase/functions/strava-auth/index.ts');
  const fetches = src.match(/\bfetch\(/g) ?? [];
  const guarded = src.match(/await takeStravaCall\((?:userId|user\.id)\);\r?\n\s*(?:const \w+ = )?await fetch\(/g) ?? [];
  assert.equal(fetches.length, 3);
  assert.equal(guarded.length, fetches.length);
  assert.match(src, /\.rpc\('consume_strava_call', \{ p_user_id: userId \}\)/);
});

test('strava-auth: over the limit, 429 with a plain message, and Strava is not called', async () => {
  await withStrava(() => Promise.reject(new Error('Strava must not be called')), async () => {
    for (const [label, opts] of stravaCases()) {
      const res = await call('strava-auth', { ...opts, rpcResult: { data: false, error: null } });
      assert.equal(res.status, 429, label);
      assert.deepEqual(res.body, THROTTLED, label);
      assert.deepEqual(strava(res.trace), [ASK], label);
      assert.ok(!res.logs.some((l) => l.startsWith('strava-auth error:')), label);
    }
  });
});

test('strava-auth: when the limit cannot be read, Strava is not called and the answer is the generic error', async () => {
  await withStrava(() => Promise.reject(new Error('Strava must not be called')), async () => {
    for (const [label, opts] of stravaCases()) {
      const res = await call('strava-auth', { ...opts, rpcResult: { data: null, error: { message: 'database unavailable' } } });
      assert.equal(res.status, 500, label);
      assert.deepEqual(res.body, { error: 'Something went wrong. Please try again.' }, label);
      assert.deepEqual(strava(res.trace), [ASK], label);
      assert.ok(res.logs.some((l) => l === 'strava-auth error: consume_strava_call failed: database unavailable'), label);
    }
  });
});

test('strava-auth: under the limit, every call to Strava takes one slot just before it is made', async () => {
  const later = nowSeconds() + 3600;
  const reply = (status: number, body: unknown) =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  await withStrava((url) => {
    if (url === 'https://www.strava.com/oauth/token') {
      return reply(200, { access_token: 'fresh', refresh_token: 'fresh-r', expires_at: later });
    }
    return reply(200, [{ id: 1 }]);
  }, async () => {
    // A valid token: one slot, then the activity list.
    const [, , activities] = stravaCases();
    let res = await call('strava-auth', activities[1]);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { activities: [{ id: 1 }] });
    assert.deepEqual(strava(res.trace).map(([what]) => what), ['rpc', 'fetch']);

    // An expired token: one slot for the refresh and one for the list, each
    // taken right before its own call.
    const [, refresh] = stravaCases();
    res = await call('strava-auth', refresh[1]);
    assert.equal(res.status, 200);
    assert.deepEqual(strava(res.trace), [
      ASK, ['fetch', 'https://www.strava.com/oauth/token'],
      ASK, ['fetch', 'https://www.strava.com/api/v3/athlete/activities?per_page=10'],
    ]);
  });

  // An exchange Strava refuses still used its one slot.
  await withStrava(() => reply(400, { message: 'Bad Request' }), async () => {
    const [exchange] = stravaCases();
    const res = await call('strava-auth', exchange[1]);
    assert.equal(res.status, 502);
    assert.deepEqual(strava(res.trace), [ASK, ['fetch', 'https://www.strava.com/oauth/token']]);
  });
});
