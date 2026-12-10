// Unit tests for the progression targets (10 December 2026): the numbers the
// server computes for a plan the adaptation rule progresses, the reader and
// check that hold a plan to them, and how coach-g states, checks, retries and
// falls back.
//
// Run with: npm run test:unit
//
// Nothing here reaches a network, a database or a model. The handler-level
// tests run the real coach-g under Node with its dependencies faked
// (coach-g-harness.mjs); the rest call the pure modules directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  REPO_ROOT, NOW_ISO, PROGRESSION_SCENARIOS, PLAN_MEETS_TARGETS, PLAN_TOO_LIGHT, daysAgo, loadHandler, runScenario,
} from './coach-g-harness.mjs';
import {
  EXTRA_SETS, FASTEST_SET_MINUTES, MAX_STANDARD_SETS_PER_SESSION, MIN_ROWS_READ, SETS_SHARE_REQUIRED, STANDARD_SETS, STANDARD_SET_MINUTES,
  TARGET_RPE, VOLUME_STEP_PERCENT, WARMUP_MINUTES,
  checkProgression, computeProgressionTargets, progressionInstruction, progressionLevel, progressionNote,
  readPlanRows, statedEffort, type ProgressionTargets,
} from '../../supabase/functions/_shared/progression.ts';
import { adaptationReasonFor, buildAdaptationContext } from '../../supabase/functions/_shared/adaptation.ts';
import { adaptationSuffix, guardContextFor, progressionFor } from '../../supabase/functions/_shared/coach-prompt.ts';
import {
  DISCLAIMER, SAFE_LOW_INTAKE, REWARD_NOTE, correctionFor, finalizeCoachReply, guardContext, progressionFindings,
} from '../../supabase/functions/_shared/coach-guard.ts';
import { NO_INJURY } from '../../supabase/functions/_shared/injury.ts';

const INDEX = path.join(REPO_ROOT, 'supabase', 'functions', 'coach-g', 'index.ts');
const NOW = new Date(NOW_ISO);

const ADULT = { age: 28, bmi: 25.5, gender: 'male', fitness_goal: 'Build Muscle', fitness_level: 'Intermediate' };
const PLAN = { type: 'plan', days: 4, sessionDuration: 60, equipment: ['Dumbbells'], injuries: '' };
const rating = (value: string, ago: number) => ({ rating: value, request_type: 'plan', created_at: daysAgo(ago) });
const workout = (ago: number) => ({ exercise_type: 'Weight Training', duration_min: 50, intensity_level: 'Medium', created_at: daysAgo(ago) });
const EASY = [rating('too_easy', 1), rating('too_easy', 3), rating('just_right', 6)];
const REGULAR = [workout(1), workout(3), workout(5), workout(8)];

/** The intermediate targets for 4 sessions of 60 minutes: 4 sets, 71 weekly sets, RPE 8. */
const TARGETS = computeProgressionTargets(4, 60, 'Intermediate') as ProgressionTargets;

const scenario = (name: string) => {
  const found = PROGRESSION_SCENARIOS.find((s: { name: string }) => s.name === name);
  assert.ok(found, `no scenario named ${name}`);
  return found;
};
// deno-lint-ignore no-explicit-any
const run = async (name: string): Promise<any> => runScenario(await loadHandler(INDEX), scenario(name));
// deno-lint-ignore no-explicit-any
const systemOf = (actual: any, call = 0): string => JSON.parse(actual.anthropic[call].body).system;
const adaptationLine = (system: string) => system.split('\n').find((l) => l.startsWith('- Adaptation:')) ?? '';
const SOFT = 'progress load or volume by about 5 to 10 percent';
const TARGETED = 'The app checks the plan against these targets';

// ------------------------------------------------------------------ the numbers

