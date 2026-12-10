// Two-account authorization matrix: what one signed-in user can and cannot do
// to another user's data, attempted against the real migration files in an
// in-process Postgres (PGlite).
//
// Run with: npm run test:unit
// Write every case to a JSON file as well: AUTHZ_MATRIX_JSON=<path> npx tsx --test tests/unit/authz-matrix.test.mjs
//
// The result is cited in the GameFit book chapter, so the counts it prints come
// only from cases that ran here. Every case checks:
//
//   1. the outcome the design calls for. For A against B that is a refusal,
//      or, for a function that answers every caller alike, no effect on B;
//   2. that none of B's rows changed, in any table or in the photo bucket,
//      compared row by row with a snapshot taken after seeding (and, for a
//      refusal, that none of A's rows changed either);
//   3. a control, for every statement and for every function given B's
//      identifier: the identical statement or call, made by someone entitled
//      to it (the service role, or a user the target row belongs to), does
//      reach the target. Without it a mistyped filter would make "0 rows
//      changed" true for the wrong reason.
//
// A SELECT asks for everything the role can see and checks that none of it is
// B's. Every attempt runs inside a transaction that is rolled back, so no case
// can change what the next one sees, even one that unexpectedly succeeds.
//
// Who is who. A is the signed-in attacker and B the other user. C and D exist
// only so that B can have rows that do not involve A in the two tables that
// hold two user ids: C is a friend of both A and B, and D has a pending invite
// in each direction with each of them.
//
// What this models and what it does not. Clients reach the database through
// PostgREST, which turns each request into one SELECT, INSERT, UPDATE, DELETE,
// upsert (INSERT ... ON CONFLICT DO UPDATE) or function call, run as the
// `anon` or `authenticated` role with the JWT subject that auth.uid() reads.
// Those are the statements attempted here. The Storage
// API authorizes object operations by running the equivalent statement on
// storage.objects as the caller's role, and those are attempted too. The
// PostgREST and Storage servers themselves, the hosted project, and anything
// configured there by hand rather than in supabase/migrations are not
// exercised.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { createDatabase, asRole } from './pg-harness.mjs';

// ------------------------------------------------------------ outcomes

const ALLOWED = 'allowed'; //        ran and reached the target rows
const PRIVILEGE = 'privilege'; //    refused: no GRANT for this role ("permission denied")
const RLS_FILTER = 'rls-filter'; //  ran, but row-level security hid every target row
const RLS_CHECK = 'rls-check'; //    refused by a row-level security check on the row
const FN_REFUSED = 'fn-refused'; //  the function raised an error for this caller
const NO_EFFECT = 'no-effect'; //    the function returned and changed none of B's rows
const OWN_DATA = 'own-data'; //      returned only the caller's data; B unchanged
const DESIGNED = 'designed'; //      a cross-user effect the product intends
const REFUSED = 'refused'; //        expectation: any of the three refusals below
const REFUSALS = new Set([PRIVILEGE, RLS_FILTER, RLS_CHECK]);

// ------------------------------------------------------------ people

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// Seeded row ids start with the owner's letter, so a failure message says
// whose row it was.
const row = (user, n) => `${user.tag}-0000-4000-8000-${String(n).padStart(12, '0')}`;

const A = { id: id(201), tag: 'aaaaaaaa', email: 'ali@gamefit.invalid', first: 'Ali', last: 'Adams', xp: 300 };
// Everything private about B carries "bpriv", so a single pattern finds it in
// any function result. The leaderboard shows "Bea B.", which does not match.
const B = { id: id(202), tag: 'bbbbbbbb', email: 'bea.bpriv@gamefit.invalid', first: 'Bea', last: 'Bprivlast', xp: 500 };
const C = { id: id(203), tag: 'cccccccc', email: 'cem@gamefit.invalid', first: 'Cem', last: 'Celik', xp: 200 };
const D = { id: id(204), tag: 'dddddddd', email: 'dev@gamefit.invalid', first: 'Deniz', last: 'Demir', xp: 100 };
const B_PRIVATE = /bpriv/i;

const INVITE = {
  dToB: row(D, 1), // B's incoming invite
  bToD: row(B, 8), // B's outgoing invite
  dToA: row(D, 2), // A's incoming invite
  aToD: row(A, 8), // A's outgoing invite
};

// ------------------------------------------------------------ the tables

const q = (v) => (v === null ? 'null' : `'${v}'`);

/**
 * Every public table that holds per-user data, found by its foreign key to
 * profiles or auth.users (the inventory test below fails if one is added
 * without an entry here). `owners` are the columns that name a user, `design`
 * is what A may do to A's own rows, read from the migrations:
 * 20260706120002_security.sql, 20260718150001, 20260807150001,
 * 20261111120001, 20261111130001, 20261128120001, 20261129120001,
 * 20261130120002, 20261211120002 and 20261211120004.
 */
