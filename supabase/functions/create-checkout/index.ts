// Create a Stripe Checkout session for GameFit Premium.
// Prices are discovered from Stripe (active recurring prices, AED preferred)
// so rotating prices in the dashboard never requires a code change.
// The redirect origin is safelisted.
import Stripe from 'npm:stripe@14.21.0';
import { withCors, json, getUser, resolveAllowedOrigin, serviceClient } from '../_shared/helpers.ts';
import { MAX_SMALL_BODY_BYTES, readJsonBody } from '../_shared/request-body.ts';

const PLAN_INTERVAL: Record<string, 'month' | 'year'> = {
  monthly: 'month',
  yearly: 'year',
};

// cache the lookup for the lifetime of a warm function instance
let priceCache: { at: number; byInterval: Record<string, string> } | null = null;
const PRICE_TTL_MS = 5 * 60 * 1000;

async function resolvePriceId(stripe: Stripe, interval: 'month' | 'year'): Promise<string | null> {
  if (!priceCache || Date.now() - priceCache.at > PRICE_TTL_MS) {
    const prices = await stripe.prices.list({ active: true, type: 'recurring', limit: 100 });
    const byInterval: Record<string, string> = {};
    for (const p of prices.data) {
      const iv = p.recurring?.interval;
      if (!iv) continue;
      // Only a flat price billed every single month or year is a plan. A
      // metered price, or one billed every 3 months, would otherwise be taken
      // for "monthly" (security review, 10 December 2026).
      if (p.recurring?.usage_type !== 'licensed' || p.recurring?.interval_count !== 1) continue;
      // prefer AED prices; fall back to whatever exists
      if (!byInterval[iv] || p.currency === 'aed') {
        if (p.currency === 'aed' || !byInterval[iv]) byInterval[iv] = p.id;
      }
    }
    priceCache = { at: Date.now(), byInterval };
  }
  return priceCache.byInterval[interval] ?? null;
}

// A subscription in any of these states is billing, or may still charge once
// a payment goes through, so a second one could charge the account twice.
// `unpaid` is left out on purpose: Stripe has stopped retrying it, so it will
// not charge again, and with no billing portal a lapsed payer would otherwise
// be locked out of Premium for good (review, 10 December 2026).
const LIVE_SUBSCRIPTION = new Set(['active', 'trialing', 'past_due', 'incomplete']);
const PAID_UP = new Set(['active', 'trialing']);

/** The stored customer id if Stripe still has that customer; null if it was deleted or is from the other Stripe mode. */
async function existingCustomer(stripe: Stripe, id: string): Promise<string | null> {
  try {
    const customer = await stripe.customers.retrieve(id);
    return (customer as { deleted?: boolean }).deleted ? null : customer.id;
  } catch (e) {
    if ((e as { code?: string } | null)?.code === 'resource_missing') return null;
    throw e;
  }
}

/** The status of a live subscription held by any of these customers, or null when none has one. */
async function liveSubscriptionStatus(stripe: Stripe, customerIds: string[]): Promise<string | null> {
  for (const customer of customerIds) {
    // Without a status filter Stripe lists every subscription that is not cancelled.
    const subscriptions = await stripe.subscriptions.list({ customer, limit: 100 });
    const live = subscriptions.data.find((s) => LIVE_SUBSCRIPTION.has(s.status));
    if (live) return live.status;
  }
  return null;
}

Deno.serve(withCors(async (req) => {

  try {
    const user = await getUser(req);
    if (!user) return json({ error: 'Unauthorized' }, 401);

    const read = await readJsonBody(req, MAX_SMALL_BODY_BYTES);
    if (read.tooLarge) return json({ error: 'This request is too large.' }, 413);
    const { plan } = (read.value ?? {}) as { plan?: string };
    const interval = plan ? PLAN_INTERVAL[plan] : undefined;
    if (!interval) return json({ error: 'Invalid plan' }, 400);

    const origin = resolveAllowedOrigin(req);
    const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '');

    // One live subscription per account. A second checkout would rebind the
    // profile to the new subscription while the first one kept billing, and
    // account deletion cancels only the bound one (security audit run 3,
    // 1 December 2026).
    //
    // Checking only the bound subscription was not enough (security review,
    // 10 December 2026): every checkout used to create a new Stripe customer,
    // and the profile is bound by the webhook, so a slow webhook, two tabs, or
    // the app and the website together let one account subscribe twice. Now
    // the account's stored customer is reused, and checkout is refused while
    // that customer, or any customer with the account's email (which is how a
    // checkout the webhook has not bound yet is found), has a subscription
    // that bills. If the profile cannot be read, nothing is started: without
    // it the stored customer is unknown.
    const { data: profile, error: profileError } = await serviceClient()
      .from('profiles')
      .select('stripe_customer_id')
      .eq('id', user.id)
      .maybeSingle();
    if (profileError) {
      console.error('create-checkout: profile read failed, no session created:', profileError.message);
      return json({ error: 'Could not start checkout. Please try again.' }, 503);
    }

    const customerId = profile?.stripe_customer_id
      ? await existingCustomer(stripe, profile.stripe_customer_id)
      : null;
    const sameEmail = user.email
      ? (await stripe.customers.list({ email: user.email, limit: 100 })).data.map((c) => c.id)
      : [];
    const customers = [...new Set([...(customerId ? [customerId] : []), ...sameEmail])];
    const live = await liveSubscriptionStatus(stripe, customers);
    if (live && PAID_UP.has(live)) {
      return json({ error: 'You already have an active Premium subscription.' }, 409);
    }
    if (live) {
      return json({
        error: 'Your Premium subscription is waiting on a payment that your card issuer may still complete, so a second one was not started. Please try again in a few days, or contact support.',
      }, 409);
    }

    const priceId = await resolvePriceId(stripe, interval);
    if (!priceId) {
      console.error(`No active ${interval}ly price found in Stripe`);
      return json({ error: 'Subscriptions are being set up — please try again soon.' }, 503);
    }

    // The check above runs only when a session is created, and a session
    // stays payable for about a day, so two tabs could each open one and pay
    // both. Every session is therefore given a customer (the stored one, else
    // one with the account's email, else a new one), and that customer's
    // other open sessions are expired first: only the newest can be paid.
    // Two first clicks at the same moment, before the account has any
    // customer, would each create one; the idempotency key makes Stripe
    // answer the second with the first's customer (for 24 hours).
    const customer = customerId
      ?? sameEmail[0]
      ?? (await stripe.customers.create(
        { email: user.email, metadata: { user_id: user.id } },
        { idempotencyKey: `gamefit-customer-${user.id}` },
      )).id;
    try {
      const open = await stripe.checkout.sessions.list({ customer, status: 'open', limit: 100 });
      for (const old of open.data) await stripe.checkout.sessions.expire(old.id);
    } catch (e) {
      console.error('create-checkout: open sessions not expired, no session created:', (e as Error).message);
      return json({ error: 'Could not start checkout. Please try again.' }, 503);
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${origin}/profile?premium=success`,
      cancel_url: `${origin}/premium`,
      client_reference_id: user.id,
      customer,
      metadata: { plan, user_id: user.id },
    });

    return json({ url: session.url, meta: { version: 2 } });
  } catch (error) {
    console.error('create-checkout error:', (error as Error).message);
    return json({ error: 'Could not start checkout. Please try again.' }, 500);
  }
}));
