-- Stripe webhook: three checks apply_stripe_event() did not make.
--
-- The defects (final code audit of 1 December 2026, item n13):
--   1. checkout.session.completed granted Premium whatever its
--      payment_status. A checkout paid by a delayed method (a bank debit, for
--      example) completes with payment_status 'unpaid'; the money arrives
--      days later, or never.
--   2. invoice.paid re-granted Premium without checking that the invoice's
--      subscription is the profile's.
--   3. A customer.subscription.deleted and an older invoice.paid of the same
--      subscription in the same second were applied in arrival order, because
--      an event from the same second as the newest applied one is not stale
--      (20261130120002). A deletion that arrived first was undone by the
--      renewal.
--
-- What changes:
--   1. A seventh parameter, p_payment_status (the checkout session's
--      payment_status; null for other events). 'paid' and
--      'no_payment_required' grant as before. Any other status binds the
--      Stripe customer and subscription to the profile and grants nothing, so
--      the invoice.paid Stripe sends when the payment succeeds finds the
--      profile and grants then. Its outcome is the new 'pending', so no
--      welcome email goes out for it. A null status grants as before: that is
--      the call the webhook deployed before this migration makes.
--   2. invoice.paid is recorded as 'ignored' when the profile has a
--      subscription and the invoice names a different one. An invoice that
--      names no subscription is compared with nothing and applied as before.
--      A renewal that heals a profile without a subscription now also binds
--      the invoice's subscription to it.
--   3. stripe_webhook_events records the subscription of each event bound to
--      a profile (new column, kept and deleted like the customer id), and an
--      invoice.paid is stale when an applied deletion of the same
--      subscription has an event_created at or after it. Rows written before
--      this migration have no subscription, so they never match.
--
-- Everything else in the function is as in 20261130120002: the per-customer
-- advisory lock, the duplicate check after it, the stale rule, the
-- deletion branch, SECURITY DEFINER with a pinned search_path, and execution
-- by the service role only.
--
-- Release: apply this migration BEFORE the branch that changes stripe-webhook
-- reaches main.
--   - The function deployed now calls apply_stripe_event with six named
--     parameters. The six-parameter function is dropped and the
--     seven-parameter one created in this migration; the seventh has a
--     default, so that call resolves to the new function and grants as
--     before. There is exactly one apply_stripe_event afterwards.
--   - The function deployed from this branch passes p_payment_status, which
--     the six-parameter function does not have. Deployed first, every event
--     would answer 500 until the migration is applied; Stripe retries for up
--     to three days, so nothing is lost, but nothing is applied either.

alter table public.stripe_webhook_events
  drop constraint stripe_webhook_events_outcome_check;
alter table public.stripe_webhook_events
  add constraint stripe_webhook_events_outcome_check
  check (outcome in ('applied', 'stale', 'ignored', 'pending'));

alter table public.stripe_webhook_events
  add column stripe_subscription_id text;
alter table public.stripe_webhook_events
  add constraint stripe_webhook_events_subscription_bound
  check (user_id is not null or stripe_subscription_id is null);

drop function public.apply_stripe_event(text, text, timestamptz, text, text, uuid);

create function public.apply_stripe_event(
  p_event_id text,
  p_event_type text,
  p_created timestamptz,
  p_customer_id text,
  p_subscription_id text default null,
  p_user_id uuid default null,
  p_payment_status text default null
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
  v_payment_status text := nullif(btrim(coalesce(p_payment_status, '')), '');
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
      insert into stripe_webhook_events (event_id, event_type, event_created, outcome, user_id, stripe_customer_id, stripe_subscription_id)
      values (p_event_id, p_event_type, p_created, 'stale', v_profile.id, v_customer, v_subscription);
      return jsonb_build_object('outcome', 'stale');
    end if;
  end if;

  -- A renewal is stale when the deletion of its own subscription has already
  -- been applied, from the same second or later. The rule above leaves the
  -- same second open, because a first checkout and its first invoice often
  -- share one; a deletion and a renewal of one subscription in the same
  -- second must not be applied in arrival order.
  if p_event_type = 'invoice.paid' and v_customer is not null and v_subscription is not null
     and exists (
       select 1 from stripe_webhook_events
        where stripe_customer_id = v_customer
          and stripe_subscription_id = v_subscription
          and event_type = 'customer.subscription.deleted'
          and outcome = 'applied'
          and event_created >= p_created) then
    insert into stripe_webhook_events (event_id, event_type, event_created, outcome, user_id, stripe_customer_id, stripe_subscription_id)
    values (p_event_id, p_event_type, p_created, 'stale', v_profile.id, v_customer, v_subscription);
    return jsonb_build_object('outcome', 'stale');
  end if;

  v_outcome := 'applied';
  if p_event_type = 'checkout.session.completed' then
    -- 'paid' and 'no_payment_required' grant. So does no status at all: the
    -- webhook deployed before 20261201120001 does not pass one.
    if v_payment_status is null or v_payment_status in ('paid', 'no_payment_required') then
      update profiles set
        account_type = 'premium',
        premium_since = p_created,
        stripe_customer_id = v_customer,
        stripe_subscription_id = v_subscription
      where id = v_profile.id;
    else
      -- Not paid yet ('unpaid': a delayed payment method). Bind the customer
      -- and subscription so the invoice.paid that follows the payment finds
      -- the profile; grant nothing now.
      update profiles set
        stripe_customer_id = v_customer,
        stripe_subscription_id = v_subscription
      where id = v_profile.id;
      v_outcome := 'pending';
    end if;
  elsif p_event_type = 'invoice.paid' then
    if v_profile.stripe_subscription_id is not null
       and v_subscription is not null
       and v_profile.stripe_subscription_id <> v_subscription then
      -- A payment for a subscription that is not the profile's.
      v_outcome := 'ignored';
    elsif v_profile.account_type <> 'premium' then
      -- A renewal keeps Premium on, and heals a missed checkout event.
      update profiles set
        account_type = 'premium',
        premium_since = p_created,
        stripe_subscription_id = coalesce(v_profile.stripe_subscription_id, v_subscription)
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

  insert into stripe_webhook_events (event_id, event_type, event_created, outcome, user_id, stripe_customer_id, stripe_subscription_id)
  values (p_event_id, p_event_type, p_created, v_outcome, v_profile.id, v_customer, v_subscription);

  return jsonb_build_object(
    'outcome', v_outcome,
    'user_id', v_profile.id,
    'email', v_profile.email,
    'full_name', v_profile.full_name
  );
end;
$$;

revoke all on function public.apply_stripe_event(text, text, timestamptz, text, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.apply_stripe_event(text, text, timestamptz, text, text, uuid, text)
  to service_role;
