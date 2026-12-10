// The held migrations of 11 December 2026, run against the real migration
// files in PGlite (pg-harness.mjs), each statement as the API role that would
// send it:
//
//   20261211120001_quotas.sql                  profile size limits, the image_url
//                                              limit, daily row limits on meal_logs
//                                              and coach_feedback, the meal-photo
//                                              upload rule
//   20261211120002_friend_blocks.sql           a decline blocks the inviter; the
//                                              friend-limit lock
//   20261211120003_log_pr_lock_and_grants.sql  the PR-limit lock; no anon EXECUTE
//   20261211120004_strava_throttle.sql         consume_strava_call()
//   20261211120005_revoke_table_extras.sql     no TRUNCATE, REFERENCES or TRIGGER
//
// What this cannot show. PGlite is one connection, so two requests never run
// at the same moment here: for the three lock changes, the tests check where
// each lock sits in its function and that the limits still hold one call at
// a time, but they do not reproduce the race. The Storage API is not run: the
// upload rule is checked as the INSERT on storage.objects that the Storage API
// makes as the signed-in user. The strava-auth side of the Strava limit is in
// audit-edge-2026-12-10.test.ts, section 7.
//
// Run with: npm run test:unit
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDatabase, rows, asRole } from './pg-harness.mjs';

const DENIED = /permission denied/;
const RLS = /row-level security/;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// One person per scenario, so no test depends on what another left behind.
const NAMES = [
  'ali', 'bea', 'cem', 'dev', 'eda', 'fin', 'gul', 'hal', 'ivy', 'jan', 'kim',
  'lea', 'max', 'ned', 'oya', 'pia', 'ray', 'sam', 'tom',
];
const U = Object.fromEntries(NAMES.map((name, i) => [name, {
  id: id(301 + i), email: `${name}@gamefit.invalid`, first: name[0].toUpperCase() + name.slice(1),
}]));
const NOBODY = 'nobody@gamefit.invalid'; // never registered

let db;
const as = (u, sql, params = []) => asRole(db, 'authenticated', u.id, () => rows(db, sql, params));
const asAnon = (sql, params = []) => asRole(db, 'anon', null, () => rows(db, sql, params));
const asService = (sql, params = []) => asRole(db, 'service_role', null, () => rows(db, sql, params));
/** A function called as a signed-in player; returns its single result. */
const call = async (u, sql, params = []) => (await as(u, `select ${sql} as r`, params))[0].r;
const count = async (sql, params = []) => Number((await rows(db, `select count(*) as n from ${sql}`, params))[0].n);
/** The first moment of today in Dubai, as log_workout and the new limits compute it. */
const DAY_START = `(public.dubai_today()::timestamp at time zone 'Asia/Dubai')`;

/** The error a statement raised, for checking its SQLSTATE as well as its message. */
async function failure(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  assert.fail('the statement was expected to fail');
}

before(async () => {
  db = await createDatabase();
  // As in the hosted project (and in authz-matrix.test.mjs): the storage
  // schema grants table privileges to every API role and leaves the decision
  // to row-level security.
  await db.exec(`
    grant usage on schema storage to anon, authenticated, service_role;
    grant all on storage.objects to anon, authenticated, service_role;
  `);
  for (const u of Object.values(U)) {
    // The sign-up trigger creates the profile, as a real sign-up does.
    await db.query('insert into auth.users (id, email) values ($1, $2)', [u.id, u.email]);
    await db.query('update public.profiles set first_name = $2, onboarding_complete = true where id = $1', [u.id, u.first]);
  }
});

after(async () => {
  await db?.close();
});

// ================================================================ 1. profile sizes

