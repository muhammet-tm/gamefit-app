// The friends leaderboard, exercised against the real migration files in an
// in-process Postgres (PGlite). Each claim in the header of
// supabase/migrations/20261128120001_friends_leaderboard.sql is attempted
// here as the role in question and required to hold.
//
// The harness reproduces Supabase's default privileges, under which every new
// table and function in `public` is handed to anon and authenticated. So a
// forgotten `revoke` in the migration shows up here as a failing test.
//
// Run with: npm run test:unit
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, rows, asRole } from './pg-harness.mjs';
import { normalizeAvatarConfig } from '../../src/components/avatar/migrate.js';
import { athleteForConfig } from '../../src/components/avatar/athletes.js';

const DENIED = /permission denied/;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// Six people. Their addresses use the reserved .invalid domain.
const U = {
  aisha: { id: id(1), email: 'aisha@gamefit.invalid', first: 'Aisha', last: 'Khan', xp: 900 },
  bilal: { id: id(2), email: 'bilal@gamefit.invalid', first: 'Bilal', last: 'Rahman', xp: 500 },
  chen: { id: id(3), email: 'chen@gamefit.invalid', first: 'Chen', last: 'Wu', xp: 700 },
  dana: { id: id(4), email: 'dana@gamefit.invalid', first: 'Dana', last: 'Lee', xp: 300 },
  // Signed up but never confirmed the address.
  emre: { id: id(5), email: 'emre@gamefit.invalid', first: 'Emre', last: 'Demir', xp: 100, unconfirmed: true },
  // No first name on the profile, only a long full_name.
  fatima: { id: id(6), email: 'fatima@gamefit.invalid', first: null, last: null, full: 'Fatima Zahra Al Mansoori', xp: 50 },
};
const NOBODY = 'nobody@gamefit.invalid'; // never registered
const OK = { ok: true };

let db;

/** Call a function as a signed-in player and return its single jsonb result. */
const call = (user, sql, params = []) =>
  asRole(db, 'authenticated', user.id, async () => (await rows(db, `select ${sql} as r`, params))[0].r);
const invite = (user, email) => call(user, 'public.invite_friend($1)', [email]);
const invites = (user) => call(user, 'public.get_friend_invites()');
const respond = (user, inviteId, accept) =>
  call(user, 'public.respond_to_friend_invite($1::uuid, $2::boolean)', [inviteId, accept]);
const cancel = (user, inviteId) => call(user, 'public.cancel_friend_invite($1::uuid)', [inviteId]);
const unfriend = (user, friend) => call(user, 'public.remove_friend($1::uuid)', [friend.id]);
const board = (user, scope = 'alltime') => call(user, 'public.get_friends_leaderboard($1)', [scope]);
const names = (b) => b.entries.map((e) => e.display_name);

/** Start every test from no invites, no friendships, no usage and no blocks. */
async function reset() {
  await db.exec(`
    delete from public.friend_invites;
    delete from public.friendships;
    delete from public.friend_invite_usage;
    delete from public.friend_blocks;
  `);
}

/** A invites B and B accepts. */
async function befriend(a, b) {
  await invite(a, b.email);
  const incoming = (await invites(b)).incoming.find((i) => i.display_name.startsWith(a.first));
  await respond(b, incoming.id, true);
}

before(async () => {
  db = await createDatabase();
  for (const u of Object.values(U)) {
    // The auth trigger creates the profile row, exactly as a real signup does.
    await db.query(
      `insert into auth.users (id, email, email_confirmed_at) values ($1, $2, $3)`,
      [u.id, u.email, u.unconfirmed ? null : new Date().toISOString()],
    );
    await db.query(
      `update public.profiles
          set first_name = $2, last_name = $3, full_name = $4,
              total_xp = $5, onboarding_complete = true
        where id = $1`,
      [u.id, u.first, u.last, u.full ?? null, u.xp],
    );
  }
});

after(async () => {
  await db?.close();
});

// ------------------------------------------------------------ access control

