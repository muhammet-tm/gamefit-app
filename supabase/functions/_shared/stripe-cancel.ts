// Ending a subscription before an account is deleted.
//
// delete-account used to log a failed cancel and delete the account anyway.
// The subscription id lives on the profile, so once the profile was gone
// nothing could cancel the subscription any more, and the former user kept
// being billed (security audit run 3, 1 December 2026, coverage critic).
//
// Now the account is deleted only when the subscription has ended: the cancel
// succeeded, Stripe says it was already cancelled or expired, or Stripe does
// not know the id (test data, or an id from the other Stripe mode). Any other
// failure (Stripe unreachable, a rate limit, a bad key) keeps the account, so
// the user can try again and the id is still there to cancel.
//
// Pure: the Stripe client is passed in, so the unit tests use a stand-in.

type StripeLike = {
  subscriptions: {
    cancel: (id: string) => Promise<unknown>;
    retrieve: (id: string) => Promise<{ status?: string }>;
  };
};

const ENDED = new Set(['canceled', 'incomplete_expired']);
const missing = (e: unknown) => (e as { code?: string } | null)?.code === 'resource_missing';

/** True when the subscription is no longer billing (now or before), false when that cannot be established. */
export async function endSubscription(stripe: StripeLike, id: string): Promise<boolean> {
  try {
    await stripe.subscriptions.cancel(id);
    return true;
  } catch (e) {
    if (missing(e)) return true;
  }
  try {
    const sub = await stripe.subscriptions.retrieve(id);
    return ENDED.has(String(sub?.status ?? ''));
  } catch (e) {
    return missing(e);
  }
}
