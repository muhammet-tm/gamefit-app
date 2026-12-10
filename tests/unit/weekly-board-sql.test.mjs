// get_leaderboard()'s total_players after
// supabase/migrations/20261211150001_weekly_board_total.sql, against the real
// migration files in an in-process Postgres (PGlite). Finding 14 of the
// 10 December 2026 app audit: the weekly board's "Top N%" divided by the
// all-time player count.
//
// Run with: npm run test:unit
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDatabase, rows, asRole } from './pg-harness.mjs';

const MIGRATION = '20261211150001_weekly_board_total.sql';
const SIG = `'public.get_leaderboard(text, integer)'::regprocedure`;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// Seven people. Three trained this week; two only before Monday; one has
// never worked out; one trained this week but never finished onboarding.
const U = {
  amal: { id: id(1), xp: 900, week: [300], onboarded: true },
  badr: { id: id(2), xp: 700, week: [120, 80], onboarded: true },
  cyra: { id: id(3), xp: 500, week: [50], onboarded: true },
  dawud: { id: id(4), xp: 400, week: [], earlier: true, onboarded: true },
  eman: { id: id(5), xp: 300, week: [], earlier: true, onboarded: true },
  farid: { id: id(6), xp: 0, week: [], onboarded: true },
  ghada: { id: id(7), xp: 200, week: [500], onboarded: false },
};

let db;

const call = (user, sql) =>
  asRole(db, 'authenticated', user.id, async () => (await rows(db, `select ${sql} as r`))[0].r);
const board = (user, scope, limit = 50) => call(user, `public.get_leaderboard('${scope}', ${limit})`);

/** The pre-apply query from the migration's header, uncommented. */
function preApplyQuery() {
  const text = readFileSync(new URL(`../../supabase/migrations/${MIGRATION}`, import.meta.url), 'utf8')
    .replace(/\r/g, '');
  const start = text.indexOf('--   select\n');
  const end = text.indexOf('c6_anon_executes;', start);
  assert.ok(start > 0 && end > start, 'the header carries the pre-apply query');
  return text.slice(start, end + 'c6_anon_executes'.length)
    .split('\n').map((line) => line.replace(/^--\s?/, '')).join('\n');
}

/** The values the header says a safe database returns. */
function headerExpects() {
  const text = readFileSync(new URL(`../../supabase/migrations/${MIGRATION}`, import.meta.url), 'utf8');
  const md5 = /c2 is ([0-9a-f]{32})/.exec(text)?.[1];
  assert.ok(md5, 'the header names the md5 of the body it replaces');
  return { md5 };
}

describe('the pre-apply check', () => {
  it('passes on the database as it stands before the migration, and names its body exactly', async () => {
    const before20261211 = await createDatabase({ before: MIGRATION });
    try {
      const [r] = await rows(before20261211, preApplyQuery());
      assert.equal(Number(r.c1_overloads), 1);
      assert.equal(r.c2_body_md5, headerExpects().md5);
      assert.equal(r.c3_security_definer, true);
      assert.deepEqual(r.c4_config, ['search_path=public, pg_temp']);
      assert.equal(r.c5_authenticated_executes, true);
      assert.equal(r.c6_anon_executes, false);
    } finally {
      await before20261211.close();
    }
  });
});