describe('nothing is reachable except through the functions', () => {
  const TABLES = ['friend_invites', 'friendships', 'friend_invite_usage'];

  it('the three tables have RLS on and no policies', async () => {
    const result = await rows(
      db,
      `select c.relname, c.relrowsecurity,
              (select count(*)::integer from pg_policies p
                where p.schemaname = 'public' and p.tablename = c.relname) as policies
         from pg_class c
        where c.relnamespace = 'public'::regnamespace and c.relname = any($1::text[])
        order by c.relname`,
      [TABLES],
    );
    assert.deepEqual(
      result.map((r) => [r.relname, r.relrowsecurity, r.policies]),
      [['friend_invite_usage', true, 0], ['friend_invites', true, 0], ['friendships', true, 0]],
    );
  });

  for (const table of TABLES) {
    for (const role of ['anon', 'authenticated']) {
      it(`${role} cannot read or write ${table}`, async () => {
        const attempts = [
          `select * from public.${table}`,
          `delete from public.${table}`,
          table === 'friendships'
            ? `insert into public.friendships (user_a, user_b) values ('${U.aisha.id}', '${U.bilal.id}')`
            : table === 'friend_invites'
              ? `insert into public.friend_invites (inviter_id, invitee_email, invitee_id) values ('${U.aisha.id}', 'x@gamefit.invalid', '${U.bilal.id}')`
              : `insert into public.friend_invite_usage (user_id, day, attempts) values ('${U.aisha.id}', current_date, 0)`,
          table === 'friendships'
            ? `update public.friendships set created_at = now()`
            : table === 'friend_invites'
              ? `update public.friend_invites set invitee_id = null`
              : `update public.friend_invite_usage set attempts = 0`,
        ];
        for (const sql of attempts) {
          await assert.rejects(asRole(db, role, U.aisha.id, () => rows(db, sql)), DENIED, sql);
        }
      });
    }
  }

  const FUNCTIONS = [
    [`public.invite_friend('x@gamefit.invalid')`, 'invite_friend'],
    [`public.respond_to_friend_invite('${id(99)}', true)`, 'respond_to_friend_invite'],
    [`public.cancel_friend_invite('${id(99)}')`, 'cancel_friend_invite'],
    [`public.remove_friend('${id(99)}')`, 'remove_friend'],
    [`public.get_friend_invites()`, 'get_friend_invites'],
    [`public.get_friends_leaderboard('alltime')`, 'get_friends_leaderboard'],
    [`public.get_leaderboard('alltime', 10)`, 'get_leaderboard'],
  ];

  for (const [sql, name] of FUNCTIONS) {
    it(`anon cannot call ${name}`, async () => {
      await assert.rejects(asRole(db, 'anon', null, () => rows(db, `select ${sql}`)), DENIED);
    });
    it(`${name} refuses a session with no user`, async () => {
      await assert.rejects(
        asRole(db, 'authenticated', null, () => rows(db, `select ${sql}`)),
        /not authenticated/,
      );
    });
  }

  it('the output helpers are not callable by any client role', async () => {
    for (const role of ['anon', 'authenticated']) {
      await assert.rejects(
        asRole(db, role, U.aisha.id, () => rows(db, `select public.leaderboard_display_name('a', 'b', 'c')`)),
        DENIED,
      );
      await assert.rejects(
        asRole(db, role, U.aisha.id, () => rows(db, `select public.leaderboard_avatar('{}'::jsonb)`)),
        DENIED,
      );
    }
  });

  it('every client-facing function is SECURITY DEFINER with a pinned search_path', async () => {
    const result = await rows(
      db,
      `select p.proname, p.prosecdef, coalesce(array_to_string(p.proconfig, ','), '') as config
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace and p.proname = any($1::text[])
        order by p.proname`,
      [FUNCTIONS.map(([, name]) => name)],
    );
    assert.equal(result.length, FUNCTIONS.length);
    for (const r of result) {
      assert.equal(r.prosecdef, true, `${r.proname} is not SECURITY DEFINER`);
      assert.match(r.config, /search_path=public, pg_temp/, `${r.proname} has no pinned search_path`);
    }
  });

  it('no function takes the acting user as an argument', async () => {
    // The caller is always auth.uid(). Aisha cannot answer Bilal's invite by
    // passing an id, because there is nowhere to pass it.
    await assert.rejects(
      asRole(db, 'authenticated', U.aisha.id, () =>
        rows(db, `select public.get_friend_invites($1::uuid)`, [U.bilal.id]),
      ),
      /does not exist/,
    );
    await assert.rejects(
      asRole(db, 'authenticated', U.aisha.id, () =>
        rows(db, `select public.get_friends_leaderboard('alltime', $1::uuid)`, [U.bilal.id]),
      ),
      /does not exist/,
    );
  });
});

