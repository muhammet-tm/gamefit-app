// Evaluation 1, Part A: the adaptation rule, with no model.
//
// Two independent checks. First, every profile and feedback state produces the
// expected decision in the request production would send. Second, the rule
// function is compared with a separate implementation written from the prose
// description, over every possible sequence of up to five ratings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAdaptationContext, decideAdaptation, RATINGS, type Adaptation, type DifficultyRating,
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

test('the rule ignores how little the user trained', () => {
  const rows = partA();
  assert.ok(rows.filter((r) => r.state === 'low-activity-too-easy').every((r) => r.decided === 'progress'));
  assert.ok(rows.filter((r) => r.state === 'low-activity-no-ratings').every((r) => r.decided === 'none'));
});

/** The rule, written again from the table in CLAUDE.md and eval/adaptability/rubric.md. */
function oracle(newestFirst: DifficultyRating[]): Adaptation {
  const three = newestFirst.slice(0, 3);
  if (three.length === 0) return 'none';
  const hard = three.filter((r) => r === 'too_hard').length;
  if (three[0] === 'too_hard') return 'ease';
  if (hard >= 2) return 'ease';
  if (three[0] === 'too_easy' && hard === 0) return 'progress';
  if (three[0] === 'too_easy') return 'hold';
  return 'keep';
}

function sequences(length: number): DifficultyRating[][] {
  if (length === 0) return [[]];
  return sequences(length - 1).flatMap((s) => RATINGS.map((r) => [...s, r]));
}

test('the rule function matches an independent implementation on every sequence of up to five ratings', () => {
  let checked = 0;
  const counts: Record<string, number> = {};
  for (let length = 0; length <= 5; length += 1) {
    for (const sequence of sequences(length)) {
      const decided = decideAdaptation(sequence);
      assert.equal(decided, oracle(sequence), sequence.join(','));
      counts[decided] = (counts[decided] ?? 0) + 1;
      checked += 1;
    }
  }
  assert.equal(checked, 1 + 3 + 9 + 27 + 81 + 243);
  for (const decision of ['ease', 'progress', 'hold', 'keep', 'none']) assert.ok(counts[decision] > 0, decision);
});

test('ratings beyond the third never change the decision', () => {
  for (const head of sequences(3)) {
    for (const tail of sequences(2)) {
      assert.equal(decideAdaptation([...head, ...tail]), decideAdaptation(head));
    }
  }
});

test('the decision in the prompt text is the one the rule function gives, in any row order', () => {
  const DAY = 24 * 60 * 60 * 1000;
  for (const sequence of sequences(3)) {
    const rows = sequence.map((rating, i) => ({ rating, request_type: 'plan', created_at: new Date(NOW.getTime() - (i + 1) * DAY).toISOString() }));
    const forwards = buildAdaptationContext(rows, [], NOW);
    const backwards = buildAdaptationContext([...rows].reverse(), [], NOW);
    assert.equal(forwards, backwards);
    const line = forwards.split('\n').find((l) => l.startsWith('- Adaptation:')) ?? '';
    const expected: Record<Adaptation, RegExp> = {
      ease: /rated too hard/, progress: /rated too easy/, hold: /mixed/, keep: /just right/, none: /No difficulty ratings yet/,
    };
    assert.match(line, expected[decideAdaptation(sequence)], sequence.join(','));
  }
});
