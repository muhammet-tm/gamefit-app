-- A per-user limit on calls to Strava: at most 10 in any 15 minutes (held
-- item of the 10 December 2026 audit of b961c4f; drafted 11 December 2026
-- for the owner's review).
--
-- Why: Strava's API limits are per application, shared by every GameFit
-- user. Nothing stopped one signed-in account from calling the strava-auth
-- Edge Function in a loop, and each call can make one or two requests to
-- Strava (a token exchange, a token refresh, an activity list), so one
-- account could use up the allowance for everyone.
--
-- How: strava-auth calls consume_strava_call(user id) immediately before
-- each request to Strava, and answers 429 when it returns false. The function
-- works like consume_ai_credit and consume_meal_refund: a per-user advisory
-- lock, so parallel requests from one user queue up and cannot all pass the
-- count; then the count, and a row for the call if it is allowed. Rows older
-- than the window are deleted on the way, so the table holds at most about
-- ten rows per user who has used Strava in the last 15 minutes.
--
-- Normal use is far below the limit: connecting is one exchange, and the app
-- does not call the activities action at all at present (Strava is shown as
-- "Soon", 9 September 2026). A refused call has not reached Strava.
--
-- Only the service role can execute the function or touch the table.
--
-- Before applying: nothing to check. Deploy note: the strava-auth function
-- calls consume_strava_call and treats an error from it as a failure (the
-- generic 500), so if the function were deployed before this migration is
-- applied, Strava requests would fail until it is. Apply this first, or
-- merge both together.
--
-- ROLLBACK (after rolling strava-auth back to a version that does not call
-- the function):
--
--   drop function public.consume_strava_call(uuid);
--   drop table public.strava_api_calls;

create table public.strava_api_calls (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  called_at timestamptz not null default now()
);

create index strava_api_calls_user_called_idx on public.strava_api_calls (user_id, called_at);

comment on table public.strava_api_calls is
  'Recent calls to the Strava API per user, for the limit in consume_strava_call(). Service role only.';

alter table public.strava_api_calls enable row level security;
revoke all on table public.strava_api_calls from public, anon, authenticated;

create or replace function public.consume_strava_call(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c_limit constant integer := 10;
  c_window constant interval := interval '15 minutes';
  v_used integer;
begin
  if p_user_id is null then
    raise exception 'user id required' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('strava_call:' || p_user_id::text));

  delete from strava_api_calls
   where user_id = p_user_id
     and called_at <= now() - c_window;

  select count(*) into v_used
    from strava_api_calls
   where user_id = p_user_id;

  if v_used >= c_limit then
    return false;
  end if;

  insert into strava_api_calls (user_id) values (p_user_id);
  return true;
end;
$$;

revoke all on function public.consume_strava_call(uuid) from public, anon, authenticated;
grant execute on function public.consume_strava_call(uuid) to service_role;
