// Is this account Premium? The server's one answer, used by coach-g (the
// gate) and by billing (what the app shows), so the two cannot disagree.
//
// Pure: no Deno, no network of its own. The caller passes a Stripe client (or
// anything with subscriptions.retrieve), and tests/unit/premium-billing.test.ts
// runs this under Node.
//
// The answer, in order:
//
//   1. No subscription on the profile: not Premium, and Stripe is not asked.
//   2. A positive answer Stripe gave in the last PREMIUM_CACHE_TTL_MS, in this
//      isolate: Premium, and Stripe is not asked again. Before 11 December
//      2026 every coach-g request asked Stripe, so one account sending
//      requests in a loop could use up the Stripe account's shared read limit
//      (deferred item of security audit run 3).
//   3. Stripe's answer: Premium while the subscription is active or trialing
//      and belongs to the profile's customer. A subscription Stripe does not
//      know (404 resource_missing, the other mode's id) is not Premium.
//   4. Stripe did not answer (429 rate limit, 5xx, a network failure, a
//      rejected API key): the webhook's record decides, account_type ===
//      'premium'. Until 11 December 2026 any error meant "not Premium", so a
//      flood of requests from one account, or a Stripe outage, took Premium
//      away from every paying user whose answer was not cached.
//
// Why the record is a safe fallback. account_type, stripe_subscription_id and
// stripe_customer_id are not in the column list the client may update
// (migration 20260706120002); only apply_stripe_event writes them, from
// signature-checked Stripe events. So the fallback can grant Premium only to
// an account whose last verified Stripe event made it Premium, and only while
// Stripe cannot be asked. The one known gap: a subscription that is past_due
// keeps account_type 'premium' (a failed payment changes nothing in the
// record), so during a Stripe outage such an account is treated as Premium.
// Fallback answers are never cached: the next request asks Stripe again.
//
// Negative answers are not cached either, so a subscription that becomes
// active again (a card updated in the billing portal) counts at once.

/** How long a positive Stripe answer is trusted in one isolate. */
export const PREMIUM_CACHE_TTL_MS = 5 * 60 * 1000;
/** At most this many positive answers are kept; the oldest goes first. */
export const PREMIUM_CACHE_MAX = 5000;

/** Where an answer came from. */
export type PremiumSource = 'none' | 'stripe' | 'cache' | 'record';

export interface PremiumAnswer {
  premium: boolean;
  source: PremiumSource;
}

/** The profile columns the answer reads. All three are written only by the webhook. */
export interface PremiumProfile {
  stripe_subscription_id?: string | null;
  stripe_customer_id?: string | null;
  account_type?: string | null;
}

export interface SubscriptionReader {
  subscriptions: {
    retrieve: (id: string) => Promise<{ status: string; customer: unknown }>;
  };
}

// subscription id + customer id -> the time the positive answer expires.
const positive = new Map<string, number>();

const cacheKey = (subscription: string, customer: string | null | undefined) =>
  `${subscription}\u0000${customer ?? ''}`;

/** Forget every cached answer (tests; a new isolate starts empty anyway). */
export function clearPremiumCache(): void {
  positive.clear();
}

/** How many positive answers are cached (tests). */
export function premiumCacheSize(): number {
  return positive.size;
}

function remember(key: string, until: number): void {
  positive.delete(key);
  while (positive.size >= PREMIUM_CACHE_MAX) {
    const oldest = positive.keys().next().value;
    if (oldest === undefined) break;
    positive.delete(oldest);
  }
  positive.set(key, until);
}

/**
 * True when a failed retrieve is still Stripe's answer about this subscription:
 * it does not exist, or the request about it is invalid (HTTP 400 or 404).
 * False when Stripe could not be asked or could not answer: rate limited
 * (429, which includes lock_timeout), a server error (5xx), a network failure
 * (no status), or a key it refused (401, 403).
 */
export function stripeAnswered(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { type?: unknown; statusCode?: unknown; code?: unknown };
  const status = typeof e.statusCode === 'number' ? e.statusCode : null;
  if (status === 429 || (status !== null && status >= 500)) return false;
  if (e.code === 'resource_missing') return true;
  return e.type === 'StripeInvalidRequestError' && (status === 400 || status === 404);
}

/** A loggable description of a Stripe error: its class and status, never its message or ids. */
function describe(error: unknown): string {
  if (!error || typeof error !== 'object') return 'unknown error';
  const e = error as { type?: unknown; statusCode?: unknown; code?: unknown };
  const parts = [
    typeof e.type === 'string' ? e.type : 'error',
    typeof e.statusCode === 'number' ? `status ${e.statusCode}` : 'no status',
    typeof e.code === 'string' ? e.code : '',
  ];
  return parts.filter(Boolean).join(', ');
}

/** The customer id of a subscription's `customer` field, expanded or not. */
function customerId(customer: unknown): string | null {
  if (typeof customer === 'string') return customer;
  if (customer && typeof customer === 'object' && typeof (customer as { id?: unknown }).id === 'string') {
    return (customer as { id: string }).id;
  }
  return null;
}

/** Whether the account is Premium, and where the answer came from (see the header). */
export async function checkPremium(
  profile: PremiumProfile | null | undefined,
  stripe: SubscriptionReader,
  now: number = Date.now(),
): Promise<PremiumAnswer> {
  const subscription = profile?.stripe_subscription_id;
  if (!subscription) return { premium: false, source: 'none' };

  const key = cacheKey(subscription, profile?.stripe_customer_id);
  const until = positive.get(key);
  if (until !== undefined) {
    if (until > now) return { premium: true, source: 'cache' };
    positive.delete(key);
  }

  let sub: { status: string; customer: unknown };
  try {
    sub = await stripe.subscriptions.retrieve(subscription);
  } catch (error) {
    if (stripeAnswered(error)) return { premium: false, source: 'stripe' };
    const premium = profile?.account_type === 'premium';
    console.error(`premium: Stripe did not answer (${describe(error)}); the webhook's record decided (${premium ? 'premium' : 'not premium'})`);
    return { premium, source: 'record' };
  }

  const owner = customerId(sub.customer);
  const premium = (sub.status === 'active' || sub.status === 'trialing')
    && owner !== null && owner === profile?.stripe_customer_id;
  if (premium) remember(key, now + PREMIUM_CACHE_TTL_MS);
  return { premium, source: 'stripe' };
}

/** checkPremium's yes or no, for callers that only gate. */
export async function verifyPremium(
  profile: PremiumProfile | null | undefined,
  stripe: SubscriptionReader,
): Promise<boolean> {
  return (await checkPremium(profile, stripe)).premium;
}
