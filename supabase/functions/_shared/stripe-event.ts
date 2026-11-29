// What the Stripe webhook passes to apply_stripe_event(), as a pure function.
//
// No Deno, no network, no Stripe SDK: the webhook verifies the signature and
// hands the parsed event here, and tests/unit/stripe-webhook.test.ts runs this
// under Node. The database function (migration 20261130120002) decides what
// happens: duplicate, stale, ignored or applied.

/** The event types the webhook acts on. Everything else is acknowledged and dropped. */
export const HANDLED_EVENTS = [
  'checkout.session.completed',
  'invoice.paid',
  'customer.subscription.deleted',
  'invoice.payment_failed',
] as const;
export type HandledEvent = (typeof HANDLED_EVENTS)[number];

/** The parameters of public.apply_stripe_event(), by name. */
export interface StripeEventParams {
  p_event_id: string;
  p_event_type: HandledEvent;
  p_created: string;
  p_customer_id: string | null;
  p_subscription_id: string | null;
  p_user_id: string | null;
}

/** The fields of a Stripe event this module reads. */
export interface StripeEventLike {
  id?: unknown;
  type?: unknown;
  created?: unknown;
  data?: { object?: Record<string, unknown> | null } | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A Stripe id field: a string, or an expanded object with an id. */
function idOf(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') {
    return ((value as { id: string }).id).trim() || null;
  }
  return null;
}

/**
 * The RPC parameters for an event, or null when the webhook does not act on
 * its type (or it lacks an id or a time, which a signed Stripe event always
 * has). The user id comes from the checkout's client_reference_id, which the
 * app sets to the account id; anything that is not a UUID is dropped, so a
 * malformed value is "no user" rather than a database error Stripe would
 * retry for three days.
 */
export function stripeEventParams(event: StripeEventLike): StripeEventParams | null {
  const type = event?.type;
  if (typeof type !== 'string' || !(HANDLED_EVENTS as readonly string[]).includes(type)) return null;
  const id = typeof event.id === 'string' ? event.id.trim() : '';
  const created = typeof event.created === 'number' && Number.isFinite(event.created) ? event.created : NaN;
  if (!id || !Number.isFinite(created)) return null;
  const object = (event.data?.object ?? {}) as Record<string, unknown>;

  let subscription: string | null = null;
  let user: string | null = null;
  if (type === 'checkout.session.completed') {
    subscription = idOf(object.subscription);
    const metadata = (object.metadata ?? {}) as Record<string, unknown>;
    const candidate = typeof object.client_reference_id === 'string' && object.client_reference_id
      ? object.client_reference_id
      : metadata.user_id;
    user = typeof candidate === 'string' && UUID.test(candidate.trim()) ? candidate.trim().toLowerCase() : null;
  } else if (type === 'customer.subscription.deleted') {
    subscription = idOf(object.id);
  } else {
    subscription = idOf(object.subscription);
  }

  return {
    p_event_id: id,
    p_event_type: type as HandledEvent,
    p_created: new Date(created * 1000).toISOString(),
    p_customer_id: idOf(object.customer),
    p_subscription_id: subscription,
    p_user_id: user,
  };
}
