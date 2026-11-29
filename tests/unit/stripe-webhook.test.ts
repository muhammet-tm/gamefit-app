// The Stripe webhook: each event applied once, in order, or retried.
//
// Run with: npm run test:unit
//
// Three layers, none of which reaches Stripe, Supabase or Resend:
//   1. stripeEventParams(), the pure mapping from a Stripe event to the
//      database call;
//   2. apply_stripe_event() itself, the real migration in PGlite, called as
//      each API role;
//   3. the real stripe-webhook/index.ts under Node, with `npm:stripe` and
//      `npm:@supabase/supabase-js` faked (tests/unit/webhook-fakes/) and the
//      database call routed to the same PGlite function. Signature checking
//      is Stripe's code and is reduced to one fixed header value here.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createDatabase, rows, asRole } from './pg-harness.mjs';
import { stripeEventParams } from '../../supabase/functions/_shared/stripe-event.ts';
import { VALID_SIGNATURE } from './webhook-fakes/stripe.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INDEX = path.resolve(HERE, '../../supabase/functions/stripe-webhook/index.ts');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AISHA = { id: id(1), email: 'aisha@gamefit.invalid', name: 'Aisha Khan' };
const BILAL = { id: id(2), email: 'bilal@gamefit.invalid', name: 'Bilal Rahman' };
const GONE = { id: id(3), email: 'gone@gamefit.invalid', name: 'Gone User' };
const T0 = Date.parse('2026-11-20T10:00:00Z') / 1000;

// deno-lint-ignore no-explicit-any
let db: any;

before(async () => {
  db = await createDatabase();
  for (const u of [AISHA, BILAL, GONE]) {
    await db.query('insert into auth.users (id, email) values ($1, $2)', [u.id, u.email]);
    await db.query('update public.profiles set email = $2, full_name = $3 where id = $1', [u.id, u.email, u.name]);
  }
});
after(async () => { await db?.close(); });

// ------------------------------------------------------------------ helpers

type Params = NonNullable<ReturnType<typeof stripeEventParams>>;

/** Call apply_stripe_event as a role, the way PostgREST would. */
async function apply(params: Params, role = 'service_role') {
  return asRole(db, role, null, async () => (await rows(
    db,
    'select public.apply_stripe_event($1, $2, $3::timestamptz, $4, $5, $6::uuid) as r',
    [params.p_event_id, params.p_event_type, params.p_created, params.p_customer_id, params.p_subscription_id, params.p_user_id],
  ))[0].r);
}

const profile = async (user: { id: string }) =>
  (await rows(db, 'select account_type, premium_since, stripe_customer_id, stripe_subscription_id from public.profiles where id = $1', [user.id]))[0];

/** Stripe-shaped events. `at` is seconds after T0. */
const checkout = (eventId: string, user: { id: string } | null, customer: string, sub: string, at: number) => ({
  id: eventId, type: 'checkout.session.completed', created: T0 + at,
  data: { object: { client_reference_id: user?.id ?? null, customer, subscription: sub } },
});
const invoicePaid = (eventId: string, customer: string, sub: string, at: number) => ({
  id: eventId, type: 'invoice.paid', created: T0 + at, data: { object: { customer, subscription: sub } },
});
const subscriptionDeleted = (eventId: string, customer: string, sub: string, at: number) => ({
  id: eventId, type: 'customer.subscription.deleted', created: T0 + at, data: { object: { id: sub, customer } },
});
const paymentFailed = (eventId: string, customer: string, at: number, customerEmail = 'billing@gamefit.invalid') => ({
  id: eventId, type: 'invoice.payment_failed', created: T0 + at, data: { object: { customer, customer_email: customerEmail } },
});
const params = (event: unknown) => {
  const p = stripeEventParams(event as Parameters<typeof stripeEventParams>[0]);
  assert.ok(p, 'event maps to parameters');
  return p;
};

// ============================================================ 1. the mapping

test('stripeEventParams: the four handled types map to the database call; others are dropped', () => {
  assert.deepEqual(params(checkout('evt_1', AISHA, 'cus_A', 'sub_1', 0)), {
    p_event_id: 'evt_1', p_event_type: 'checkout.session.completed', p_created: '2026-11-20T10:00:00.000Z',
    p_customer_id: 'cus_A', p_subscription_id: 'sub_1', p_user_id: AISHA.id,
  });
  assert.equal(params(subscriptionDeleted('evt_2', 'cus_A', 'sub_1', 5)).p_subscription_id, 'sub_1');
  assert.equal(params(invoicePaid('evt_3', 'cus_A', 'sub_1', 5)).p_subscription_id, 'sub_1');
  assert.equal(params(paymentFailed('evt_4', 'cus_A', 5)).p_customer_id, 'cus_A');
  for (const type of ['customer.created', 'charge.succeeded', 'customer.subscription.updated', '', null]) {
    assert.equal(stripeEventParams({ id: 'evt_x', type, created: T0, data: { object: {} } } as never), null, String(type));
  }
});

