-- The weekly board's "Top N%" counts this week's players, not everyone who
-- has ever played (finding 14 of the 10 December 2026 app audit; drafted
-- 11 December 2026 for the owner's review).
--
-- get_leaderboard() returned total_players as the all-time count (onboarded
-- profiles with total_xp > 0) for both boards. The Leaderboard screen divides
-- the player's rank by it, so on the weekly board, where far fewer people are
-- ranked, rank 9 of 10 weekly players read as "Top 2%" when 100 people had
-- ever played. The screen cannot count the weekly players itself: it receives
-- at most p_limit entries (50).
--
-- What changes: total_players is now the number of players ranked on the
-- board that was asked for. For 'weekly' that is the onboarded players with a
-- workout since Monday 00:00 Dubai time. For 'alltime' it is the same rows as
-- before (onboarding_complete and total_xp > 0), counted from the ranking
-- itself instead of a second query, so the all-time figure does not change.
-- The result keeps its three keys, so it still matches
-- get_friends_leaderboard(), whose total_players is the size of the circle.
--
-- Everything else is unchanged from 20261128120001_friends_leaderboard.sql,
-- the latest definition: the signature, STABLE, SECURITY DEFINER, the
-- search_path, the onboarding_complete filter on both boards, the ranking,
-- the entry fields and the grants.
--
-- BEFORE APPLYING, run this read-only query in the SQL editor. It is safe to
-- apply only if c1 is 1, c2 is 7d548dcbdd00d4a86d412624abf81494, c3 is true,
-- c4 is {"search_path=public, pg_temp"}, c5 is true and c6 is false.
--   c1: one get_leaderboard, so this replaces the function the app calls.
--   c2: the deployed body is exactly the one in 20261128120001 (line endings
--       removed before hashing). Any other value means the function was
--       changed outside the migrations, and this would overwrite that change.
--   c3-c6: the security settings this migration keeps.
--
--   select
--     (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--       where n.nspname = 'public' and p.proname = 'get_leaderboard')                     as c1_overloads,
--     (select md5(replace(prosrc, E'\r', '')) from pg_proc
--       where oid = 'public.get_leaderboard(text, integer)'::regprocedure)               as c2_body_md5,
--     (select prosecdef from pg_proc
--       where oid = 'public.get_leaderboard(text, integer)'::regprocedure)               as c3_security_definer,
--     (select proconfig from pg_proc
--       where oid = 'public.get_leaderboard(text, integer)'::regprocedure)               as c4_config,
--     has_function_privilege('authenticated', 'public.get_leaderboard(text, integer)', 'execute') as c5_authenticated_executes,
--     has_function_privilege('anon', 'public.get_leaderboard(text, integer)', 'execute')          as c6_anon_executes;
--
-- The client reads total_players as before. Until this is applied, the
-- weekly "Top N%" keeps dividing by the all-time count.
--
-- ROLLBACK: run the get_leaderboard definition from
-- 20261128120001_friends_leaderboard.sql again (the create or replace
-- function statement and its revoke and grant).
--
-- Tests: tests/unit/weekly-board-sql.test.mjs.

create or replace function public.get_leaderboard(
  p_scope text default 'alltime',
  p_limit integer default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_entries jsonb;
  v_me jsonb;
  v_total integer;
  v_week_start timestamptz;
begin
  if v_user_id is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  p_limit := greatest(1, least(coalesce(p_limit, 50), 100));

  if p_scope = 'weekly' then
    -- Monday 00:00 Asia/Dubai
    v_week_start := (date_trunc('week', now() at time zone 'Asia/Dubai')
                     at time zone 'Asia/Dubai');

    with weekly as (
      select w.user_id, sum(w.xp_earned)::integer as xp
      from workouts w
      where w.created_at >= v_week_start
      group by w.user_id
    ), ranked as (
      select p.id as user_id,
             leaderboard_display_name(p.first_name, p.last_name, p.full_name) as display_name,
             wk.xp as total_xp,
             p.current_level,
             avatar_tier_for_level(p.current_level) as avatar_tier,
             leaderboard_avatar(p.avatar_config) as avatar_config,
             p.equipped_kit,
             rank() over (order by wk.xp desc) as rank
      from weekly wk
      join profiles p on p.id = wk.user_id
      where p.onboarding_complete
    )
    select jsonb_agg(to_jsonb(r) order by r.rank) filter (where r.rank <= p_limit),
           to_jsonb((select r2 from ranked r2 where r2.user_id = v_user_id)),
           count(*)
      into v_entries, v_me, v_total
      from ranked r;
  else
    with ranked as (
      select p.id as user_id,
             leaderboard_display_name(p.first_name, p.last_name, p.full_name) as display_name,
             p.total_xp,
             p.current_level,
             avatar_tier_for_level(p.current_level) as avatar_tier,
             leaderboard_avatar(p.avatar_config) as avatar_config,
             p.equipped_kit,
             rank() over (order by p.total_xp desc) as rank
      from profiles p
      where p.onboarding_complete and p.total_xp > 0
    )
    select jsonb_agg(to_jsonb(r) order by r.rank) filter (where r.rank <= p_limit),
           to_jsonb((select r2 from ranked r2 where r2.user_id = v_user_id)),
           count(*)
      into v_entries, v_me, v_total
      from ranked r;
  end if;

  return jsonb_build_object(
    'entries', coalesce(v_entries, '[]'::jsonb),
    'me', v_me,
    -- Everyone ranked on the board that was asked for, so a rank divided by
    -- it is a share of that board.
    'total_players', coalesce(v_total, 0)
  );
end;
$$;

revoke all on function public.get_leaderboard(text, integer) from public, anon;
grant execute on function public.get_leaderboard(text, integer) to authenticated;