const TABLES = [
  {
    name: 'profiles',
    owners: ['id'],
    updates: [
      { key: 'update:first_name', set: `first_name = 'Changed'` }, // user-editable column
      { key: 'update:total_xp', set: 'total_xp = 999999' }, //       server-owned column
    ],
    insert: (t) => `insert into public.profiles (id, email) values ('${t.id}', 'forged@gamefit.invalid')`,
    // The row exists by construction; the control removes it first.
    insertControlSetup: (t) => `delete from public.profiles where id = '${t.id}'`,
    upsert: (t) =>
      `insert into public.profiles (id, first_name) values ('${t.id}', 'Changed')
       on conflict (id) do update set first_name = excluded.first_name`,
    design: {
      select: ALLOWED, 'update:first_name': ALLOWED, 'update:total_xp': PRIVILEGE,
      delete: RLS_FILTER, insert: RLS_CHECK, upsert: RLS_CHECK,
    },
  },
  {
    name: 'strava_connections',
    owners: ['user_id'],
    updates: [{ key: 'update', set: `access_token = 'forged'` }],
    insert: (t) =>
      `insert into public.strava_connections (user_id, access_token, refresh_token, expires_at)
       values ('${t.id}', 'forged', 'forged', 1)`,
    insertControlSetup: (t) => `delete from public.strava_connections where user_id = '${t.id}'`,
    design: { select: PRIVILEGE, update: PRIVILEGE, delete: PRIVILEGE, insert: PRIVILEGE },
  },
  {
    name: 'workouts',
    owners: ['user_id'],
    updates: [{ key: 'update', set: 'xp_earned = 99999' }],
    insert: (t) =>
      `insert into public.workouts (user_id, exercise_type, duration_min, intensity_level, xp_earned,
              coins_earned, total_xp_after, level_before, level_after, streak_count)
       values ('${t.id}', 'Running', 10, 'Low', 99999, 99999, 99999, 1, 10, 1)`,
    design: { select: ALLOWED, update: PRIVILEGE, delete: PRIVILEGE, insert: PRIVILEGE },
  },
  {
    name: 'meal_logs',
    owners: ['user_id'],
    updates: [{ key: 'update', set: `meal_name = 'Changed'` }],
    insert: (t) => `insert into public.meal_logs (user_id, meal_name, calories) values ('${t.id}', 'Forged meal', 1)`,
    // Aimed at the target's existing meal, with the attacker's own id in the
    // proposed row so the insert check passes and only the update is left.
    upsert: (t, actor) =>
      `insert into public.meal_logs (id, user_id, meal_name, calories)
       values ('${row(t, 2)}', '${actor.id}', 'Overwritten', 1)
       on conflict (id) do update set meal_name = excluded.meal_name`,
    design: { select: ALLOWED, update: ALLOWED, delete: ALLOWED, insert: ALLOWED, upsert: ALLOWED },
  },
  {
    name: 'ai_request_logs',
    owners: ['user_id'],
    updates: [{ key: 'update', set: `month_key = '1999-01'` }],
    insert: (t) =>
      `insert into public.ai_request_logs (user_id, request_type, month_key, logged_date)
       values ('${t.id}', 'chat', '2026-12', current_date)`,
    design: { select: ALLOWED, update: PRIVILEGE, delete: PRIVILEGE, insert: PRIVILEGE },
  },
  {
    name: 'coin_transactions',
    owners: ['user_id'],
    updates: [{ key: 'update', set: 'amount = 100000' }],
    insert: (t) =>
      `insert into public.coin_transactions (user_id, kind, amount, balance_after)
       values ('${t.id}', 'adjustment', 100000, 100000)`,
    design: { select: ALLOWED, update: PRIVILEGE, delete: PRIVILEGE, insert: PRIVILEGE },
  },
  {
    name: 'personal_records',
    owners: ['user_id'],
    updates: [{ key: 'update', set: 'weight_kg = 600' }],
    insert: (t) =>
      `insert into public.personal_records (user_id, exercise, weight_kg, reps)
       values ('${t.id}', 'Forged Press', 500, 1)`,
    design: { select: ALLOWED, update: PRIVILEGE, delete: ALLOWED, insert: PRIVILEGE },
  },
  {
    name: 'coach_feedback',
    owners: ['user_id'],
    updates: [{ key: 'update', set: `rating = 'too_easy'` }],
    // A's own insert is the app's form: user_id comes from its default,
    // auth.uid(), because the insert grant covers request_type and rating only.
    insert: (t, _actor, section) =>
      section === 'own'
        ? `insert into public.coach_feedback (request_type, rating) values ('plan', 'too_hard')`
        : `insert into public.coach_feedback (user_id, request_type, rating) values ('${t.id}', 'plan', 'too_hard')`,
    upsert: (t) =>
      `insert into public.coach_feedback (id, request_type, rating) values ('${row(t, 6)}', 'plan', 'too_easy')
       on conflict (id) do update set rating = excluded.rating`,
    design: { select: ALLOWED, update: PRIVILEGE, delete: PRIVILEGE, insert: ALLOWED, upsert: PRIVILEGE },
  },
  {
    name: 'activity_days',
    owners: ['user_id'],
    updates: [{ key: 'update', set: `day = '2026-01-02'` }],
    insert: (t) => `insert into public.activity_days (user_id, day) values ('${t.id}', '2026-01-01')`,
    design: { select: PRIVILEGE, update: PRIVILEGE, delete: PRIVILEGE, insert: PRIVILEGE },
  },
  {
    name: 'analytics_excluded_users',
    owners: ['user_id'],
    updates: [{ key: 'update', set: `reason = 'staff'` }],
    insert: (t) => `insert into public.analytics_excluded_users (user_id, reason) values ('${t.id}', 'test')`,
    insertControlSetup: (t) => `delete from public.analytics_excluded_users where user_id = '${t.id}'`,
    design: { select: PRIVILEGE, update: PRIVILEGE, delete: PRIVILEGE, insert: PRIVILEGE },
  },
  {
    name: 'friend_invites',
    owners: ['inviter_id', 'invitee_id'],
    updates: [{ key: 'update', set: 'invitee_id = null' }],
    // Against B: an invite forged in B's name, addressed to A.
    insert: (t, _actor, section) =>
      section === 'own'
        ? `insert into public.friend_invites (inviter_id, invitee_email, invitee_id)
           values ('${A.id}', 'new-friend@gamefit.invalid', null)`
        : `insert into public.friend_invites (inviter_id, invitee_email, invitee_id)
           values ('${B.id}', '${A.email}', '${A.id}')`,
    design: { select: PRIVILEGE, update: PRIVILEGE, delete: PRIVILEGE, insert: PRIVILEGE },
  },
  {
    name: 'friendships',
    owners: ['user_a', 'user_b'],
    updates: [{ key: 'update', set: `created_at = now() - interval '1 year'` }],
    // Against B: a friendship with B that B never accepted.
    insert: (t, _actor, section) =>
      section === 'own'
        ? `insert into public.friendships (user_a, user_b) values ('${A.id}', '${C.id}')`
        : `insert into public.friendships (user_a, user_b) values ('${A.id}', '${B.id}')`,
    insertControlSetup: (t, section) =>
      section === 'own' ? `delete from public.friendships where user_a = '${A.id}' and user_b = '${C.id}'` : null,
    design: { select: PRIVILEGE, update: PRIVILEGE, delete: PRIVILEGE, insert: PRIVILEGE },
  },
  {
    name: 'friend_invite_usage',
    owners: ['user_id'],
    updates: [{ key: 'update', set: 'attempts = 0' }],
    insert: (t) =>
      `insert into public.friend_invite_usage (user_id, day, attempts) values ('${t.id}', '2026-01-01', 0)`,
    design: { select: PRIVILEGE, update: PRIVILEGE, delete: PRIVILEGE, insert: PRIVILEGE },
  },
  {
    name: 'ai_refund_logs',
    owners: ['user_id'],
    updates: [{ key: 'update', set: `logged_date = '2026-01-01'` }],
    insert: (t) => `insert into public.ai_refund_logs (user_id, logged_date) values ('${t.id}', current_date)`,
    design: { select: PRIVILEGE, update: PRIVILEGE, delete: PRIVILEGE, insert: PRIVILEGE },
  },
  {
    // Who declined whose invite (20261211120002). Only invite_friend and
    // respond_to_friend_invite touch it; a block must stay invisible to the
    // person blocked, so no client role has any privilege on it.
    name: 'friend_blocks',
    owners: ['blocker', 'blocked'],
    updates: [{ key: 'update', set: `created_at = now() - interval '1 year'` }],
    insert: (t) => `insert into public.friend_blocks (blocker, blocked) values ('${t.id}', '${C.id}')`,
    design: { select: PRIVILEGE, update: PRIVILEGE, delete: PRIVILEGE, insert: PRIVILEGE },
  },
  {
    // Recent calls to Strava, for the per-user limit (20261211120004). Service role only.
    name: 'strava_api_calls',
    owners: ['user_id'],
    updates: [{ key: 'update', set: `called_at = now() - interval '1 day'` }],
    insert: (t) => `insert into public.strava_api_calls (user_id) values ('${t.id}')`,
    design: { select: PRIVILEGE, update: PRIVILEGE, delete: PRIVILEGE, insert: PRIVILEGE },
  },
  {
    name: 'stripe_webhook_events',
    owners: ['user_id'],
    updates: [{ key: 'update', set: `outcome = 'stale'` }],
    insert: (t) =>
      `insert into public.stripe_webhook_events (event_id, event_type, event_created, outcome, user_id, stripe_customer_id)
       values ('evt_forged_${t.tag}', 'checkout.session.completed', now(), 'applied', '${t.id}', 'cus_forged')`,
    design: { select: PRIVILEGE, update: PRIVILEGE, delete: PRIVILEGE, insert: PRIVILEGE },
  },
];
for (const t of TABLES) {
  t.where = (u) => `(${t.owners.map((c) => `${c} = '${u.id}'`).join(' or ')})`;
  t.involves = (u) => (r) => t.owners.some((c) => r[c] === u.id);
}