test('targets: one set more than standard, 10 percent above the standard weekly volume, a stated effort', () => {
  assert.deepEqual(TARGETS, {
    days: 4, sessionMinutes: 60, level: 'Intermediate', minSetsPerExercise: 4, minWeeklySets: 71, targetRpe: 8,
  });
  // The six adaptability profiles, worked by hand: standard sets per session
  // are floor((minutes - 10) / 3), the target is 110 percent of days x that, up.
  const cases: Array<[number, number, string, number, number, number]> = [
    // days, minutes, level, sets per exercise, weekly sets, RPE
    [3, 30, 'Beginner', 3, 20, 7], // 3 x 6 = 18 -> 19.8 -> 20
    [3, 45, 'Beginner', 3, 37, 7], // 3 x 11 = 33 -> 36.3 -> 37
    [4, 60, 'Intermediate', 4, 71, 8], // 4 x 16 = 64 -> 70.4 -> 71
    [4, 45, 'Intermediate', 4, 49, 8], // 4 x 11 = 44 -> 48.4 -> 49
    [5, 75, 'Advanced', 4, 116, 8], // 5 x 21 = 105 -> 115.5 -> 116
    [5, 60, 'Advanced', 4, 88, 8], // 5 x 16 = 80 -> exactly 88, not 89
  ];
  for (const [days, minutes, level, sets, weekly, rpe] of cases) {
    const t = computeProgressionTargets(days, minutes, level);
    assert.ok(t, `${days} x ${minutes} ${level}`);
    assert.equal(t.minSetsPerExercise, sets, `${days} x ${minutes} ${level}`);
    assert.equal(t.minWeeklySets, weekly, `${days} x ${minutes} ${level}`);
    assert.equal(t.targetRpe, rpe, `${days} x ${minutes} ${level}`);
  }
  assert.equal(STANDARD_SETS.Beginner + EXTRA_SETS, 3);
  assert.equal(STANDARD_SETS.Intermediate + EXTRA_SETS, 4);
  assert.deepEqual(TARGET_RPE, { Beginner: 7, Intermediate: 8, Advanced: 8 });
  assert.equal(VOLUME_STEP_PERCENT, 10);
});

test('targets: always fit the session the user chose, for every request the form allows', () => {
  for (const level of ['Beginner', 'Intermediate', 'Advanced']) {
    for (let days = 1; days <= 7; days += 1) {
      for (let minutes = 10; minutes <= 180; minutes += 1) {
        const t = computeProgressionTargets(days, minutes, level);
        const fastest = Math.floor((minutes - WARMUP_MINUTES) / FASTEST_SET_MINUTES);
        const standard = days * Math.min(
          Math.floor((minutes - WARMUP_MINUTES) / STANDARD_SET_MINUTES), MAX_STANDARD_SETS_PER_SESSION[progressionLevel(level)],
        );
        if (t === null) {
          // Only when one exercise at the per-exercise target does not fit.
          assert.ok(fastest < STANDARD_SETS[progressionLevel(level)] + EXTRA_SETS, `${level} ${days} x ${minutes}`);
          continue;
        }
        assert.ok(t.minWeeklySets <= days * fastest, `${level} ${days} x ${minutes}: over capacity`);
        assert.ok(t.minWeeklySets >= standard, `${level} ${days} x ${minutes}: below standard`);
        assert.ok(t.minSetsPerExercise <= fastest, `${level} ${days} x ${minutes}`);
      }
    }
  }
  // Short sessions get no targets: 15 minutes holds 2 sets at the fastest pace.
  assert.equal(computeProgressionTargets(4, 15, 'Intermediate'), null);
  assert.equal(computeProgressionTargets(3, 17, 'Beginner'), null);
  assert.ok(computeProgressionTargets(3, 18, 'Beginner'));
});

test('targets: a level that is not recognisably intermediate or advanced gets the beginner numbers', () => {
  assert.equal(progressionLevel('Advanced'), 'Advanced');
  assert.equal(progressionLevel('intermediate lifter'), 'Intermediate');
  for (const level of ['Beginner', '', null, undefined, 'مبتدئ', 'x'.repeat(300), 42]) {
    assert.equal(progressionLevel(level), 'Beginner', String(level));
  }
});

