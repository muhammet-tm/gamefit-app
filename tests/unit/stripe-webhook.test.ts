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
// The n13 checks (migration 20261201120001), one account per story.
const CHIDI = { id: id(4), email: 'chidi@gamefit.invalid', name: 'Chidi Okafor' };
const DANA = { id: id(5), email: 'dana@gamefit.invalid', name: 'Dana Haddad' };
const EMRE = { id: id(6), email: 'emre@gamefit.invalid', name: 'Emre Yilmaz' };
const FARAH = { id: id(7), email: 'farah@gamefit.invalid', name: 'Farah Saleh' };
const GIA = { id: id(8), email: 'gia@gamefit.invalid', name: 'Gia Tran' };
const HANA = { id: id(9), email: 'hana@gamefit.invalid', name: 'Hana Mori' };
const T0 = Date.parse('2026-11-20T10:00:00Z') / 1000;

// deno-lint-ignore no-explicit-any
let db: any;

before(async () => {
  db = await createDatabase();
  for (const u of [AISHA, BILAL, GONE, CHIDI, DANA, EMRE, FARAH, GIA, HANA]) {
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
    'select public.apply_stripe_event($1, $2, $3::timestamptz, $4, $5, $6::uuid, $7) as r',
    [params.p_event_id, params.p_event_type, params.p_created, params.p_customer_id, params.p_subscription_id, params.p_user_id, params.p_payment_status ?? null],
  ))[0].r);
}

const profile = async (user: { id: string }) =>
  (await rows(db, 'select account_type, premium_since, stripe_customer_id, stripe_subscription_id from public.profiles where id = $1', [user.id]))[0];

/** The recorded row of an event. */
const recorded = async (eventId: string) =>
  (await rows(db, 'select outcome, user_id, stripe_customer_id, stripe_subscription_id from public.stripe_webhook_events where event_id = $1', [eventId]))[0];

/**
 * Stripe-shaped events. `at` is seconds after T0. A checkout without `paymentStatus` has none in its payload.
 * A checkout carries the account id twice, as create-checkout sets it: client_reference_id and metadata.user_id.
 */