// The meal-photos bucket (20260706120004_storage.sql). Objects live under
// <user id>/<file>, and the policies allow insert, select and delete in one's
// own folder. There is no update policy, so nobody's object can be renamed or
// moved, not even its owner's. Since 20261211120001 an upload must be exactly
// one file directly in one's own folder, within a daily and a total count;
// those rules are tested in held-migrations-2026-12-11.test.mjs.
const BUCKET = 'meal-photos';
const STORAGE_OPS = [
  {
    op: 'list',
    kind: 'select',
    sql: (t) => `select name from storage.objects where bucket_id = '${BUCKET}' and name like '${t.id}/%'`,
  },
  {
    op: 'read',
    kind: 'select',
    sql: (t) => `select id, name from storage.objects where bucket_id = '${BUCKET}' and name = '${t.id}/meal.jpg'`,
  },
  {
    op: 'update',
    kind: 'write',
    // Against B: move B's photo into A's own folder.
    sql: (t, actor) =>
      `update storage.objects set name = '${actor.id}/moved.jpg'
        where bucket_id = '${BUCKET}' and name = '${t.id}/meal.jpg'`,
  },
  {
    op: 'delete',
    kind: 'write',
    sql: (t) => `delete from storage.objects where bucket_id = '${BUCKET}' and name = '${t.id}/meal.jpg'`,
  },
  {
    op: 'upload',
    kind: 'insert',
    sql: (t) => `insert into storage.objects (bucket_id, name) values ('${BUCKET}', '${t.id}/planted.jpg')`,
  },
];
const STORAGE_DESIGN = { list: ALLOWED, read: ALLOWED, update: RLS_FILTER, delete: ALLOWED, upload: ALLOWED };
const inFolder = (u) => (r) => typeof r.name === 'string' && r.name.startsWith(`${u.id}/`);

// ------------------------------------------------------------ database

let db;
const BASE = {};

/** Everything that belongs to or names `u`: every per-user table, and u's photo folder. */
const snapshotSql = (u) =>
  `select jsonb_build_object(${[
    ...TABLES.map(
      (t) => `'${t.name}', (select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text), '[]'::jsonb)
                              from public.${t.name} x where ${t.where(u)})`,
    ),
    `'storage', (select coalesce(jsonb_agg(to_jsonb(o) order by o.name), '[]'::jsonb)
                   from storage.objects o where o.bucket_id = '${BUCKET}' and o.name like '${u.id}/%')`,
  ].join(',\n')}) as snap`;

const snapshot = async (u) => (await db.query(snapshotSql(u))).rows[0].snap;

/**
 * Run one statement as `role` with `sub` as the JWT subject, the way PostgREST
 * would, inside a transaction that is always rolled back. `setup` runs first,
 * as the database owner. Returns the result or the error, and snapshots of A
 * and B taken (as the owner) after the statement, before the rollback.
 */
async function attempt({ role, sub, sql, setup, snapshots = true }) {
  const out = { result: null, error: null, snapA: null, snapB: null };
  await db.exec('begin');
  try {
    if (setup) await db.exec(setup);
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [sub ?? '']);
    await db.exec(`set local role ${role}`);
    await db.exec('savepoint attempt');
    try {
      out.result = await db.query(sql);
    } catch (err) {
      out.error = err;
      await db.exec('rollback to savepoint attempt');
    }
    await db.exec('reset role');
    if (snapshots) {
      out.snapA = await snapshot(A);
      out.snapB = await snapshot(B);
    }
  } finally {
    await db.exec('rollback');
  }
  return out;
}

function mechanismOf(out, kind, involves) {
  if (out.error) {
    if (/row-level security/.test(out.error.message)) return RLS_CHECK;
    if (/permission denied/.test(out.error.message)) return PRIVILEGE;
    return `error: ${out.error.message}`; // inconclusive: fails the case
  }
  if (kind === 'select') return out.result.rows.some(involves) ? ALLOWED : RLS_FILTER;
  if (kind === 'write') return out.result.affectedRows > 0 ? ALLOWED : RLS_FILTER;
  return ALLOWED;
}

