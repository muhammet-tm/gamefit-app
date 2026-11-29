-- Personal-record badges survive the next workout.
--
-- The defect (code audit of 29 November 2026, finding M1): log_pr() appends
-- 'record_setter' and 'record_breaker' to profiles.badges, but log_workout()
-- then overwrote the column with compute_badges(), which knows only the 14
-- workout, streak, XP and level badges. So the next logged workout erased both
-- personal-record badges, and the next log_pr() reported 'record_setter' as
-- new again. The client merged badges in memory, so the loss only showed after
-- a reload.
--
-- The fix: log_workout() keeps every badge already held and adds the ones
-- compute_badges() now finds. Badges are never revoked by a workout: every one
-- of the 16 is earned once (counts, totals and the best streak only grow), so
-- the union is the badge set the user has earned. The order is the order they
-- were earned in: held badges first, then the new ones. `new_badges` in the
-- result is unchanged: what this workout added.
--
-- Everything else in log_workout() is byte-for-byte the body of
-- 20260706120003_functions.sql: validation, the row lock, the daily caps, the
-- XP, coin, streak and level arithmetic, the ledger entry and the result.
-- tests/unit/economy-sql.test.mjs runs both functions in PGlite.
--
-- In passing (audit finding m9): log_pr() and the sign-up trigger
-- handle_new_user() were the two SECURITY DEFINER functions whose search_path
-- did not end in pg_temp. Both now do, like every other function in the
-- schema, and tests/unit/economy-sql.test.mjs checks that no SECURITY DEFINER
-- function in `public` lacks it.
--
-- Release: order-independent. The app reads the same result shape before and
-- after. Apply with `npx supabase db push` from an up-to-date main.