// ------------------------------------------------------------ enumeration

describe('an invite does not reveal whether an email is registered', () => {
  before(reset);

  it('returns the same result for a registered and an unregistered address', async () => {
    const registered = await invite(U.aisha, U.bilal.email);
    const unregistered = await invite(U.aisha, NOBODY);
    assert.deepEqual(registered, OK);
    assert.deepEqual(unregistered, OK);
  });

  it("shows the inviter both as the same kind of row: what they typed, nothing more", async () => {
    const { outgoing } = await invites(U.aisha);
    assert.equal(outgoing.length, 2);
    for (const row of outgoing) {
      assert.deepEqual(Object.keys(row).sort(), ['created_at', 'email', 'id']);
    }
    assert.deepEqual(outgoing.map((r) => r.email).sort(), [U.bilal.email, NOBODY].sort());
  });

  it('delivers the registered one to that person, showing only a shortened name', async () => {
    const { incoming, outgoing } = await invites(U.bilal);
    assert.equal(outgoing.length, 0);
    assert.equal(incoming.length, 1);
    assert.deepEqual(Object.keys(incoming[0]).sort(), ['created_at', 'display_name', 'id']);
    assert.equal(incoming[0].display_name, 'Aisha K.');
    assert.doesNotMatch(JSON.stringify(incoming), /@|khan|0000-4000/i, 'no email, surname or user id');
  });

  it('shows the unregistered one to nobody, even if that address registers later', async () => {
    const late = { id: id(50), email: NOBODY };
    await db.query(`insert into auth.users (id, email) values ($1, $2)`, [late.id, late.email]);
    try {
      assert.deepEqual((await invites(late)).incoming, []);
      for (const u of Object.values(U)) {
        if (u === U.aisha) continue;
        const { incoming } = await invites(u);
        assert.ok(!JSON.stringify(incoming).includes('nobody'), `${u.first ?? 'fatima'} can see it`);
      }
    } finally {
      await db.query(`delete from auth.users where id = $1`, [late.id]);
    }
  });

  it('matches the address case-insensitively and ignores surrounding spaces', async () => {
    await reset();
    assert.deepEqual(await invite(U.aisha, '  BILAL@GameFit.Invalid '), OK);
    assert.equal((await invites(U.bilal)).incoming.length, 1);
    assert.equal((await invites(U.aisha)).outgoing[0].email, U.bilal.email);
  });

  it('does not deliver to an account that never confirmed the address', async () => {
    await reset();
    assert.deepEqual(await invite(U.aisha, U.emre.email), OK);
    assert.equal((await invites(U.aisha)).outgoing.length, 1);
    assert.deepEqual((await invites(U.emre)).incoming, []);
  });

  it('refuses a self-invite quietly: same result, nothing stored', async () => {
    await reset();
    assert.deepEqual(await invite(U.aisha, U.aisha.email), OK);
    const mine = await invites(U.aisha);
    assert.deepEqual(mine, { incoming: [], outgoing: [] });
  });

  it('refuses a duplicate quietly: same result, still one row', async () => {
    await reset();
    assert.deepEqual(await invite(U.aisha, U.bilal.email), OK);
    assert.deepEqual(await invite(U.aisha, U.bilal.email), OK);
    assert.deepEqual(await invite(U.aisha, NOBODY), OK);
    assert.deepEqual(await invite(U.aisha, NOBODY), OK);
    assert.equal((await invites(U.aisha)).outgoing.length, 2);
    assert.equal((await invites(U.bilal)).incoming.length, 1);
  });

  it("leaves the inviter's list untouched when the invite is declined", async () => {
    await reset();
    await invite(U.aisha, U.bilal.email);
    const before = await invites(U.aisha);
    const [incoming] = (await invites(U.bilal)).incoming;
    assert.deepEqual(await respond(U.bilal, incoming.id, false), OK);

    assert.deepEqual(await invites(U.aisha), before, 'a decline is invisible to the inviter');
    assert.deepEqual((await invites(U.bilal)).incoming, [], 'and gone for the person who declined');
    assert.equal((await board(U.aisha)).entries.length, 1, 'no friendship was created');
  });

  it("leaves the inviter's list untouched when the invited account is deleted", async () => {
    await reset();
    const temp = { id: id(51), email: 'temp@gamefit.invalid' };
    await db.query(`insert into auth.users (id, email) values ($1, $2)`, [temp.id, temp.email]);
    await invite(U.aisha, temp.email);
    assert.equal((await invites(temp)).incoming.length, 1);
    const before = await invites(U.aisha);

    await db.query(`delete from auth.users where id = $1`, [temp.id]);
    assert.deepEqual(await invites(U.aisha), before);
    const [row] = await rows(db, `select invitee_id from public.friend_invites where invitee_email = $1`, [temp.email]);
    assert.equal(row.invitee_id, null, 'the link to the deleted account is erased');
  });

  it('stores an invite to an existing friend as a dead letter the friend never sees', async () => {
    await reset();
    await befriend(U.bilal, U.aisha); // Bilal invited Aisha; Aisha never learned his address
    assert.deepEqual(await invite(U.aisha, U.bilal.email), OK);
    assert.equal((await invites(U.aisha)).outgoing.length, 1, 'her list grows as for any address');
    assert.deepEqual((await invites(U.bilal)).incoming, []);
  });

  it('keeps a mirror invite in place when the other one is accepted', async () => {
    await reset();
    await invite(U.aisha, U.bilal.email);
    await invite(U.bilal, U.aisha.email);
    const before = (await invites(U.bilal)).outgoing;
    const [incoming] = (await invites(U.bilal)).incoming;
    await respond(U.bilal, incoming.id, true);

    assert.deepEqual((await invites(U.bilal)).outgoing, before, "Bilal's own invite still reads as pending");
    assert.deepEqual((await invites(U.aisha)).incoming, [], 'Aisha is not asked to accept a friend she has');
    assert.deepEqual((await invites(U.aisha)).outgoing, [], 'her accepted invite is gone');
    assert.equal((await board(U.aisha)).entries.length, 2);
  });

  it('answers "invite not found" identically for a real invite the caller may not touch and a made-up id', async () => {
    await reset();
    await invite(U.aisha, U.bilal.email);
    const [mine] = (await invites(U.aisha)).outgoing;
    const failures = [];
    for (const [who, inviteId] of [[U.aisha, mine.id], [U.chen, mine.id], [U.chen, id(98)]]) {
      for (const accept of [true, false]) {
        try {
          await respond(who, inviteId, accept);
          failures.push('accepted');
        } catch (e) {
          failures.push(e.message);
        }
      }
    }
    assert.deepEqual(new Set(failures), new Set(['invite not found']));
    assert.equal((await invites(U.bilal)).incoming.length, 1, 'the invite survived all of it');
    assert.equal((await board(U.aisha)).entries.length, 1);
  });

  it('lets only the inviter cancel, and says ok to everyone', async () => {
    await reset();
    await invite(U.aisha, U.bilal.email);
    const [mine] = (await invites(U.aisha)).outgoing;
    assert.deepEqual(await cancel(U.chen, mine.id), OK);
    assert.deepEqual(await cancel(U.bilal, mine.id), OK);
    assert.equal((await invites(U.aisha)).outgoing.length, 1, 'others cannot cancel it');
    assert.deepEqual(await cancel(U.aisha, mine.id), OK);
    assert.deepEqual(await invites(U.aisha), { incoming: [], outgoing: [] });
    assert.deepEqual((await invites(U.bilal)).incoming, []);
  });
});

