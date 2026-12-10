// App-side fixes from the review of b961c4f (10 December 2026).
//
// Run with: npx tsx --test tests/unit/audit-app-2026-12-10.test.ts
//
// The badge grid, the analytics setup and the PostHog behaviour it relies on
// run under Node. The screens and the context import through Vite's '@/'
// alias and need a browser, so for those the tests read the source, as
// client-audit.test.ts and audit-run3.test.ts do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import BadgeGrid from '../../src/components/gamefit/BadgeGrid.jsx';
import { BADGES } from '../../src/lib/badges.js';
import { getCurrentLevelXP, getNextLevelXP } from '../../src/lib/mockData.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
// Line endings normalised: a Windows checkout has CRLF.
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n');
/** The text from the first `start` to the next `end` after it. */
const between = (text: string, start: string, end: string) => {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `could not find ${start}`);
  const to = text.indexOf(end, from + start.length);
  assert.ok(to > from, `could not find ${end} after ${start}`);
  return text.slice(from, to);
};

// ================================================= 1. the completion screen

test('1: the completion screen shows only this workout\'s answer, and says it is saving until then', () => {
  const train = source('src/pages/Train.jsx');
  // The context's value outlives the screen and held the previous workout's answer.
  assert.match(train, /const \{ addWorkout, user \} = useGameFit\(\);/);
  assert.doesNotMatch(train, /lastWorkoutResult\?\./);
  const finish = between(train, 'const finishWorkout = () => {', '\n  };');
  assert.match(finish, /\}\)\.then\(\s*res => setResult\(res\),\s*err => setSaveError\(/,
    'the answer comes from this call, and a failed save still shows its error');
  const complete = between(train, "if (phase === 'complete' && xpGain) {", '\n  }\n');
  assert.match(complete, /const pending = !result && !saveError;/);
  assert.match(complete, /result\?\.user\?\.current_streak/);
  assert.match(complete, /result\?\.new_badges/);
  const screen = train.slice(train.indexOf('function CompletionScreen('));
  assert.match(screen, /saveError \? 'Not Saved' : pending \? 'Saving workout…' : 'Workout Complete!'/);
  assert.match(screen, /\{pending \? '…' : streak\}/, 'the streak from before this workout is not shown as its result');
  assert.match(screen, /if \(pending \|\| saveError \|\| REDUCED_MOTION\) return;/, 'no celebration before the save');

  // The context also drops the old answer before it asks the server.
  const ctx = source('src/lib/GameFitContext.jsx');
  const add = between(ctx, 'const addWorkout = useCallback(async (workout) => {', "callRpc('log_workout'");
  assert.match(add, /setLastWorkoutResult\(null\);/);
});

// ================================================= 2. the workout timer

test('2: the timer reads the time left from the clock, on every tick and on return to the foreground', () => {
  const train = source('src/pages/Train.jsx');
  const start = between(train, 'const startWorkout = () => {', '\n  };');
  assert.match(start, /endAtRef\.current = Date\.now\(\) \+ res\.data \* 60 \* 1000;/);
  const effect = between(train, "if (phase !== 'timer') return undefined;", '}, [phase]);');
  assert.match(effect, /Math\.ceil\(\(endAtRef\.current - Date\.now\(\)\) \/ 1000\)/);
  assert.match(effect, /if \(left === 0\) finishRef\.current\(\);/, 'reaching zero still finishes the workout');
  assert.match(effect, /document\.addEventListener\('visibilitychange', onVisible\);/);
  assert.match(effect, /document\.removeEventListener\('visibilitychange', onVisible\);/);
  assert.doesNotMatch(train, /t - 1/, 'no count of ticks');
  // One log per workout, whichever of the tick, the foreground check or Finish Early comes first.
  const finish = between(train, 'const finishWorkout = () => {', '\n  };');
  assert.match(finish, /^const finishWorkout = \(\) => \{\s*if \(!endAtRef\.current\) return;[^\n]*\n\s*endAtRef\.current = 0;/);
  assert.match(train, /onClick=\{\(\) => \{ endAtRef\.current = 0; clearInterval\(intervalRef\.current\); setPhase\('setup'\); \}\}/,
    'Cancel stops the clock');
  // What a finished workout logs: the whole minutes trained, which is the
  // planned duration when the timer runs out. Until 11 December 2026 Finish
  // Early also logged the planned duration (finding 17 of this audit; the
  // rule is in tests/unit/app-findings-2026-12-11.test.ts).
  assert.match(finish, /const minutes = minutesTrained\(startedAtRef\.current, plannedRef\.current\);/);
  assert.match(finish, /duration_min: minutes,/);
});

// ================================================= 3. badges and the workout total

test('3: every badge id the server writes has a cell in the grid, and every cell is one the server writes', () => {
  const dir = join(ROOT, 'supabase/migrations');
  const server = new Set<string>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql'))) {
    for (const m of readFileSync(join(dir, file), 'utf8').matchAll(/array_append\(v_badges, '([a-z0-9_]+)'\)/g)) server.add(m[1]);
  }
  assert.deepEqual([...server].sort(), BADGES.map((b) => b.id).sort());
});

