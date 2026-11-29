// The headline economy and access claims, against the real migrations.
//
// Run with: npm run test:unit
//
// The chapter and the README say: rewards are computed only on the server
// (log_workout's XP, coin, streak and level arithmetic, with daily caps); a
// signed-in user cannot write a protected profile column; users read only
// their own rows; and the free AI allowance is a cap enforced in SQL. Until
// 29 November 2026 none of this had an automated test: it rested on a one-day
// manual check against production in August (code audit M7). These tests run
// every migration in PGlite, as each API role, and fail if a later migration
// re-grants a column, opens a table, or changes the arithmetic.
//
// They also cover the personal-record badge fix (migration 20261130120001).
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, rows, asRole } from './pg-harness.mjs';

const DENIED = /permission denied/;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = id(101);
const B = id(102);

let db;

const as = (user, sql, params = []) => asRole(db, 'authenticated', user, () => rows(db, sql, params));
const logWorkout = async (user, type, minutes, intensity) =>
  (await as(user, 'select public.log_workout($1, $2, $3) as r', [type, minutes, intensity]))[0].r;
const logPr = async (user, exercise, kg, reps) =>
  (await as(user, 'select public.log_pr($1, $2, $3) as r', [exercise, kg, reps]))[0].r;
const profile = async (user) => (await rows(db, 'select * from public.profiles where id = $1', [user]))[0];

/** A fresh account: no workouts, no badges, nothing earned. */
async function resetUser(user) {
  await db.query('delete from public.workouts where user_id = $1', [user]);
  await db.query('delete from public.personal_records where user_id = $1', [user]);
  await db.query('delete from public.coin_transactions where user_id = $1', [user]);
  await db.query('delete from public.ai_request_logs where user_id = $1', [user]);
  await db.query(`update public.profiles set total_xp = 0, current_level = 1, total_coins_earned = 0,
                    total_coins_spent = 0, current_streak = 0, best_streak = 0, last_workout_day = null,
                    badges = '{}' where id = $1`, [user]);
}

before(async () => {
  db = await createDatabase();
  for (const [user, email] of [[A, 'a@gamefit.invalid'], [B, 'b@gamefit.invalid']]) {
    await db.query('insert into auth.users (id, email) values ($1, $2)', [user, email]);
  }
});
after(async () => { await db?.close(); });

// ================================================================ log_workout