// ------------------------------------------------------------ limits

describe('abuse limits are enforced by the database', () => {
  before(reset);

  it('rejects anything that is not a plausible email address', async () => {
    const bad = [
      '', '   ', 'bilal', 'a@b', '@gamefit.invalid', 'bilal@', 'bi lal@gamefit.invalid',
      'bilal@@gamefit.invalid', 'bilal@gamefit', 'a@b.c',
      `${'a'.repeat(250)}@gamefit.invalid`,
    ];
    for (const email of bad) {
      await assert.rejects(invite(U.aisha, email), /invalid email/, JSON.stringify(email));
    }
    await assert.rejects(call(U.aisha, 'public.invite_friend(null)'), /invalid email/);
    assert.deepEqual(await invites(U.aisha), { incoming: [], outgoing: [] });
    const [usage] = await rows(db, `select count(*)::integer as n from public.friend_invite_usage`);
    assert.equal(usage.n, 0, 'a rejected address is not counted as an attempt');
  });

  it('allows 20 attempts a day and refuses the 21st, cancelled or not', async () => {
    await reset();
    for (let i = 0; i < 20; i++) {
      assert.deepEqual(await invite(U.chen, `friend${i}@gamefit.invalid`), OK);
    }
    // Cancelling does not hand the attempts back.
    for (const row of (await invites(U.chen)).outgoing) await cancel(U.chen, row.id);
    assert.equal((await invites(U.chen)).outgoing.length, 0);
    await assert.rejects(invite(U.chen, 'one-more@gamefit.invalid'), /daily invite limit reached/);
    // Quiet no-ops are attempts too.
    await reset();
    for (let i = 0; i < 20; i++) await invite(U.chen, U.chen.email);
    await assert.rejects(invite(U.chen, U.chen.email), /daily invite limit reached/);
    // The limit is per player.
    assert.deepEqual(await invite(U.dana, U.chen.email), OK);
  });

  it('starts a new allowance on the next Dubai day', async () => {
    await reset();
    for (let i = 0; i < 20; i++) await invite(U.chen, U.chen.email);
    await db.exec(`update public.friend_invite_usage set day = day - 1`);
    assert.deepEqual(await invite(U.chen, U.dana.email), OK);
    const usage = await rows(db, `select attempts from public.friend_invite_usage where user_id = $1`, [U.chen.id]);
    assert.deepEqual(usage, [{ attempts: 1 }], "yesterday's row is cleaned up");
  });

  it('allows 20 pending invites and refuses the 21st', async () => {
    await reset();
    for (let i = 0; i < 20; i++) await invite(U.chen, `pending${i}@gamefit.invalid`);
    await db.exec(`delete from public.friend_invite_usage`); // a new day
    await assert.rejects(invite(U.chen, 'pending20@gamefit.invalid'), /too many pending invites/);
    const [first] = (await invites(U.chen)).outgoing;
    await cancel(U.chen, first.id);
    assert.deepEqual(await invite(U.chen, 'pending20@gamefit.invalid'), OK);
  });

  it('lets an invite lapse after 30 days for both people', async () => {
    await reset();
    await invite(U.aisha, U.bilal.email);
    const [incoming] = (await invites(U.bilal)).incoming;
    await db.exec(`update public.friend_invites set created_at = now() - interval '31 days'`);

    assert.deepEqual(await invites(U.aisha), { incoming: [], outgoing: [] });
    assert.deepEqual(await invites(U.bilal), { incoming: [], outgoing: [] });
    await assert.rejects(respond(U.bilal, incoming.id, true), /invite not found/);
    // The next invite clears the lapsed row, so the address can be invited again.
    assert.deepEqual(await invite(U.aisha, U.bilal.email), OK);
    assert.equal((await invites(U.bilal)).incoming.length, 1);
    const [n] = await rows(db, `select count(*)::integer as n from public.friend_invites`);
    assert.equal(n.n, 1);
  });

  it('returns at most 50 incoming invites, however many people send one', async () => {
    await reset();
    await db.exec(`
      insert into auth.users (id, email)
      select ('00000000-0000-4000-8000-' || lpad((2000 + g)::text, 12, '0'))::uuid,
             'sender' || g || '@gamefit.invalid'
        from generate_series(1, 60) g;
      insert into public.friend_invites (inviter_id, invitee_email, invitee_id)
      select u.id, '${U.dana.email}', '${U.dana.id}'
        from auth.users u where u.email like 'sender%';
    `);
    try {
      assert.equal((await invites(U.dana)).incoming.length, 50);
    } finally {
      await db.exec(`delete from auth.users where email like 'sender%'`);
    }
    assert.deepEqual((await invites(U.dana)).incoming, [], 'and they go when the senders do');
  });

  it('caps a friend list at 100', async () => {
    await reset();
    await db.exec(`
      insert into auth.users (id, email)
      select ('00000000-0000-4000-8000-' || lpad((1000 + g)::text, 12, '0'))::uuid,
             'crowd' || g || '@gamefit.invalid'
        from generate_series(1, 100) g;
      insert into public.friendships (user_a, user_b)
      select least('${U.dana.id}'::uuid, u.id), greatest('${U.dana.id}'::uuid, u.id)
        from auth.users u where u.email like 'crowd%';
    `);
    try {
      // Dana is full, whether she is the one accepting or the one who invited.
      await invite(U.aisha, U.dana.email);
      const [toDana] = (await invites(U.dana)).incoming;
      await assert.rejects(respond(U.dana, toDana.id, true), /friend list is full/);
      await invite(U.dana, U.bilal.email);
      const [toBilal] = (await invites(U.bilal)).incoming;
      await assert.rejects(respond(U.bilal, toBilal.id, true), /friend list is full/);
      assert.equal((await board(U.dana)).entries.length, 101);
    } finally {
      await db.exec(`delete from auth.users where email like 'crowd%'`);
    }
    const [left] = await rows(db, `select count(*)::integer as n from public.friendships`);
    assert.equal(left.n, 0, 'deleting the accounts removed their friendships');
  });
});