test('3: the badge grid shows what the server holds, however many workouts are in memory', () => {
  const render = (user: Record<string, unknown>) => renderToStaticMarkup(React.createElement(BadgeGrid, { user }));
  const earnedCells = (html: string) => (html.match(/>Earned</g) || []).length;

  // Half Century and Century Club need 50 and 100 workouts; memory holds 20.
  const veteran = render({ badges: ['first_sweat', 'ten_workouts', 'fifty_workouts', 'century', 'record_setter'] });
  assert.match(veteran, /5\/16 earned/);
  assert.equal(earnedCells(veteran), 5);

  // An id the grid does not know is not counted.
  assert.match(render({ badges: ['first_sweat', 'not_a_badge'] }), /1\/16 earned/);

  // Nothing is worked out on the client: big totals without server badges earn nothing.
  const none = render({ badges: [], total_xp: 50_000, current_level: 10, best_streak: 40 });
  assert.match(none, /0\/16 earned/);
  assert.equal(earnedCells(none), 0);
  assert.match(render({}), /0\/16 earned/, 'a profile not loaded yet');
});

test('3: Total Workouts is the server\'s count, with the 20 recent rows kept for everything else', () => {
  const ctx = source('src/lib/GameFitContext.jsx');
  assert.match(ctx, /supabase\.from\('workouts'\)\.select\('\*'\)\s*\.order\('created_at', \{ ascending: false \}\)\.limit\(20\)/,
    'the recent list is unchanged');
  assert.match(ctx, /supabase\.from\('workouts'\)\.select\('id', \{ count: 'exact', head: true \}\)\s*\.eq\('user_id', me\.id\)/);
  assert.match(ctx, /setWorkoutCount\(workoutCountRes\.count \?\? null\);/);
  // Counted again after a save, not +1: a refresh during the save may already include it (review, 10 December 2026).
  assert.match(ctx, /select\('id', \{ count: 'exact', head: true \}\)\.eq\('user_id', res\.workout\.user_id\)[\s\S]*?setWorkoutCount\(count\)/,
    'a saved workout is counted again');
  assert.doesNotMatch(ctx, /c \+ 1\)/);
  // A load still in flight at logout cannot put the old account back.
  assert.match(ctx, /sessionGeneration\.current \+= 1;/);
  assert.match(ctx, /const me = await getMe\(\);\s*if \(stale\(\)\) return;/);
  assert.match(ctx, /user, workouts, workoutCount,/);

  const profile = source('src/pages/Profile.jsx');
  assert.match(profile, /\{ label: 'Total Workouts', value: workoutCount \?\? workouts\.length \}/);
  assert.match(profile, /<BadgeGrid user=\{user\} \/>/);
});

// ================================================= 4. saving the profile

