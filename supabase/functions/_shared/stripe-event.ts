// What the Stripe webhook passes to apply_stripe_event(), as a pure function.
//
// No Deno, no network, no Stripe SDK: the webhook verifies the signature and
// hands the parsed event here, and tests/unit/stripe-webhook.test.ts runs this
// under Node. The database function (migrations 20261130120002 and
// 20261201120001) decides what happens: duplicate, stale, ignored, pending or
// applied.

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
  /** The checkout session's payment_status; null for every other event. */
  p_payment_status: string | null;
}

/** The fields of a Stripe event this module reads. */
export interface StripeEventLike {
  id?: unknown;
  type?: unknown;
  created?: unknown;
  data?: { object?: Record<string, unknown> | null } | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A lower-case UUID, or null for anything else. */
function uuidOf(value: unknown): string | null {
  return typeof value === 'string' && UUID.test(value.trim()) ? value.trim().toLowerCase() : null;
}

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
 * has). The user id comes from the checkout's metadata.user_id, which
 * create-checkout sets to the caller's account id together with
 * client_reference_id; anything that is not a UUID is dropped, so a malformed
 * value is "no user" rather than a database error Stripe would retry for three
 * days.
 *
 * Since the security audit of 1 December 2026 (run 3), a checkout binds an
 * account only when metadata.user_id is present and client_reference_id, if
 * set, names the same account. A checkout that create-checkout did not make,
 * such as a dashboard Payment Link or pricing table opened with
 * ?client_reference_id=<another account's id>, carries no per-session
 * metadata.user_id, so it binds nobody instead of moving that account onto a
 * subscription it did not start.
 *
 * A checkout also passes its payment_status. The database grants Premium for
 * 'paid' and 'no_payment_required' only; 'unpaid' (a delayed payment method)
 * binds the customer and subscription and waits for invoice.paid.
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
  let paymentStatus: string | null = null;
  if (type === 'checkout.session.completed') {
    subscription = idOf(object.subscription);
    const metadata = (object.metadata ?? {}) as Record<string, unknown>;
    const fromMetadata = uuidOf(metadata.user_id);
    const reference = object.client_reference_id;
    const referenceSet = reference !== undefined && reference !== null && reference !== '';
    user = fromMetadata && (!referenceSet || uuidOf(reference) === fromMetadata) ? fromMetadata : null;
    paymentStatus = typeof object.payment_status === 'string' ? object.payment_status.trim() || null : null;
  } else if (type === 'customer.subscription.deleted') {
    subscription = idOf(object.id);
  } else {
    // An invoice. From Stripe API version 2025-03-31 an invoice names its
    // subscription under parent.subscription_details instead of at the top;
    // the payload follows the webhook endpoint's version, so read both.
    const parent = (object.parent ?? {}) as Record<string, unknown>;
    const details = (parent.subscription_details ?? {}) as Record<string, unknown>;
    subscription = idOf(object.subscription) ?? idOf(details.subscription);
  }

  return {
    p_event_id: id,
    p_event_type: type as HandledEvent,
    p_created: new Date(created * 1000).toISOString(),
    p_customer_id: idOf(object.customer),
    p_subscription_id: subscription,
    p_user_id: user,
    p_payment_status: paymentStatus,
  };
}