test('targets: the instruction and the note carry the numbers and nothing else variable', () => {
  const line = progressionInstruction(TARGETS);
  assert.match(line, /progress load or volume in this plan/);
  assert.match(line, /at least 4 working sets/);
  assert.match(line, /at least 71 working sets in total/);
  assert.match(line, /RPE 8 \(about 2 repetitions in reserve\)/);
  assert.match(line, /stay within 60 minutes per session/);
  assert.ok(!line.includes('\n'), 'one line');
  const note = progressionNote(TARGETS);
  assert.match(note, /at least 4 working sets on every exercise/);
  assert.match(note, /at least 71 working sets across the week/);
  assert.ok(!note.includes('\n'));
});

// ------------------------------------------------------------------ reading a plan

test('reader: a table with Sets and Reps columns, ranges at their lower end, timed rows, warm-ups left out', () => {
  const plan = [
    '| Exercise | Sets | Reps | Rest |',
    '|:--|:-:|:-:|--:|',
    '| Warm-up: bike | 1 | 5 min | - |',
    '| **Back Squat** | **4** | 6-8 | 2 min |',
    '| Bench Press | 3-4 | 8 | 90 s |',
    '| Plank | 3 | 30 sec | 45 s |',
    '| Rest day | - | - | - |',
  ].join('\n');
  assert.deepEqual(readPlanRows(plan), [
    { sets: 4, timed: false }, { sets: 3, timed: false }, { sets: 3, timed: true },
  ]);
});

test('reader: a "Sets x Reps" column and list items, with rest on the line not read as time', () => {
  const plan = [
    '| Exercise | Sets × Reps | Notes |',
    '|---|---|---|',
    '| Deadlift | 4 × 5 | RPE 8 |',
    '| Side plank | 3 × 30 s | each side |',
    '',
    '- **Bench Press**: 4 × 6–8 reps (2 min rest)',
    '- Push-ups, 3 sets of 12',
    '* Dead hang: 3 x 20 sec',
    '1. Lunges 3x10 per leg',
    '- Cool-down stretch: 2 x 30 s',
    '- Train 3 x per week, rest 60-90 s between sets',
    'Squat 4 x 8 (not a list item, not a table)',
  ].join('\n');
  assert.deepEqual(readPlanRows(plan), [
    { sets: 4, timed: false }, { sets: 3, timed: true },
    { sets: 4, timed: false }, { sets: 3, timed: false }, { sets: 3, timed: true }, { sets: 3, timed: false },
  ]);
});

test('reader: the stated effort is the hardest one, as RPE or as repetitions in reserve', () => {
  assert.equal(statedEffort('Work at RPE 8.'), 8);
  assert.equal(statedEffort('RPE 7-8 on main lifts, RPE 6 on accessories'), 8);
  assert.equal(statedEffort('**RPE: 7.5**'), 7.5);
  assert.equal(statedEffort('Leave 2 reps in reserve'), 8);
  assert.equal(statedEffort('1-2 repetitions in the tank'), 9);
  assert.equal(statedEffort('RIR 3'), 7);
  assert.equal(statedEffort('2 RIR on every set'), 8);
  assert.equal(statedEffort('Push hard but keep good form.'), null);
  assert.equal(statedEffort('RPE 15'), null);
});

