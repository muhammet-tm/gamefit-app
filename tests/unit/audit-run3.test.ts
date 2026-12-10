// Hardening from the security audit of 1 December 2026 (run 3, hunters on
// 709305e). No finding was confirmed; these pin the hardening notes that were
// fixed in code.
//
// Run with: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MAX_SMALL_BODY_BYTES, MAX_WEBHOOK_BYTES, readJsonBody, readTextBody,
} from '../../supabase/functions/_shared/request-body.ts';
import { stripeEventParams } from '../../supabase/functions/_shared/stripe-event.ts';
import { scrubPosthogEvent, scrubSentryBreadcrumb, scrubSentryEvent, scrubUrl } from '../../src/lib/scrub-url.js';

const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Request('http://localhost/functions/v1/x', { method: 'POST', headers, body });

// ============================================================ body caps

test('readTextBody returns the text exactly as req.text() does, and refuses a body over the limit', async () => {
  assert.equal(MAX_WEBHOOK_BYTES, 1024 * 1024);
  const payload = '{"id":"evt_1","type":"invoice.paid","note":"ب и é"}';
  assert.deepEqual(await readTextBody(post(payload)), { tooLarge: false, text: await post(payload).text() });
  // A leading byte-order mark and an invalid sequence decode the same way as req.text().
  const odd = new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0xff, 0x7d]);
  assert.deepEqual(await readTextBody(post(odd)), { tooLarge: false, text: await post(odd).text() });
  // Over the limit, by header or while reading.
  assert.deepEqual(await readTextBody(post('{}', { 'content-length': String(MAX_WEBHOOK_BYTES + 1) })), { tooLarge: true });
  assert.deepEqual(await readTextBody(post('x'.repeat(MAX_WEBHOOK_BYTES + 1))), { tooLarge: true });
  assert.equal((await readTextBody(post('x'.repeat(10)), 10)).tooLarge, false);
  assert.equal((await readTextBody(post('x'.repeat(11)), 10)).tooLarge, true);
  // An empty body is an empty string, as req.text() gives.
  assert.deepEqual(await readTextBody(post(null)), { tooLarge: false, text: '' });
});

test('readJsonBody with the small limit used by strava-auth and create-checkout', async () => {
  assert.equal(MAX_SMALL_BODY_BYTES, 16 * 1024);
  assert.deepEqual(await readJsonBody(post('{"action":"exchange","code":"abc"}'), MAX_SMALL_BODY_BYTES),
    { tooLarge: false, value: { action: 'exchange', code: 'abc' } });
  assert.deepEqual(await readJsonBody(post(JSON.stringify({ code: 'x'.repeat(MAX_SMALL_BODY_BYTES) })), MAX_SMALL_BODY_BYTES),
    { tooLarge: true });
});