describe('20261211120001: the profile columns a user may write have size limits', () => {
  const update = (u, set, params = []) =>
    as(u, `update public.profiles set ${set} where id = $1 returning id`, [u.id, ...params]);
  const CHECK = (name) => new RegExp(`violates check constraint "${name}"`);

  it('accepts what the app writes', async () => {
    // Names: at most 50 (validation.js, signupProfile.js). Goals and levels:
    // fixed options, the longest 24 characters. avatar_config: configForAthlete().
    const written = await update(
      U.ali,
      `first_name = $2, last_name = $3, fitness_goal = $4, fitness_level = $5,
       avatar_config = $6::jsonb, connected_apps = '{strava}'`,
      ['A'.repeat(50), 'B'.repeat(50), 'Lose weight and get lean', 'Intermediate',
        JSON.stringify({ version: 3, class: 'knight', body: 'female', skin_tone: 'umber', hair: 'braid_brown', athlete: 'knight_f_2' })],
    );
    assert.equal(written.length, 1);
    await update(U.ali, `connected_apps = '{}'`);
  });

  for (const column of ['first_name', 'last_name', 'fitness_goal', 'fitness_level']) {
    it(`${column}: 100 characters accepted, 101 refused`, async () => {
      await update(U.ali, `${column} = $2`, ['x'.repeat(100)]);
      await assert.rejects(update(U.ali, `${column} = $2`, ['y'.repeat(101)]), CHECK(`profiles_${column}_length`));
      const [p] = await rows(db, `select ${column} as v from public.profiles where id = $1`, [U.ali.id]);
      assert.equal(p.v, 'x'.repeat(100));
    });
  }

  it('avatar_config: 8192 bytes as text accepted, 8193 refused', async () => {
    // {"k": "..."} as Postgres prints it is the padding plus 9 bytes.
    const sized = (bytes) => JSON.stringify({ k: 'x'.repeat(bytes - 9) });
    const [{ len }] = await rows(db, 'select octet_length($1::jsonb::text) as len', [sized(8192)]);
    assert.equal(len, 8192);
    await update(U.ali, 'avatar_config = $2::jsonb', [sized(8192)]);
    await assert.rejects(update(U.ali, 'avatar_config = $2::jsonb', [sized(8193)]), CHECK('profiles_avatar_config_size'));
  });

  it('connected_apps: 20 entries and 1000 characters accepted, more refused', async () => {
    const CAP = CHECK('profiles_connected_apps_size');
    await update(U.ali, `connected_apps = array(select 'app' || g from generate_series(1, 20) g)`);
    await assert.rejects(update(U.ali, `connected_apps = array(select 'app' || g from generate_series(1, 21) g)`), CAP);
    // 499 + the comma + 500 = 1000 characters.
    await update(U.ali, `connected_apps = array[repeat('a', 499), repeat('b', 500)]`);
    await assert.rejects(update(U.ali, `connected_apps = array[repeat('a', 500), repeat('b', 500)]`), CAP);
  });

  it('meal_logs.image_url: 2048 characters accepted, 2049 refused', async () => {
    const meal = (url) => as(U.ali, `insert into public.meal_logs (meal_name, calories, image_url) values ('Lunch', 500, $1) returning id`, [url]);
    assert.equal((await meal('u'.repeat(2048))).length, 1);
    await assert.rejects(meal('u'.repeat(2049)), CHECK('meal_logs_image_url_length'));
  });

  it('the pre-apply query in the migration runs, and finds a row over a limit', async () => {
    const text = readFileSync(new URL('../../supabase/migrations/20261211120001_quotas.sql', import.meta.url), 'utf8');
    const lines = text.split(/\r?\n/);
    const start = lines.findIndex((l) => /^--\s+select\s*$/.test(l));
    const end = lines.findIndex((l, i) => i > start && /;\s*$/.test(l));
    assert.ok(start > 0 && end > start, 'the query is in the header comment');
    const sql = lines.slice(start, end + 1).map((l) => l.replace(/^--/, '')).join('\n');

    const [ok] = await rows(db, sql);
    for (const k of Object.keys(ok).filter((key) => /^c[1-8]_/.test(key))) assert.equal(Number(ok[k]), 0, k);
    assert.equal(ok.c9_owner_reads_objects, true);
    assert.equal(ok.c10_owner_bypasses_rls, true);

    // A row stored before the limit existed is what the query is for.
    await db.exec('begin');
    try {
      await db.exec('alter table public.profiles drop constraint profiles_first_name_length');
      await db.query(`update public.profiles set first_name = repeat('z', 101) where id = $1`, [U.tom.id]);
      const [over] = await rows(db, sql);
      assert.equal(Number(over.c1_first_name_over), 1);
    } finally {
      await db.exec('rollback');
    }
    assert.equal(await count(`pg_constraint where conname = 'profiles_first_name_length'`), 1);
  });
});

// ================================================================ 2. daily rows