test('4: Saved shows only after the write succeeds, and a failure keeps the form open with its error', () => {
  const profile = source('src/pages/Profile.jsx');
  const save = between(profile, 'const handleSave = async () => {', '\n  };');
  const write = save.indexOf('await updateUser({');
  assert.ok(write > 0, 'the save is awaited');
  assert.ok(save.indexOf('setSaved(true);') > write, 'Saved comes after the write');
  assert.ok(save.indexOf('setEditing(false);') > write);
  assert.match(save, /catch \(err\) \{\s*setFormError\(err\?\.message \|\| 'Could not save your profile\. Please try again\.'\);\s*return;/);
  assert.match(save, /finally \{\s*setSaving\(false\);/);
});

test('4: the form fills from the loaded profile, and Edit waits until there is one', () => {
  const profile = source('src/pages/Profile.jsx');
  assert.match(profile, /const profileLoaded = Boolean\(user\.id\);/);
  assert.match(profile, /if \(!editing\) setForm\(formFrom\(user\)\);\s*\}, \[user, editing\]\);/);
  assert.match(between(profile, 'const startEditing = () => {', '\n  };'), /if \(!profileLoaded\) return;\s*setForm\(formFrom\(user\)\);/);
  assert.match(profile, /onClick=\{\(\) => editing \? handleSave\(\) : startEditing\(\)\}\s*disabled=\{saving \|\| !profileLoaded\}/);
  // The old form was filled once, at mount, from whatever the context held then.
  assert.doesNotMatch(profile, /useState\(\{\s*first_name: user\.first_name/);
});

// ================================================= 5. back from checkout, and pull-to-refresh

test('5: back from checkout, the profile is read again every 2 s for up to 20 s until it is premium', () => {
  const profile = source('src/pages/Profile.jsx');
  assert.match(profile, /const PREMIUM_POLL_MS = 2000;/);
  assert.match(profile, /const PREMIUM_POLL_TRIES = 10;/);
  const arrival = between(profile, "get('premium') === 'success') {", '\n    }');
  assert.match(arrival, /setAwaitingPremium\(true\);/);
  const poll = between(profile, 'if (!awaitingPremium) return undefined;', '}, [awaitingPremium, isPremium, refreshUser]);');
  assert.match(poll, /if \(isPremium\) \{\s*setAwaitingPremium\(false\);/, 'stops once premium');
  assert.match(poll, /await refreshUser\(\);\s*if \(cancelled\) return;/);
  assert.match(poll, /if \(tries >= PREMIUM_POLL_TRIES\) setAwaitingPremium\(false\);\s*else timer = setTimeout\(poll, PREMIUM_POLL_MS\);/);
  assert.match(poll, /cancelled = true;\s*clearTimeout\(timer\);/, 'the timer is cleared on unmount');

  // refreshUser re-runs the context's own profile load.
  const ctx = source('src/lib/GameFitContext.jsx');
  assert.match(ctx, /const loadUser = useCallback\(async \(\) => \{/);
  assert.match(ctx, /React\.useEffect\(\(\) => \{\s*loadUser\(\);\s*\}, \[loadUser\]\);/);
  assert.match(ctx, /refreshUser: loadUser,/);
});

test('5: pull-to-refresh on Home reloads the profile instead of waiting 1.5 s', () => {
  const dashboard = source('src/pages/Dashboard.jsx');
  const refresh = between(dashboard, 'const handlePullRefresh = async () => {', '\n  };');
  assert.match(refresh, /await refreshUser\(\);/);
  assert.match(refresh, /finally \{\s*setRefreshing\(false\);/);
  assert.doesNotMatch(dashboard, /setTimeout\(r, 1500\)/);
});

// ================================================= 6. the top rank on Home

test('6: at level 10 the ring is full and the figure is the XP past the top threshold', () => {
  // Why it needs a case of its own: the top level has no next threshold.
  assert.equal(getNextLevelXP(10), getCurrentLevelXP(10));
  const dashboard = source('src/pages/Dashboard.jsx');
  assert.match(dashboard, /const maxed = level >= 10;/);
  assert.match(dashboard, /const xpPastTop = Math\.max\(user\.total_xp - currentLevelXP, 0\);/);
  assert.match(dashboard, /value=\{maxed \? 1 : user\.total_xp - currentLevelXP\}\s*max=\{maxed \? 1 : nextLevelXP - currentLevelXP\}/);
  assert.match(dashboard, /\{\(maxed \? xpPastTop : xpToGo\)\.toLocaleString\(\)\}/);
  assert.match(dashboard, /\{maxed \? 'XP past the top rank' : `XP to \$\{nextTitle\}`\}/);
  assert.match(dashboard, /`\$\{user\.total_xp\.toLocaleString\(\)\} XP\. Top rank reached`/);
  // The thresholds themselves are untouched.
  assert.match(source('src/lib/mockData.js'), /LEVEL_THRESHOLDS = \[0, 500, 1500, 3000, 5500, 8000, 12000, 18000, 26000, 35000\];/);
});

// ================================================= 7. PostHog keeps no tokens in localStorage

test('7: initAnalytics strips URL fragments before PostHog stores anything, turns replay off, and needs a key', async () => {
  const analytics = source('src/lib/analytics.js');
  assert.ok(analytics.includes("await import('posthog-js')"), 'PostHog is still loaded on demand');
  const dir = mkdtempSync(join(tmpdir(), 'gamefit-posthog-'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(join(dir, 'scrub-url.js'), source('src/lib/scrub-url.js'));
  const g = globalThis as Record<string, unknown>;
  try {
    const load = async (key: string | undefined, name: string) => {
      const file = join(dir, `${name}.mjs`);
      writeFileSync(file, analytics
        .replace("import * as Sentry from '@sentry/react';", 'const Sentry = { init() {}, setUser() {} };')
        .replace("await import('posthog-js')", 'globalThis.__posthogImport()')
        .replaceAll('import.meta.env', `(${JSON.stringify({ VITE_POSTHOG_KEY: key, MODE: 'test' })})`));
      return import(pathToFileURL(file).href);
    };
    const inits: Array<[string, Record<string, unknown>]> = [];
    let imports = 0;
    g.__posthogImport = () => {
      imports += 1;
      return { default: { init: (k: string, config: Record<string, unknown>) => { inits.push([k, config]); } } };
    };

    await (await load(undefined, 'without-key')).initAnalytics();
    assert.equal(imports, 0, 'no key: PostHog is never loaded');

    await (await load('phc_test', 'with-key')).initAnalytics();
    assert.equal(inits.length, 1);
    const [key, config] = inits[0];
    assert.equal(key, 'phc_test');
    assert.equal(config.disable_capture_url_hashes, true);
    assert.equal(config.disable_session_recording, true);
    assert.equal(config.before_send, (await import(pathToFileURL(join(dir, 'scrub-url.js')).href)).scrubPosthogEvent);
    assert.equal(config.persistence, 'localStorage');
    assert.equal(config.autocapture, false);
  } finally {
    delete g.__posthogImport;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('7: the installed posthog-js honours disable_capture_url_hashes where it stores the first page', () => {
  // The finding: $initial_person_info is written from location.href into
  // persistence, which before_send never sees. This runs the library's own
  // persistence code on a sign-in address with tokens in the fragment.
  const require = createRequire(import.meta.url);
  const lib = join(ROOT, 'node_modules/posthog-js/lib/src');
  const g = globalThis as Record<string, unknown>;
  // Node has no location; posthog-js reads globalThis.location when it loads.
  g.location = {
    href: 'https://app.example/dashboard#access_token=SECRET&refresh_token=RT&type=signup',
    protocol: 'https:', host: 'app.example',
  };
  try {
    const { defaultConfig } = require(join(lib, 'posthog-core.js'));
    const { PostHogPersistence } = require(join(lib, 'posthog-persistence.js'));
    const stored = (strip: boolean) => {
      // A token of its own each, because memory persistence is shared by name.
      const config = { ...defaultConfig(), token: `phc_${strip}`, persistence: 'memory', disable_capture_url_hashes: strip };
      const persistence = new PostHogPersistence(config);
      persistence.set_initial_person_info();
      return { info: persistence.props.$initial_person_info, props: persistence.get_initial_props() };
    };
    const kept = stored(false);
    assert.match(kept.info.u, /refresh_token=RT/, 'without the option the token is stored (the finding)');
    const stripped = stored(true);
    assert.equal(stripped.info.u, 'https://app.example/dashboard');
    assert.equal(stripped.props.$initial_current_url, 'https://app.example/dashboard');
    assert.doesNotMatch(JSON.stringify(stripped), /SECRET|RT&|access_token/);
    // And the option replay depends on exists under the name used.
    assert.equal(defaultConfig().disable_session_recording, false);
  } finally {
    delete g.location;
  }
});

// ================================================= 8. Android backup

test('8: Android does not back up the app data, which holds the Supabase refresh token', () => {
  const manifest = source('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /android:allowBackup="false"/);
  assert.doesNotMatch(manifest, /android:allowBackup="true"/);
});