describe('get_leaderboard after 20261211150001', () => {
  before(async () => {
    db = await createDatabase();
    for (const u of Object.values(U)) {
      await db.query(`insert into auth.users (id, email) values ($1, $2)`, [u.id, `${u.id}@gamefit.invalid`]);
      await db.query(
        `update public.profiles set first_name = 'P', total_xp = $2, onboarding_complete = $3 where id = $1`,
        [u.id, u.xp, u.onboarded],
      );
      const add = (xp, when) => db.query(
        `insert into public.workouts (user_id, exercise_type, duration_min, intensity_level, xp_earned,
           coins_earned, total_xp_after, level_before, level_after, streak_count, created_at)
         values ($1, 'Running', 30, 'Medium', $2, 0, 0, 1, 1, 1, ${when})`,
        [u.id, xp],
      );
      // This week: an hour after Monday 00:00 Dubai time.
      for (const xp of u.week) {
        await add(xp, `(date_trunc('week', now() at time zone 'Asia/Dubai') at time zone 'Asia/Dubai') + interval '1 hour'`);
      }
      // Before this week: one minute before Monday 00:00 Dubai time.
      if (u.earlier) {
        await add(100, `(date_trunc('week', now() at time zone 'Asia/Dubai') at time zone 'Asia/Dubai') - interval '1 minute'`);
      }
    }
  });
  after(async () => { await db?.close(); });

  it('weekly: total_players counts the players ranked this week, not everyone who ever played', async () => {
    const weekly = await board(U.cyra, 'weekly');
    assert.equal(weekly.total_players, 3);
    assert.equal(weekly.entries.length, 3);
    assert.equal(weekly.me.rank, 3);
    // Badr's two workouts this week are one row with their sum.
    assert.equal(weekly.entries.find((e) => e.user_id === U.badr.id).total_xp, 200);
  });

  it('weekly: the count is of the whole board, beyond the entries returned', async () => {
    const top1 = await board(U.cyra, 'weekly', 1);
    assert.equal(top1.entries.length, 1);
    assert.equal(top1.total_players, 3);
    assert.equal(top1.me.rank, 3);
  });

  it('alltime: total_players is unchanged, onboarded players with XP', async () => {
    const alltime = await board(U.cyra, 'alltime');
    assert.equal(alltime.total_players, 5);
    const [{ old }] = await rows(db,
      `select count(*)::int as old from public.profiles where onboarding_complete and total_xp > 0`);
    assert.equal(alltime.total_players, old);
  });

  it('keeps the exclusion of players who have not finished onboarding, on both boards', async () => {
    const weekly = await board(U.ghada, 'weekly');
    assert.equal(weekly.me, null);
    assert.ok(!weekly.entries.some((e) => e.user_id === U.ghada.id));
    assert.equal((await board(U.ghada, 'alltime')).me, null);
  });

  it('an empty week reports zero players, not null', async () => {
    const empty = await createDatabase();
    try {
      await empty.query(`insert into auth.users (id, email) values ($1, 'x@gamefit.invalid')`, [U.amal.id]);
      const r = await asRole(empty, 'authenticated', U.amal.id, async () =>
        (await rows(empty, `select public.get_leaderboard('weekly', 50) as r`))[0].r);
      assert.deepEqual(r, { entries: [], me: null, total_players: 0 });
    } finally {
      await empty.close();
    }
  });

  it('keeps its security settings, its grants and its three keys', async () => {
    const [f] = await rows(db, `select prosecdef, proconfig, provolatile from pg_proc where oid = ${SIG}`);
    assert.equal(f.prosecdef, true);
    assert.deepEqual(f.proconfig, ['search_path=public, pg_temp']);
    assert.equal(f.provolatile, 's');
    const [g] = await rows(db, `select
      has_function_privilege('authenticated', 'public.get_leaderboard(text, integer)', 'execute') as auth,
      has_function_privilege('anon', 'public.get_leaderboard(text, integer)', 'execute') as anon`);
    assert.deepEqual(g, { auth: true, anon: false });
    assert.deepEqual(Object.keys(await board(U.amal, 'weekly')).sort(), ['entries', 'me', 'total_players']);
    await assert.rejects(
      asRole(db, 'anon', null, () => rows(db, `select public.get_leaderboard('weekly', 50)`)),
      /permission denied/,
    );
  });

  it('the body after this migration is not the one the check looks for', async () => {
    const [r] = await rows(db, `select md5(replace(prosrc, E'\\r', '')) as h from pg_proc where oid = ${SIG}`);
    assert.notEqual(r.h, headerExpects().md5);
  });
});