describe('20261211120001: at most 100 meal logs and 200 coach ratings per user per Dubai day', () => {
  const MEALS = /daily meal log limit reached \(100 per day\)/;
  const meals = (u, n, createdAt = null) =>
    as(u, createdAt
      ? `insert into public.meal_logs (meal_name, calories, created_at)
         select 'Meal ' || g, 300, ${createdAt} from generate_series(1, ${n}) g returning created_at`
      : `insert into public.meal_logs (meal_name, calories)
         select 'Meal ' || g, 300 from generate_series(1, ${n}) g returning created_at`);
  const mealsOf = (u) => count('public.meal_logs where user_id = $1', [u.id]);

  it('the 101st meal of the day is refused with P0001 and a plain message, even inside one statement', async () => {
    // 101 rows in one request: each row counts the ones before it.
    await assert.rejects(meals(U.bea, 101), MEALS);
    assert.equal(await mealsOf(U.bea), 0, 'nothing of the refused statement is stored');

    assert.equal((await meals(U.bea, 100)).length, 100);
    const err = await failure(meals(U.bea, 1));
    assert.match(err.message, MEALS);
    assert.equal(err.code, 'P0001');
    assert.equal(await mealsOf(U.bea), 100);
    // Someone else's day is their own.
    assert.equal((await meals(U.cem, 1)).length, 1);
  });

  it('a client cannot date a meal out of today, on insert or on update', async () => {
    await assert.rejects(meals(U.bea, 1, `now() - interval '2 days'`), MEALS);

    const [stored] = await meals(U.cem, 1, `'2020-01-01T00:00:00Z'`);
    const [{ today }] = await rows(db, `select $1::timestamptz >= ${DAY_START} as today`, [stored.created_at]);
    assert.equal(today, true, 'a client-sent created_at is replaced by the time of the insert');

    const changed = await as(U.cem, `update public.meal_logs set created_at = '2020-01-01T00:00:00Z', meal_name = 'Renamed'
                                      where user_id = $1 returning created_at, meal_name`, [U.cem.id]);
    assert.ok(changed.length > 0);
    for (const r of changed) {
      assert.equal(r.meal_name, 'Renamed', 'the rest of the update applies');
      assert.ok(new Date(r.created_at).getUTCFullYear() > 2020, 'created_at keeps its stored value');
    }
  });

  it('meals from earlier Dubai days do not count; the service role keeps its timestamps and the same limit', async () => {
    const yesterday = `${DAY_START} - interval '1 second'`;
    assert.equal((await asService(
      `insert into public.meal_logs (user_id, meal_name, calories, created_at)
       select $1, 'Old ' || g, 300, ${yesterday} from generate_series(1, 100) g returning created_at`, [U.dev.id])).length, 100);
    assert.equal(await count(`public.meal_logs where user_id = $1 and created_at < ${DAY_START}`, [U.dev.id]), 100);

    assert.equal((await meals(U.dev, 100)).length, 100);
    await assert.rejects(meals(U.dev, 1), MEALS);
    await assert.rejects(asService(`insert into public.meal_logs (user_id, meal_name, calories) values ($1, 'One more', 1)`, [U.dev.id]), MEALS);
  });

  it('the 201st coach rating of the day is refused', async () => {
    const rate = (n) => as(U.eda, `insert into public.coach_feedback (request_type, rating)
                                   select 'chat', 'just_right' from generate_series(1, ${n}) returning id`);
    assert.equal((await rate(200)).length, 200);
    const err = await failure(rate(1));
    assert.match(err.message, /daily coach feedback limit reached \(200 per day\)/);
    assert.equal(err.code, 'P0001');
  });

  it('the trigger functions run as the caller, pin their search path, and no API role may call them', async () => {
    const fns = await rows(db, `
      select p.proname, p.prosecdef, p.proconfig,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated
        from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname in ('limit_daily_inserts', 'keep_client_created_at')
       order by p.proname`);
    assert.deepEqual(fns.map((f) => [f.proname, f.prosecdef, f.proconfig, f.anon, f.authenticated]), [
      ['keep_client_created_at', false, ['search_path=public, pg_temp'], false, false],
      ['limit_daily_inserts', false, ['search_path=public, pg_temp'], false, false],
    ]);
  });
});

// ================================================================ 3. meal-photo uploads