describe('log_workout: the reward arithmetic is the server\'s', () => {
  beforeEach(async () => { await resetUser(A); });

  it('XP is 2 per minute times 1.0, 1.5 or 2.0 for the intensity; base coins are one per 10 XP', async () => {
    for (const [type, minutes, intensity, xp, coins] of [
      ['HIIT', 45, 'High', 180, 18],
      ['Running', 30, 'Medium', 90, 9],
      ['Yoga', 10, 'Low', 20, 2],
      ['Walking', 7, 'Medium', 21, 2], // 21 XP: floor(2.1) coins
    ]) {
      await resetUser(A);
      const r = await logWorkout(A, type, minutes, intensity);
      assert.equal(r.workout.xp_earned, xp, `${minutes} min ${intensity}`);
      assert.equal(r.workout.coins_earned, coins, `${minutes} min ${intensity}`);
      assert.equal(r.user.total_xp, xp);
      assert.equal(r.user.coins, coins);
      const p = await profile(A);
      assert.equal(p.total_xp, xp);
      assert.equal(p.total_coins_earned, coins);
    }
  });

  it('a streak continues from yesterday, holds on the same day, and resets after a missed day', async () => {
    const yesterday = `(now() at time zone 'Asia/Dubai')::date - 1`;
    await db.query(`update public.profiles set current_streak = 4, best_streak = 4, last_workout_day = ${yesterday} where id = $1`, [A]);
    assert.equal((await logWorkout(A, 'Running', 10, 'Low')).user.current_streak, 5);
    assert.equal((await logWorkout(A, 'Running', 10, 'Low')).user.current_streak, 5, 'a second workout the same day keeps it');
    await db.query(`update public.profiles set current_streak = 9, best_streak = 9, last_workout_day = (now() at time zone 'Asia/Dubai')::date - 3 where id = $1`, [A]);
    const reset = await logWorkout(A, 'Running', 10, 'Low');
    assert.equal(reset.user.current_streak, 1);
    assert.equal(reset.user.best_streak, 9, 'the best streak is kept');
  });

  it('coins get x1.25 from a 3-day streak and x1.5 from a 7-day streak', async () => {
    const yesterday = `(now() at time zone 'Asia/Dubai')::date - 1`;
    // 60 min Medium = 180 XP = 18 base coins.
    for (const [before, streak, coins] of [[1, 2, 18], [2, 3, 23], [5, 6, 23], [6, 7, 27], [20, 21, 27]]) {
      await resetUser(A);
      await db.query(`update public.profiles set current_streak = $2, last_workout_day = ${yesterday} where id = $1`, [A, before]);
      const r = await logWorkout(A, 'Weight Training', 60, 'Medium');
      assert.equal(r.user.current_streak, streak);
      assert.equal(r.workout.coins_earned, coins, `streak ${streak}`);
    }
  });

  it('a level-up pays the new level times 50 coins, once, with a ledger row', async () => {
    // 300 min Medium = 900 XP: level 1 to 2 (500 XP).
    const r = await logWorkout(A, 'Cycling', 300, 'Medium');
    assert.deepEqual(r.level_up, { new_level: 2, new_tier: 1, bonus_coins: 100 });
    assert.equal(r.user.coins, 90 + 100);
    assert.deepEqual(
      (await rows(db, 'select kind, item_id, amount, balance_after from public.coin_transactions where user_id = $1', [A])),
      [{ kind: 'level_bonus', item_id: 'level_2', amount: 100, balance_after: 190 }],
    );
    // No level-up, no bonus.
    assert.equal((await logWorkout(A, 'Yoga', 10, 'Low')).level_up, null);
  });

  it('a jump over several levels pays only the final level\'s bonus (as the code does today)', async () => {
    // 400 min High = 1600 XP: level 1 to 3. Pinned so a change is a decision (audit m1).
    const r = await logWorkout(A, 'Running', 400, 'High');
    assert.equal(r.user.current_level, 3);
    assert.equal(r.level_up.bonus_coins, 150);
  });

  it('at most 10 workouts and 600 minutes per Dubai day', async () => {
    for (let i = 0; i < 10; i += 1) await logWorkout(A, 'Walking', 1, 'Low');
    await assert.rejects(logWorkout(A, 'Walking', 1, 'Low'), /daily workout limit reached \(10 per day\)/);
    await resetUser(A);
    await logWorkout(A, 'Cycling', 590, 'Low');
    await assert.rejects(logWorkout(A, 'Cycling', 11, 'Low'), /daily training limit reached \(600 minutes per day\)/);
    await logWorkout(A, 'Cycling', 10, 'Low');
    assert.equal((await rows(db, 'select count(*)::int as n from public.workouts where user_id = $1', [A]))[0].n, 2);
  });

  it('refuses what a client could fake: unknown types, impossible durations, unknown intensities, no session', async () => {
    await assert.rejects(logWorkout(A, 'Teleporting', 30, 'High'), /invalid exercise type/);
    await assert.rejects(logWorkout(A, 'Running', 0, 'High'), /duration must be between 1 and 600/);
    await assert.rejects(logWorkout(A, 'Running', 601, 'High'), /duration must be between 1 and 600/);
    await assert.rejects(logWorkout(A, 'Running', 30, 'Extreme'), /invalid intensity/);
    await assert.rejects(asRole(db, 'authenticated', null, () => rows(db, `select public.log_workout('Running', 30, 'High')`)), /not authenticated/);
    await assert.rejects(asRole(db, 'anon', null, () => rows(db, `select public.log_workout('Running', 30, 'High')`)), DENIED);
    assert.equal((await profile(A)).total_xp, 0);
  });
});

// ======================================================= badges (item 9, M1)

