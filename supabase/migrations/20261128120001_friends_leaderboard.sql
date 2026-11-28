-- Friends leaderboard: invite by email, accept, and compare with the people
-- you chose (2026-11-28).
--
-- A signed-in player types the email address a friend registered with. If
-- that address belongs to a GameFit account, the friend sees the invite and
-- can accept or decline it. Once accepted, both appear on each other's
-- Friends board. Nothing else changes for anyone who is not invited.
--
-- Security model, in the order an attacker would try things:
--
--   1. No direct table access. The three new tables have RLS enabled, no
--      policies, and every privilege revoked from anon and authenticated.
--      Every read and write goes through the SECURITY DEFINER functions
--      below, which take the caller from auth.uid() and never from an
--      argument.
--
--   2. No account enumeration. invite_friend() returns the same {"ok": true}
--      and stores the same kind of row whether or not the address belongs to
--      an account. The only difference is one column the inviter can never
--      read (invitee_id: a user id when the invite can be delivered, NULL
--      when it cannot). An undeliverable invite is a dead letter: it sits in
--      the inviter's own pending list, showing the address they typed, and is
--      never shown to anyone else. Declining an invite, the invited account
--      being deleted, and the two people already being friends all turn the
--      row into the same dead letter, so the inviter's list never changes in
--      a way that says "this address is registered". The one event that does
--      reveal it is the friend accepting, which is the friend's own choice.
--
--   3. Consent. No friendship row exists until the invited person accepts.
--      Before that the invited person sees only the inviter's shortened
--      display name (the one the global leaderboard already shows), and the
--      inviter sees only the address they typed. Either person can end the
--      friendship, the inviter can cancel, the invited person can decline.
--
--   4. Abuse limits live here, not in the client: 20 invite attempts per
--      Dubai day, 20 pending invites, 100 friends, a 254-character address
--      that must look like an email, and pending invites that lapse after
--      30 days.
--
--   5. Output is trimmed. Both leaderboards return the same eight fields per
--      player: a shortened display name (first name plus last initial, capped
--      in length), level, tier, XP, rank, the handful of avatar keys the
--      client draws from, the equipped kit, and the user id the global board
--      has always carried. No email address ever leaves these functions
--      except the caller's own typed addresses in their own pending list.
--
-- Deploy with `npx supabase db push` BEFORE the app update that calls these
-- functions: the Friends tab has no fallback when they are missing.

-- ============================================================ output helpers
-- One definition of "what a stranger may see of a player", shared by the
-- global board, the friends board and the incoming-invite list.

-- First name plus last initial ("Aisha K."). When the profile has no first
-- name it is taken from full_name, shortened the same way: the old fallback
-- returned full_name whole, which put full surnames on a public board.
create or replace function public.leaderboard_display_name(
  p_first text,
  p_last text,
  p_full text
)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_first text := btrim(regexp_replace(coalesce(p_first, ''), '\s+', ' ', 'g'));
  v_last text := btrim(regexp_replace(coalesce(p_last, ''), '\s+', ' ', 'g'));
  v_parts text[];
begin
  if v_first = '' then
    v_parts := regexp_split_to_array(
      btrim(regexp_replace(coalesce(p_full, ''), '\s+', ' ', 'g')), ' ');
    v_first := coalesce(v_parts[1], '');
    if v_last = '' and cardinality(v_parts) > 1 then
      v_last := v_parts[cardinality(v_parts)];
    end if;
    -- Some sign-in providers put the email address in the name field. A
    -- name the player never chose must not put their address on a board.
    if position('@' in v_first) > 0 then
      return 'Athlete';
    end if;
  end if;

  if v_first = '' and v_last = '' then
    return 'Athlete';
  end if;
  -- 20 characters of first name, a space, an initial and a full stop: 23 at
  -- most. first_name has no length limit in the table, so the cap is here.
  return btrim(left(v_first, 20)
    || case when v_last <> '' then ' ' || left(v_last, 1) || '.' else '' end);
