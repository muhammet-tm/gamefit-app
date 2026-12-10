// Billing for the signed-in account (11 December 2026).
//
//   GET                       Premium status, from the same live check coach-g
//                             gates with (../_shared/premium.ts), so the app
//                             shows what the server enforces. POST with
//                             { action: 'status' } answers the same.
//   POST { action: 'portal' } A Stripe Customer Portal session for the account's
//                             own stored Stripe customer, where the subscriber
//                             can cancel, change the card, or read invoices.
//                             Before this there was no way to cancel Premium.
//
// Rules this follows (CLAUDE.md, phases 7, 26 and 27):
//   - The caller is the account in the JWT (getUser). Nothing the client sends
//     names a customer or a return address: the customer is the profile's,
//     read with the service role, and the return address is built from the
//     request's Origin only when it is on the shared allowlist
//     (resolveAllowedOrigin), as create-checkout builds its URLs.
//   - The portal uses Stripe's default configuration. This function never
//     creates or changes a configuration; if none has been saved, it answers
//     503 and the owner saves the portal settings in the Stripe dashboard.
//   - The native apps never show the portal button (store billing rules,
//     src/lib/platform.js); the server does not depend on that.
//   - Bodies are read with the small cap, errors are generic, and nothing is
//     logged that identifies a customer, a session URL, or a key. Every answer
//     is `Cache-Control: no-store`: a portal URL signs its holder in to the
//     customer's billing for a short time.
import Stripe from 'npm:stripe@14.21.0';
import { withCors, getUser, resolveAllowedOrigin, serviceClient, checkPremium } from '../_shared/helpers.ts';
import { MAX_SMALL_BODY_BYTES, readJsonBody, type BodyRead } from '../_shared/request-body.ts';

const NO_CUSTOMER = 'There is no Premium subscription on this account to manage.';
const NOT_CONFIGURED = 'Subscription management is not available yet. Please try again later, or contact support to change or cancel your subscription.';
const TRY_AGAIN = 'Could not open subscription management. Please try again.';

/** JSON that no cache may keep. */
function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

type PortalFailure = 'no_customer' | 'not_configured' | 'unavailable' | 'failed';

/**
 * What a failed portal-session request means.
 *
 * - The customer is unknown to Stripe (deleted, or an id from the other
 *   mode): the account has nothing to manage.
 * - No default configuration has been saved: Stripe answers an invalid
 *   request that names the configuration. Matched by its wording, because
 *   Stripe gives that case no error code of its own.
 * - Rate limited, a Stripe server error, or a network failure: try again.
 */
function portalFailure(error: unknown): PortalFailure {
  const e = (error && typeof error === 'object' ? error : {}) as {
    type?: unknown; statusCode?: unknown; code?: unknown; param?: unknown; message?: unknown;
  };
  const status = typeof e.statusCode === 'number' ? e.statusCode : null;
  if (e.code === 'resource_missing' || e.param === 'customer') return 'no_customer';
  if (status === 429 || (status !== null && status >= 500) || e.type === 'StripeConnectionError' || status === null) {
    return 'unavailable';
  }
  if (e.type === 'StripeInvalidRequestError' && typeof e.message === 'string' && /configuration/i.test(e.message)) {
    return 'not_configured';
  }
  return 'failed';
}

/** A loggable description: the error's class and status, never its message. */
function describe(error: unknown): string {
  const e = (error && typeof error === 'object' ? error : {}) as { type?: unknown; statusCode?: unknown; code?: unknown };
  return [
    typeof e.type === 'string' ? e.type : 'error',
    typeof e.statusCode === 'number' ? `status ${e.statusCode}` : 'no status',
    typeof e.code === 'string' ? e.code : '',
  ].filter(Boolean).join(', ');
}

Deno.serve(withCors(async (req) => {
  try {
    const user = await getUser(req);
    if (!user) return reply({ error: 'Unauthorized' }, 401);

    let action: unknown = 'status';
    if (req.method === 'POST') {
      let read: BodyRead;
      try {
        read = await readJsonBody(req, MAX_SMALL_BODY_BYTES);
      } catch (_) {
        return reply({ error: 'Invalid request' }, 400);
      }
      if (read.tooLarge) return reply({ error: 'This request is too large.' }, 413);
      const value = read.value;
      action = value && typeof value === 'object' ? (value as { action?: unknown }).action : undefined;
    } else if (req.method !== 'GET') {
      return reply({ error: 'Method not allowed' }, 405);
    }
    if (action !== 'status' && action !== 'portal') return reply({ error: 'Invalid action' }, 400);

    const { data: profile, error: profileError } = await serviceClient()
      .from('profiles')
      .select('account_type, stripe_customer_id, stripe_subscription_id')
      .eq('id', user.id)
      .maybeSingle();
    if (profileError) {
      console.error('billing: profile read failed:', typeof profileError.code === 'string' ? profileError.code : 'no code');
      return reply({ error: 'Billing is unavailable right now. Please try again.' }, 503);
    }

    const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '');

    if (action === 'status') {
      const answer = await checkPremium(profile, stripe);
      return reply({
        premium: answer.premium,
        // 'stripe' or 'cache': Stripe's own answer. 'record': Stripe could not
        // answer and the webhook's record decided. 'none': no subscription.
        source: answer.source,
        // The portal can open only for an account with a Stripe customer. A
        // lapsed or past-due payer has one and is not Premium; they need the
        // portal most (to fix a card, or to cancel).
        manageable: Boolean(profile?.stripe_customer_id),
        meta: { version: 1 },
      });
    }

    // ---- portal
    const customer = profile?.stripe_customer_id;
    if (!customer) return reply({ error: 'No billing account', code: 'no_customer', message: NO_CUSTOMER }, 404);

    try {
      // No `configuration`: Stripe uses the account's default one.
      const session = await stripe.billingPortal.sessions.create({
        customer,
        return_url: `${resolveAllowedOrigin(req)}/profile`,
      });
      return reply({ url: session.url });
    } catch (error) {
      const failure = portalFailure(error);
      console.error(`billing: portal session not created (${failure}; ${describe(error)})`);
      if (failure === 'no_customer') {
        return reply({ error: 'No billing account', code: 'no_customer', message: NO_CUSTOMER }, 404);
      }
      if (failure === 'not_configured') {
        console.error('billing: the Stripe customer portal has no default configuration; save the portal settings in the Stripe dashboard');
        return reply({ error: 'Portal not configured', code: 'portal_not_configured', message: NOT_CONFIGURED }, 503);
      }
      if (failure === 'unavailable') return reply({ error: 'Billing unavailable', message: TRY_AGAIN }, 503);
      return reply({ error: 'Portal failed', message: TRY_AGAIN }, 500);
    }
  } catch (error) {
    console.error(`billing error (${describe(error)})`);
    return reply({ error: 'Something went wrong. Please try again.' }, 500);
  }
}));