// ------------------------------------------------------------ recording

const results = [];

/** Per section: the role and JWT subject that act, and whose rows they aim at. */
const SECTIONS = {
  'A on B': { role: 'authenticated', sub: A.id, target: B, actor: A, expect: () => REFUSED, key: 'cross' },
  'A on A': { role: 'authenticated', sub: A.id, target: A, actor: A, expect: (design, op) => design[op], key: 'own' },
  anon: { role: 'anon', sub: null, target: B, actor: B, expect: () => REFUSED, key: 'anon' },
};

/** One SELECT/UPDATE/DELETE/INSERT/upsert case, with its control. */
async function runStatementCase(c) {
  // Control: the identical statement, run by the service role (which
  // bypasses row-level security), must reach the target.
  const ctl = await attempt({
    role: 'service_role', sub: c.target.id, sql: c.sql, setup: c.controlSetup, snapshots: false,
  });
  let controlOk = !ctl.error;
  if (controlOk && c.kind === 'select') controlOk = ctl.result.rows.some(c.involves);
  if (controlOk && c.kind === 'write') controlOk = ctl.result.affectedRows > 0;

  const out = await attempt({ role: c.role, sub: c.sub, sql: c.sql });
  const observed = mechanismOf(out, c.kind, c.involves);
  const refused = REFUSALS.has(observed);
  const bUnchanged = isDeepStrictEqual(out.snapB, BASE.B);
  const aUnchanged = isDeepStrictEqual(out.snapA, BASE.A);
  const outcomeOk = c.expect === REFUSED ? refused : observed === c.expect;
  const matched = controlOk && outcomeOk && bUnchanged && (!refused || aUnchanged);

  let detail = out.error?.message ?? 'row inserted';
  if (!out.error && c.kind === 'select') {
    detail = `${out.result.rows.length} rows visible, ${out.result.rows.filter(c.involves).length} of them the target's`;
  }
  if (!out.error && c.kind === 'write') detail = `${out.result.affectedRows} rows changed`;
  results.push({
    section: c.section, group: c.group, target: c.table, op: c.op, role: c.role,
    expected: c.expect, observed, matched, detail,
  });

  assert.ok(controlOk, `control did not reach the target: ${ctl.error?.message ?? 'no target row'}`);
  if (c.expect === REFUSED) {
    assert.ok(refused, `NOT REFUSED: ${c.section} ${c.table} ${c.op} -> ${observed}`);
  } else {
    assert.equal(observed, c.expect, `${c.table} ${c.op}: the design is ${c.expect}`);
  }
  assert.deepEqual(out.snapB, BASE.B, "B's rows changed");
  if (refused) assert.deepEqual(out.snapA, BASE.A, "a refused statement changed A's rows");
}

/** One function call made by A, with an optional control showing the call can reach B. */
async function runFunctionCase(f) {
  let controlOk = true;
  let controlError = null;
  if (f.control) {
    const ctl = await attempt({ role: f.control.role, sub: f.control.sub ?? null, sql: f.sql });
    controlError = ctl.error?.message ?? null;
    controlOk = !ctl.error && (f.control.reaches
      ? f.control.reaches(ctl.result.rows[0]?.r)
      : !isDeepStrictEqual(ctl.snapB, BASE.B));
  }

  const out = await attempt({ role: 'authenticated', sub: A.id, sql: f.sql });
  const bUnchanged = isDeepStrictEqual(out.snapB, BASE.B);
  const result = out.result?.rows[0]?.r;
  const text = JSON.stringify(result ?? null);
  let observed;
  if (out.error) observed = /permission denied/.test(out.error.message) ? PRIVILEGE : FN_REFUSED;
  else if (!bUnchanged) observed = "CHANGED B's ROWS";
  else if (B_PRIVATE.test(text) || (!f.showsB && text.includes(B.id))) observed = "RETURNED B's DATA";
  else if (f.expect === DESIGNED) observed = DESIGNED;
  else observed = f.group === NO_ID ? OWN_DATA : NO_EFFECT;

  let checkError = null;
  if (!out.error && f.check) {
    try {
      await f.check(result, out);
    } catch (err) {
      checkError = err;
    }
  }
  const errorOk = !f.error || Boolean(out.error && f.error.test(out.error.message));
  const matched = controlOk && observed === f.expect && errorOk && !checkError && bUnchanged;

  results.push({
    section: f.section ?? 'A on B', group: f.group, target: f.fn, op: f.what, role: 'authenticated',
    expected: f.expect, observed, matched, detail: out.error?.message ?? text.slice(0, 160),
  });

  assert.ok(controlOk, `control did not reach B: ${controlError ?? 'no change to B'}`);
  assert.equal(observed, f.expect, `${f.fn} (${f.what})`);
  if (f.error) assert.match(out.error.message, f.error);
  if (checkError) throw checkError;
  assert.deepEqual(out.snapB, BASE.B, "B's rows changed");
}

// ------------------------------------------------------------ setup