// ------------------------------------------------------------ the board

describe('the friends board', () => {
  before(async () => {
    await reset();
    await befriend(U.aisha, U.bilal);
    await befriend(U.chen, U.aisha);
  });

  it('exists only after acceptance', async () => {
    // Dana has an invite from Aisha she has not answered.
    await invite(U.aisha, U.dana.email);
    assert.deepEqual(names(await board(U.dana)), ['Dana L.']);
    assert.ok(!names(await board(U.aisha)).includes('Dana L.'));
  });

  it('shows the caller and their accepted friends, ranked among themselves', async () => {
    const b = await board(U.aisha);
    assert.deepEqual(b.entries.map((e) => [e.rank, e.display_name, e.total_xp]), [
      [1, 'Aisha K.', 900],
      [2, 'Chen W.', 700],
      [3, 'Bilal R.', 500],
    ]);
    assert.equal(b.me.display_name, 'Aisha K.');
    assert.equal(b.total_players, 3);
  });

  it("is each person's own circle: friends of friends are not included", async () => {
    // Bilal and Chen are both friends with Aisha, not with each other.
    assert.deepEqual(names(await board(U.bilal)), ['Aisha K.', 'Bilal R.']);
    assert.deepEqual(names(await board(U.chen)), ['Aisha K.', 'Chen W.']);
    assert.deepEqual(names(await board(U.fatima)), ['Fatima M.']);
  });

  it('returns exactly the fields of a global leaderboard entry, and no email anywhere', async () => {
    const friends = await board(U.aisha);
    const global = await call(U.aisha, `public.get_leaderboard('alltime', 50)`);
    const fields = ['avatar_config', 'avatar_tier', 'current_level', 'display_name',
      'equipped_kit', 'rank', 'total_xp', 'user_id'];
    for (const e of [...friends.entries, friends.me, ...global.entries, global.me]) {
      assert.deepEqual(Object.keys(e).sort(), fields);
    }
    assert.deepEqual(Object.keys(friends).sort(), Object.keys(global).sort());
    assert.doesNotMatch(JSON.stringify(friends), /@/);
    assert.doesNotMatch(JSON.stringify(global), /@/);
  });

  it('ranks by XP earned since Monday (Dubai) on the weekly scope', async () => {
    await db.query(
      `insert into public.workouts (user_id, exercise_type, duration_min, intensity_level,
              xp_earned, coins_earned, total_xp_after, level_before, level_after, streak_count, created_at)
       values ($1, 'Running', 30, 'Medium', 40, 4, 540, 1, 1, 1, now()),
              ($1, 'Running', 30, 'Medium', 25, 2, 565, 1, 1, 1, now()),
              ($2, 'Running', 30, 'Medium', 999, 9, 999, 1, 1, 1, now() - interval '8 days')`,
      [U.bilal.id, U.aisha.id],
    );
    const b = await board(U.aisha, 'weekly');
    assert.deepEqual(b.entries.map((e) => [e.rank, e.display_name, e.total_xp]), [
      [1, 'Bilal R.', 65],
      [2, 'Aisha K.', 0],
      [2, 'Chen W.', 0],
    ]);
    await db.exec(`delete from public.workouts`);
  });

  it('lets either friend end the friendship, for both of them', async () => {
    assert.deepEqual(await unfriend(U.bilal, U.aisha), OK);
    assert.deepEqual(names(await board(U.bilal)), ['Bilal R.']);
    assert.deepEqual(names(await board(U.aisha)), ['Aisha K.', 'Chen W.']);
    assert.deepEqual(await unfriend(U.aisha, U.chen), OK);
    assert.deepEqual(names(await board(U.chen)), ['Chen W.']);
  });

  it('says ok when asked to remove someone who is not a friend, and removes nothing', async () => {
    await befriend(U.aisha, U.bilal);
    assert.deepEqual(await unfriend(U.chen, U.aisha), OK);
    assert.deepEqual(await unfriend(U.chen, { id: id(97) }), OK);
    assert.deepEqual(await call(U.chen, 'public.remove_friend(null)'), OK);
    assert.equal((await board(U.aisha)).entries.length, 2, "a stranger cannot break someone else's friendship");
  });
});