test('stripeEventParams: expanded objects, metadata, and values that are not what they claim', () => {
  // Expanded customer and subscription objects carry their id.
  const expanded = params({ id: 'evt_e', type: 'invoice.paid', created: T0, data: { object: { customer: { id: 'cus_E' }, subscription: { id: 'sub_E' } } } });
  assert.equal(expanded.p_customer_id, 'cus_E');
  assert.equal(expanded.p_subscription_id, 'sub_E');
  // The user id may come from metadata when client_reference_id is missing.
  const meta = params({ id: 'evt_m', type: 'checkout.session.completed', created: T0, data: { object: { metadata: { user_id: AISHA.id.toUpperCase() }, customer: 'cus_A' } } });
  assert.equal(meta.p_user_id, AISHA.id);
  // Anything that is not a UUID is "no user", not a database error Stripe would retry for days.
  for (const bad of ["x' or '1'='1", '1234', 'not-a-uuid', 42]) {
    assert.equal(params({ id: 'evt_b', type: 'checkout.session.completed', created: T0, data: { object: { client_reference_id: bad, customer: 'cus_A' } } }).p_user_id, null, String(bad));
  }
  // No id or no time: not a Stripe event.
  assert.equal(stripeEventParams({ type: 'invoice.paid', created: T0, data: { object: {} } }), null);
  assert.equal(stripeEventParams({ id: 'evt_t', type: 'invoice.paid', created: 'yesterday', data: { object: {} } }), null);
  // A missing object reads as empty fields.
  assert.deepEqual(params({ id: 'evt_n', type: 'invoice.paid', created: T0 }).p_customer_id, null);
});

// ============================================================ 2. the SQL

test('only the service role can reach apply_stripe_event or its table', async () => {
  const table = await rows(db, `select relrowsecurity, (select count(*)::int from pg_policies where tablename = 'stripe_webhook_events') as policies
                                  from pg_class where oid = 'public.stripe_webhook_events'::regclass`);
  assert.deepEqual(table, [{ relrowsecurity: true, policies: 0 }]);
  for (const role of ['anon', 'authenticated']) {
    await assert.rejects(apply(params(checkout('evt_role', AISHA, 'cus_A', 'sub_1', 0)), role), /permission denied/, role);
    await assert.rejects(asRole(db, role, AISHA.id, () => rows(db, 'select * from public.stripe_webhook_events')), /permission denied/, role);
    await assert.rejects(asRole(db, role, AISHA.id, () => rows(db, `insert into public.stripe_webhook_events (event_id, event_type, event_created, outcome) values ('e', 'invoice.paid', now(), 'applied')`)), /permission denied/, role);
  }
  assert.equal((await rows(db, `select count(*)::int as n from public.stripe_webhook_events where event_id = 'evt_role'`))[0].n, 0);
});

test('a checkout is applied once: a replay changes nothing, not even premium_since', async () => {
  const event = checkout('evt_c1', AISHA, 'cus_A', 'sub_A1', 0);
  assert.equal((await apply(params(event))).outcome, 'applied');
  const first = await profile(AISHA);
  assert.equal(first.account_type, 'premium');
  assert.equal(new Date(first.premium_since).toISOString(), '2026-11-20T10:00:00.000Z');
  assert.equal(first.stripe_customer_id, 'cus_A');
  assert.equal(first.stripe_subscription_id, 'sub_A1');
  // The same event a minute later (Stripe retries keep the event's own time and id).
  assert.equal((await apply(params(event))).outcome, 'duplicate');
  assert.deepEqual(await profile(AISHA), first);
  assert.equal((await rows(db, `select count(*)::int as n from public.stripe_webhook_events where event_id = 'evt_c1'`))[0].n, 1);
});

test('an invoice.paid older than the deletion is stale and cannot re-grant Premium', async () => {
  assert.equal((await apply(params(subscriptionDeleted('evt_d1', 'cus_A', 'sub_A1', 100)))).outcome, 'applied');
  assert.equal((await profile(AISHA)).account_type, 'regular');
  assert.equal((await profile(AISHA)).stripe_subscription_id, null);
  // A late delivery of a renewal from before the cancellation.
  assert.equal((await apply(params(invoicePaid('evt_i_late', 'cus_A', 'sub_A1', 50)))).outcome, 'stale');
  assert.equal((await profile(AISHA)).account_type, 'regular');
  // A later checkout (the user subscribed again) applies.
  assert.equal((await apply(params(checkout('evt_c2', AISHA, 'cus_A', 'sub_A2', 200)))).outcome, 'applied');
  assert.equal((await profile(AISHA)).account_type, 'premium');
  assert.equal((await profile(AISHA)).stripe_subscription_id, 'sub_A2');
});