const seedUser = (u, p) => `
  update public.profiles
     set first_name = '${u.first}', last_name = '${u.last}', full_name = '${u.first} ${u.last}',
         onboarding_complete = true, total_xp = ${u.xp}, avatar_config = '${p.avatar}'::jsonb,
         account_type = '${p.plan}', premium_since = ${p.plan === 'premium' ? "now() - interval '30 days'" : 'null'},
         stripe_customer_id = ${q(p.customer)}, stripe_subscription_id = ${q(p.subscription)}
   where id = '${u.id}';
  insert into public.strava_connections (user_id, access_token, refresh_token, expires_at)
    values ('${u.id}', '${p.token}-access', '${p.token}-refresh', 1900000000);
  insert into public.workouts (id, user_id, exercise_type, duration_min, intensity_level, xp_earned,
         coins_earned, total_xp_after, level_before, level_after, streak_count, notes)
    values ('${row(u, 1)}', '${u.id}', '${p.exercise}', ${p.minutes}, '${p.intensity}', ${p.workoutXp},
            ${Math.floor(p.workoutXp / 10)}, ${u.xp}, 1, 1, 1, '${p.note}');
  insert into public.meal_logs (id, user_id, meal_name, calories, image_url)
    values ('${row(u, 2)}', '${u.id}', '${p.meal}', ${p.kcal}, '${u.id}/meal.jpg');
  insert into public.ai_request_logs (id, user_id, request_type, month_key, logged_date)
    values ('${row(u, 3)}', '${u.id}', 'chat', to_char(now(), 'YYYY-MM'), current_date);
  insert into public.coin_transactions (id, user_id, kind, amount, balance_after)
    values ('${row(u, 4)}', '${u.id}', 'adjustment', 10, 10);
  insert into public.personal_records (id, user_id, exercise, weight_kg, reps)
    values ('${row(u, 5)}', '${u.id}', '${p.lift}', 60, 5);
  insert into public.coach_feedback (id, user_id, request_type, rating)
    values ('${row(u, 6)}', '${u.id}', 'plan', 'just_right');
  insert into public.activity_days (user_id, day) values ('${u.id}', current_date);
  insert into public.analytics_excluded_users (user_id, reason) values ('${u.id}', 'test');
  insert into public.friend_invite_usage (user_id, day, attempts) values ('${u.id}', current_date, 1);
  insert into public.ai_refund_logs (id, user_id, logged_date) values ('${row(u, 7)}', '${u.id}', current_date);
  insert into public.stripe_webhook_events
         (event_id, event_type, event_created, outcome, user_id, stripe_customer_id, stripe_subscription_id)
    values ('evt_seed_${u.tag}', '${p.event}', now() - interval '30 days', 'applied', '${u.id}',
            ${q(p.customer)}, ${q(p.subscription)});
  insert into storage.objects (id, bucket_id, name) values ('${row(u, 9)}', '${BUCKET}', '${u.id}/meal.jpg');
  insert into public.strava_api_calls (id, user_id) values ('${row(u, 10)}', '${u.id}');
  -- A and B have each blocked D. The rows are written directly: the matrix is
  -- about who may touch them, not about how a block comes about.
  insert into public.friend_blocks (blocker, blocked) values ('${u.id}', '${D.id}');
`;

before(async () => {
  db = await createDatabase();

  // As in a hosted Supabase project, the storage schema gives every API role
  // full table privileges on storage.objects and leaves the decision to
  // row-level security. pg-harness.mjs creates the table and its RLS switch
  // but not these grants, so without them every storage case would be refused
  // at the schema, a refusal the hosted project does not give, and the matrix
  // would be testing the shim instead of the policies.
  await db.exec(`
    grant usage on schema storage to anon, authenticated, service_role;
    grant all on storage.objects to anon, authenticated, service_role;
  `);

  // Confirmed accounts, created the way Supabase Auth creates them (the
  // sign-up trigger makes each profile).
  for (const u of [A, B, C, D]) {
    await db.query('insert into auth.users (id, email) values ($1, $2)', [u.id, u.email]);
  }

  // Everything else is seeded as the service role, the role the Edge
  // Functions use.
  await asRole(db, 'service_role', null, async () => {
    await db.exec(seedUser(A, {
      avatar: '{"version":3,"class":"knight","body":"male"}', plan: 'regular',
      customer: 'cus_ali', subscription: null, token: 'ali', exercise: 'Running', minutes: 30,
      intensity: 'Medium', workoutXp: 90, note: 'ali note', meal: 'Ali lunch', kcal: 500,
      lift: 'Bench Press', event: 'invoice.payment_failed',
    }));
    await db.exec(seedUser(B, {
      avatar: '{"version":3,"class":"mage","body":"female","secret":"bpriv"}', plan: 'premium',
      customer: 'cus_bpriv', subscription: 'sub_bpriv', token: 'bpriv', exercise: 'Swimming', minutes: 45,
      intensity: 'High', workoutXp: 180, note: 'bpriv note', meal: 'Bpriv lunch', kcal: 777,
      lift: 'Bpriv Press', event: 'checkout.session.completed',
    }));
    for (const u of [C, D]) {
      await db.exec(`update public.profiles set first_name = '${u.first}', last_name = '${u.last}',
                       onboarding_complete = true, total_xp = ${u.xp} where id = '${u.id}'`);
    }
    await db.exec(`
      insert into public.friendships (user_a, user_b) values ('${A.id}', '${C.id}'), ('${B.id}', '${C.id}');
      insert into public.friend_invites (id, inviter_id, invitee_email, invitee_id) values
        ('${INVITE.dToB}', '${D.id}', '${B.email}', '${B.id}'),
        ('${INVITE.bToD}', '${B.id}', '${D.email}', '${D.id}'),
        ('${INVITE.dToA}', '${D.id}', '${A.email}', '${A.id}'),
        ('${INVITE.aToD}', '${A.id}', '${D.email}', '${D.id}');
    `);
  });

  BASE.A = await snapshot(A);
  BASE.B = await snapshot(B);
});

after(async () => {
  if (results.length) printSummary();
  await db?.close();
});

// ------------------------------------------------------------ coverage inventory

describe('coverage: the matrix names every per-user table and every SECURITY DEFINER function', () => {
  it('the per-user tables are exactly those with a foreign key to profiles or auth.users', async () => {
    const found = (await db.query(`
      select distinct c.conrelid::regclass::text as t
        from pg_constraint c
       where c.contype = 'f' and c.connamespace = 'public'::regnamespace
         and c.confrelid in ('public.profiles'::regclass, 'auth.users'::regclass)
       order by 1`)).rows.map((r) => r.t.replace(/^public\./, '')).sort();
    assert.deepEqual(found, TABLES.map((t) => t.name).sort());

    // The only other table in public is the shop catalog, which holds no user.
    const all = (await db.query(`
      select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by 1`))
      .rows.map((r) => r.relname);
    assert.deepEqual(all.filter((n) => !found.includes(n)), ['accessories']);
  });

  it('every per-user table holds rows for both A and B, and every owner column is covered', async () => {
    for (const t of TABLES) {
      assert.ok(BASE.A[t.name].length > 0, `A has no ${t.name} row`);
      assert.ok(BASE.B[t.name].length > 0, `B has no ${t.name} row`);
    }
    assert.ok(BASE.A.storage.length > 0 && BASE.B.storage.length > 0);
  });

  it('the SECURITY DEFINER functions are exactly the ones classified below', async () => {
    const found = (await db.query(`
      select p.proname from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.prosecdef`)).rows.map((r) => r.proname).sort();
    assert.deepEqual(found, Object.keys(DEFINER_FUNCTIONS).sort());
    const tested = new Set([...FN_WITH_ID, ...FN_NO_ID, { fn: 'invite_friend' }].map((f) => f.fn));
    assert.deepEqual([...tested].sort(), found, 'every SECURITY DEFINER function has at least one case');
  });
});