test('the functions without a Supabase JWT read their bodies through the cap, before any other check', () => {
  const webhook = source('supabase/functions/stripe-webhook/index.ts');
  assert.ok(!/req\.text\(\)|req\.json\(\)/.test(webhook), 'stripe-webhook reads the raw body only through readTextBody');
  const secretCheck = webhook.indexOf("if (!webhookSecret)");
  const bodyRead = webhook.indexOf('readTextBody(req, MAX_WEBHOOK_BYTES)');
  const verify = webhook.indexOf('constructEventAsync');
  assert.ok(secretCheck > 0 && bodyRead > secretCheck && verify > bodyRead, 'secret check, then capped read, then signature');
  assert.ok(!/STRIPE_WEBHOOK_SECRET'\) \?\? ''/.test(webhook), 'no empty-secret fallback');

  const strava = source('supabase/functions/strava-auth/index.ts');
  assert.ok(!/req\.json\(\)/.test(strava));
  assert.ok(strava.indexOf('readJsonBody(req, MAX_SMALL_BODY_BYTES)') < strava.indexOf('getUser(req)'));

  const checkout = source('supabase/functions/create-checkout/index.ts');
  assert.ok(!/req\.json\(\)/.test(checkout));
  for (const path of ['supabase/functions/coach-g/index.ts', 'supabase/functions/delete-account/index.ts']) {
    assert.ok(!/req\.text\(\)/.test(source(path)), `${path} has no uncapped text read`);
  }
});

test('create-checkout refuses an account whose bound subscription is live, before creating a session', () => {
  const checkout = source('supabase/functions/create-checkout/index.ts');
  // Since 10 December 2026 the check covers every subscription of the stored
  // customer and of any customer with the account's email, not only the bound
  // one (tests/unit/audit-edge-2026-12-10.test.ts runs it).
  const check = checkout.indexOf('await liveSubscriptionStatus(stripe, customers)');
  assert.ok(check > 0 && check < checkout.indexOf('stripe.checkout.sessions.create'));
  assert.match(checkout, /json\(\{ error: 'You already have an active Premium subscription\.' \}, 409\)/);
});

// ============================================================ checkout binding

const ID = '3f2a9c1e-7b4d-4e8a-9c0f-1a2b3c4d5e6f';
const OTHER = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';
const checkoutWith = (object: Record<string, unknown>) =>
  stripeEventParams({ id: 'evt_bind', type: 'checkout.session.completed', created: 1_795_000_000, data: { object: { customer: 'cus_1', subscription: 'sub_1', ...object } } })?.p_user_id;

test('a checkout binds an account only when metadata.user_id is set and client_reference_id agrees', () => {
  // What create-checkout makes: both ids, equal.
  assert.equal(checkoutWith({ client_reference_id: ID, metadata: { plan: 'monthly', user_id: ID } }), ID);
  assert.equal(checkoutWith({ client_reference_id: ID.toUpperCase(), metadata: { user_id: ID } }), ID);
  // Metadata alone still binds.
  assert.equal(checkoutWith({ metadata: { user_id: ID } }), ID);
  assert.equal(checkoutWith({ client_reference_id: null, metadata: { user_id: ID } }), ID);
  // A Payment Link or pricing table opened with ?client_reference_id=<someone's id> carries no metadata.user_id.
  assert.equal(checkoutWith({ client_reference_id: ID }), null);
  assert.equal(checkoutWith({ client_reference_id: ID, metadata: { plan: 'monthly' } }), null);
  // Two ids that disagree, or a reference that is not a UUID next to a valid one, bind nobody.
  assert.equal(checkoutWith({ client_reference_id: OTHER, metadata: { user_id: ID } }), null);
  assert.equal(checkoutWith({ client_reference_id: 'not-a-uuid', metadata: { user_id: ID } }), null);
  assert.equal(checkoutWith({ client_reference_id: 42, metadata: { user_id: ID } }), null);
});

// ============================================================ monitoring and analytics

const TOKEN_URL = 'https://gamefit-app.vercel.app/#access_token=eyJ.secret&refresh_token=r1&type=recovery';

test('scrubUrl drops the query and the fragment of absolute and relative URLs', () => {
  assert.equal(scrubUrl(TOKEN_URL), 'https://gamefit-app.vercel.app/');
  assert.equal(scrubUrl('/reset-password?code=123#x'), '/reset-password');
  assert.equal(scrubUrl('https://x.supabase.co/rest/v1/profiles?id=eq.1'), 'https://x.supabase.co/rest/v1/profiles');
  assert.equal(scrubUrl('/dashboard'), '/dashboard');
  assert.equal(scrubUrl(undefined), undefined);
});

test('Sentry events and breadcrumbs leave the device without query strings or fragments', () => {
  const event = scrubSentryEvent({
    request: { url: TOKEN_URL, query_string: 'code=1', cookies: { a: 'b' }, headers: { Referer: `${TOKEN_URL}`, 'User-Agent': 'UA' } },
    breadcrumbs: [
      { category: 'navigation', data: { from: '/login#access_token=t', to: '/dashboard?x=1' } },
      { category: 'fetch', data: { url: 'https://x.supabase.co/auth/v1/token?grant_type=refresh_token', method: 'POST' } },
    ],
  });
  const serialized = JSON.stringify(event);
  for (const secret of ['access_token', 'refresh_token', 'grant_type', 'code=1', 'x=1']) assert.ok(!serialized.includes(secret), secret);
  assert.equal(event.request.headers['User-Agent'], 'UA');
  assert.equal(event.breadcrumbs[0].data.to, '/dashboard');
  // Console breadcrumbs are dropped: a logged message can quote user text.
  assert.equal(scrubSentryBreadcrumb({ category: 'console', message: 'chat: my knee hurts', level: 'log' }), null);
  assert.deepEqual(scrubSentryEvent({ breadcrumbs: [{ category: 'console', message: 'x' }, { category: 'ui.click' }] }).breadcrumbs, [{ category: 'ui.click' }]);
  const crumb = scrubSentryBreadcrumb({ category: 'xhr', data: { url: '/api?token=1', status_code: 200 } });
  assert.deepEqual(crumb.data, { url: '/api', status_code: 200 });
  assert.equal(scrubSentryBreadcrumb(null), null);
});

test('PostHog events keep their properties but no URL keeps its query or fragment', () => {
  const event = scrubPosthogEvent({
    event: '$pageview',
    properties: { $current_url: TOKEN_URL, $referrer: 'https://accounts.google.com/o?state=s', $pathname: '/', plan: 'monthly', n: 3 },
    $set_once: { $initial_current_url: TOKEN_URL },
  });
  assert.ok(!JSON.stringify(event).includes('token'));
  assert.equal(event.properties.$current_url, 'https://gamefit-app.vercel.app/');
  assert.equal(event.properties.$referrer, 'https://accounts.google.com/o');
  assert.equal(event.properties.plan, 'monthly');
  assert.equal(event.properties.n, 3);
  assert.equal(scrubPosthogEvent(null), null);
});

test('analytics.js wires the filters into both SDKs', () => {
  const analytics = source('src/lib/analytics.js');
  assert.match(analytics, /beforeSend: scrubSentryEvent/);
  assert.match(analytics, /beforeBreadcrumb: scrubSentryBreadcrumb/);
  assert.match(analytics, /before_send: scrubPosthogEvent/);
});

// ============================================================ coach-g

test('a plan note cannot make the "no injuries" reading backtrack: 300 characters in any of the four languages stay fast', async () => {
  const { recogniseInjury } = await import('../../supabase/functions/_shared/injury.ts');
  const notes = [
    'no injury' + 'orinjury'.repeat(40) + ')',          // the hunter's note: exponential before the fix
    'no injuries' + 'andpain'.repeat(45) + '!x',
    'no injury' + ' or injury'.repeat(40) + ')',
    'no injury' + ' , pain'.repeat(45) + ')',
    'нет травм' + 'итравм'.repeat(50) + ')',
    'لا يوجد اصابات' + 'واصابات'.repeat(45) + ')',
    'şikes' + ' we şikes'.repeat(35) + ')',
  ].map((note) => note.slice(0, 300));
  for (const note of notes) {
    const start = performance.now();
    recogniseInjury(note, true);
    recogniseInjury(note, true, { multilingual: true });
    const ms = performance.now() - start;
    assert.ok(ms < 250, `${note.slice(0, 24)}... took ${ms.toFixed(1)} ms`);
  }
  // The natural answers still read as "nothing to report".
  for (const note of ['I have no injuries', 'No injuries or pain', 'no injuries, issues or limitations', "I don't have any injuries", 'no injury / pain']) {
    assert.deepEqual(recogniseInjury(note, true), { regions: [], acute: false, unrecognised: false }, note);
  }
  // A real injury is still an injury.
  assert.equal(recogniseInjury('no injuries except a torn ACL', true).regions.length > 0
    || recogniseInjury('no injuries except a torn ACL', true).unrecognised, true);
});

const { HARDENED_SCENARIOS, loadHandler, runScenario, REPO_ROOT } = await import('./coach-g-harness.mjs');
const COACH = `${REPO_ROOT}/supabase/functions/coach-g/index.ts`;
// deno-lint-ignore no-explicit-any
const base = (name: string): any => {
  const found = HARDENED_SCENARIOS.find((s: { name: string }) => s.name === name);
  assert.ok(found, name);
  return found;
};
// deno-lint-ignore no-explicit-any
const runCoach = async (scenario: any): Promise<any> => runScenario(await loadHandler(COACH), scenario);
const refundedIn = (result: { trace: unknown[][] }) => result.trace.some((entry) => JSON.stringify(entry).includes('delete'));
const rpcsIn = (result: { trace: unknown[][] }) => result.trace.filter((entry) => entry[0] === 'rpc').map((entry) => entry[1]);

test('a meal photo the provider refuses twice is refunded only within the daily refund bound', async () => {
  const failedMeal = base('meal: a failed model call is refunded without touching the refund limit');
  const refused = { ...failedMeal, anthropic: [{ status: 400 }, { status: 400 }] };
  const within = await runCoach({ ...refused, name: 'refused within the bound', refund: true });
  assert.equal(within.status, 502);
  assert.deepEqual(rpcsIn(within), ['consume_ai_credit', 'consume_meal_refund']);
  assert.equal(refundedIn(within), true);
  const over = await runCoach({ ...refused, name: 'refused after the bound', refund: false });
  assert.equal(over.status, 502);
  assert.deepEqual(over.response, within.response, 'the same answer either way');
  assert.equal(refundedIn(over), false);
  // A failure on the provider's side is still refunded without the bound (the existing 529 scenario).
  const overloaded = await runCoach(failedMeal);
  assert.deepEqual(rpcsIn(overloaded), ['consume_ai_credit']);
  assert.equal(refundedIn(overloaded), true);
});

test('free-text fields that are arrays are refused before any credit is reserved', async () => {
  const plan = HARDENED_SCENARIOS.find((s: { body?: { type?: string } }) => s.body?.type === 'plan');
  assert.ok(plan);
  // deno-lint-ignore no-explicit-any
  let nested: any = 'x';
  for (let i = 0; i < 200; i += 1) nested = [nested]; // the guard checks the type, not the depth
  for (const body of [
    { ...plan.body, injuries: nested },
    { type: 'nutrition', preference: 'balanced', allergies: [['nuts']] },
    { type: 'chat', messages: [{ role: 'user', content: nested }] },
  ]) {
    const result = await runCoach({ ...plan, name: 'not text', body });
    assert.equal(result.status, 400, JSON.stringify(Object.keys(body)));
    assert.deepEqual(rpcsIn(result), [], 'no credit reserved');
  }
  // The ordinary plan still goes through.
  assert.equal((await runCoach(plan)).status, 200);
});

// ============================================================ account deletion and billing

test('an account is deleted only when its subscription has ended', async () => {
  const { endSubscription } = await import('../../supabase/functions/_shared/stripe-cancel.ts');
  const fail = (code?: string) => { const e = new Error('stripe') as Error & { code?: string }; if (code) e.code = code; return e; };
  const stripe = (cancel: () => Promise<unknown>, retrieve: () => Promise<{ status?: string }>) => ({ subscriptions: { cancel, retrieve } });
  // Cancelled now.
  assert.equal(await endSubscription(stripe(async () => ({}), async () => { throw fail(); }), 'sub_1'), true);
  // Stripe does not know the id (test data, the other mode).
  assert.equal(await endSubscription(stripe(async () => { throw fail('resource_missing'); }, async () => ({})), 'sub_1'), true);
  // The cancel failed, but the subscription had already ended.
  for (const status of ['canceled', 'incomplete_expired']) {
    assert.equal(await endSubscription(stripe(async () => { throw fail(); }, async () => ({ status })), 'sub_1'), true, status);
  }
  // Still billing, or nothing can be established: the account is kept.
  assert.equal(await endSubscription(stripe(async () => { throw fail(); }, async () => ({ status: 'active' })), 'sub_1'), false);
  assert.equal(await endSubscription(stripe(async () => { throw fail('rate_limit'); }, async () => { throw fail('rate_limit'); }), 'sub_1'), false);
  assert.equal(await endSubscription(stripe(async () => { throw fail(); }, async () => { throw fail(); }), 'sub_1'), false);

  const fn = source('supabase/functions/delete-account/index.ts');
  const refuse = fn.indexOf('if (!ended)');
  assert.ok(refuse > 0, 'delete-account checks the result');
  for (const step of ["storage.from('meal-photos')", 'auth.admin.deleteUser']) {
    const at = fn.indexOf(step);
    assert.ok(at < 0 || at > refuse, `${step} runs only after the subscription check`);
  }
  assert.match(fn, /nothing was deleted\. Please try again in a few minutes\.' ,?\s*\}, 502\)|nothing was deleted\. Please try again in a few minutes\.',\s*\}, 502\)/);
});

// ============================================================ CI

test('the job that holds the QA credentials runs after the guard job and keeps no git token', () => {
  const workflow = source('.github/workflows/ci.yml').replaceAll('\r\n', '\n');
  const job = workflow.slice(workflow.indexOf('\n  e2e-signed-in:\n'));
  assert.ok(job.length > 1, 'the job exists');
  assert.match(job, /\n {4}needs: verify\n/);
  assert.match(job, /actions\/checkout@[0-9a-f]{40} # v4\.4\.0\n {8}with:\n(?: *#.*\n)* *persist-credentials: false\n/);
});