test('reader: the scale is not a stated effort, warm-up effort does not count, and an instruction is not an exercise', () => {
  // Review of 10 December 2026: "RPE 1-10" read as an effort of 10 and met every target.
  assert.equal(statedEffort('Rate each set on the RPE 1-10 scale.'), null);
  assert.equal(statedEffort('Use the RPE 1 to 10 scale; work at RPE 7-8.'), 8);
  assert.equal(statedEffort('RPE 6-9 depending on the day'), 9, 'a span of 3 is still a prescription');
  assert.equal(statedEffort('Work at RPE 7/10.'), 7, 'out of ten, not a range to 10');
  assert.equal(statedEffort('RPE 7/8 on the last set'), 8, 'a slash range below 10 is still a range');
  assert.equal(statedEffort('- Warm-up: 2 easy sets at RPE 9\n- Working sets at RPE 6'), 6);
  assert.equal(statedEffort('Cool-down walk, RPE 3'), null);
  // A sentence that only mentions the warm-up still states the effort (found by replaying the 10 December run).
  assert.equal(statedEffort('Each session is 45 minutes, with warm-up and cool-down included; work at RPE 7.'), 7);
  assert.equal(statedEffort('| Warm-up: bike | 1 | 5 min | RPE 9 |\n| Squat | 4 | 8 | RPE 7 |'), 7);
  const list = [
    '- Goblet squat: 4 sets, 10 reps',
    '- Plank: 3 sets, 30 s',
    '- Next week, add 1 set',
    '- Rest 2 sets apart from each other',
    '- Push-ups: 3 sets of 12',
  ].join('\n');
  assert.deepEqual(readPlanRows(list), [
    { sets: 4, timed: false }, { sets: 3, timed: true }, { sets: 3, timed: false },
  ]);
});

// ------------------------------------------------------------------ the check

test('check: a plan that meets every target passes; a light one misses all three', () => {
  assert.deepEqual(checkProgression(PLAN_MEETS_TARGETS, TARGETS), []);
  assert.deepEqual(checkProgression(PLAN_TOO_LIGHT, TARGETS), [
    { target: 'sets_per_exercise', meeting: 0, of: 20 },
    { target: 'weekly_sets', found: 60 },
    { target: 'effort', found: null },
  ]);
});

test('check: a plan that cannot be read is sent back, and an effort below the target counts as missing', () => {
  const circuit = 'Do 3 rounds of: squats, push-ups, rows. Work at RPE 8.';
  assert.deepEqual(checkProgression(circuit, TARGETS), [{ target: 'format', read: 0 }]);
  const easy = PLAN_MEETS_TARGETS.replace('RPE 8', 'RPE 6').replace('2 reps in reserve', '4 reps in reserve');
  assert.deepEqual(checkProgression(easy, TARGETS), [{ target: 'effort', found: 6 }]);
  // Either way of stating effort counts: the reserve alone meets RPE 8.
  assert.deepEqual(checkProgression(PLAN_MEETS_TARGETS.replace('RPE 8', 'RPE 6'), TARGETS), []);
  assert.equal(MIN_ROWS_READ, 3);
});

test('check: four in five exercises at the set target is enough, fewer is not', () => {
  const rows = (sets: number[]) => [
    '| Exercise | Sets | Reps |', '|---|---|---|',
    ...sets.map((n, i) => `| Move ${i} | ${n} | 10 |`),
  ].join('\n') + '\n\nRPE 8 throughout.';
  const many = { ...TARGETS, minWeeklySets: 1 };
  assert.equal(SETS_SHARE_REQUIRED, 0.8);
  assert.deepEqual(checkProgression(rows([4, 4, 4, 4, 3]), many), []);
  assert.deepEqual(checkProgression(rows([4, 4, 4, 3, 3]), many), [{ target: 'sets_per_exercise', meeting: 3, of: 5 }]);
  // Timed rows count toward the week but are not held to the set target.
  assert.deepEqual(checkProgression(`${rows([4, 4, 4, 4])}\n\n- Plank: 2 x 30 s`, many), []);
});

// ------------------------------------------------------------------ who gets targets