// ------------------------------------------------------------ output trimming

describe('what a board says about a player', () => {
  const name = async (first, last, full) =>
    (await rows(db, `select public.leaderboard_display_name($1, $2, $3) as n`, [first, last, full]))[0].n;
  const avatar = async (config) =>
    (await rows(db, `select public.leaderboard_avatar($1::jsonb) as a`, [JSON.stringify(config)]))[0].a;

  it('shortens every name to first name plus last initial', async () => {
    assert.equal(await name('Aisha', 'Khan', 'ignored'), 'Aisha K.');
    assert.equal(await name('  Aisha  ', null, null), 'Aisha');
    assert.equal(await name('Mary Jane', 'van der Berg', null), 'Mary Jane v.');
  });

  it('shortens full_name the same way when there is no first name', async () => {
    // The old fallback returned full_name whole.
    assert.equal(await name(null, null, 'Fatima Zahra Al Mansoori'), 'Fatima M.');
    assert.equal(await name('', '', '  Omar   Haddad '), 'Omar H.');
    assert.equal(await name('', 'Haddad', 'Omar Something'), 'Omar H.');
    assert.equal(await name(null, null, 'Cher'), 'Cher');
    assert.equal(await name(null, 'Haddad', null), 'H.');
  });

  it('never falls back to an email address or an empty string', async () => {
    assert.equal(await name(null, null, 'someone@gamefit.invalid'), 'Athlete');
    assert.equal(await name(null, null, null), 'Athlete');
    assert.equal(await name('  ', ' ', '   '), 'Athlete');
  });

  it('caps the length whatever is stored', async () => {
    const long = await name('A'.repeat(500), 'B'.repeat(500), null);
    assert.equal(long, `${'A'.repeat(20)} B.`);
    assert.ok((await name(null, null, 'C'.repeat(5000))).length <= 23);
  });

  it('applies both rules on the global board', async () => {
    // 100 characters: the longest first name a profile may hold since 20261211120001.
    await db.query(`update public.profiles set first_name = $2 where id = $1`, [U.dana.id, 'D'.repeat(100)]);
    const global = await call(U.aisha, `public.get_leaderboard('alltime', 50)`);
    const byId = Object.fromEntries(global.entries.map((e) => [e.user_id, e.display_name]));
    assert.equal(byId[U.fatima.id], 'Fatima M.');
    assert.equal(byId[U.dana.id], `${'D'.repeat(20)} L.`);
    await db.query(`update public.profiles set first_name = 'Dana' where id = $1`, [U.dana.id]);
  });

  it('returns only the avatar keys the client draws from', async () => {
    const stored = {
      version: 3, class: 'mage', body: 'female', skin_tone: 'tan', hair: 'bob_black', athlete: 'x',
      note: 'private', nested: { a: 1 }, blob: 'z'.repeat(100000),
    };
    assert.deepEqual(await avatar(stored), { version: 3, class: 'mage', body: 'female', athlete: 'x' });
    assert.deepEqual(await avatar({ class: 'k'.repeat(33), body: 7, version: '3', athlete: null }), {});
    assert.deepEqual(await avatar([1, 2, 3]), {});
    assert.deepEqual(await avatar('text'), {});
    assert.deepEqual(await avatar(null), {});
  });

  it('picks the same athlete from the trimmed config as from the full one', async () => {
    // What the leaderboard renders is athleteForConfig(normalizeAvatarConfig(cfg)).
    const configs = [
      { version: 3, class: 'archer', body: 'female', skin_tone: 'umber', hair: 'braid_brown' },
      { version: 3, class: 'knight', body: 'male', skin_tone: 'tan', hair: 'short_black', athlete: 'nope' },
      { version: 2, class: 'ninja', skin_tone: 'tan', hair: 'fade_black' },
      { gender: 'female', skin: 'dark', outfit: 'purple', hair: 'black' },
      { gender: 'male', outfit: 'green' },
      {},
    ];
    for (const a of ['warrior', 'mage', 'archer', 'knight', 'ninja']) {
      for (const body of ['male', 'female']) {
        const picked = athleteForConfig({ class: a, body });
        configs.push({ version: 3, class: a, body, skin_tone: 'tan', hair: 'short_black', athlete: picked.id });
      }
    }
    for (const cfg of configs) {
      const full = athleteForConfig(normalizeAvatarConfig(cfg)).id;
      const trimmed = athleteForConfig(normalizeAvatarConfig(await avatar(cfg))).id;
      assert.equal(trimmed, full, JSON.stringify(cfg));
    }
  });

  it('carries the trimmed avatar on both boards', async () => {
    await db.query(`update public.profiles set avatar_config = $2::jsonb where id = $1`, [
      U.aisha.id,
      JSON.stringify({ version: 3, class: 'mage', body: 'female', hair: 'bob_black', secret: 'x'.repeat(5000) }),
    ]);
    const expected = { version: 3, class: 'mage', body: 'female' };
    assert.deepEqual((await board(U.aisha)).me.avatar_config, expected);
    assert.deepEqual((await call(U.aisha, `public.get_leaderboard('alltime', 50)`)).me.avatar_config, expected);
  });
});

