// Create a Stripe Checkout session for GameFit Premium.
// Prices are discovered from Stripe (active recurring prices, AED preferred)
// so rotating prices in the dashboard never requires a code change.
// The redirect origin is safelisted.
import Stripe from 'npm:stripe@14.21.0';
import { withCors, json, getUser, resolveAllowedOrigin, serviceClient, verifyPremium } from '../_shared/helpers.ts';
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
      // prefer AED prices; fall back to whatever exists
      if (!byInterval[iv] || p.currency === 'aed') {
        if (p.currency === 'aed' || !byInterval[iv]) byInterval[iv] = p.id;
      }
    }
    priceCache = { at: Date.now(), byInterval };
  }
  return priceCache.byInterval[interval] ?? null;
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
    // 1 December 2026). Premium is decided by Stripe's live status, as in
    // coach-g. If the profile cannot be read, checkout proceeds as before.
    const { data: profile } = await serviceClient()
      .from('profiles')
      .select('stripe_customer_id, stripe_subscription_id')
      .eq('id', user.id)
      .maybeSingle();
    if (profile && await verifyPremium(profile, stripe)) {
      return json({ error: 'You already have an active Premium subscription.' }, 409);
    }

    const priceId = await resolvePriceId(stripe, interval);
    if (!priceId) {
      console.error(`No active ${interval}ly price found in Stripe`);
      return json({ error: 'Subscriptions are being set up — please try again soon.' }, 503);
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${origin}/profile?premium=success`,
      cancel_url: `${origin}/premium`,
      client_reference_id: user.id,
      customer_email: user.email,
      metadata: { plan, user_id: user.id },
    });

    return json({ url: session.url, meta: { version: 2 } });
  } catch (error) {
    console.error('create-checkout error:', (error as Error).message);
    return json({ error: 'Could not start checkout. Please try again.' }, 500);
  }
}));