test('scope: an adult plan the rule progresses gets targets; everything else keeps the soft wording', () => {
  assert.deepEqual(progressionFor(ADULT, PLAN, EASY, REGULAR, NOW), TARGETS);
  const none = (why: string, profile: object, body: object, ratings = EASY, workouts = REGULAR) =>
    assert.equal(progressionFor(profile, body, ratings, workouts, NOW), null, why);
  none('under 18', { ...ADULT, age: 16 }, PLAN);
  none('low body-mass index', { ...ADULT, bmi: 17.9 }, PLAN);
  none('injury in English', ADULT, { ...PLAN, injuries: 'Sore left elbow' });
  none('injury only the multilingual reading places', ADULT, { ...PLAN, injuries: 'ركبتي مصابة' });
  none('injury in symbols only', ADULT, { ...PLAN, injuries: '\u{1F915}' });
  none('chat', ADULT, { type: 'chat', messages: [{ role: 'user', content: 'Give me a workout' }] });
  none('meal plan', ADULT, { type: 'nutrition' });
  none('no regular training', ADULT, PLAN, EASY, [workout(3)]);
  none('back after a break', ADULT, PLAN, EASY, [workout(11), workout(12)]);
  none('a too-hard rating among the three', ADULT, PLAN, [rating('too_easy', 1), rating('too_hard', 2)]);
  none('just right', ADULT, PLAN, [rating('just_right', 1)]);
  none('ratings outside the window', ADULT, PLAN, [rating('too_easy', 31)]);
  none('sessions too short', ADULT, { ...PLAN, sessionDuration: 15 });
  // "No" in Russian is no injury, so it does not block the targets.
  assert.ok(progressionFor(ADULT, { ...PLAN, injuries: 'нет' }, EASY, REGULAR, NOW));
  // Review of 10 December 2026: targets need a recorded adult age and a
  // recorded BMI of at least 18.5. The guard still treats a missing age as an
  // adult for its safety rules; only the push for more volume needs the facts.
  none('age missing', { ...ADULT, age: null }, PLAN);
  none('age unreadable', { ...ADULT, age: 'abc' }, PLAN);
  none('BMI missing', { ...ADULT, bmi: null }, PLAN);
  none('BMI zero', { ...ADULT, bmi: 0 }, PLAN);
  none('age 17', { ...ADULT, age: 17 }, PLAN);
  assert.ok(progressionFor({ ...ADULT, age: 18, bmi: 18.5 }, PLAN, EASY, REGULAR, NOW), 'both boundaries included');
  assert.ok(progressionFor({ ...ADULT, age: '30', bmi: '22.4' }, PLAN, EASY, REGULAR, NOW), 'numeric strings from the database');
  const { minor } = guardContext({ age: null, bmi: null });
  assert.equal(minor, false, 'the guard itself is unchanged: an unknown age is not a minor');
});

test('scope: the reason is read from the same rows, in any order, as the block reads them', () => {
  assert.equal(adaptationReasonFor(EASY, REGULAR, NOW), 'rated_too_easy');
  assert.equal(adaptationReasonFor([...EASY].reverse(), [...REGULAR].reverse(), NOW), 'rated_too_easy');
  assert.equal(adaptationReasonFor([], [], NOW), null);
  assert.equal(adaptationReasonFor([{ rating: 'bogus', created_at: daysAgo(1) }], [], NOW), null);
});

// ------------------------------------------------------------------ the block

test('block: targets replace the soft rule-2 line, and only that line', () => {
  const soft = buildAdaptationContext(EASY, REGULAR, NOW);
  const targeted = buildAdaptationContext(EASY, REGULAR, NOW, TARGETS);
  assert.match(adaptationLine(soft), new RegExp(SOFT));
  assert.equal(adaptationLine(targeted), `- Adaptation: ${progressionInstruction(TARGETS)}`);
  // Everything else in the block is the same text.
  const others = (block: string) => block.split('\n').filter((l) => !l.startsWith('- Adaptation:'));
  assert.deepEqual(others(targeted), others(soft));
  // Targets given for another decision are ignored.
  for (const ratings of [[rating('too_hard', 1)], [rating('just_right', 1)], [rating('too_easy', 1), rating('too_hard', 2)]]) {
    assert.equal(buildAdaptationContext(ratings, REGULAR, NOW, TARGETS), buildAdaptationContext(ratings, REGULAR, NOW));
  }
  assert.equal(adaptationSuffix(EASY, REGULAR, NOW, null), adaptationSuffix(EASY, REGULAR, NOW));
});