// ------------------------------------------------------------ account deletion

describe('deleting an account', () => {
  it('removes every invite, friendship and usage row tied to it', async () => {
    await reset();
    const gone = { id: id(60), email: 'gone@gamefit.invalid', first: 'Gone' };
    await db.query(`insert into auth.users (id, email) values ($1, $2)`, [gone.id, gone.email]);
    await db.query(`update public.profiles set first_name = 'Gone', last_name = 'Soon' where id = $1`, [gone.id]);

    await befriend(gone, U.aisha); //        a friendship
    await invite(gone, U.bilal.email); //    an invite sent
    await invite(U.chen, gone.email); //     an invite received
    assert.equal((await invites(U.bilal)).incoming.length, 1);
    assert.equal((await board(U.aisha)).entries.length, 2);

    // What the delete-account Edge Function does: delete the auth user.
    await db.query(`delete from auth.users where id = $1`, [gone.id]);

    const [left] = await rows(
      db,
      `select (select count(*) from public.friendships where $1 in (user_a, user_b))::integer as friendships,
              (select count(*) from public.friend_invites where inviter_id = $1 or invitee_id = $1)::integer as invites,
              (select count(*) from public.friend_invite_usage where user_id = $1)::integer as usage`,
      [gone.id],
    );
    assert.deepEqual(left, { friendships: 0, invites: 0, usage: 0 });
    assert.deepEqual((await invites(U.bilal)).incoming, [], 'the invite they sent is gone');
    assert.deepEqual(names(await board(U.aisha)), ['Aisha K.'], 'they are off their friend\'s board');
    assert.equal((await invites(U.chen)).outgoing.length, 1, "Chen's own pending row is unchanged");
  });
});