test('the end of an old subscription does not end the new one; the same second is not stale', async () => {
  // The first subscription's deletion arrives after the second began, with a later time.
  assert.equal((await apply(params(subscriptionDeleted('evt_d_old', 'cus_A', 'sub_A1', 300)))).outcome, 'ignored');
  assert.equal((await profile(AISHA)).account_type, 'premium');
  assert.equal((await profile(AISHA)).stripe_subscription_id, 'sub_A2');
  // A renewal in the same second as the newest applied event is applied.
  const newest = (await rows(db, `select max(event_created) as t from public.stripe_webhook_events where stripe_customer_id = 'cus_A' and outcome = 'applied'`))[0].t;
  const sameSecond = (new Date(newest).getTime() / 1000) - T0;
  assert.equal((await apply(params(invoicePaid('evt_i_same', 'cus_A', 'sub_A2', sameSecond)))).outcome, 'applied');
});

test('events about nobody are recorded without a customer id; a payment failure is recorded so it emails once', async () => {
  const unknown = await apply(params(invoicePaid('evt_i_unknown', 'cus_NOBODY', 'sub_X', 10)));
  assert.equal(unknown.outcome, 'ignored');
  const noUser = await apply(params(checkout('evt_c_nouser', null, 'cus_NOUSER', 'sub_Y', 10)));
  assert.equal(noUser.outcome, 'ignored');
  assert.deepEqual(
    await rows(db, `select event_id, outcome, user_id, stripe_customer_id from public.stripe_webhook_events where event_id in ('evt_i_unknown', 'evt_c_nouser') order by event_id`),
    [
      { event_id: 'evt_c_nouser', outcome: 'ignored', user_id: null, stripe_customer_id: null },
      { event_id: 'evt_i_unknown', outcome: 'ignored', user_id: null, stripe_customer_id: null },
    ],
  );
  const failed = await apply(params(paymentFailed('evt_pf1', 'cus_A', 400)));
  assert.equal(failed.outcome, 'applied');
  assert.equal(failed.email, AISHA.email);
  assert.equal((await profile(AISHA)).account_type, 'premium', 'a failed payment alone changes nothing');
  assert.equal((await apply(params(paymentFailed('evt_pf1', 'cus_A', 400)))).outcome, 'duplicate');
});

test('an unsupported type or a missing id is an error, not a silent success', async () => {
  await assert.rejects(apply({ ...params(invoicePaid('evt_bad', 'cus_A', 'sub_A2', 1)), p_event_type: 'charge.succeeded' as never }), /unsupported event type/);
  await assert.rejects(apply({ ...params(invoicePaid('evt_bad2', 'cus_A', 'sub_A2', 1)), p_event_id: ' ' }), /required/);
});

test('deleting the account deletes its event records', async () => {
  await apply(params(checkout('evt_gone', GONE, 'cus_G', 'sub_G', 0)));
  assert.equal((await rows(db, `select count(*)::int as n from public.stripe_webhook_events where user_id = $1`, [GONE.id]))[0].n, 1);
  await db.query('delete from auth.users where id = $1', [GONE.id]);
  assert.equal((await rows(db, `select count(*)::int as n from public.stripe_webhook_events where event_id = 'evt_gone' or stripe_customer_id = 'cus_G'`))[0].n, 0);
});

// ============================================================ 3. the handler

interface Sent { to: string[]; subject: string; text: string }
const state: { failNext: number; throwNext: boolean; calls: number; emails: Sent[] } = { failNext: 0, throwNext: false, calls: 0, emails: [] };
const ENV: Record<string, string> = {
  SUPABASE_URL: 'http://supabase.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test', STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: 'whsec_test',
  RESEND_API_KEY: 're_test',
};

let handler: ((req: Request) => Promise<Response>) | null = null;
async function loadHandler() {
  if (handler) return handler;
  const fake = (name: string) => pathToFileURL(path.join(HERE, 'webhook-fakes', name)).href;
  const source = `
    const FAKES = ${JSON.stringify({ 'npm:@supabase/supabase-js': fake('supabase.mjs'), 'npm:stripe': fake('stripe.mjs') })};
    export async function resolve(specifier, context, nextResolve) {
      for (const prefix of Object.keys(FAKES)) {
        if (specifier === prefix || specifier.startsWith(prefix + '@')) return { url: FAKES[prefix], shortCircuit: true };
      }
      return nextResolve(specifier, context);
    }`;
  register(`data:text/javascript,${encodeURIComponent(source)}`);
  // deno-lint-ignore no-explicit-any
  (globalThis as any).Deno = { serve: (h: typeof handler) => { handler = h; }, env: { get: (name: string) => ENV[name] } };
  // deno-lint-ignore no-explicit-any
  (globalThis as any).__webhook = {
    async rpc(name: string, p: Params) {
      state.calls += 1;
      if (state.throwNext) { state.throwNext = false; throw new TypeError('fetch failed'); }
      if (state.failNext > 0) { state.failNext -= 1; return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }; }
      assert.equal(name, 'apply_stripe_event');
      try {
        return { data: await apply(p), error: null };
      } catch (e) {
        return { data: null, error: { code: (e as { code?: string }).code, message: (e as Error).message } };
      }
    },
  };
  await import(pathToFileURL(INDEX).href);
  assert.ok(handler, 'stripe-webhook did not call Deno.serve');
  return handler!;
}