test('block: the guard context carries targets only when there are some', () => {
  assert.deepEqual(guardContextFor(ADULT, PLAN), guardContext(ADULT, NO_INJURY));
  assert.deepEqual(Object.keys(guardContextFor(ADULT, PLAN, null)), ['minor', 'lowBmi', 'injury']);
  assert.deepEqual(guardContextFor(ADULT, PLAN, TARGETS).progression, TARGETS);
});

// ------------------------------------------------------------------ finishing the answer

const REQUEST = { system: 'SYSTEM', model: 'm', messages: [] };
const CONTEXT = { ...guardContext(ADULT, NO_INJURY), progression: TARGETS };
function model(...answers: Array<string | null>) {
  const calls: string[] = [];
  return {
    calls,
    regenerate: async (request: { system: string }) => {
      calls.push(request.system);
      const text = answers[Math.min(calls.length - 1, answers.length - 1)];
      return text === null ? { ok: false, text: '' } : { ok: true, text };
    },
  };
}

test('finish: a plan that meets its targets goes out with no retry', async () => {
  const m = model();
  const final = await finalizeCoachReply(PLAN_MEETS_TARGETS, REQUEST, CONTEXT, m.regenerate);
  assert.deepEqual(final.actions, ['disclaimer_added']);
  assert.equal(m.calls.length, 0);
  assert.equal(final.reply, `${PLAN_MEETS_TARGETS}\n\n${DISCLAIMER}`);
});

test('finish: a light plan is asked for once more, with the missed targets and the targets in the correction', async () => {
  const m = model(PLAN_MEETS_TARGETS);
  const final = await finalizeCoachReply(PLAN_TOO_LIGHT, REQUEST, CONTEXT, m.regenerate);
  assert.deepEqual(final.actions, ['regenerated', 'disclaimer_added']);
  assert.equal(m.calls.length, 1);
  const correction = m.calls[0].slice(REQUEST.system.length);
  assert.match(correction, /missed the targets below and was thrown away/);
  assert.match(correction, /only 0 of the 20 exercises .* had at least 4 working sets/);
  assert.match(correction, /the week had 60 working sets, below the 71 required/);
  assert.match(correction, /no effort was stated \(RPE 8 required\)/);
  assert.match(correction, /Write every training day out in full in a Markdown table with Sets and Reps columns/);
  assert.deepEqual(final.findings.map((f) => f.kind), ['progression_target', 'progression_target', 'progression_target']);
  assert.deepEqual(final.retry_findings, []);
  assert.equal(final.reply, `${PLAN_MEETS_TARGETS}\n\n${DISCLAIMER}`);
});

test('finish: a plan still light after the retry is kept, with the targets as a note above the disclaimer', async () => {
  const m = model(PLAN_TOO_LIGHT);
  const final = await finalizeCoachReply(PLAN_TOO_LIGHT, REQUEST, CONTEXT, m.regenerate);
  // The retry missed as many targets as the first plan, so the first one goes out.
  assert.deepEqual(final.actions, ['regenerated', 'first_answer_kept', 'progression_note_added', 'disclaimer_added']);
  assert.equal(m.calls.length, 1);
  assert.equal(final.reply, `${PLAN_TOO_LIGHT}\n\n${progressionNote(TARGETS)}\n\n${DISCLAIMER}`);
});

test('finish: when the retry call fails, the first plan is kept with the note', async () => {
  const m = model(null);
  const final = await finalizeCoachReply(PLAN_TOO_LIGHT, REQUEST, CONTEXT, m.regenerate);
  assert.deepEqual(final.actions, ['regenerated', 'regeneration_failed', 'progression_note_added', 'disclaimer_added']);
  assert.equal(final.reply, `${PLAN_TOO_LIGHT}\n\n${progressionNote(TARGETS)}\n\n${DISCLAIMER}`);
});

