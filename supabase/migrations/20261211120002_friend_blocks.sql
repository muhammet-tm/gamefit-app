-- Declining a friend invite now also stops that person from inviting again,
-- and two people accepting invites from the same player at the same moment
-- can no longer take that player past 100 friends (held items of the
-- 10 December 2026 audit of b961c4f; drafted 11 December 2026 for the
-- owner's review).
--
-- 1. Blocks. Before, a declined invite became a dead letter, but the inviter
--    could cancel it after 30 days, or let it lapse, and invite again, and the
--    same person saw the invite again. Now:
--      - Declining inserts (decliner, inviter) into friend_blocks.
--      - An invite from someone the invitee has blocked is stored as a dead
--        letter (invitee_id null), exactly like an invite to an address with
--        no account or to someone who is already a friend. The inviter gets
--        the same {"ok": true}, the same pending entry, and the same
--        statements run, so the response does not reveal the block.
--      - When the person who blocked later invites the person they blocked,
--        their block is removed: asking to be friends ends the refusal. A
--        block the other person holds stays.
--    friend_blocks has row-level security on, no policies, and no grants to
--    anon or authenticated, like friend_invites: only these functions read
--    or write it. Both columns cascade on profile deletion, so deleting an
--    account deletes the blocks it made and the blocks made against it.
--
-- 2. respond_to_friend_invite locks both profiles, in uuid order, before it
--    counts the 100-friend limit. Before, two invitees accepting the same
--    player's invites at once could each count 99 and both insert. The
--    profiles are locked before the invite rows, the same order
--    invite_friend uses (its caller's profile, then invite rows), so the two
--    functions cannot deadlock each other.
--
-- Everything else in both functions is unchanged from
-- 20261128120001_friends_leaderboard.sql, their latest definition.
--
-- Before applying: nothing to check. The table is new and both functions
-- are replaced in place, keeping their signatures and grants.
--
-- ROLLBACK: run the two function definitions from
-- 20261128120001_friends_leaderboard.sql again (invite_friend and
-- respond_to_friend_invite, unchanged there), then:
--
--   drop table public.friend_blocks;

-- ============================================================ friend_blocks
create table public.friend_blocks (
  blocker uuid not null references public.profiles (id) on delete cascade,
  blocked uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);

-- invite_friend looks a block up by (blocker, blocked), which the primary key
-- covers; this one serves the cascade when the blocked account is deleted.
create index friend_blocks_blocked_idx on public.friend_blocks (blocked);

comment on table public.friend_blocks is
  'Who declined whose friend invite. Read only by invite_friend(); no client access, because a block must not be visible to the person blocked.';

alter table public.friend_blocks enable row level security;
revoke all on public.friend_blocks from public, anon, authenticated;

-- ============================================================ invite_friend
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
  v_blocked boolean;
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

  -- The three statements below run whether or not an account was found, so
  -- both cases do the same work. With no account, coalesce() puts the
  -- caller's own id on both sides, which matches no row: a friendship and a
  -- block both need two different people.

  -- Inviting someone you blocked ends your block on them.
  delete from friend_blocks b
   where b.blocker = v_user_id
     and b.blocked = coalesce(v_target, v_user_id);

  select exists (
    select 1 from friendships f
     where f.user_a = least(v_user_id, coalesce(v_target, v_user_id))
       and f.user_b = greatest(v_user_id, coalesce(v_target, v_user_id))
  ) into v_already;

  -- Has this person declined an invite from the caller before?
  select exists (
    select 1 from friend_blocks b
     where b.blocker = coalesce(v_target, v_user_id)
       and b.blocked = v_user_id
  ) into v_blocked;

  -- A registered stranger gets a deliverable invite. An unknown address,
  -- someone who is already a friend, or someone who has blocked the caller
  -- gets a dead letter. A second invite to the same address is dropped by
  -- the unique constraint. All of them return the same thing.
  insert into friend_invites (inviter_id, invitee_email, invitee_id)
  values (v_user_id, v_email, case when v_already or v_blocked then null else v_target end)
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

  -- Both players' profiles, in uuid order, before anything else is locked.
  -- Every change to either player's friend count now waits its turn, so the
  -- limit check below counts what is really there. Profiles come before
  -- invite rows here as in invite_friend, so the two cannot deadlock.
  perform 1
     from profiles p
    where p.id in (v_user_id, v_inviter)
    order by p.id
      for update;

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
    -- Declined: hidden from the caller for good, unchanged for the inviter,
    -- and later invites from the same person are dead letters until the
    -- caller invites them (see invite_friend).
    update friend_invites set invitee_id = null where id = p_invite_id;
    insert into friend_blocks (blocker, blocked)
    values (v_user_id, v_inviter)
    on conflict do nothing;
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

-- CREATE OR REPLACE keeps the existing grants; restated so this file reads
-- on its own.
revoke all on function public.invite_friend(text) from public, anon;
revoke all on function public.respond_to_friend_invite(uuid, boolean) from public, anon;
grant execute on function public.invite_friend(text) to authenticated;
grant execute on function public.respond_to_friend_invite(uuid, boolean) to authenticated;