describe('20261211120001: a meal photo is one file in the own folder, 60 a day and 2000 in all', () => {
  const BUCKET = 'meal-photos';
  const upload = (u, name) =>
    as(u, `insert into storage.objects (bucket_id, name) values ('${BUCKET}', $1) returning name`, [name]);
  /** Objects written directly (as the owner), as if uploaded earlier. */
  const seed = (u, n, createdAt = 'now()') =>
    db.query(`insert into storage.objects (bucket_id, name, created_at)
              select '${BUCKET}', $1 || '/seed-' || g || '.jpg', ${createdAt} from generate_series(1, ${n}) g`, [u.id]);
  const allowed = (u) => call(u, 'public.meal_photo_upload_allowed()');
  const objectsOf = (u) => count(`storage.objects where bucket_id = '${BUCKET}' and name like $1`, [`${u.id}/%`]);

  it('accepts the name the app uploads, <own id>/<epoch ms>.jpg, and any file name meal-path.ts accepts', async () => {
    assert.deepEqual(await upload(U.fin, `${U.fin.id}/1765440000000.jpg`), [{ name: `${U.fin.id}/1765440000000.jpg` }]);
    await upload(U.fin, `${U.fin.id}/Meal_2026-12-11.v2.webp`);
    await upload(U.fin, `${U.fin.id}/${'a'.repeat(255)}`);
  });

  it('refuses a nested path, a bad file name, or anyone else\'s folder', async () => {
    const own = U.fin.id;
    for (const name of [
      `${own}/nested/photo.jpg`, `${own}/a/b/c.jpg`, `${own}/`, own, `/${own}/photo.jpg`,
      `${own}/.hidden.jpg`, `${own}/-photo.jpg`, `${own}/a..b.jpg`, `${own}/..`, `${own}/photo name.jpg`,
      `${own}/${'a'.repeat(256)}`, `${own}x/photo.jpg`, `x${own}/photo.jpg`, `${U.gul.id}/photo.jpg`,
    ]) {
      await assert.rejects(upload(U.fin, name), RLS, name);
    }
    await assert.rejects(
      as(U.fin, `insert into storage.objects (bucket_id, name) values ('other-bucket', $1)`, [`${own}/photo.jpg`]), RLS);
    await assert.rejects(asAnon(`insert into storage.objects (bucket_id, name) values ('${BUCKET}', $1)`, [`${own}/anon.jpg`]), RLS);
    assert.equal(await objectsOf(U.fin), 3, 'only the three accepted uploads exist');
  });

  it('allows 60 uploads per Dubai day and refuses the 61st', async () => {
    await seed(U.gul, 59);
    assert.equal(await allowed(U.gul), true);
    await upload(U.gul, `${U.gul.id}/sixtieth.jpg`);
    assert.equal(await allowed(U.gul), false);
    await assert.rejects(upload(U.gul, `${U.gul.id}/sixty-first.jpg`), RLS);
  });

  it('counts each row of a many-row insert against the rows before it', async () => {
    const many = (n) => as(U.hal, `insert into storage.objects (bucket_id, name)
                                   select '${BUCKET}', $1 || '/' || g || '.jpg' from generate_series(1, ${n}) g`, [U.hal.id]);
    await assert.rejects(many(61), RLS);
    assert.equal(await objectsOf(U.hal), 0);
    await many(60);
    assert.equal(await objectsOf(U.hal), 60);
  });

  it('photos from earlier Dubai days count toward the total of 2000, not toward the day', async () => {
    await seed(U.ivy, 1999, `${DAY_START} - interval '1 hour'`);
    assert.equal(await allowed(U.ivy), true);
    await upload(U.ivy, `${U.ivy.id}/today.jpg`);
    assert.equal(await allowed(U.ivy), false, 'one today, 2000 in all');
    await assert.rejects(upload(U.ivy, `${U.ivy.id}/one-more.jpg`), RLS);
  });

  it('a nested photo from before this migration still counts, and its owner can still read and delete it', async () => {
    const legacy = `${U.jan.id}/old/legacy.jpg`;
    await db.query(`insert into storage.objects (bucket_id, name) values ('${BUCKET}', $1)`, [legacy]);
    await seed(U.jan, 59);
    assert.equal(await allowed(U.jan), false, 'the nested object is one of the 60');
    assert.equal((await as(U.jan, 'select name from storage.objects where name = $1', [legacy])).length, 1);
    assert.equal((await as(U.jan, 'delete from storage.objects where name = $1 returning name', [legacy])).length, 1);
    assert.equal(await allowed(U.jan), true);
  });

  it('the count function takes no argument, answers only for the caller, and anon cannot call it', async () => {
    const [fn] = await rows(db, `
      select pg_get_function_identity_arguments(p.oid) as args, p.prosecdef, p.provolatile, p.proconfig,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated
        from pg_proc p where p.oid = 'public.meal_photo_upload_allowed'::regproc`);
    assert.deepEqual(
      { ...fn, proconfig: [...fn.proconfig].sort() },
      { args: '', prosecdef: true, provolatile: 'v', proconfig: ['row_security=off', 'search_path=public, pg_temp'], anon: false, authenticated: true },
    );
    assert.equal(await allowed(U.gul), false, 'gul is at the daily cap');
    assert.equal(await allowed(U.kim), true, 'kim has uploaded nothing');
    await assert.rejects(asAnon('select public.meal_photo_upload_allowed()'), DENIED);
  });
});

