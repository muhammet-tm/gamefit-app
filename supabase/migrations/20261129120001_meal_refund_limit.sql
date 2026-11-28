-- A daily limit on refunds for meal photos the coach could not read.
--
-- Background. When the model answers a meal photo with something that is not
-- a usable meal card, coach-g tells the user so and hands the credit back
-- (owner's decision of 15 November 2026: a failed analysis is not charged).
-- The refund happens after the model call has been paid for, and a refunded
-- request no longer counts toward the daily ceiling of 30 analyses. A photo
-- that makes the model answer badly every time could therefore be sent
-- without limit, each one a paid vision call that the ceiling never sees.
--
-- The refund stays. This migration bounds it: the first few failed analyses
-- of a Dubai day are refunded as before, and after that a failed analysis
-- keeps its credit, so it counts toward the ceiling like a successful one.
-- The user sees the same message either way.
--
-- Why a table of its own and not a row in ai_request_logs: the retention
-- measurement (20261111130001) reads every row of ai_request_logs as "a coach
-- request the user made that was not refunded". A marker row there would be
-- counted as coach activity. This table is read by nothing else.
--
-- Order of deployment does not matter. coach-g calls consume_meal_refund()
-- and, if the function does not exist yet or fails, refunds as it always did.

create table public.ai_refund_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- The Dubai calendar day of the refund, like ai_request_logs.logged_date.
  logged_date date not null,
  created_at timestamptz not null default now()
);

create index ai_refund_logs_user_date_idx on public.ai_refund_logs (user_id, logged_date);

-- Server-only. Row-level security is on with no policy, and the default
-- grants are taken back, so neither the anon nor the authenticated role can
-- read or write it. The service role bypasses row-level security.
alter table public.ai_refund_logs enable row level security;
revoke all on table public.ai_refund_logs from public, anon, authenticated;

-- Records one refund for the user today and returns true, or returns false
-- when the user has already had p_limit refunds today. It takes the same
-- per-user lock as consume_ai_credit, so two failed analyses arriving
-- together cannot both take the last refund.
create or replace function public.consume_meal_refund(
  p_user_id uuid,
  p_limit   integer
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'Asia/Dubai')::date;
  v_used  integer;
begin
  if p_user_id is null then
    raise exception 'user id required' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('ai_credit:' || p_user_id::text));

  select count(*) into v_used
    from ai_refund_logs
   where user_id = p_user_id
     and logged_date = v_today;

  if v_used >= coalesce(p_limit, 0) then
    return false;
  end if;

  insert into ai_refund_logs (user_id, logged_date) values (p_user_id, v_today);
  return true;
end;
$$;

-- Called only by the Edge Function with the service-role key. A client must
-- not be able to use up, or reset, anyone's refunds.
revoke all on function public.consume_meal_refund(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.consume_meal_refund(uuid, integer)
  to service_role;
