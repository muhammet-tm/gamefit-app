-- Per-account quotas, so that one free account cannot fill the shared
-- free-tier database or the meal-photo bucket (held item of the 10 December
-- 2026 audit of b961c4f; drafted 11 December 2026 for the owner's review).
--
-- What this adds:
--
--   1. Size limits on the profile columns a signed-in user may write
--      (the UPDATE grant of 20260706120002_security.sql plus weekly_goal of
--      20260718150001). The free-text and free-form ones had none, so one
--      profile row could hold megabytes:
--        first_name, last_name, fitness_goal, fitness_level  at most 100 characters
--        avatar_config                                       at most 8192 bytes as text
--        connected_apps                                      at most 20 entries, 1000 characters
--      The app writes far less: names are capped at 50 by the profile form,
--      the sign-up form and pendingSignupFields (src/lib/validation.js,
--      src/lib/signupProfile.js); goals and levels are fixed option strings
--      of at most 24 characters; avatar_config is configForAthlete(), at
--      most 120 bytes; connected_apps is ['strava'] or empty. handle_new_user()
--      writes only email and full_name, which are not limited here.
--      The other client-writable columns already had CHECKs (age, height_cm,
--      weight_kg, bmi, gender, theme_preference, calorie_goal, weekly_goal).
--
--   2. meal_logs.image_url at most 2048 characters. It is the only text
--      column of meal_logs without a limit; the app stores a Supabase signed
--      URL there, a few hundred characters long.
--
--   3. A daily insert limit per user on meal_logs (100 rows) and
--      coach_feedback (200 rows), counted on the Asia/Dubai day like every
--      other daily limit (dubai_today(), as in log_workout). The only writer
--      of either table is the app, through PostgREST: NutritionTab saves one
--      meal per tap, and Coach.jsx saves one rating per answer. Premium
--      allows 30 photo analyses and 100 coaching requests a day, so neither
--      limit is reachable by normal use. The error is SQLSTATE P0001 with
--      the message "daily meal log limit reached (100 per day)" or "daily
--      coach feedback limit reached (200 per day)", the same form as
--      log_workout's and log_pr's limits.
--      meal_logs.created_at is writable by the client (the table keeps its
--      default grants), so a client could date its rows into the past and
--      fall out of today's count. For the anon and authenticated roles the
--      trigger therefore sets created_at to now() on insert and keeps the
--      stored value on update. The service role and the owner are not
--      affected. coach_feedback.created_at is not client-writable already.
--
--   4. The meal-photos insert policy accepts exactly "<own user id>/<file>",
--      with the file name rule coach-g already applies before it reads a
--      photo (supabase/functions/_shared/meal-path.ts): letters, digits, dot,
--      underscore and hyphen, starting with a letter or digit, no "..", no
--      second slash. Before, "<own id>/a/b.jpg" was accepted, and such nested
--      objects were not seen by the older delete-account. The app uploads
--      "<own id>/<epoch ms>.jpg" (mealPhotoName() in src/lib/mealPhoto.js).
--      The policy also refuses an upload when the user already has 2000
--      photos in the bucket, or 60 uploaded today (Dubai day). Premium's 30
--      analyses a day is the most a person can use, and a failed analysis
--      deletes its photo again. The count is in a SECURITY DEFINER function
--      that takes no argument (it reads auth.uid()), so calling it directly
--      tells a client nothing about anyone else, and the policy does not
--      run storage.objects' own policies while it counts.
--      Read and delete policies are unchanged: nested objects uploaded
--      before this migration stay readable and deletable by their owner.
--
-- Limits of item 4, stated plainly: these caps count objects, not bytes.
-- The bucket allows 5 MB per file, so one account can still store up to
-- 300 MB a day and 10 GB in total, which is more than a free-tier project's
-- storage. A byte cap, or removing photos once their 7-day signed URL has
-- expired, is what would close that; both are product decisions, not made
-- here. The policy is checked when the Storage API records an upload, and
-- no lock spans the upload itself, so uploads started at the same moment can
-- each pass the check: the caps can be exceeded by the number of uploads in
-- flight at once.
--
-- BEFORE APPLYING, run this read-only query in the SQL editor. It is safe
-- to apply only if columns 1 to 8 are all 0 and columns 9 and 10 are both
-- true.
--   1-8: rows over a new limit. A CHECK constraint is checked on every later
--        UPDATE of a row, so one existing row over a limit would make
--        log_workout fail for that user. This migration validates the
--        constraints, so it refuses to apply instead.
--   9-10: postgres, the role that applies migrations and so owns the photo
--        count function, can read storage.objects and is not filtered by its
--        row-level security. If either is false, every meal-photo upload
--        would fail with an error after this migration.
--   11:  the most photos one user has now, for comparison with the cap of
--        2000. Informational.
--
--   select
--     (select count(*) from public.profiles where char_length(first_name) > 100)            as c1_first_name_over,
--     (select count(*) from public.profiles where char_length(last_name) > 100)             as c2_last_name_over,
--     (select count(*) from public.profiles where char_length(fitness_goal) > 100)          as c3_fitness_goal_over,
--     (select count(*) from public.profiles where char_length(fitness_level) > 100)         as c4_fitness_level_over,
--     (select count(*) from public.profiles where octet_length(avatar_config::text) > 8192) as c5_avatar_config_over,
--     (select count(*) from public.profiles where cardinality(connected_apps) > 20)         as c6_connected_apps_entries_over,
--     (select count(*) from public.profiles
--       where char_length(array_to_string(connected_apps, ',')) > 1000)                     as c7_connected_apps_text_over,
--     (select count(*) from public.meal_logs where char_length(image_url) > 2048)           as c8_image_url_over,
--     has_table_privilege('postgres', 'storage.objects', 'select')                          as c9_owner_reads_objects,
--     (select rolbypassrls or rolsuper from pg_roles where rolname = 'postgres')            as c10_owner_bypasses_rls,
--     (select coalesce(max(n), 0) from (select count(*) as n from storage.objects
--       where bucket_id = 'meal-photos' group by split_part(name, '/', 1)) per_user)        as c11_most_photos_one_user;
--
-- ROLLBACK (run as one script):
--
--   alter table public.profiles
--     drop constraint profiles_first_name_length,
--     drop constraint profiles_last_name_length,
--     drop constraint profiles_fitness_goal_length,
--     drop constraint profiles_fitness_level_length,
--     drop constraint profiles_avatar_config_size,
--     drop constraint profiles_connected_apps_size;
--   alter table public.meal_logs drop constraint meal_logs_image_url_length;
--   drop trigger meal_logs_daily_insert_limit on public.meal_logs;
--   drop trigger meal_logs_keep_created_at on public.meal_logs;
--   drop trigger coach_feedback_daily_insert_limit on public.coach_feedback;
--   drop function public.limit_daily_inserts();
--   drop function public.keep_client_created_at();
--   drop index public.meal_logs_user_created_idx;
--   alter policy "upload own meal photos" on storage.objects
--     with check (bucket_id = 'meal-photos' and (storage.foldername(name))[1] = auth.uid()::text);
--   drop function public.meal_photo_upload_allowed();

-- ============================================================ 1. profiles
-- One statement, so either every limit is added or none is.
alter table public.profiles
  add constraint profiles_first_name_length
    check (char_length(first_name) <= 100),
  add constraint profiles_last_name_length
    check (char_length(last_name) <= 100),
  add constraint profiles_fitness_goal_length
    check (char_length(fitness_goal) <= 100),
  add constraint profiles_fitness_level_length
    check (char_length(fitness_level) <= 100),
  -- Measured on the text form, which does not depend on how the stored
  -- value happens to be compressed.
  add constraint profiles_avatar_config_size
    check (octet_length(avatar_config::text) <= 8192),
  add constraint profiles_connected_apps_size
    check (cardinality(connected_apps) <= 20
           and char_length(array_to_string(connected_apps, ',')) <= 1000);

-- ============================================================ 2. meal_logs.image_url
alter table public.meal_logs
  add constraint meal_logs_image_url_length
    check (char_length(image_url) <= 2048);

-- ============================================================ 3. daily insert limits
-- SECURITY INVOKER on purpose: a client's insert counts the client's own rows,
-- which row-level security already lets it read, and the function needs no
-- right the caller does not have.
create or replace function public.limit_daily_inserts()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  -- The same day boundary as log_workout: midnight in Dubai.
  v_day_start timestamptz := (dubai_today()::timestamp at time zone 'Asia/Dubai');
  v_limit integer;
  v_label text;
  v_count integer;
begin
  -- A client cannot date a row into the past to drop it out of today's count.
  if current_user in ('anon', 'authenticated') then
    new.created_at := now();
  end if;

  -- One insert at a time per user and table, so parallel requests cannot all
  -- read the same count. Different users never wait for each other.
  perform pg_advisory_xact_lock(hashtext('daily_inserts:' || tg_table_name || ':' || new.user_id::text));

  if tg_table_name = 'meal_logs' then
    v_limit := 100;
    v_label := 'meal log';
    select count(*) into v_count
      from meal_logs
     where user_id = new.user_id and created_at >= v_day_start;
  elsif tg_table_name = 'coach_feedback' then
    v_limit := 200;
    v_label := 'coach feedback';
    select count(*) into v_count
      from coach_feedback
     where user_id = new.user_id and created_at >= v_day_start;
  else
    raise exception 'limit_daily_inserts: no limit for table %', tg_table_name;
  end if;

  if v_count >= v_limit then
    raise exception 'daily % limit reached (% per day)', v_label, v_limit using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- An update by a client keeps the stored created_at (meal_logs only: it is
-- the table whose created_at a client can write).
create or replace function public.keep_client_created_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user in ('anon', 'authenticated') then
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;

-- Trigger functions cannot be called as RPCs, but nothing needs to call
-- them at all, so no role is given EXECUTE.
revoke all on function public.limit_daily_inserts() from public, anon, authenticated;
revoke all on function public.keep_client_created_at() from public, anon, authenticated;

create trigger meal_logs_daily_insert_limit
  before insert on public.meal_logs
  for each row execute function public.limit_daily_inserts();

create trigger meal_logs_keep_created_at
  before update of created_at on public.meal_logs
  for each row execute function public.keep_client_created_at();

create trigger coach_feedback_daily_insert_limit
  before insert on public.coach_feedback
  for each row execute function public.limit_daily_inserts();

-- The count above reads "this user's rows since midnight". coach_feedback
-- already has (user_id, created_at desc); meal_logs is indexed by
-- logged_date, which the client sets, so it gets the same index.
create index if not exists meal_logs_user_created_idx
  on public.meal_logs (user_id, created_at desc);

-- ============================================================ 4. meal-photo uploads
-- True when the signed-in user may upload one more meal photo: fewer than
-- 2000 in the bucket and fewer than 60 uploaded since midnight in Dubai.
-- Objects under the user's folder at any depth are counted, so nested ones
-- left from before this migration count too.
--
-- row_security = off: the count must see every object, and it does, because
-- the owner of this function (postgres on the hosted project) bypasses
-- row-level security. Were that ever not so, this setting makes the count
-- fail with an error, and the upload with it, instead of counting nothing and
-- allowing every upload.
--
-- Volatile (the default), not stable, on purpose: a volatile function sees
-- the rows an INSERT has already written, so if several objects were ever
-- inserted in one statement, each would count the ones before it.
create or replace function public.meal_photo_upload_allowed()
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
set row_security = off
as $$
declare
  c_daily constant integer := 60;
  c_total constant integer := 2000;
  v_user uuid := auth.uid();
  v_day_start timestamptz := (dubai_today()::timestamp at time zone 'Asia/Dubai');
  v_total integer;
  v_today integer;
begin
  if v_user is null then
    return false;
  end if;

  select count(*), count(*) filter (where o.created_at >= v_day_start)
    into v_total, v_today
    from storage.objects o
   where o.bucket_id = 'meal-photos'
     and split_part(o.name, '/', 1) = v_user::text;

  return v_total < c_total and v_today < c_daily;
end;
$$;

-- The policy runs as the uploading user, so authenticated needs EXECUTE.
-- Called directly it answers only about the caller.
revoke all on function public.meal_photo_upload_allowed() from public, anon;
grant execute on function public.meal_photo_upload_allowed() to authenticated;

-- Same policy name and role as 20260706120004_storage.sql; only the check
-- changes. ALTER rather than DROP and CREATE: if the hosted project has no
-- policy by this name, the migration stops here instead of adding a second
-- insert policy beside an unknown one.
alter policy "upload own meal photos" on storage.objects
  with check (
    bucket_id = 'meal-photos'
    and split_part(name, '/', 1) = auth.uid()::text
    -- exactly one slash: "<folder>/<file>", the file named as meal-path.ts requires
    and name ~ '^[^/]+/[A-Za-z0-9][A-Za-z0-9._-]{0,254}$'
    and strpos(name, '..') = 0
    and public.meal_photo_upload_allowed()
  );