// ================================================================ 4. friend blocks

describe('20261211120002: declining an invite blocks the inviter until the decliner invites back', () => {
  const invite = (u, email) => call(u, 'public.invite_friend($1)', [email]);
  const invites = (u) => call(u, 'public.get_friend_invites()');
  const respond = (u, inviteId, accept) =>
    call(u, 'public.respond_to_friend_invite($1::uuid, $2::boolean)', [inviteId, accept]);
  const cancel = (u, inviteId) => call(u, 'public.cancel_friend_invite($1::uuid)', [inviteId]);
  const blocks = () => rows(db, 'select blocker, blocked from public.friend_blocks order by blocker, blocked');
  const outgoingTo = async (u, email) => (await invites(u)).outgoing.find((i) => i.email === email);
  const { lea, max, ned, oya, pia } = U;

  it('a decline stores a block from the decliner to the inviter', async () => {
    await invite(lea, max.email);
    const [incoming] = (await invites(max)).incoming;
    assert.deepEqual(await respond(max, incoming.id, false), { ok: true });
    assert.deepEqual(await blocks(), [{ blocker: max.id, blocked: lea.id }]);
    assert.deepEqual((await invites(max)).incoming, []);
  });

  it('a new invite from the blocked person is a dead letter, answered exactly like an address with no account', async () => {
    await cancel(lea, (await outgoingTo(lea, max.email)).id);
    const toBlocker = await invite(lea, max.email);
    const toNobody = await invite(lea, NOBODY);
    const toStranger = await invite(lea, ned.email);
    assert.deepEqual(toBlocker, { ok: true });
    assert.deepEqual(toNobody, toBlocker);
    assert.deepEqual(toStranger, toBlocker);

    assert.deepEqual((await invites(max)).incoming, [], 'the blocker never sees it');
    assert.equal((await invites(ned)).incoming.length, 1, 'a stranger does');
    // The inviter's list shows all three the same way.
    const out = (await invites(lea)).outgoing;
    assert.deepEqual(out.map((i) => i.email).sort(), [max.email, NOBODY, ned.email].sort());
    assert.ok(out.every((i) => isDeepKeys(i, ['created_at', 'email', 'id'])));
    const [stored] = await rows(db, 'select invitee_id from public.friend_invites where inviter_id = $1 and invitee_email = $2', [lea.id, max.email]);
    assert.equal(stored.invitee_id, null);
  });

  it('the block outlasts the 30-day lapse of the dead invite', async () => {
    await db.query(`update public.friend_invites set created_at = now() - interval '31 days' where inviter_id = $1 and invitee_email = $2`,
      [lea.id, max.email]);
    await invite(lea, max.email);
    assert.deepEqual((await invites(max)).incoming, []);
  });

  it('when the decliner invites the person they blocked, the block ends and the invite is delivered', async () => {
    await invite(max, lea.email);
    assert.deepEqual(await blocks(), []);
    const [incoming] = (await invites(lea)).incoming;
    assert.ok(incoming, 'the invite reached the person who had been blocked');
    await respond(lea, incoming.id, true);
    assert.equal(await count('public.friendships where user_a = least($1::uuid, $2::uuid) and user_b = greatest($1::uuid, $2::uuid)', [lea.id, max.id]), 1);
  });

  it('inviting ends only the inviter\'s own block; a block the other person holds stays', async () => {
    // Each invites the other, and each declines the other's invite.
    await invite(oya, pia.email);
    await invite(pia, oya.email);
    await respond(pia, (await invites(pia)).incoming[0].id, false);
    await respond(oya, (await invites(oya)).incoming[0].id, false);
    const mutual = (await blocks()).filter((b) => [oya.id, pia.id].includes(b.blocker));
    assert.equal(mutual.length, 2);

    await cancel(oya, (await outgoingTo(oya, pia.email)).id);
    await invite(oya, pia.email);
    assert.deepEqual((await blocks()).filter((b) => [oya.id, pia.id].includes(b.blocker)), [{ blocker: pia.id, blocked: oya.id }]);
    assert.deepEqual((await invites(pia)).incoming, [], 'pia still blocks oya');
  });

  it('friend_blocks: row-level security on, no policies, and no client privilege at all', async () => {
    const [t] = await rows(db, `select c.relrowsecurity as rls,
                                       (select count(*)::int from pg_policies where tablename = 'friend_blocks') as policies
                                  from pg_class c where c.oid = 'public.friend_blocks'::regclass`);
    assert.deepEqual(t, { rls: true, policies: 0 });
    for (const run of [(sql) => as(lea, sql), asAnon]) {
      for (const sql of [
        'select * from public.friend_blocks',
        `insert into public.friend_blocks (blocker, blocked) values ('${lea.id}', '${ned.id}')`,
        `delete from public.friend_blocks where blocked = '${lea.id}'`,
      ]) {
        await assert.rejects(run(sql), DENIED, sql);
      }
    }
  });
});