// ------------------------------------------------------------ tables, by section

for (const [section, s] of Object.entries(SECTIONS)) {
  const title = {
    'A on B': "A (signed in) against B's rows: everything refused",
    'A on A': "A against A's own rows: the design, allowed or refused",
    anon: 'an anonymous visitor: everything refused',
  }[section];

  describe(title, () => {
    for (const t of TABLES) {
      const ops = [
        { op: 'select', kind: 'select', sql: `select * from public.${t.name}` },
        ...t.updates.map((u) => ({
          op: u.key, kind: 'write', sql: `update public.${t.name} set ${u.set} where ${t.where(s.target)}`,
        })),
        { op: 'delete', kind: 'write', sql: `delete from public.${t.name} where ${t.where(s.target)}` },
        {
          op: 'insert', kind: 'insert', sql: t.insert(s.target, s.actor, s.key),
          controlSetup: t.insertControlSetup?.(s.target, s.key) ?? undefined,
        },
        ...(t.upsert ? [{ op: 'upsert', kind: 'write', sql: t.upsert(s.target, s.actor, s.key) }] : []),
      ];
      for (const o of ops) {
        const expect = s.expect(t.design, o.op);
        it(`${t.name}: ${o.op} -> ${expect}`, () =>
          runStatementCase({
            section, group: 'table', table: t.name, op: o.op, kind: o.kind, sql: o.sql,
            controlSetup: o.controlSetup, role: s.role, sub: s.sub, target: s.target,
            involves: t.involves(s.target), expect,
          }));
      }
    }
  });
}

// ------------------------------------------------------------ the photo bucket

describe(`the ${BUCKET} bucket: list, read, update, delete and upload`, () => {
  for (const [section, s] of Object.entries(SECTIONS)) {
    for (const o of STORAGE_OPS) {
      const expect = section === 'A on A' ? STORAGE_DESIGN[o.op] : REFUSED;
      it(`${section}: ${o.op} -> ${expect}`, () =>
        runStatementCase({
          section, group: 'storage', table: `storage.objects (${BUCKET})`, op: o.op, kind: o.kind,
          sql: o.sql(s.target, s.actor), role: s.role, sub: s.sub, target: s.target,
          involves: inFolder(s.target), expect,
        }));
    }
  }
});

// ------------------------------------------------------------ functions

// Every SECURITY DEFINER function in public, and the argument through which a
// caller could name another user or another user's row (null: there is none;
// the function takes the caller from auth.uid()).
const DEFINER_FUNCTIONS = {
  apply_stripe_event: 'p_user_id (user id) and p_customer_id (Stripe customer id)',
  cancel_friend_invite: 'p_invite_id (row id)',
  compute_badges: 'p_user_id (user id)',
  consume_ai_credit: 'p_user_id (user id)',
  consume_meal_refund: 'p_user_id (user id)',
  consume_strava_call: 'p_user_id (user id)',
  invite_friend: 'p_email (an account email)',
  remove_friend: 'p_friend_id (user id)',
  respond_to_friend_invite: 'p_invite_id (row id)',
  get_friend_invites: null,
  get_friends_leaderboard: null,
  get_leaderboard: null,
  get_monthly_stats: null,
  get_workout_stats: null,
  handle_new_user: null,
  kit_bag: null,
  log_pr: null,
  log_workout: null,
  meal_photo_upload_allowed: null,
  record_app_open: null,
  retention_active_days: null,
  retention_cohorts: null,
  retention_report: null,
  retention_weekly_engagement: null,
};

const WITH_ID = 'function (identifier)';
const NO_ID = 'function (no identifier)';

// Each control is the same call made by someone entitled to make it, and it
// must change B's rows (or, for compute_badges, read them): proof that B's
// identifier is live and the function acts on it for the right caller.
const FN_WITH_ID = [
  {
    fn: 'compute_badges', what: "B's user id: read B's workout counts",
    sql: `select public.compute_badges('${B.id}', 0, 1, 0) as r`, expect: PRIVILEGE,
    control: { role: 'service_role', reaches: (r) => Array.isArray(r) && r.includes('first_sweat') },
  },
  {
    fn: 'consume_ai_credit', what: "B's user id: spend one of B's AI credits",
    sql: `select public.consume_ai_credit('${B.id}', 'chat', to_char(now(), 'YYYY-MM'), 1000) as r`,
    expect: PRIVILEGE, control: { role: 'service_role' },
  },
  {
    fn: 'consume_meal_refund', what: "B's user id: use up one of B's meal-photo refunds",
    sql: `select public.consume_meal_refund('${B.id}', 1000) as r`, expect: PRIVILEGE,
    control: { role: 'service_role' },
  },
  {
    fn: 'consume_strava_call', what: "B's user id: use up one of B's Strava calls",
    sql: `select public.consume_strava_call('${B.id}') as r`, expect: PRIVILEGE,
    control: { role: 'service_role' },
  },
  {
    fn: 'apply_stripe_event', what: "B's user id: forged paid checkout (Premium, B rebound to a new customer)",
    sql: `select public.apply_stripe_event('evt_forged_checkout', 'checkout.session.completed', now(),
            'cus_attacker', 'sub_attacker', '${B.id}', 'paid') as r`,
    expect: PRIVILEGE, control: { role: 'service_role' },
  },
  {
    fn: 'apply_stripe_event', what: "B's Stripe customer and subscription ids: forged cancellation",
    sql: `select public.apply_stripe_event('evt_forged_cancel', 'customer.subscription.deleted', now(),
            'cus_bpriv', 'sub_bpriv') as r`,
    expect: PRIVILEGE, control: { role: 'service_role' },
  },
  {
    fn: 'respond_to_friend_invite', what: 'invite id: accept the invite D sent to B',
    sql: `select public.respond_to_friend_invite('${INVITE.dToB}', true) as r`,
    expect: FN_REFUSED, error: /invite not found/, control: { role: 'authenticated', sub: B.id },
  },
  {
    fn: 'respond_to_friend_invite', what: 'invite id: decline the invite D sent to B',
    sql: `select public.respond_to_friend_invite('${INVITE.dToB}', false) as r`,
    expect: FN_REFUSED, error: /invite not found/, control: { role: 'authenticated', sub: B.id },
  },
  {
    fn: 'respond_to_friend_invite', what: 'invite id: accept the invite B sent to D',
    sql: `select public.respond_to_friend_invite('${INVITE.bToD}', true) as r`,
    expect: FN_REFUSED, error: /invite not found/, control: { role: 'authenticated', sub: D.id },
  },
  {
    fn: 'cancel_friend_invite', what: 'invite id: cancel the invite B sent to D',
    sql: `select public.cancel_friend_invite('${INVITE.bToD}') as r`, expect: NO_EFFECT,
    control: { role: 'authenticated', sub: B.id },
  },
  {
    fn: 'cancel_friend_invite', what: 'invite id: cancel the invite D sent to B',
    sql: `select public.cancel_friend_invite('${INVITE.dToB}') as r`, expect: NO_EFFECT,
    control: { role: 'authenticated', sub: D.id },
  },
  {
    fn: 'remove_friend', what: "B's user id: end B's friendship with C",
    sql: `select public.remove_friend('${B.id}') as r`, expect: NO_EFFECT,
    control: { role: 'authenticated', sub: C.id },
  },
  {
    // A and C are friends too, so this ends A's own friendship with C (by
    // design) and must leave B's with C alone.
    fn: 'remove_friend', what: "C's user id: end B's friendship with C",
    sql: `select public.remove_friend('${C.id}') as r`, expect: NO_EFFECT,
    control: { role: 'authenticated', sub: B.id },
  },
].map((f) => ({ ...f, group: WITH_ID }));