async function deliver(event: unknown, signature = VALID_SIGNATURE) {
  const h = await loadHandler();
  const realFetch = globalThis.fetch;
  const [log, error] = [console.log, console.error];
  console.log = () => {};
  console.error = () => {};
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    assert.equal(String(url), 'https://api.resend.com/emails', 'the only outbound call is the email');
    state.emails.push(JSON.parse(String(init.body)));
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    const res = await h(new Request('http://localhost/functions/v1/stripe-webhook', {
      method: 'POST', headers: { 'stripe-signature': signature }, body: JSON.stringify(event),
    }));
    return { status: res.status, body: await res.json().catch(() => null) };
  } finally {
    globalThis.fetch = realFetch;
    console.log = log;
    console.error = error;
  }
}

test('handler: a bad signature is refused before the database is touched', async () => {
  const before = state.calls;
  const res = await deliver(checkout('evt_h_sig', BILAL, 'cus_B', 'sub_B1', 0), 'forged');
  assert.equal(res.status, 400);
  assert.equal(state.calls, before);
  assert.equal((await profile(BILAL)).account_type, 'regular');
});

test('handler: a type it does not act on is acknowledged without a database call', async () => {
  const before = state.calls;
  const res = await deliver({ id: 'evt_h_other', type: 'customer.created', created: T0, data: { object: {} } });
  assert.equal(res.status, 200);
  assert.equal(state.calls, before);
});

test('handler: a failed database write answers 500, so Stripe retries, and the retry applies it once', async () => {
  const event = checkout('evt_h_c1', BILAL, 'cus_B', 'sub_B1', 1000);
  state.emails = [];
  state.failNext = 1;
  assert.equal((await deliver(event)).status, 500, 'database error');
  state.throwNext = true;
  assert.equal((await deliver(event)).status, 500, 'database unreachable');
  assert.equal((await profile(BILAL)).account_type, 'regular', 'nothing applied yet');
  assert.equal(state.emails.length, 0, 'no email for an event that was not applied');

  const retried = await deliver(event);
  assert.equal(retried.status, 200);
  assert.equal(retried.body.outcome, 'applied');
  assert.equal((await profile(BILAL)).account_type, 'premium');
  assert.equal(state.emails.length, 1);
  assert.deepEqual(state.emails[0].to, [BILAL.email]);
  assert.equal(state.emails[0].subject, 'Welcome to GameFit Premium');
  // The welcome email states the real limits, not "unlimited" or features that do not exist.
  assert.doesNotMatch(state.emails[0].text, /unlimited|advanced analytics/i);
  assert.match(state.emails[0].text, /100 requests a day/);

  // Stripe's own retry after a lost 200, or a replay: acknowledged, not applied, no second email.
  const replay = await deliver(event);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.outcome, 'duplicate');
  assert.equal(state.emails.length, 1);
});

test('handler: out-of-order delivery. A cancellation wins over an older renewal that arrives later', async () => {
  assert.equal((await deliver(subscriptionDeleted('evt_h_d1', 'cus_B', 'sub_B1', 2000))).body.outcome, 'applied');
  const late = await deliver(invoicePaid('evt_h_i_late', 'cus_B', 'sub_B1', 1500));
  assert.equal(late.status, 200, 'a stale event is acknowledged, so Stripe stops sending it');
  assert.equal(late.body.outcome, 'stale');
  assert.equal((await profile(BILAL)).account_type, 'regular');
});

test('handler: a payment failure emails once, and the billing address when no profile matches', async () => {
  state.emails = [];
  await deliver(paymentFailed('evt_h_pf1', 'cus_B', 2100));
  await deliver(paymentFailed('evt_h_pf1', 'cus_B', 2100));
  assert.equal(state.emails.length, 1);
  assert.deepEqual(state.emails[0].to, [BILAL.email]);
  await deliver(paymentFailed('evt_h_pf2', 'cus_UNKNOWN', 2100, 'billing@gamefit.invalid'));
  assert.equal(state.emails.length, 2);
  assert.deepEqual(state.emails[1].to, ['billing@gamefit.invalid']);
  for (const email of state.emails) assert.doesNotMatch(email.subject + email.text, /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u, 'no emoji');
});
