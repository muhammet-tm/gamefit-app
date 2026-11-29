-- Stripe webhook: each event applied once, in order, or retried.
--
-- The defects (DevOps audit of 29 November 2026, finding M5):
--   1. No record of processed events. Stripe delivers at least once, so a
--      replayed checkout.session.completed reset premium_since, and every
--      replay re-sent the welcome email.
--   2. No ordering. A late or retried invoice.paid that arrived after
--      customer.subscription.deleted re-granted Premium to someone who had
--      cancelled.
--   3. No error check on the writes. A failed database write ended in
--      200 {received: true}, so Stripe stopped retrying and the change was
--      lost.
--
-- The fix moves the state change into one function, apply_stripe_event(),
-- which runs in a single transaction under a per-customer lock:
--
--   duplicate  the event id is already recorded; nothing is written again.
--   stale      an event that changes Premium is older than the newest one
--              already applied for this Stripe customer; it is recorded and
--              ignored. Stripe's `created` has one-second resolution, so an
--              event from the same second as the newest is applied (a first
--              checkout and its first invoice often share a second).
--   ignored    nothing to apply: no user on the checkout, no profile for the
--              customer, or the subscription deleted is not the one on the
--              profile (an old subscription ending after a new one began).
--   applied    the profile was updated (or, for invoice.payment_failed, there
--              is nothing to update and an email may be sent).
--
-- The webhook function (supabase/functions/stripe-webhook) verifies the
-- signature, calls this function, and answers 500 if the call fails, so
-- Stripe retries. Because an event is recorded in the same transaction as its
-- write, a failed write leaves no record and the retry applies it.
--
-- What is kept, and for how long: the event id, its type and time, the
-- outcome, and, for an event bound to a profile, the profile id and the Stripe
-- customer id. Rows bound to a profile are deleted with the account
-- (ON DELETE CASCADE). Rows that never matched a profile hold no customer id.
--
-- Release: apply this migration BEFORE the branch that changes
-- stripe-webhook reaches main. A push to main redeploys the function; until
-- the function below exists, every event answers 500 and Stripe keeps
-- retrying (for up to three days), so nothing is lost, but nothing is applied
-- either.

create table public.stripe_webhook_events (
  event_id text primary key check (char_length(event_id) between 1 and 255),
  event_type text not null,
  event_created timestamptz not null,
  outcome text not null check (outcome in ('applied', 'stale', 'ignored')),
  user_id uuid references public.profiles (id) on delete cascade,
  stripe_customer_id text,
  processed_at timestamptz not null default now(),
  check (user_id is not null or stripe_customer_id is null)
);

create index stripe_webhook_events_customer_idx
  on public.stripe_webhook_events (stripe_customer_id, event_created desc)
  where outcome = 'applied';

-- Server only: RLS on, no policies, no client privileges.
alter table public.stripe_webhook_events enable row level security;
revoke all on table public.stripe_webhook_events from public, anon, authenticated;
grant all on table public.stripe_webhook_events to service_role;

create or replace function public.apply_stripe_event(
  p_event_id text,
  p_event_type text,
  p_created timestamptz,
  p_customer_id text,
  p_subscription_id text default null,
  p_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  -- The three event types that change Premium. Only these are ordered.
  v_state_event boolean := p_event_type in
    ('checkout.session.completed', 'invoice.paid', 'customer.subscription.deleted');
  v_profile profiles%rowtype;
  v_newest timestamptz;
  v_outcome text;
  v_customer text := nullif(btrim(coalesce(p_customer_id, '')), '');
  v_subscription text := nullif(btrim(coalesce(p_subscription_id, '')), '');
begin
  if p_event_id is null or btrim(p_event_id) = '' or p_event_type is null or p_created is null then
    raise exception 'event id, type and time are required' using errcode = '22023';
  end if;
  if p_event_type not in ('checkout.session.completed', 'invoice.paid',
                          'customer.subscription.deleted', 'invoice.payment_failed') then
    raise exception 'unsupported event type %', p_event_type using errcode = '22023';
  end if;

  -- One customer's events are applied one at a time, so two deliveries of
  -- different events cannot interleave between the order check and the write.
  -- The same event delivered twice at once is serialised as well.
  perform pg_advisory_xact_lock(hashtext('stripe_event:' || coalesce(v_customer, p_event_id)));

  if exists (select 1 from stripe_webhook_events where event_id = p_event_id) then
    return jsonb_build_object('outcome', 'duplicate');
  end if;

  -- Which profile the event is about. A checkout is bound by the user id the
  -- app set as client_reference_id (never by the billing email); every other
  -- event by the Stripe customer id the checkout stored.
  if p_event_type = 'checkout.session.completed' then
    if p_user_id is not null then
      select * into v_profile from profiles where id = p_user_id for update;
    end if;
  elsif v_customer is not null then
    select * into v_profile from profiles where stripe_customer_id = v_customer
     order by created_at limit 1 for update;
  end if;

  if v_profile.id is null then
    insert into stripe_webhook_events (event_id, event_type, event_created, outcome)
    values (p_event_id, p_event_type, p_created, 'ignored');
    return jsonb_build_object('outcome', 'ignored');
  end if;

  if v_state_event and v_customer is not null then
    select max(event_created) into v_newest
      from stripe_webhook_events
     where stripe_customer_id = v_customer
       and outcome = 'applied'
       and event_type in ('checkout.session.completed', 'invoice.paid', 'customer.subscription.deleted');
    if v_newest is not null and p_created < v_newest then
      insert into stripe_webhook_events (event_id, event_type, event_created, outcome, user_id, stripe_customer_id)
      values (p_event_id, p_event_type, p_created, 'stale', v_profile.id, v_customer);
      return jsonb_build_object('outcome', 'stale');
    end if;
  end if;

  v_outcome := 'applied';
  if p_event_type = 'checkout.session.completed' then
    update profiles set
      account_type = 'premium',
      premium_since = p_created,
      stripe_customer_id = v_customer,
      stripe_subscription_id = v_subscription
    where id = v_profile.id;
  elsif p_event_type = 'invoice.paid' then
    -- A renewal keeps Premium on, and heals a missed checkout event.
    if v_profile.account_type <> 'premium' then
      update profiles set account_type = 'premium', premium_since = p_created
       where id = v_profile.id;
    end if;
  elsif p_event_type = 'customer.subscription.deleted' then
    -- Only the subscription on the profile ends Premium. An older one ending
    -- after the user subscribed again must not.
    if v_profile.stripe_subscription_id is null
       or v_subscription is null
       or v_profile.stripe_subscription_id = v_subscription then
      update profiles set account_type = 'regular', stripe_subscription_id = null
       where id = v_profile.id;
    else
      v_outcome := 'ignored';
    end if;
  end if;
  -- invoice.payment_failed changes nothing; recording it stops a replay from
  -- sending the email twice.

  insert into stripe_webhook_events (event_id, event_type, event_created, outcome, user_id, stripe_customer_id)
  values (p_event_id, p_event_type, p_created, v_outcome, v_profile.id, v_customer);

  return jsonb_build_object(
    'outcome', v_outcome,
    'user_id', v_profile.id,
    'email', v_profile.email,
    'full_name', v_profile.full_name
  );
end;
$$;

revoke all on function public.apply_stripe_event(text, text, timestamptz, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.apply_stripe_event(text, text, timestamptz, text, text, uuid)
  to service_role;