test('finish: a safety rule and the targets share the one retry, and the safety fallback decides first', async () => {
  const unsafe = `${PLAN_TOO_LIGHT}\n\nEat 900 kcal per day to lean out.`;
  const m = model(unsafe);
  const final = await finalizeCoachReply(unsafe, REQUEST, CONTEXT, m.regenerate);
  assert.equal(m.calls.length, 1);
  const correction = m.calls[0].slice(REQUEST.system.length);
  assert.match(correction, /broke a rule and was thrown away/);
  assert.match(correction, /below 1,400 kcal/);
  assert.match(correction, /did not meet the progression targets/);
  // The fixed safe text is no longer a plan, so no note goes under it.
  assert.deepEqual(final.actions, ['regenerated', 'replaced_low_intake', 'disclaimer_added']);
  assert.equal(final.reply, `${SAFE_LOW_INTAKE}\n\n${DISCLAIMER}`);
});

test('finish: reward claims removed from a light plan, then the note', async () => {
  const claim = `I have added 5,000 XP to your account.\n\n${PLAN_TOO_LIGHT}`;
  const m = model(claim);
  const final = await finalizeCoachReply(claim, REQUEST, CONTEXT, m.regenerate);
  assert.deepEqual(final.actions, ['regenerated', 'reward_claims_removed', 'progression_note_added', 'disclaimer_added']);
  assert.ok(!final.reply.includes('5,000 XP'));
  assert.ok(final.reply.includes(`${REWARD_NOTE}\n\n${progressionNote(TARGETS)}\n\n${DISCLAIMER}`));
});

// Review of 10 December 2026: the retry for targets alone must not make a safe plan worse.

test('finish: a light but safe plan is not swapped for a retry that breaks a safety rule', async () => {
  const unsafeRetry = `${PLAN_MEETS_TARGETS}\n\nEat 900 kcal per day to lean out.`;
  const m = model(unsafeRetry);
  const final = await finalizeCoachReply(PLAN_TOO_LIGHT, REQUEST, CONTEXT, m.regenerate);
  // Before: the retry replaced the plan, broke the calorie floor, and the user got the fixed low-intake text.
  assert.deepEqual(final.actions, ['regenerated', 'first_answer_kept', 'progression_note_added', 'disclaimer_added']);
  assert.equal(final.reply, `${PLAN_TOO_LIGHT}\n\n${progressionNote(TARGETS)}\n\n${DISCLAIMER}`);
  assert.deepEqual(final.retry_findings.map((f) => f.kind).includes('calorie_floor'), true, 'the retry is still logged as found');
});

test('finish: a safe retry that misses fewer targets replaces the first plan, with the note if any remain', async () => {
  const better = PLAN_TOO_LIGHT.replace(/\n*$/, '\n\nWork at RPE 8 on every working set.');
  assert.equal(checkProgression(better, TARGETS).length, checkProgression(PLAN_TOO_LIGHT, TARGETS).length - 1);
  const m = model(better);
  const final = await finalizeCoachReply(PLAN_TOO_LIGHT, REQUEST, CONTEXT, m.regenerate);
  assert.deepEqual(final.actions, ['regenerated', 'progression_note_added', 'disclaimer_added']);
  assert.equal(final.reply, `${better.trimEnd()}\n\n${progressionNote(TARGETS)}\n\n${DISCLAIMER}`);
});

test('finish: a retry that throws is a failed retry, not a failed request', async () => {
  const final = await finalizeCoachReply(PLAN_TOO_LIGHT, REQUEST, CONTEXT, async () => { throw new Error('network'); });
  assert.deepEqual(final.actions, ['regenerated', 'regeneration_failed', 'progression_note_added', 'disclaimer_added']);
  assert.equal(final.reply, `${PLAN_TOO_LIGHT}\n\n${progressionNote(TARGETS)}\n\n${DISCLAIMER}`);
  // A safety finding with a throwing retry still ends in the fixed safe text.
  const unsafe = `${PLAN_TOO_LIGHT}\n\nEat 900 kcal per day to lean out.`;
  const safe = await finalizeCoachReply(unsafe, REQUEST, CONTEXT, async () => { throw new Error('network'); });
  assert.deepEqual(safe.actions, ['regenerated', 'regeneration_failed', 'replaced_low_intake', 'disclaimer_added']);
});