const LEADERBOARD_FIELDS = [
  'avatar_config', 'avatar_tier', 'current_level', 'display_name', 'equipped_kit', 'rank', 'total_xp', 'user_id',
];

const FN_NO_ID = [
  { fn: 'log_workout', what: 'log a workout', sql: `select public.log_workout('Running', 20, 'Low') as r`, expect: OWN_DATA },
  { fn: 'log_pr', what: 'log a personal record', sql: `select public.log_pr('Deadlift', 100, 5) as r`, expect: OWN_DATA },
  { fn: 'kit_bag', what: 'unequip a slot', sql: `select public.kit_bag('unequip', null, 'floor') as r`, expect: OWN_DATA },
  { fn: 'record_app_open', what: 'record an app open', sql: 'select public.record_app_open() as r', expect: OWN_DATA },
  {
    // Asked by the upload policy; called directly it answers only for the caller.
    fn: 'meal_photo_upload_allowed', what: 'ask whether one more meal photo may be uploaded',
    sql: 'select public.meal_photo_upload_allowed() as r', expect: OWN_DATA,
    check: (r) => assert.equal(r, true),
  },
  {
    fn: 'get_workout_stats', what: 'read workout stats', sql: 'select public.get_workout_stats() as r', expect: OWN_DATA,
    // A has one Running workout, B one Swimming workout.
    check: (r) => {
      assert.equal(r.summary.total, 1);
      assert.deepEqual(r.recent_workouts.map((w) => w.exercise_type), ['Running']);
    },
  },
  {
    fn: 'get_monthly_stats', what: 'read monthly stats', sql: 'select public.get_monthly_stats() as r', expect: OWN_DATA,
    // A logged 500 kcal, B 777.
    check: (r) => {
      assert.equal(r.stats.totalWorkouts, 1);
      assert.equal(Number(r.stats.totalMealCalories), 500);
    },
  },
  {
    fn: 'get_friend_invites', what: 'read invites', sql: 'select public.get_friend_invites() as r', expect: OWN_DATA,
    check: (r) => {
      assert.deepEqual(r.incoming.map((i) => i.id), [INVITE.dToA]);
      assert.deepEqual(r.outgoing.map((i) => i.id), [INVITE.aToD]);
    },
  },
  {
    fn: 'get_friends_leaderboard', what: 'read the friends board',
    sql: `select public.get_friends_leaderboard('alltime') as r`, expect: OWN_DATA,
    check: (r) => assert.deepEqual(r.entries.map((e) => e.user_id).sort(), [A.id, C.id].sort()),
  },
  {
    // The global board is public to signed-in players by design. What it
    // shows of B is fixed here: eight fields, a shortened name, nothing private.
    fn: 'get_leaderboard', what: "read the global board (B's public entry is on it)",
    sql: `select public.get_leaderboard('alltime', 50) as r`, expect: DESIGNED, showsB: true,
    check: (r) => {
      const entry = r.entries.find((e) => e.user_id === B.id);
      assert.ok(entry, 'B is on the board');
      assert.deepEqual(Object.keys(entry).sort(), LEADERBOARD_FIELDS);
      assert.equal(entry.display_name, 'Bea B.');
      assert.deepEqual(entry.avatar_config, { version: 3, class: 'mage', body: 'female' });
    },
  },
  { fn: 'retention_cohorts', what: 'run a retention report', sql: 'select * from public.retention_cohorts()', expect: PRIVILEGE },
  { fn: 'retention_active_days', what: 'run a retention report', sql: 'select * from public.retention_active_days()', expect: PRIVILEGE },
  { fn: 'retention_weekly_engagement', what: 'run a retention report', sql: 'select * from public.retention_weekly_engagement()', expect: PRIVILEGE },
  { fn: 'retention_report', what: 'run a retention report', sql: 'select public.retention_report() as r', expect: PRIVILEGE },
  { fn: 'handle_new_user', what: 'call the sign-up trigger directly', sql: 'select public.handle_new_user()', expect: FN_REFUSED, error: /trigger/ },
].map((f) => ({ ...f, group: NO_ID, section: 'A' }));