create or replace function public.log_workout(
  p_exercise_type text,
  p_duration_min integer,
  p_intensity text,
  p_notes text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_profile profiles%rowtype;
  v_today date := dubai_today();
  v_day_start timestamptz;
  v_today_count integer;
  v_today_minutes integer;
  v_mult numeric;
  v_xp integer;
  v_base_coins integer;
  v_streak integer;
  v_streak_mult numeric;
  v_coins integer;
  v_new_total_xp integer;
  v_new_level integer;
  v_level_bonus integer := 0;
  v_new_badges text[];
  v_prev_badges text[];
  v_all_badges text[];
  v_workout workouts%rowtype;
  v_diff integer;
begin
  if v_user_id is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  -- ---- validate input (server never trusts the client)
  if p_exercise_type is null or p_exercise_type not in
     ('Running', 'Cycling', 'Weight Training', 'Swimming', 'Yoga', 'HIIT',
      'Boxing', 'Basketball', 'Football', 'Walking', 'Other') then
    raise exception 'invalid exercise type' using errcode = '22023';
  end if;
  if p_duration_min is null or p_duration_min < 1 or p_duration_min > 600 then
    raise exception 'duration must be between 1 and 600 minutes' using errcode = '22023';
  end if;
  if p_intensity is null or p_intensity not in ('Low', 'Medium', 'High') then
    raise exception 'invalid intensity' using errcode = '22023';
  end if;
  if p_notes is not null and char_length(p_notes) > 500 then
    raise exception 'notes too long (max 500 chars)' using errcode = '22023';
  end if;

  -- ---- lock the profile row: serializes concurrent workouts/purchases per user
  select * into v_profile from profiles where id = v_user_id for update;
  if not found then
    raise exception 'profile not found' using errcode = 'P0002';
  end if;

  -- ---- daily caps (Asia/Dubai day)
  v_day_start := (v_today::timestamp at time zone 'Asia/Dubai');
  select count(*), coalesce(sum(duration_min), 0)
    into v_today_count, v_today_minutes
    from workouts
    where user_id = v_user_id and created_at >= v_day_start;

  if v_today_count >= 10 then
    raise exception 'daily workout limit reached (10 per day)' using errcode = 'P0001';
  end if;
  if v_today_minutes + p_duration_min > 600 then
    raise exception 'daily training limit reached (600 minutes per day)' using errcode = 'P0001';
  end if;

  -- ---- XP (parity with the original client math: 2 XP/min x intensity)
  v_mult := case p_intensity when 'Low' then 1.0 when 'Medium' then 1.5 else 2.0 end;
  v_xp := round(p_duration_min * 2 * v_mult);
  v_base_coins := floor(v_xp / 10.0);

  -- ---- streak (same-day workouts KEEP the streak; missing a day resets it)
  if v_profile.last_workout_day is null then
    v_streak := 1;
  else
    v_diff := v_today - v_profile.last_workout_day;
    v_streak := case
      when v_diff = 0 then greatest(v_profile.current_streak, 1)
      when v_diff = 1 then v_profile.current_streak + 1
      else 1
    end;
  end if;

  -- streak coin bonus: 3+ days = x1.25, 7+ days = x1.5
  v_streak_mult := case when v_streak >= 7 then 1.5 when v_streak >= 3 then 1.25 else 1.0 end;
  v_coins := round(v_base_coins * v_streak_mult);

  -- ---- level
  v_new_total_xp := v_profile.total_xp + v_xp;
  v_new_level := level_for_xp(v_new_total_xp);
  if v_new_level > v_profile.current_level then
    v_level_bonus := v_new_level * 50;
  end if;

  -- ---- write the workout row
  insert into workouts (user_id, exercise_type, duration_min, intensity_level,
                        xp_earned, coins_earned, total_xp_after,
                        level_before, level_after, streak_count, notes)
  values (v_user_id, p_exercise_type, p_duration_min, p_intensity,
          v_xp, v_coins, v_new_total_xp,
          v_profile.current_level, v_new_level, v_streak, coalesce(p_notes, ''))
  returning * into v_workout;

  -- ---- badges: keep every badge already held (the two personal-record
  -- badges come from log_pr(), which compute_badges() does not know), then add
  -- what this workout earned.
  v_prev_badges := coalesce(v_profile.badges, '{}'::text[]);
  v_new_badges := compute_badges(v_user_id, v_new_total_xp, v_new_level,
                                 greatest(v_profile.best_streak, v_streak));
  v_all_badges := v_prev_badges || array(
    select b from unnest(v_new_badges) with ordinality as n(b, i)
     where not (b = any(v_prev_badges))
     order by i
  );

  -- ---- update the profile counters
  update profiles set
    total_xp = v_new_total_xp,
    current_level = v_new_level,
    total_coins_earned = total_coins_earned + v_coins + v_level_bonus,
    current_streak = v_streak,
    best_streak = greatest(best_streak, v_streak),
    last_workout_day = v_today,
    badges = v_all_badges
  where id = v_user_id;

  -- ---- ledger entry for the level-up bonus
  if v_level_bonus > 0 then
    insert into coin_transactions (user_id, kind, item_id, amount, balance_after)
    values (v_user_id, 'level_bonus', 'level_' || v_new_level, v_level_bonus,
            v_profile.total_coins_earned + v_coins + v_level_bonus - v_profile.total_coins_spent);
  end if;

  return jsonb_build_object(
    'workout', to_jsonb(v_workout),
    'user', jsonb_build_object(
      'total_xp', v_new_total_xp,
      'current_level', v_new_level,
      'avatar_tier', avatar_tier_for_level(v_new_level),
      'coins', v_profile.total_coins_earned + v_coins + v_level_bonus - v_profile.total_coins_spent,
      'current_streak', v_streak,
      'best_streak', greatest(v_profile.best_streak, v_streak),
      'last_workout_day', v_today
    ),
    'level_up', case when v_level_bonus > 0 then jsonb_build_object(
      'new_level', v_new_level,
      'new_tier', avatar_tier_for_level(v_new_level),
      'bonus_coins', v_level_bonus
    ) end,
    'new_badges', to_jsonb(
      (select coalesce(array_agg(b), '{}') from unnest(v_new_badges) b
       where not (b = any(v_prev_badges)))
    )
  );
end;
$$;

-- CREATE OR REPLACE keeps the existing grants; they are restated so this file
-- is correct on its own.
revoke execute on function public.log_workout(text, integer, text, text) from public, anon;
grant execute on function public.log_workout(text, integer, text, text) to authenticated;

alter function public.log_pr(text, numeric, integer, date) set search_path = public, pg_temp;
alter function public.handle_new_user() set search_path = public, pg_temp;