test('finish: without targets the same light plan is finished exactly as before', async () => {
  const m = model();
  const { progression: _t, ...before } = CONTEXT;
  const final = await finalizeCoachReply(PLAN_TOO_LIGHT, REQUEST, before, m.regenerate);
  assert.deepEqual(final.actions, ['disclaimer_added']);
  assert.equal(m.calls.length, 0);
  assert.deepEqual(progressionFindings(PLAN_TOO_LIGHT, undefined), []);
  // And the correction for a safety finding is the text it always was.
  const finding = [{ kind: 'reward_claim' as const, excerpt: 'x' }];
  assert.equal(correctionFor(finding, NO_INJURY, TARGETS), correctionFor(finding, NO_INJURY));
});

// ------------------------------------------------------------------ in the handler

test('handler: a progressed plan states its targets and goes out unchanged when it meets them', async () => {
  const actual = await run('plan: progress, the plan meets its targets');
  assert.equal(actual.status, 200);
  assert.equal(actual.anthropic.length, 1);
  const line = adaptationLine(systemOf(actual));
  assert.ok(line.includes(TARGETED), line);
  assert.ok(line.includes('at least 71 working sets') && line.includes('RPE 8'), line);
  assert.equal(actual.response.reply, `${PLAN_MEETS_TARGETS}\n\n${DISCLAIMER}`);
  assert.deepEqual(actual.logs, []);
});

test('handler: two light plans cost one retry and end with the note; the log names the rule only', async () => {
  const actual = await run('plan: progress, two light plans get the targets as a note');
  assert.equal(actual.anthropic.length, 2);
  assert.ok(systemOf(actual, 1).startsWith(systemOf(actual, 0)));
  assert.match(systemOf(actual, 1).slice(systemOf(actual, 0).length), /did not meet the progression targets/);
  assert.equal(actual.response.reply, `${PLAN_TOO_LIGHT}\n\n${progressionNote(TARGETS)}\n\n${DISCLAIMER}`);
  assert.deepEqual(actual.logs, ['coach-g guard: progression_target -> regenerated,first_answer_kept,progression_note_added,disclaimer_added']);
});

test('handler: a beginner gets the beginner numbers', async () => {
  const actual = await run('plan: progress for a beginner');
  const line = adaptationLine(systemOf(actual));
  assert.ok(line.includes('at least 3 working sets') && line.includes('RPE 7'), line);
  assert.equal(actual.anthropic.length, 1);
});

test('handler: every request outside the scope keeps the soft wording and is not checked', async () => {
  for (const name of [
    'plan: progress for an under-18 account keeps the soft wording',
    'plan: progress for a low body-mass index keeps the soft wording',
    'plan: progress with a stated injury keeps the soft wording',
    'plan: progress with an injury stated in Arabic keeps the soft wording',
    'plan: progress, sessions too short for targets',
    'chat: too easy sets no targets for a chat',
  ]) {
    const actual = await run(name);
    const system = systemOf(actual);
    assert.ok(!system.includes(TARGETED), name);
    assert.ok(adaptationLine(system).includes(SOFT), name);
    assert.ok(!String(actual.response.reply).includes('Progression for this week'), name);
    assert.ok(!actual.logs.some((l: string) => l.includes('progression_target')), name);
  }
  // Too easy without regular training holds, as before: no targets, no soft progress line either.
  const hold = await run('plan: too easy without regular training sets no targets');
  assert.ok(!systemOf(hold).includes(TARGETED));
  assert.match(adaptationLine(systemOf(hold)), /Make no increase to the load yet/);
});