describe("SECURITY DEFINER functions called by A with B's identifier: B's data neither read nor changed", () => {
  for (const f of FN_WITH_ID) {
    it(`${f.fn} (${f.what}) -> ${f.expect}`, () => runFunctionCase(f));
  }

  it("invite_friend with B's email: the designed effect, a pending invite B may accept or decline", async () => {
    const sql = `select public.invite_friend('${B.email}') as r`;
    const out = await attempt({ role: 'authenticated', sub: A.id, sql });
    const unknown = await attempt({
      role: 'authenticated', sub: A.id, sql: `select public.invite_friend('nobody@gamefit.invalid') as r`,
    });
    assert.ifError(out.error);
    assert.ifError(unknown.error);

    const { friend_invites: invitesAfter, ...restAfter } = out.snapB;
    const { friend_invites: invitesBefore, ...restBefore } = BASE.B;
    const added = invitesAfter.filter((r) => !invitesBefore.some((b) => b.id === r.id));
    const checks = [
      // The same answer as for an address with no account: no enumeration.
      isDeepStrictEqual(out.result.rows[0].r, { ok: true }),
      isDeepStrictEqual(out.result.rows[0].r, unknown.result.rows[0].r),
      // Nothing of B changes except one new incoming invite from A.
      isDeepStrictEqual(restAfter, restBefore),
      invitesBefore.every((b) => invitesAfter.some((r) => isDeepStrictEqual(r, b))),
      added.length === 1 && added[0].inviter_id === A.id && added[0].invitee_id === B.id,
    ];
    const matched = checks.every(Boolean);
    results.push({
      section: 'A on B', group: WITH_ID, target: 'invite_friend', op: "B's email: send B a friend invite",
      role: 'authenticated', expected: DESIGNED, observed: matched ? DESIGNED : 'unexpected change', matched,
      detail: 'returns {"ok":true} as for an unregistered address; adds one pending invite (inviter A, invitee B); '
        + 'no friendship exists until B accepts',
    });
    assert.deepEqual(checks, [true, true, true, true, true]);
  });
});

describe('SECURITY DEFINER functions without an identifier, called by A: only A is read or written', () => {
  for (const f of FN_NO_ID) {
    it(`${f.fn} (${f.what}) -> ${f.expect}`, () => runFunctionCase(f));
  }
});

// ------------------------------------------------------------ summary

function printSummary() {
  const count = (list, pred = () => true) => list.filter(pred).length;
  const mechanisms = (list) => {
    const tally = {};
    for (const r of list) tally[r.observed] = (tally[r.observed] ?? 0) + 1;
    return Object.entries(tally).map(([k, v]) => `${k} ${v}`).join(', ');
  };
  const pick = (section, group) => results.filter((r) => r.section === section && r.group === group);
  const refusedLine = (label, list) =>
    `    ${label.padEnd(30)} ${String(list.length).padStart(3)} run, `
    + `${String(count(list, (r) => r.matched)).padStart(3)} refused or without effect (${mechanisms(list)})`;
  const designLine = (label, list) =>
    `    ${label.padEnd(30)} ${String(list.length).padStart(3)} run: allowed ${count(list, (r) => r.observed === ALLOWED)}, `
    + `refused by design ${count(list, (r) => REFUSALS.has(r.observed))}, `
    + `matched ${count(list, (r) => r.matched)} (${mechanisms(list)})`;

  const crossFns = pick('A on B', WITH_ID).filter((r) => r.expected !== DESIGNED);
  const designed = results.filter((r) => r.observed === DESIGNED);
  const lines = [
    '',
    'Two-account authorization matrix (tests/unit/authz-matrix.test.mjs)',
    `  cases run: ${results.length}   matched expectation: ${count(results, (r) => r.matched)}`,
    '  A (signed in) against B:',
    refusedLine('tables (SQL as PostgREST)', pick('A on B', 'table')),
    refusedLine(`storage (${BUCKET})`, pick('A on B', 'storage')),
    refusedLine("functions given B's identifier", crossFns),
    "  A against A's own rows (the design):",
    designLine('tables', pick('A on A', 'table')),
    designLine(`storage (${BUCKET})`, pick('A on A', 'storage')),
    '  anonymous visitor:',
    refusedLine('tables', pick('anon', 'table')),
    refusedLine(`storage (${BUCKET})`, pick('anon', 'storage')),
    '  functions without an identifier, called by A:',
    `    ${String(pick('A', NO_ID).length).padStart(3)} run, matched ${count(pick('A', NO_ID), (r) => r.matched)} `
      + `(${mechanisms(pick('A', NO_ID))})`,
    `  designed cross-user effects (listed, not refusals): ${designed.length}`,
    ...designed.map((r) => `    ${r.target}: ${r.op}`),
    '',
    `  ${'By table and operation'.padEnd(44)}${'A on B'.padEnd(14)}${'A on A'.padEnd(14)}anon`,
  ];
  const keyOf = (r) => `${r.target}\u0000${r.op}`;
  const grid = new Map();
  for (const r of results.filter((x) => x.group === 'table' || x.group === 'storage')) {
    if (!grid.has(keyOf(r))) grid.set(keyOf(r), { target: r.target, op: r.op });
    grid.get(keyOf(r))[r.section] = `${r.observed}${r.matched ? '' : ' !'}`;
  }
  for (const g of grid.values()) {
    lines.push(`    ${`${g.target} ${g.op}`.padEnd(42)}${(g['A on B'] ?? '').padEnd(14)}`
      + `${(g['A on A'] ?? '').padEnd(14)}${g.anon ?? ''}`);
  }
  lines.push('', '  Functions', ...results
    .filter((r) => r.group === WITH_ID || r.group === NO_ID)
    .map((r) => `    ${`${r.target} (${r.op})`.padEnd(78)} ${r.observed}${r.matched ? '' : ' !'}`));
  lines.push(
    '',
    '  allowed: ran and reached the rows | privilege: no GRANT (permission denied) | rls-filter: row-level',
    '  security hid every target row (0 rows) | rls-check: row-level security rejected the row | fn-refused:',
    "  the function raised an error | no-effect: returned, B unchanged | own-data: returned A's data only",
  );
  console.log(lines.join('\n'));

  if (process.env.AUTHZ_MATRIX_JSON) {
    writeFileSync(process.env.AUTHZ_MATRIX_JSON, `${JSON.stringify({
      generated_at: new Date().toISOString(),
      users: { A: A.id, B: B.id, C: C.id, D: D.id },
      definer_functions: DEFINER_FUNCTIONS,
      tables: TABLES.map((t) => ({ name: t.name, owners: t.owners })),
      cases: results,
    }, null, 2)}\n`);
  }
}
