// Evaluation 1, Part A: the adaptation rule, with no model.
//
// Two independent checks. First, every profile and feedback state produces the
// expected decision in the request production would send. Second, the rule
// function is compared with a separate implementation written from the prose
// description, over every possible sequence of up to five ratings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAdaptationContext, decideAdaptation, RATINGS, workoutActivity,
  type Adaptation, type DifficultyRating, type WorkoutActivity,
} from '../../supabase/functions/_shared/adaptation.ts';
import { partA } from '../adaptability/index.ts';
import { BASELINE, NOW, PROFILES, STATES } from '../adaptability/cases.ts';

test('every profile and feedback state gives the expected decision', () => {
  const rows = partA();
  assert.equal(rows.length, PROFILES.length * STATES.length);
  assert.equal(rows.length, 66);
  for (const row of rows) {
    assert.equal(row.decided, row.expected, `${row.profile} / ${row.state}`);
    assert.equal(row.pass, true, `${row.profile} / ${row.state}`);
  }
});

test('the case set covers the required profiles and states', () => {
  for (const level of ['Beginner', 'Intermediate', 'Advanced']) {
    assert.ok(PROFILES.filter((p) => p.profile.fitness_level === level).length >= 2, level);
  }
  assert.ok(new Set(PROFILES.map((p) => p.profile.fitness_goal)).size >= 4);
  const decisions = new Set(STATES.map((s) => s.expected));
  for (const decision of ['ease', 'progress', 'hold', 'keep', 'none', 'no_block']) assert.ok(decisions.has(decision as Adaptation), decision);
  for (const id of [BASELINE, 'too-easy-x3', 'too-hard-x3', 'just-right-x3', 'mixed-hold', 'stale-too-hard', 'low-activity-no-ratings']) {
    assert.ok(STATES.some((s) => s.id === id), id);
  }
});

test('ratings older than 30 days leave the request identical to the baseline', () => {
  const rows = partA();
  for (const row of rows.filter((r) => r.state === 'stale-too-hard')) {
    assert.equal(row.identical_to_baseline_request, true, row.profile);
    assert.equal(row.decided, 'none');
  }
  // And nothing else is: every other state changes the prompt.
  for (const row of rows.filter((r) => r.state !== 'stale-too-hard' && r.state !== BASELINE)) {
    assert.equal(row.identical_to_baseline_request, false, `${row.profile} / ${row.state}`);
  }
});

test('a user with no ratings and no workouts gets no adaptation block', () => {
  for (const row of partA().filter((r) => r.state === 'new-user')) {
    assert.equal(row.block_present, false);
    assert.equal(row.instruction, '');
  }
});

test('the rule reads how little the user trained', () => {
  const rows = partA();
  // One workout in 14 days: three "too easy" hold instead of progressing, and
  // with no ratings the 11 days since that workout count as a break.
  assert.ok(rows.filter((r) => r.state === 'low-activity-too-easy').every((r) => r.decided === 'hold'));
  assert.ok(rows.filter((r) => r.state === 'low-activity-no-ratings').every((r) => r.decided === 'ease'));
});

/**
 * The rule, written again from the table in eval/adaptability/rubric.md
 * (Part A) and the header of adaptation.ts, without reading its code.
 */
function oracle(newestFirst: DifficultyRating[], activity: WorkoutActivity): Adaptation {
  const three = newestFirst.slice(0, 3);
  const regular = activity.sessions >= 2 && activity.daysSinceLast !== null && activity.daysSinceLast < 10;
  if (three.length === 0) {
    if (activity.sessions === 0) return 'none';
    if ((activity.daysSinceLast ?? 0) >= 10) return 'ease';
    if (activity.sessions < 2) return 'hold';
    return 'none';
  }
  const hard = three.filter((r) => r === 'too_hard').length;
  if (three[0] === 'too_hard') return 'ease';
  if (hard >= 2) return 'ease';
  if (three[0] === 'too_easy' && hard === 0) return regular ? 'progress' : 'hold';
  if (three[0] === 'too_easy') return 'hold';
  return 'keep';
}

function sequences(length: number): DifficultyRating[][] {
  if (length === 0) return [[]];
  return sequences(length - 1).flatMap((s) => RATINGS.map((r) => [...s, r]));
}

/** Workout records on both sides of every threshold: none, one, two, many; recent, nine, ten and 14 days ago. */
const ACTIVITIES: WorkoutActivity[] = [
  { sessions: 0, daysSinceLast: null },
  ...[1, 2, 6, 140].flatMap((sessions) => [0, 1, 9, 10, 11, 14].map((daysSinceLast) => ({ sessions, daysSinceLast }))),
];

test('the rule function matches an independent implementation on every sequence of up to five ratings and every kind of workout record', () => {
  let checked = 0;
  const counts: Record<string, number> = {};
  for (const activity of ACTIVITIES) {
    for (let length = 0; length <= 5; length += 1) {
      for (const sequence of sequences(length)) {
        const decided = decideAdaptation(sequence, activity);
        assert.equal(decided, oracle(sequence, activity), `${sequence.join(',')} / ${JSON.stringify(activity)}`);
        counts[decided] = (counts[decided] ?? 0) + 1;
        checked += 1;
      }
    }
  }
  assert.equal(checked, (1 + 3 + 9 + 27 + 81 + 243) * ACTIVITIES.length);
  for (const decision of ['ease', 'progress', 'hold', 'keep', 'none']) assert.ok(counts[decision] > 0, decision);
});

test('ratings beyond the third never change the decision', () => {
  for (const activity of ACTIVITIES) {
    for (const head of sequences(3)) {
      for (const tail of sequences(2)) {
        assert.equal(decideAdaptation([...head, ...tail], activity), decideAdaptation(head, activity));
      }
    }
  }
});

test('the decision in the prompt text is the one the rule function gives, in any row order', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const at = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
  const records = [
    [],
    [{ exercise_type: 'Running', duration_min: 30, intensity_level: 'Medium', created_at: at(2) }],
    [{ exercise_type: 'Running', duration_min: 30, intensity_level: 'Medium', created_at: at(12) }],
    [1, 3, 5].map((d) => ({ exercise_type: 'Yoga', duration_min: 30, intensity_level: 'Low', created_at: at(d) })),
  ];
  const expected: Record<Adaptation, RegExp> = {
    ease: /reduce volume or intensity by about 10 to 20 percent/,
    progress: /progress load or volume by about 5 to 10 percent/,
    hold: /Make no (change|increase) to the load/,
    keep: /Keep the current load/,
    none: /No difficulty ratings yet\. Make no rating-based change/,
  };
  for (const workouts of records) {
    for (const sequence of sequences(3)) {
      const rows = sequence.map((rating, i) => ({ rating, request_type: 'plan', created_at: at(i + 1) }));
      const forwards = buildAdaptationContext(rows, workouts, NOW);
      const backwards = buildAdaptationContext([...rows].reverse(), [...workouts].reverse(), NOW);
      assert.equal(forwards, backwards);
      if (forwards === '') {
        assert.equal(sequence.length + workouts.length, 0);
        continue;
      }
      const line = forwards.split('\n').find((l) => l.startsWith('- Adaptation:')) ?? '';
      const decision = decideAdaptation(sequence, workoutActivity(workouts, NOW));
      assert.match(line, expected[decision], `${sequence.join(',')} / ${workouts.length} workouts`);
      // One instruction per line: no other decision's wording leaks in.
      for (const [other, pattern] of Object.entries(expected)) {
        if (other !== decision) assert.doesNotMatch(line, pattern, `${decision} line carries ${other} wording`);
      }
    }
  }
});