describe('personal-record badges survive the next workout', () => {
  beforeEach(async () => { await resetUser(A); });

  it('log_pr, then log_workout, keeps record_setter; the next log_pr does not report it as new', async () => {
    assert.deepEqual((await logPr(A, 'Bench Press', 60, 5)).new_badges, ['record_setter']);
    const workout = await logWorkout(A, 'Weight Training', 30, 'Medium');
    assert.deepEqual(workout.new_badges, ['first_sweat']);
    assert.deepEqual((await profile(A)).badges, ['record_setter', 'first_sweat']);
    // Not a record: nothing new, and record_setter is not handed out again.
    assert.deepEqual((await logPr(A, 'Bench Press', 50, 5)).new_badges, []);
    // A record over a previous best earns record_breaker, which also survives.
    assert.deepEqual((await logPr(A, 'Bench Press', 70, 5)).new_badges, ['record_breaker']);
    await logWorkout(A, 'Weight Training', 30, 'Medium');
    assert.deepEqual((await profile(A)).badges, ['record_setter', 'first_sweat', 'record_breaker']);
  });

  it('a workout adds what it earned, keeps what was held, and lists nothing twice', async () => {
    await db.query(`update public.profiles set badges = '{record_setter,first_sweat}' where id = $1`, [A]);
    const r = await logWorkout(A, 'Running', 300, 'High'); // 1200 XP: xp_1000
    assert.deepEqual(r.new_badges, ['xp_1000']);
    assert.deepEqual((await profile(A)).badges, ['record_setter', 'first_sweat', 'xp_1000']);
  });

  it('log_pr pins its search path like every other SECURITY DEFINER function', async () => {
    const [{ config }] = await rows(db, `select proconfig as config from pg_proc where proname = 'log_pr'`);
    assert.deepEqual(config, ['search_path=public, pg_temp']);
    const loose = await rows(db, `
      select p.proname from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.prosecdef
         and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%pg_temp%')`);
    assert.deepEqual(loose, [], 'every SECURITY DEFINER function ends its search path with pg_temp');
  });
});

// ======================================================= profile column grants

describe('a signed-in user cannot write a protected profile column', () => {
  // The columns a user may edit (20260706120002_security.sql and the weekly
  // goal of 20260718150001). Everything else on the row is the server's.
  const EDITABLE = [
    'age', 'avatar_config', 'bmi', 'calorie_goal', 'connected_apps', 'first_name', 'fitness_goal', 'fitness_level',
    'gender', 'height_cm', 'last_name', 'onboarding_complete', 'theme_preference', 'weekly_goal', 'weight_kg',
  ];
  let columns = [];

  before(async () => {
    columns = (await rows(db, `select column_name from information_schema.columns
                                where table_schema = 'public' and table_name = 'profiles' order by column_name`))
      .map((r) => r.column_name);
  });

  it('the update grant is exactly the 15 editable columns', async () => {
    const granted = (await rows(db, `
      select c.column_name from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = 'profiles'
         and has_column_privilege('authenticated', 'public.profiles', c.column_name, 'UPDATE')
       order by c.column_name`)).map((r) => r.column_name);
    assert.deepEqual(granted, EDITABLE);
    for (const role of ['anon']) {
      for (const column of columns) {
        assert.equal((await rows(db, `select has_column_privilege($1, 'public.profiles', $2, 'UPDATE') as ok`, [role, column]))[0].ok, false, `${role} ${column}`);
      }
    }
  });

  it('every protected column is refused, one by one, and the row is unchanged', async () => {
    const protectedColumns = columns.filter((c) => !EDITABLE.includes(c));
    // The headline ones, named so a reader sees them.
    for (const name of ['role', 'total_xp', 'account_type', 'current_streak', 'stripe_subscription_id',
      'total_coins_earned', 'total_coins_spent', 'current_level', 'badges', 'equipped_kit', 'premium_since', 'stripe_customer_id']) {
      assert.ok(protectedColumns.includes(name), name);
    }
    const before = await profile(A);
    for (const column of protectedColumns) {
      await assert.rejects(as(A, `update public.profiles set ${column} = ${column} where id = $1`, [A]), DENIED, column);
    }
    assert.deepEqual(await profile(A), before);
  });

  it('a permitted column is accepted for the own row only', async () => {
    const own = await as(A, `update public.profiles set fitness_goal = 'Build Muscle' where id = $1 returning id`, [A]);
    assert.equal(own.length, 1);
    assert.equal((await profile(A)).fitness_goal, 'Build Muscle');
    // Someone else's row: RLS makes it invisible, so nothing is updated.
    const other = await as(A, `update public.profiles set fitness_goal = 'Lose Weight' where id = $1 returning id`, [B]);
    assert.equal(other.length, 0);
    assert.notEqual((await profile(B)).fitness_goal, 'Lose Weight');
  });
});

// ============================================================ own-row reads