end;
$$;

-- avatar_config is a free-form JSON column the player can write. The board
-- needs only the keys that decide which athlete picture is drawn (see
-- normalizeAvatarConfig and athleteForConfig in src/components/avatar), so
-- only those are returned, and only as short strings.
create or replace function public.leaderboard_avatar(p_config jsonb)
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce((
    select jsonb_object_agg(e.key, e.value)
      from jsonb_each(
             case when jsonb_typeof(p_config) = 'object' then p_config else '{}'::jsonb end
           ) as e
     where (e.key = 'version'
            and jsonb_typeof(e.value) = 'number'
            and char_length(e.value::text) <= 4)
        or (e.key in ('class', 'body', 'athlete', 'gender', 'outfit')
            and jsonb_typeof(e.value) = 'string'
            and char_length(e.value #>> '{}') <= 32)
  ), '{}'::jsonb)
$$;

revoke all on function public.leaderboard_display_name(text, text, text)
  from public, anon, authenticated;
revoke all on function public.leaderboard_avatar(jsonb)
  from public, anon, authenticated;

-- ============================================================ global board
-- Same ranking as before. Two fixes: the display name goes through
-- leaderboard_display_name() (no whole full_name, no unbounded first name),
-- and avatar_config goes through leaderboard_avatar() (no unbounded JSON).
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
           to_jsonb((select r2 from ranked r2 where r2.user_id = v_user_id))
      into v_entries, v_me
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
           to_jsonb((select r2 from ranked r2 where r2.user_id = v_user_id))
      into v_entries, v_me
      from ranked r;
  end if;

  return jsonb_build_object(
    'entries', coalesce(v_entries, '[]'::jsonb),
    'me', v_me,
    'total_players', (select count(*) from profiles where onboarding_complete and total_xp > 0)
  );
end;
$$;

revoke all on function public.get_leaderboard(text, integer) from public, anon;
grant execute on function public.get_leaderboard(text, integer) to authenticated;

-- ============================================================ tables
-- One row per invite. invitee_email is what the inviter typed, lowercased.
-- invitee_id says whether the invite can be delivered, and to whom; the
-- inviter never reads it (see the header, point 2).
create table public.friend_invites (
  id uuid primary key default gen_random_uuid(),
  inviter_id uuid not null references public.profiles (id) on delete cascade,
  invitee_email text not null
    check (char_length(invitee_email) between 6 and 254
           and invitee_email = lower(invitee_email)),
  -- SET NULL, not CASCADE, on purpose. If the invited account is deleted the
  -- link to that person is erased, and what is left is the address the
  -- inviter typed, exactly as if it had never been registered. CASCADE would
  -- make the row vanish from the inviter's pending list, which tells them
  -- the address had an account. The row still lapses after 30 days.
  invitee_id uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (inviter_id, invitee_email),
  check (invitee_id is null or invitee_id <> inviter_id)
);

create index friend_invites_invitee_idx
  on public.friend_invites (invitee_id)
  where invitee_id is not null;

comment on table public.friend_invites is
  'Pending friend invites. No client access: invitee_id reveals whether an email is registered.';

-- One row per friendship, smaller id first, so a pair can exist only once.
create table public.friendships (
  user_a uuid not null references public.profiles (id) on delete cascade,
  user_b uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_a, user_b),
  check (user_a < user_b)
);

create index friendships_user_b_idx on public.friendships (user_b);

comment on table public.friendships is
  'Accepted friendships, one row per pair (user_a < user_b). No client access.';

-- Invite attempts per player per Dubai day. Counted separately from the
-- invites themselves so that cancelling an invite does not hand the attempt
-- back, and so that every attempt costs the same whether or not it stored
-- anything.
create table public.friend_invite_usage (
  user_id uuid not null references public.profiles (id) on delete cascade,
  day date not null,
  attempts integer not null default 0 check (attempts >= 0),
  primary key (user_id, day)
);

comment on table public.friend_invite_usage is
  'Daily invite attempts, for the rate limit in invite_friend(). No client access.';

alter table public.friend_invites      enable row level security;
alter table public.friendships         enable row level security;
alter table public.friend_invite_usage enable row level security;

-- No policies and no grants: PostgREST cannot touch these tables with the
-- anon or authenticated role. The functions below are the only way in.
revoke all on public.friend_invites      from anon, authenticated;
revoke all on public.friendships         from anon, authenticated;
revoke all on public.friend_invite_usage from anon, authenticated;

-- Account deletion needs nothing further. Deleting the auth user deletes the
-- profile, and from there: invites the player sent, their friendships and
-- their usage rows are deleted (CASCADE), and invites they received lose
-- their link to the player (SET NULL, explained above).

-- ============================================================ invite_friend
-- Always the same statements in the same order for a valid address: one
-- lookup in auth.users, one lookup in friendships, one insert. Every refusal
-- that raises an error depends only on what the caller typed or on the
-- caller's own rows, which they can already see.
create or replace function public.invite_friend(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c_daily_limit constant integer := 20;
  c_pending_limit constant integer := 20;
  v_user_id uuid := auth.uid();
  v_email text;
  v_today date := (now() at time zone 'Asia/Dubai')::date;
  v_attempts integer;
  v_pending integer;
  v_target uuid;
  v_already boolean;
begin
  if v_user_id is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  -- Length first, on the raw input, so nothing long is ever processed.
  if p_email is null or char_length(p_email) > 254 then
    raise exception 'invalid email' using errcode = '22023';
  end if;
  v_email := lower(btrim(p_email));
  if char_length(v_email) < 6
     or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' then
    raise exception 'invalid email' using errcode = '22023';
  end if;

  -- One invite at a time per player, so the two limits cannot be raced.
  perform 1 from profiles where id = v_user_id for update;
  if not found then
    raise exception 'profile not found' using errcode = 'P0002';
  end if;

  -- Housekeeping on the caller's own rows only.
  delete from friend_invites
   where inviter_id = v_user_id and created_at <= now() - interval '30 days';
  delete from friend_invite_usage
   where user_id = v_user_id and day < v_today;

  insert into friend_invite_usage (user_id, day, attempts)
  values (v_user_id, v_today, 1)
  on conflict (user_id, day)
  do update set attempts = friend_invite_usage.attempts + 1
  returning attempts into v_attempts;
  if v_attempts > c_daily_limit then
    raise exception 'daily invite limit reached' using errcode = 'P0001';
  end if;

  select count(*) into v_pending from friend_invites where inviter_id = v_user_id;
  if v_pending >= c_pending_limit then
    raise exception 'too many pending invites' using errcode = 'P0001';
  end if;

  -- Is this a confirmed account? Case-insensitive, and only accounts that
  -- have proved they own the address, so nobody can receive invites meant
  -- for an address they merely typed at sign-up.
  select u.id into v_target
    from auth.users u
    join profiles p on p.id = u.id
   where lower(u.email) = v_email
     and u.email_confirmed_at is not null
   order by u.created_at
   limit 1;

  -- A self-invite is refused quietly. The caller knows their own address,
  -- so this tells them nothing.
  if v_target = v_user_id then
    return jsonb_build_object('ok', true);
  end if;

  -- Runs whether or not an account was found, so both cases do the same work.
  select exists (
    select 1 from friendships f
     where f.user_a = least(v_user_id, coalesce(v_target, v_user_id))
       and f.user_b = greatest(v_user_id, coalesce(v_target, v_user_id))
  ) into v_already;

  -- A registered stranger gets a deliverable invite. An unknown address, or
  -- someone who is already a friend, gets a dead letter. A second invite to
  -- the same address is dropped by the unique constraint. All three return
  -- the same thing.
  insert into friend_invites (inviter_id, invitee_email, invitee_id)
  values (v_user_id, v_email, case when v_already then null else v_target end)
  on conflict (inviter_id, invitee_email) do nothing;

  return jsonb_build_object('ok', true);
end;
$$;

-- ============================================================ respond_to_friend_invite
-- Accept or decline. Only the invited player can do either; to anyone else
-- (the inviter included) the invite "does not exist".
create or replace function public.respond_to_friend_invite(
  p_invite_id uuid,
  p_accept boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c_friend_limit constant integer := 100;
  v_user_id uuid := auth.uid();
  v_inviter uuid;
begin
  if v_user_id is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if p_invite_id is null or p_accept is null then
    raise exception 'invalid request' using errcode = '22023';
  end if;

  select i.inviter_id into v_inviter
    from friend_invites i
   where i.id = p_invite_id
     and i.invitee_id = v_user_id
     and i.created_at > now() - interval '30 days';
  if not found then
    raise exception 'invite not found' using errcode = 'P0002';
  end if;

  -- Lock this invite and its mirror (the caller's own invite to the same
  -- person, if there is one) in id order, so two people accepting each
  -- other at the same moment queue up instead of deadlocking.
  perform 1
     from friend_invites i
    where (i.id = p_invite_id and i.invitee_id = v_user_id)
       or (i.inviter_id = v_user_id and i.invitee_id = v_inviter)
    order by i.id
      for update;

  -- The invite may have been cancelled or answered while we waited.
  perform 1 from friend_invites i
    where i.id = p_invite_id and i.invitee_id = v_user_id;
  if not found then
    raise exception 'invite not found' using errcode = 'P0002';
  end if;

  if not p_accept then
    -- Declined: hidden from the caller for good, unchanged for the inviter.
    update friend_invites set invitee_id = null where id = p_invite_id;
    return jsonb_build_object('ok', true);
  end if;

  if (select count(*) from friendships f where v_user_id in (f.user_a, f.user_b)) >= c_friend_limit
     or (select count(*) from friendships f where v_inviter in (f.user_a, f.user_b)) >= c_friend_limit then
    raise exception 'friend list is full' using errcode = 'P0001';
  end if;

  insert into friendships (user_a, user_b)
  values (least(v_user_id, v_inviter), greatest(v_user_id, v_inviter))
  on conflict do nothing;

  delete from friend_invites where id = p_invite_id;
  -- The mirror invite is no longer needed. It becomes a dead letter instead
  -- of disappearing, so the caller's pending list does not confirm which
  -- address belongs to the friend they just accepted.
  update friend_invites
     set invitee_id = null
   where inviter_id = v_user_id and invitee_id = v_inviter;

  return jsonb_build_object('ok', true);
end;
$$;

-- ============================================================ cancel_friend_invite
-- The inviter withdraws an invite. Says "ok" whether or not a row was
-- removed, so the call cannot be used to test whether an id exists.
create or replace function public.cancel_friend_invite(p_invite_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  delete from friend_invites where id = p_invite_id and inviter_id = v_user_id;
  return jsonb_build_object('ok', true);
end;
$$;

-- ============================================================ remove_friend
-- Either friend ends the friendship. Same "ok" for a stranger's id, so the
-- call cannot be used to test who is friends with whom.
create or replace function public.remove_friend(p_friend_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if p_friend_id is not null then
    delete from friendships
     where user_a = least(v_user_id, p_friend_id)
       and user_b = greatest(v_user_id, p_friend_id);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- ============================================================ get_friend_invites
-- The caller's two lists. Incoming: the invite id and the inviter's
-- shortened display name, nothing else about them. Outgoing: the invite id
-- and the address the caller typed, with no hint of whether it was delivered.
create or replace function public.get_friend_invites()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_incoming jsonb;
  v_outgoing jsonb;
begin
  if v_user_id is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  -- The newest 50. Nothing limits how many different people may invite one
  -- player, so the list a client has to draw is capped here.
  select jsonb_agg(jsonb_build_object(
           'id', n.id,
           'display_name', n.display_name,
           'created_at', n.created_at
         ) order by n.created_at desc, n.id)
    into v_incoming
    from (
      select i.id, i.created_at,
             leaderboard_display_name(p.first_name, p.last_name, p.full_name) as display_name
        from friend_invites i
        join profiles p on p.id = i.inviter_id
       where i.invitee_id = v_user_id
         and i.created_at > now() - interval '30 days'
       order by i.created_at desc, i.id
       limit 50
    ) n;

  select jsonb_agg(jsonb_build_object(
           'id', i.id,
           'email', i.invitee_email,
           'created_at', i.created_at
         ) order by i.created_at desc, i.id)
    into v_outgoing
    from friend_invites i
   where i.inviter_id = v_user_id
     and i.created_at > now() - interval '30 days';

  return jsonb_build_object(
    'incoming', coalesce(v_incoming, '[]'::jsonb),
    'outgoing', coalesce(v_outgoing, '[]'::jsonb)
  );
end;
$$;

-- ============================================================ get_friends_leaderboard
-- The caller and their accepted friends, ranked among themselves. Each entry
-- has exactly the fields of a get_leaderboard() entry, built by the same two
-- helpers. Unlike the global board it includes friends with no XP yet: the
-- caller chose these people and expects to see them.
create or replace function public.get_friends_leaderboard(p_scope text default 'alltime')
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
  -- Monday 00:00 Asia/Dubai, as on the global board
  v_week_start timestamptz := (date_trunc('week', now() at time zone 'Asia/Dubai')
                               at time zone 'Asia/Dubai');
begin
  if v_user_id is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  with circle as (
    select v_user_id as user_id
    union
    select case when f.user_a = v_user_id then f.user_b else f.user_a end
      from friendships f
     where v_user_id in (f.user_a, f.user_b)
  ), scored as (
    select p.id as user_id,
           leaderboard_display_name(p.first_name, p.last_name, p.full_name) as display_name,
           case when p_scope = 'weekly' then coalesce((
                  select sum(w.xp_earned) from workouts w
                   where w.user_id = p.id and w.created_at >= v_week_start), 0)::integer
                else p.total_xp
           end as total_xp,
           p.current_level,
           avatar_tier_for_level(p.current_level) as avatar_tier,
           leaderboard_avatar(p.avatar_config) as avatar_config,
           p.equipped_kit
      from circle c
      join profiles p on p.id = c.user_id
  ), ranked as (
    select s.*, rank() over (order by s.total_xp desc) as rank
      from scored s
  )
  select jsonb_agg(to_jsonb(r) order by r.rank, r.display_name, r.user_id),
         (select to_jsonb(r2) from ranked r2 where r2.user_id = v_user_id),
         count(*)::integer
    into v_entries, v_me, v_total
    from ranked r;

  return jsonb_build_object(
    'entries', coalesce(v_entries, '[]'::jsonb),
    'me', v_me,
    'total_players', coalesce(v_total, 0)
  );
end;
$$;

-- ============================================================ grants
revoke all on function public.invite_friend(text) from public, anon;
revoke all on function public.respond_to_friend_invite(uuid, boolean) from public, anon;
revoke all on function public.cancel_friend_invite(uuid) from public, anon;
revoke all on function public.remove_friend(uuid) from public, anon;
revoke all on function public.get_friend_invites() from public, anon;
revoke all on function public.get_friends_leaderboard(text) from public, anon;

grant execute on function public.invite_friend(text) to authenticated;
grant execute on function public.respond_to_friend_invite(uuid, boolean) to authenticated;
grant execute on function public.cancel_friend_invite(uuid) to authenticated;
grant execute on function public.remove_friend(uuid) to authenticated;
grant execute on function public.get_friend_invites() to authenticated;
grant execute on function public.get_friends_leaderboard(text) to authenticated;
