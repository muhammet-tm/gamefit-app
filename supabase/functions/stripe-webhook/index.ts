// Stripe webhook — the ONLY writer of premium status in the database.
// Signature-verified; deployed with verify_jwt = false (Stripe cannot send a
// Supabase JWT). Handles: checkout.session.completed, invoice.paid,
// invoice.payment_failed, customer.subscription.deleted.
//
// Since 29 November 2026 the state change is one database call,
// apply_stripe_event() (migration 20261130120002), which applies each event
// once and in order:
//
//   - A duplicate delivery (same event id) is acknowledged and not applied
//     again, so a replay no longer resets premium_since or re-sends an email.
//   - An event older than the newest one already applied for the customer is
//     acknowledged and ignored, so a late invoice.paid cannot re-grant Premium
//     after the subscription was deleted.
//   - If the call fails, the answer is 500 and Stripe retries. The event is
//     recorded in the same transaction as its write, so a failed write leaves
//     no record and the retry applies it. It used to answer 200 whatever the
//     database said, and Stripe stopped retrying.
//
// Since 1 December 2026 (migration 20261201120001, deploy it first):
//
//   - A checkout that is not paid yet ('unpaid') binds the Stripe customer and
//     subscription and grants nothing ('pending', no welcome email); the
//     invoice.paid that follows the payment grants Premium.
//   - An invoice.paid for a subscription that is not the profile's is
//     acknowledged and ignored.
//   - An invoice.paid is stale when the deletion of its subscription, from the
//     same second or later, is already applied. A deletion and a renewal of
//     one subscription in the same second therefore end Premium in either
//     arrival order.
import Stripe from 'npm:stripe@14.21.0';
import { json, serviceClient } from '../_shared/helpers.ts';
import { COACH_NAME } from '../_shared/coach.ts';
import { stripeEventParams } from '../_shared/stripe-event.ts';
import { MAX_WEBHOOK_BYTES, readTextBody } from '../_shared/request-body.ts';

async function sendEmail(to: string, subject: string, text: string) {
  const key = Deno.env.get('RESEND_API_KEY');
  if (!key || !to) return; // email is optional until Resend is configured
  try {
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'GameFit <notifications@gamefit.online>',
        to: [to],
        subject,
        text,
      }),
    });
  } catch (e) {
    console.error('email send failed:', (e as Error).message);
  }
}

Deno.serve(async (req) => {
  // Without the signing secret no event can be verified, so refuse with 500
  // (Stripe retries for three days) instead of handing the library an empty
  // secret and relying on how it treats one (security audit run 3, 1 December
  // 2026).
  const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET');
  if (!webhookSecret) {
    console.error('STRIPE_WEBHOOK_SECRET is not set');
    return new Response('Webhook not configured', { status: 500 });
  }
  const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '');

  // Anyone on the internet reaches this URL, so the body is read with a cap
  // before the signature is checked.
  const read = await readTextBody(req, MAX_WEBHOOK_BYTES);
  if (read.tooLarge) return new Response('Payload too large', { status: 413 });
  const body = read.text;
  const signature = req.headers.get('stripe-signature') ?? '';

  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(body, signature, webhookSecret);
  } catch (err) {
    console.error('Webhook signature verification failed:', (err as Error).message);
    return new Response(`Webhook Error: ${(err as Error).message}`, { status: 400 });
  }

  console.log(`Stripe event: ${event.type}`);
  const params = stripeEventParams(event);
  // A type this function does not act on: acknowledged, nothing to record.
  if (!params) return json({ received: true });

  let result: { outcome?: string; email?: string | null; full_name?: string | null } | null;
  try {
    const { data, error } = await serviceClient().rpc('apply_stripe_event', params);
    if (error) {
      // The code only: the message can quote the parameters.
      console.error('apply_stripe_event failed:', error.code || 'no code');
      return json({ error: 'database write failed' }, 500);
    }
    result = data;
  } catch (err) {
    console.error('apply_stripe_event failed:', (err as Error)?.name ?? 'error');
    return json({ error: 'database write failed' }, 500);
  }

  const outcome = result?.outcome ?? 'unknown';
  console.log(`Stripe event ${event.type}: ${outcome}`);

  // Emails go out once, for an event that was applied, never for a replay.
  if (outcome === 'applied' && event.type === 'checkout.session.completed') {
    await sendEmail(
      result?.email ?? '',
      'Welcome to GameFit Premium',
      `Hi ${result?.full_name || 'there'},

Your GameFit Premium subscription is now active.

What it includes:
- AI coaching with ${COACH_NAME}, up to a fair-use limit of 100 requests a day
- AI meal-photo analysis, up to 30 photos a day

Open the app to get started.

The GameFit Team`,
    );
  }
  if (event.type === 'invoice.payment_failed' && (outcome === 'applied' || outcome === 'ignored')) {
    const invoice = event.data.object as Stripe.Invoice;
    const to = (outcome === 'applied' ? result?.email : null) || invoice.customer_email;
    if (to) {
      await sendEmail(
        to,
        'GameFit Premium: payment failed',
        `Hi,

Your latest GameFit Premium payment did not go through.

Please update your payment method to keep Premium.

The GameFit Team`,
      );
    }
  }

  return json({ received: true, outcome });
});