describe('users read only their own rows', () => {
  before(async () => {
    await resetUser(A);
    await resetUser(B);
    await logWorkout(A, 'Running', 20, 'Low');
    await logWorkout(B, 'Yoga', 30, 'Low');
    await as(A, `insert into public.meal_logs (meal_name, calories) values ('A breakfast', 400)`);
    await as(B, `insert into public.meal_logs (meal_name, calories) values ('B lunch', 600)`);
    await asRole(db, 'service_role', null, () => rows(db, `select public.consume_ai_credit($1, 'chat', 'x', 99)`, [A]));
    await asRole(db, 'service_role', null, () => rows(db, `select public.consume_ai_credit($1, 'chat', 'x', 99)`, [B]));
    await logPr(A, 'Squat', 100, 5);
    await logPr(B, 'Squat', 90, 5);
  });

  for (const table of ['profiles', 'workouts', 'meal_logs', 'ai_request_logs', 'personal_records']) {
    it(`${table}: a full-table select returns the caller's rows and no one else's`, async () => {
      const key = table === 'profiles' ? 'id' : 'user_id';
      const seen = await as(A, `select ${key} as owner from public.${table}`);
      assert.ok(seen.length >= 1, `${table}: own rows are readable`);
      assert.ok(seen.every((r) => r.owner === A), `${table}: only own rows`);
      assert.deepEqual(await as(A, `select * from public.${table} where ${key} = $1`, [B]), []);
      await assert.rejects(asRole(db, 'anon', null, () => rows(db, `select * from public.${table}`)), DENIED, `anon ${table}`);
    });
  }

  it('workouts and the AI log have no client write path; meals only for the own account', async () => {
    await assert.rejects(as(A, `insert into public.workouts (user_id, exercise_type, duration_min, intensity_level, xp_earned, coins_earned) values ($1, 'Running', 10, 'Low', 9999, 9999)`, [A]), DENIED);
    await assert.rejects(as(A, `update public.workouts set xp_earned = 9999`), DENIED);
    await assert.rejects(as(A, `insert into public.ai_request_logs (user_id, request_type, month_key, logged_date) values ($1, 'chat', 'x', current_date)`, [A]), DENIED);
    await assert.rejects(as(A, `delete from public.ai_request_logs`), DENIED);
    await assert.rejects(as(A, `insert into public.meal_logs (user_id, meal_name, calories) values ($1, 'planted', 1)`, [B]), /row-level security/);
    assert.equal((await as(A, `update public.meal_logs set calories = 1 where user_id = $1 returning id`, [B])).length, 0);
    assert.equal((await as(A, `delete from public.meal_logs where user_id = $1 returning id`, [B])).length, 0);
    assert.equal((await rows(db, `select count(*)::int as n from public.meal_logs where user_id = $1`, [B]))[0].n, 1);
  });
});

// ========================================================== the AI credit cap

describe('the AI allowance is a cap in SQL', () => {
  beforeEach(async () => { await resetUser(A); });
  const consume = (month, limit = 10, role = 'service_role') =>
    asRole(db, role, null, async () => (await rows(db, `select public.consume_ai_credit($1, 'plan', $2, $3) as ok`, [A, month, limit]))[0].ok);

  it('ten requests a month are granted, the eleventh is refused, and the refused one writes nothing', async () => {
    const answers = [];
    for (let i = 0; i < 11; i += 1) answers.push(await consume('2026-11'));
    assert.deepEqual(answers, [...Array(10).fill(true), false]);
    assert.equal((await rows(db, `select count(*)::int as n from public.ai_request_logs where user_id = $1 and month_key = '2026-11'`, [A]))[0].n, 10);
    // A new month, or a different bucket (Premium's daily keys), starts again.
    assert.equal(await consume('2026-12'), true);
    assert.equal(await consume('day:2026-11-20:text', 100), true);
  });

  it('only the server can spend or grant a credit', async () => {
    for (const role of ['anon', 'authenticated']) {
      await assert.rejects(asRole(db, role, A, () => rows(db, `select public.consume_ai_credit($1, 'plan', '2026-11', 1000)`, [A])), DENIED, role);
    }
    await assert.rejects(consume(null), /month_key|null value|not-null/);
    assert.equal((await rows(db, `select count(*)::int as n from public.ai_request_logs where user_id = $1`, [A]))[0].n, 0);
  });
});