const checkout = (eventId: string, user: { id: string } | null, customer: string, sub: string, at: number, paymentStatus?: string) => ({
  id: eventId, type: 'checkout.session.completed', created: T0 + at,
  data: {
    object: {
      client_reference_id: user?.id ?? null, customer, subscription: sub,
      metadata: user ? { plan: 'monthly', user_id: user.id } : {},
      ...(paymentStatus === undefined ? {} : { payment_status: paymentStatus }),
    },
  },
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
    p_customer_id: 'cus_A', p_subscription_id: 'sub_1', p_user_id: AISHA.id, p_payment_status: null,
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

test('stripeEventParams: a checkout passes its payment_status; an invoice names its subscription in either API shape', () => {
  for (const status of ['paid', 'unpaid', 'no_payment_required']) {
    assert.equal(params(checkout('evt_ps', AISHA, 'cus_A', 'sub_1', 0, status)).p_payment_status, status);
  }
  assert.equal(params(checkout('evt_ps', AISHA, 'cus_A', 'sub_1', 0, '  ')).p_payment_status, null);
  // Only a checkout has a payment status; an invoice's own `status` is not one.
  const invoice = params({ id: 'evt_ip', type: 'invoice.paid', created: T0, data: { object: { customer: 'cus_A', subscription: 'sub_1', status: 'paid', payment_status: 'paid' } } });
  assert.equal(invoice.p_payment_status, null);
  assert.equal(params(subscriptionDeleted('evt_ds', 'cus_A', 'sub_1', 0)).p_payment_status, null);
  // API version 2025-03-31 and later: the subscription sits under parent.subscription_details.
  const nested = (type: string) => params({
    id: 'evt_nested', type, created: T0,
    data: { object: { customer: 'cus_A', parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_N' } } } },
  });
  assert.equal(nested('invoice.paid').p_subscription_id, 'sub_N');
  assert.equal(nested('invoice.payment_failed').p_subscription_id, 'sub_N');
  // The top-level field wins when both are present; an invoice with neither names no subscription.
  assert.equal(params({ id: 'evt_both', type: 'invoice.paid', created: T0, data: { object: { subscription: 'sub_T', parent: { subscription_details: { subscription: 'sub_N' } } } } }).p_subscription_id, 'sub_T');
  assert.equal(params({ id: 'evt_none', type: 'invoice.paid', created: T0, data: { object: { customer: 'cus_A', parent: null } } }).p_subscription_id, null);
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

// ====================================== 2b. the n13 checks (20261201120001)

test('n13: an unpaid checkout binds the customer and subscription and grants nothing; its invoice.paid then grants', async () => {
  const unpaid = checkout('evt_n13_c1', CHIDI, 'cus_C', 'sub_C1', 0, 'unpaid');
  const result = await apply(params(unpaid));
  assert.equal(result.outcome, 'pending');
  assert.equal(result.user_id, CHIDI.id);
  assert.deepEqual(await profile(CHIDI), { account_type: 'regular', premium_since: null, stripe_customer_id: 'cus_C', stripe_subscription_id: 'sub_C1' });
  assert.deepEqual(await recorded('evt_n13_c1'), { outcome: 'pending', user_id: CHIDI.id, stripe_customer_id: 'cus_C', stripe_subscription_id: 'sub_C1' });
  // A replay of the pending checkout is applied once.
  assert.equal((await apply(params(unpaid))).outcome, 'duplicate');
  assert.equal((await rows(db, `select count(*)::int as n from public.stripe_webhook_events where event_id = 'evt_n13_c1'`))[0].n, 1);

  // Meanwhile, a payment for another subscription of the same customer does not grant.
  assert.equal((await apply(params(invoicePaid('evt_n13_c_other', 'cus_C', 'sub_C_other', 86400)))).outcome, 'ignored');
  assert.equal((await profile(CHIDI)).account_type, 'regular');

  // The payment of the checkout's own subscription arrives three days later.
  const paid = invoicePaid('evt_n13_c_paid', 'cus_C', 'sub_C1', 3 * 86400);
  assert.equal((await apply(params(paid))).outcome, 'applied');
  const granted = await profile(CHIDI);
  assert.equal(granted.account_type, 'premium');
  assert.equal(new Date(granted.premium_since).toISOString(), new Date((T0 + 3 * 86400) * 1000).toISOString());
  assert.equal(granted.stripe_customer_id, 'cus_C');
  assert.equal(granted.stripe_subscription_id, 'sub_C1');
  // Its replay changes nothing, not even premium_since.
  assert.equal((await apply(params(paid))).outcome, 'duplicate');
  assert.deepEqual(await profile(CHIDI), granted);
});

test('n13: paid and no_payment_required grant, like a checkout that passes no status', async () => {
  const cases = [
    { user: DANA, customer: 'cus_D', sub: 'sub_D1', status: 'paid' },
    { user: EMRE, customer: 'cus_E', sub: 'sub_E1', status: 'no_payment_required' },
  ];
  for (const { user, customer, sub, status } of cases) {
    const eventId = `evt_n13_${status}`;
    assert.equal((await apply(params(checkout(eventId, user, customer, sub, 10, status)))).outcome, 'applied', status);
    assert.deepEqual(await profile(user), {
      account_type: 'premium', premium_since: new Date((T0 + 10) * 1000), stripe_customer_id: customer, stripe_subscription_id: sub,
    }, status);
    assert.deepEqual(await recorded(eventId), { outcome: 'applied', user_id: user.id, stripe_customer_id: customer, stripe_subscription_id: sub }, status);
  }
});

test('n13: an invoice.paid for a subscription that is not the profile\'s is ignored, recorded, and does not move the order', async () => {
  const before = await profile(DANA);
  const other = invoicePaid('evt_n13_d_other', 'cus_D', 'sub_D_other', 20);
  assert.equal((await apply(params(other))).outcome, 'ignored');
  assert.deepEqual(await profile(DANA), before);
  assert.deepEqual(await recorded('evt_n13_d_other'), { outcome: 'ignored', user_id: DANA.id, stripe_customer_id: 'cus_D', stripe_subscription_id: 'sub_D_other' });
  // Recorded as handled: Stripe's retry is a duplicate, not a second attempt.
  assert.equal((await apply(params(other))).outcome, 'duplicate');
  // An ignored event is not the newest applied one, so the profile's own
  // renewal from an earlier second is still applied, not stale.
  assert.equal((await apply(params(invoicePaid('evt_n13_d_own', 'cus_D', 'sub_D1', 15)))).outcome, 'applied');
  assert.deepEqual(await profile(DANA), before);
});

test('n13: a deletion and an older renewal of the same subscription in the same second end Premium in either arrival order', async () => {
  assert.equal((await apply(params(checkout('evt_n13_f_c', FARAH, 'cus_F', 'sub_F1', 0, 'paid')))).outcome, 'applied');
  assert.equal((await apply(params(subscriptionDeleted('evt_n13_f_d', 'cus_F', 'sub_F1', 500)))).outcome, 'applied');
  assert.equal((await profile(FARAH)).account_type, 'regular');
  // The renewal from the same second arrives after the deletion: stale, not a re-grant.
  assert.equal((await apply(params(invoicePaid('evt_n13_f_i', 'cus_F', 'sub_F1', 500)))).outcome, 'stale');
  assert.equal((await profile(FARAH)).account_type, 'regular');
  assert.deepEqual(await recorded('evt_n13_f_i'), { outcome: 'stale', user_id: FARAH.id, stripe_customer_id: 'cus_F', stripe_subscription_id: 'sub_F1' });

  // The rule is per subscription: another subscription's payment in that same second applies,
  // and the renewal that heals the profile binds its subscription.
  assert.equal((await apply(params(invoicePaid('evt_n13_f_i2', 'cus_F', 'sub_F2', 500)))).outcome, 'applied');
  assert.equal((await profile(FARAH)).account_type, 'premium');
  assert.equal((await profile(FARAH)).stripe_subscription_id, 'sub_F2');

  // The other arrival order: the renewal first, then the deletion of the same second.
  assert.equal((await apply(params(invoicePaid('evt_n13_f_i3', 'cus_F', 'sub_F2', 900)))).outcome, 'applied');
  assert.equal((await apply(params(subscriptionDeleted('evt_n13_f_d2', 'cus_F', 'sub_F2', 900)))).outcome, 'applied');
  assert.equal((await profile(FARAH)).account_type, 'regular');
});

test('n13: one apply_stripe_event, service role only, and the deployed webhook\'s six named parameters still resolve', async () => {
  const fns = await rows(db, `
    select pg_get_function_identity_arguments(p.oid) as args, p.prosecdef, p.proconfig,
           has_function_privilege('anon', p.oid, 'execute') as anon,
           has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
           has_function_privilege('service_role', p.oid, 'execute') as service_role,
           exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as public
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname = 'apply_stripe_event'`);
  assert.deepEqual(fns, [{
    args: 'p_event_id text, p_event_type text, p_created timestamp with time zone, p_customer_id text, p_subscription_id text, p_user_id uuid, p_payment_status text',
    prosecdef: true, proconfig: ['search_path=public, pg_temp'],
    anon: false, authenticated: false, service_role: true, public: false,
  }]);

  // PostgREST calls by name. The webhook deployed before this migration sends
  // six parameters and no payment status, and its checkout grants as before.
  const byName = async (p: Params) => asRole(db, 'service_role', null, async () => (await rows(
    db,
    `select public.apply_stripe_event(p_event_id => $1, p_event_type => $2, p_created => $3::timestamptz,
                                      p_customer_id => $4, p_subscription_id => $5, p_user_id => $6::uuid) as r`,
    [p.p_event_id, p.p_event_type, p.p_created, p.p_customer_id, p.p_subscription_id, p.p_user_id],
  ))[0].r);
  assert.equal((await byName(params(checkout('evt_n13_old_c', GIA, 'cus_GIA', 'sub_GIA1', 0)))).outcome, 'applied');
  assert.equal((await profile(GIA)).account_type, 'premium');
  assert.equal((await byName(params(invoicePaid('evt_n13_old_i', 'cus_GIA', 'sub_GIA1', 60)))).outcome, 'applied');
  assert.equal((await byName(params(subscriptionDeleted('evt_n13_old_d', 'cus_GIA', 'sub_GIA1', 120)))).outcome, 'applied');
  assert.equal((await profile(GIA)).account_type, 'regular');
  // Still service role only when called by name.
  for (const role of ['anon', 'authenticated']) {
    await assert.rejects(asRole(db, role, GIA.id, () => rows(db,
      `select public.apply_stripe_event(p_event_id => 'evt_n13_role', p_event_type => 'invoice.paid', p_created => now(), p_customer_id => 'cus_GIA')`)), /permission denied/, role);
  }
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

test('handler: an unpaid checkout is pending with no welcome email; another subscription\'s payment is acknowledged and ignored; its own grants', async () => {
  state.emails = [];
  const pending = await deliver(checkout('evt_h_n13_c', HANA, 'cus_H', 'sub_H1', 3000, 'unpaid'));
  assert.equal(pending.status, 200);
  assert.equal(pending.body.outcome, 'pending');
  assert.equal(state.emails.length, 0, 'no welcome email before the payment');
  assert.equal((await profile(HANA)).account_type, 'regular');
  assert.equal((await profile(HANA)).stripe_customer_id, 'cus_H');

  const other = await deliver(invoicePaid('evt_h_n13_i_other', 'cus_H', 'sub_H_other', 3100));
  assert.equal(other.status, 200, 'an ignored event is acknowledged, so Stripe stops sending it');
  assert.equal(other.body.outcome, 'ignored');
  assert.equal((await profile(HANA)).account_type, 'regular');

  const paid = await deliver(invoicePaid('evt_h_n13_i', 'cus_H', 'sub_H1', 3200));
  assert.equal(paid.status, 200);
  assert.equal(paid.body.outcome, 'applied');
  assert.equal((await profile(HANA)).account_type, 'premium');
});