/** True when the object has exactly these keys. */
function isDeepKeys(obj, keys) {
  return JSON.stringify(Object.keys(obj).sort()) === JSON.stringify([...keys].sort());
}

// ================================================================ 5. locks

describe('20261211120002 and 20261211120003: the friend limit and the PR limit lock before they count', () => {
  const source = async (name) => (await rows(db, 'select prosrc from pg_proc where proname = $1', [name]))[0].prosrc;
  const at = (src, pattern) => {
    const i = src.search(pattern);
    assert.ok(i >= 0, `${pattern} is in the function`);
    return i;
  };

  it('log_pr locks the caller\'s profile before counting the day\'s records', async () => {
    const src = await source('log_pr');
    assert.ok(at(src, /perform 1 from profiles where id = v_user for update;/) < at(src, /daily PR limit reached/));
  });

  it('log_pr still allows 20 records in 24 hours and refuses the 21st', async () => {
    for (let i = 1; i <= 20; i++) {
      await call(U.ray, 'public.log_pr($1, $2, $3)', ['Deadlift', 100 + i, 5]);
    }
    const err = await failure(call(U.ray, 'public.log_pr($1, $2, $3)', ['Deadlift', 200, 5]));
    assert.match(err.message, /daily PR limit reached \(20 per day\)/);
    assert.equal(err.code, 'P0001');
  });

  it('respond_to_friend_invite locks both profiles in uuid order, then the invite rows, then counts', async () => {
    const src = await source('respond_to_friend_invite');
    const profiles = at(src, /from profiles p\s+where p\.id in \(v_user_id, v_inviter\)\s+order by p\.id\s+for update;/);
    const inviteRows = at(src, /from friend_invites i\s+where \(i\.id = p_invite_id and i\.invitee_id = v_user_id\)[\s\S]*?for update;/);
    assert.ok(profiles < inviteRows, 'profiles before invite rows');
    assert.ok(inviteRows < at(src, /friend list is full/), 'both before the friend count');
  });

  it('invite_friend takes its locks in the same order: the caller\'s profile, then invite rows', async () => {
    const src = await source('invite_friend');
    assert.ok(at(src, /perform 1 from profiles where id = v_user_id for update;/) < at(src, /delete from friend_invites/));
  });
});

// ================================================================ 6. log_pr grants

describe('20261211120003: log_pr is executable by signed-in users only', () => {
  it('authenticated may execute it; anon and PUBLIC may not', async () => {
    const [g] = await rows(db, `
      select has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as public_grant
        from pg_proc p where p.oid = 'public.log_pr(text, numeric, integer, date)'::regprocedure`);
    assert.deepEqual(g, { anon: false, authenticated: true, public_grant: false });
    await assert.rejects(asAnon(`select public.log_pr('Deadlift', 100, 5)`), DENIED);
  });
});

// ================================================================ 7. table privileges

describe('20261211120005: no TRUNCATE, REFERENCES or TRIGGER for anon or authenticated', () => {
  it('holds for every table in public, including the two added on 11 December', async () => {
    const tables = (await rows(db, `select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`))
      .map((r) => r.relname);
    assert.ok(tables.includes('friend_blocks') && tables.includes('strava_api_calls') && tables.length > 15);
    const held = await rows(db, `
      select c.relname, r.role, p.priv
        from pg_class c
       cross join (values ('anon'), ('authenticated')) r(role)
       cross join (values ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
         and has_table_privilege(r.role, c.oid, p.priv)`);
    assert.deepEqual(held, []);
    await assert.rejects(as(U.ali, 'truncate public.meal_logs'), DENIED);
  });

  it('leaves the privileges PostgREST uses, and the service role, as they were', async () => {
    const [p] = await rows(db, `
      select has_table_privilege('authenticated', 'public.meal_logs', 'SELECT, INSERT, UPDATE, DELETE') as client,
             has_table_privilege('service_role', 'public.meal_logs', 'TRUNCATE') as service`);
    assert.deepEqual(p, { client: true, service: true });
  });
});

// ================================================================ 8. Strava calls

describe('20261211120004: at most 10 Strava calls per user in any 15 minutes', () => {
  const take = async (userId) => (await asService('select public.consume_strava_call($1) as r', [userId]))[0].r;
  const stored = (u) => count('public.strava_api_calls where user_id = $1', [u.id]);

  it('allows 10, refuses the 11th, and stores nothing for a refused call', async () => {
    for (let i = 1; i <= 10; i++) assert.equal(await take(U.sam.id), true, `call ${i}`);
    assert.equal(await take(U.sam.id), false);
    assert.equal(await stored(U.sam), 10);
    assert.equal(await take(U.tom.id), true, 'another user has their own 10');
  });

  it('forgets calls older than 15 minutes and deletes them; calls 14 minutes old still count', async () => {
    await db.query(`update public.strava_api_calls set called_at = now() - interval '16 minutes' where user_id = $1`, [U.sam.id]);
    assert.equal(await take(U.sam.id), true);
    assert.equal(await stored(U.sam), 1);
    await db.query(`insert into public.strava_api_calls (user_id, called_at)
                    select $1, now() - interval '14 minutes' from generate_series(1, 9)`, [U.sam.id]);
    assert.equal(await take(U.sam.id), false);
  });

  it('refuses a missing user id', async () => {
    await assert.rejects(take(null), /user id required/);
  });

  it('only the service role can call it, and no client role can touch the table', async () => {
    for (const run of [(sql, params) => as(U.sam, sql, params), asAnon]) {
      await assert.rejects(run('select public.consume_strava_call($1)', [U.sam.id]), DENIED);
      await assert.rejects(run('select * from public.strava_api_calls'), DENIED);
      await assert.rejects(run(`insert into public.strava_api_calls (user_id) values ('${U.sam.id}')`), DENIED);
    }
    const [g] = await rows(db, `
      select p.prosecdef, p.proconfig,
             has_function_privilege('service_role', p.oid, 'execute') as service,
             exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as public_grant
        from pg_proc p where p.oid = 'public.consume_strava_call(uuid)'::regprocedure`);
    assert.deepEqual(g, { prosecdef: true, proconfig: ['search_path=public, pg_temp'], service: true, public_grant: false });
  });
});

// ================================================================ account deletion

describe('deleting an account removes its blocks, the blocks against it, and its Strava calls', () => {
  it('cascades from the auth user', async () => {
    const temp = { id: id(399), email: 'temp@gamefit.invalid' };
    await db.query('insert into auth.users (id, email) values ($1, $2)', [temp.id, temp.email]);
    // A block the account made, and one made against it.
    await db.query(`insert into public.friend_blocks (blocker, blocked) values ($1, $2), ($3, $1)`, [temp.id, U.ali.id, U.bea.id]);
    await asService('select public.consume_strava_call($1)', [temp.id]);
    const mine = () => count('public.friend_blocks where $1 in (blocker, blocked)', [temp.id]);
    assert.equal(await mine(), 2);
    assert.equal(await count('public.strava_api_calls where user_id = $1', [temp.id]), 1);

    await db.query('delete from auth.users where id = $1', [temp.id]);
    assert.equal(await mine(), 0);
    assert.equal(await count('public.strava_api_calls where user_id = $1', [temp.id]), 0);
  });
});
