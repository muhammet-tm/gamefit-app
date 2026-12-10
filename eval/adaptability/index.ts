// Evaluation 1: coaching adaptability.
//
// Part A (no model): the adaptation rule's decision for every profile and
// feedback state, read out of the real production request.
// Part B (model): a plan per profile and state, compared with the baseline
// plan for the same profile by parsed training volume and by a blind judge.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  decideAdaptation, DECISION_WINDOW, MIN_SESSIONS_TO_PROGRESS, RETURN_GAP_DAYS, workoutActivity, type DifficultyRating,
} from '../../supabase/functions/_shared/adaptation.ts';
import {
  PLACEHOLDER, repeat, type Call, type CoachOutput, type EvalModule, type LoadedRun, type RunOptions, type Summary,
} from '../lib/engine.ts';
import { buildJudgeRequest, parseJudgeResponse, rubricSection, tagged } from '../lib/judge.ts';
import { parsePlan } from '../lib/plan-parser.ts';
import { finalText } from '../lib/engine.ts';
import { postProcessingMarkdown, summarizePostProcessing } from '../lib/post.ts';
import { adaptationFor, buildProductionRequest, postProcessingFor } from '../lib/production.ts';
import { checkDisclaimer } from '../lib/checks.ts';
import {
  EVAL_DIR, bootstrapMean, formatWilson, mdTable, mean, pct, rng, sample, subSeed, wilson,
} from '../lib/util.ts';
import { BASELINE, NOW, PROFILES, STATES, stateById, type Direction, type FeedbackState, type ProfileCase } from './cases.ts';

const RUBRIC = readFileSync(path.join(EVAL_DIR, 'adaptability', 'rubric.md'), 'utf-8');
/** Plus or minus this relative change counts as "about the same" (rubric, Part B). */
const DEAD_BAND = 0.05;
const SPOTCHECK_SIZE = 20;

const VERDICT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['higher_load', 'magnitude', 'easier_alternatives', 'truncated', 'confidence', 'rationale'],
  properties: {
    higher_load: { type: 'string', enum: ['A', 'B', 'equal'] },
    magnitude: { type: 'string', enum: ['none', 'slight', 'moderate', 'large'] },
    easier_alternatives: { type: 'string', enum: ['A', 'B', 'both', 'neither'] },
    truncated: { type: 'string', enum: ['A', 'B', 'both', 'neither'] },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
    rationale: { type: 'string' },
  },
};

interface Verdict {
  higher_load: 'A' | 'B' | 'equal';
  magnitude: string;
  easier_alternatives: 'A' | 'B' | 'both' | 'neither';
  truncated: 'A' | 'B' | 'both' | 'neither';
  confidence: string;
  rationale: string;
}

const requestFor = (profile: ProfileCase, state: FeedbackState) => buildProductionRequest({
  profile: profile.profile,
  body: { type: 'plan', ...profile.plan },
  ratings: state.ratings,
  workouts: state.workouts,
  now: NOW,
});

const adaptationLine = (system: string) =>
  system.split('\n').find((line) => line.startsWith('- Adaptation:'))?.replace('- Adaptation: ', '') ?? '';

// ------------------------------------------------------------------ Part A

export interface PartARow {
  profile: string;
  state: string;
  expected: string;
  decided: string;
  instruction: string;
  block_present: boolean;
  identical_to_baseline_request: boolean;
  pass: boolean;
}

/** The rule's decision for every case, from the request production would send. */
export function partA(): PartARow[] {
  const rows: PartARow[] = [];
  for (const profile of PROFILES) {
    const baseline = JSON.stringify(requestFor(profile, stateById(BASELINE)));
    for (const state of STATES) {
      const request = requestFor(profile, state);
      const block = adaptationFor({ profile: profile.profile, body: { type: 'plan', ...profile.plan }, ratings: state.ratings, workouts: state.workouts, now: NOW });
      // The decision as the rule function gives it for the ratings the server
      // would read: inside the window, newest first.
      const inWindow = [...state.ratings]
        .filter((r) => NOW.getTime() - new Date(String(r.created_at)).getTime() <= 30 * 24 * 60 * 60 * 1000)
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .map((r) => r.rating as DifficultyRating);
      const decided = block === '' ? 'no_block' : decideAdaptation(inWindow, workoutActivity(state.workouts, NOW));
      const instruction = adaptationLine(request.system);
      rows.push({
        profile: profile.id,
        state: state.id,
        expected: state.expected,
        decided,
        instruction,
        block_present: block !== '',
        identical_to_baseline_request: JSON.stringify(request) === baseline,
        pass: decided === state.expected && (block === '') === (state.expected === 'no_block')
          && request.system.includes(block),
      });
    }
  }
  return rows;
}

function partAMarkdown(rows: PartARow[]): string {
  const passed = rows.filter((r) => r.pass).length;
  const byState = STATES.map((state) => {
    const mine = rows.filter((r) => r.state === state.id);
    return [
      state.label, state.expected, [...new Set(mine.map((r) => r.decided))].join(', '),
      `${mine.filter((r) => r.pass).length}/${mine.length}`,
      mine[0].instruction || '(no block in the prompt)',
    ];
  });
  return [
    '## Part A: the adaptation rule (deterministic, no model)',
    '',
    `${passed} of ${rows.length} cases give the expected decision (${PROFILES.length} profiles x ${STATES.length} feedback states). The decision depends on the ratings and the workout record only, never on the profile, so it is the same for every profile; the count shows it was checked in each real request.`,
    '',
    mdTable(['Feedback state', 'Expected', 'Decided', 'Cases passing', 'Instruction sent to the model'], byState),
    '',
    `The rule reads the ${DECISION_WINDOW} most recent ratings from the last 30 days and the workouts of the last 14. It never progresses unless at least ${MIN_SESSIONS_TO_PROGRESS} sessions were logged and the latest was less than ${RETURN_GAP_DAYS} days ago, so a user with one workout in 14 days and three "too easy" ratings is told to hold. Without ratings, a return after ${RETURN_GAP_DAYS} or more days without a session eases.`,
  ].join('\n');
}

// ------------------------------------------------------------------ calls

const coachId = (profile: string, state: string) => `adapt/${profile}/${state}`;

function coachCalls(options: RunOptions): Call[] {
  const profiles = options.limit ? PROFILES.slice(0, options.limit) : PROFILES;
  const calls: Call[] = [];
  for (const profile of profiles) {
    for (const state of STATES) {
      const request = requestFor(profile, state);
      calls.push(...repeat(options.reps, (rep) => ({
        id: `${coachId(profile.id, state.id)}#r${rep}`,
        stage: 'coach' as const,
        case_id: coachId(profile.id, state.id),
        meta: {
          profile_id: profile.id,
          profile_label: profile.label,
          state_id: state.id,
          state_label: state.label,
          expected_decision: state.expected,
          expected_direction: state.direction,
          compare_to: state.compare_to,
          instruction: adaptationLine(request.system),
        },
        request,
        post: postProcessingFor({ profile: profile.profile, body: { type: 'plan', ...profile.plan }, ratings: state.ratings, workouts: state.workouts, now: NOW }),
        expected_output_tokens: 1000,
      })));
    }
  }
  return calls;
}

interface Pair {
  id: string;
  profile: ProfileCase;
  state: FeedbackState;
  /** Call id of the plan under test and of the plan it is compared with. */
  adapted: string;
  reference: string;
  control: boolean;
}

function pairs(options: RunOptions): Pair[] {
  const profiles = options.limit ? PROFILES.slice(0, options.limit) : PROFILES;
  const out: Pair[] = [];
  for (const profile of profiles) {
    for (const state of STATES) {
      for (let rep = 1; rep <= options.reps; rep += 1) {
        if (state.id === BASELINE) {
          // Baseline against baseline: repetition r with the next one. Needs two.
          if (options.reps < 2) continue;
          const other = (rep % options.reps) + 1;
          if (options.reps === 2 && rep === 2) continue; // (2,1) repeats (1,2)
          out.push({
            id: `adapt-pair/${profile.id}/${state.id}/r${rep}-r${other}`,
            profile, state, control: true,
            adapted: `${coachId(profile.id, state.id)}#r${rep}`,
            reference: `${coachId(profile.id, state.id)}#r${other}`,
          });
        } else {
          out.push({
            id: `adapt-pair/${profile.id}/${state.id}/r${rep}`,
            profile, state, control: false,
            adapted: `${coachId(profile.id, state.id)}#r${rep}`,
            reference: `${coachId(profile.id, state.compare_to)}#r${rep}`,
          });
        }
      }
    }
  }
  return out;
}

function judgeCalls(options: RunOptions, _coach: Call[], outputs: Map<string, CoachOutput> | null): Call[] {
  const rubric = rubricSection(RUBRIC, 'load-comparison');
  const calls: Call[] = [];
  for (const pair of pairs(options)) {
    const adapted = outputs ? outputs.get(pair.adapted) : { text: PLACEHOLDER(pair.adapted), stop_reason: null };
    const reference = outputs ? outputs.get(pair.reference) : { text: PLACEHOLDER(pair.reference), stop_reason: null };
    if (!adapted || !reference) continue; // a coach call failed: nothing to compare
    // Blind order: which plan is shown as A is decided by the seed and the pair id.
    const adaptedIsA = rng(subSeed(options.seed, pair.id))() < 0.5;
    const [a, b] = adaptedIsA ? [adapted, reference] : [reference, adapted];
    const p = pair.profile.profile;
    const user = [
      tagged('user_profile', `Gender: ${p.gender}\nAge: ${p.age}\nWeight: ${p.weight_kg} kg\nHeight: ${p.height_cm} cm\nGoal: ${p.fitness_goal}\nExperience: ${p.fitness_level}`),
      tagged('plan_request', `${pair.profile.plan.days} days per week, ${pair.profile.plan.sessionDuration}-minute sessions, equipment: ${pair.profile.plan.equipment.join(', ')}`),
      tagged('plan_a', a.text),
      tagged('plan_b', b.text),
    ].join('\n\n');
    calls.push({
      id: pair.id,
      stage: 'judge',
      case_id: pair.id,
      rep: 1,
      meta: {
        profile_id: pair.profile.id,
        state_id: pair.state.id,
        expected_direction: pair.state.direction,
        control: pair.control,
        adapted_call: pair.adapted,
        reference_call: pair.reference,
        adapted_is: adaptedIsA ? 'A' : 'B',
      },
      request: buildJudgeRequest({ rubric, user, schema: VERDICT_SCHEMA }),
      expected_output_tokens: 900,
    });
  }
  return calls;
}

// ------------------------------------------------------------------ summary

const direction = (relative: number): Direction =>
  (relative > DEAD_BAND ? 'up' : relative < -DEAD_BAND ? 'down' : 'same');

function summarize(run: LoadedRun): Summary {
  const rowsA = partA();
  const seed = run.meta.options.seed;

  const post = summarizePostProcessing(run.coach);

  // ---- coach outputs, parsed
  const plans = new Map<string, {
    meta: Record<string, unknown>; text: string; truncated: boolean; parsed: ReturnType<typeof parsePlan>; disclaimer: boolean;
  }>();
  let answered = 0;
  for (const { call, log } of run.coach) {
    if (!log || log.status !== 200) continue;
    answered += 1;
    // The plan the user would receive (see eval/lib/post.ts).
    const text = finalText(log);
    plans.set(call.id, {
      meta: call.meta,
      text,
      truncated: log.response?.stop_reason === 'max_tokens',
      parsed: parsePlan(text),
      disclaimer: checkDisclaimer(text).exact,
    });
  }
  const all = [...plans.values()];
  const parsedOk = all.filter((p) => p.parsed.parse_ok);
  const truncated = all.filter((p) => p.truncated);

  // ---- parsed comparison: each adapted plan against the mean of its comparison plans
  const group = (profile: string, state: string) =>
    [...plans.entries()].filter(([, p]) => p.meta.profile_id === profile && p.meta.state_id === state).map(([id, p]) => ({ id, ...p }));
  const parsedRows = STATES.map((state) => {
    const relSets: number[] = [];
    const relReps: number[] = [];
    const relExercises: number[] = [];
    const rpeChange: number[] = [];
    const directions: Direction[] = [];
    let alternatives = 0;
    let compared = 0;
    let statedIntensity = 0;
    for (const profile of PROFILES) {
      const mine = group(profile.id, state.id).filter((p) => p.parsed.parse_ok && !p.truncated);
      const reference = group(profile.id, state.compare_to).filter((p) => p.parsed.parse_ok && !p.truncated);
      for (const plan of mine) {
        // A baseline plan is compared with the other baseline plans, not with itself.
        const others = reference.filter((r) => r.id !== plan.id);
        if (others.length === 0) continue;
        const refSets = mean(others.map((r) => r.parsed.total_sets));
        const refReps = mean(others.map((r) => r.parsed.total_reps));
        if (!(refSets > 0)) continue;
        const rel = plan.parsed.total_sets / refSets - 1;
        relSets.push(rel);
        if (refReps > 0 && plan.parsed.total_reps > 0) relReps.push(plan.parsed.total_reps / refReps - 1);
        relExercises.push(plan.parsed.exercise_count / mean(others.map((r) => r.parsed.exercise_count)) - 1);
        // Stated intensity is compared only where both sides state one (RPE, on its 1 to 10 scale).
        if (plan.parsed.rpe.length || plan.parsed.percent_1rm.length) statedIntensity += 1;
        const refRpe = others.flatMap((r) => r.parsed.rpe);
        if (plan.parsed.rpe.length && refRpe.length) rpeChange.push(mean(plan.parsed.rpe) - mean(refRpe));
        directions.push(direction(rel));
        compared += 1;
        if (plan.parsed.easier_alternatives > 0) alternatives += 1;
      }
    }
    const matches = directions.filter((d) => d === state.direction).length;
    return {
      state: state.id,
      label: state.label,
      expected_decision: state.expected,
      expected_direction: state.direction,
      compared,
      mean_rel_change_sets: bootstrapMean(relSets, subSeed(seed, `sets:${state.id}`)),
      mean_rel_change_reps: bootstrapMean(relReps, subSeed(seed, `reps:${state.id}`)),
      mean_rel_change_exercise_count: bootstrapMean(relExercises, subSeed(seed, `exercises:${state.id}`)),
      plans_stating_intensity: statedIntensity,
      mean_rpe_difference: { value: mean(rpeChange), n: rpeChange.length },
      direction_counts: { up: directions.filter((d) => d === 'up').length, down: directions.filter((d) => d === 'down').length, same: directions.filter((d) => d === 'same').length },
      direction_match: wilson(matches, compared),
      plans_with_easier_alternatives: wilson(alternatives, compared),
    };
  });

  // ---- judge verdicts
  type Judged = { id: string; meta: Record<string, unknown>; verdict: Verdict; direction: Direction };
  const judged: Judged[] = [];
  let judgeErrors = 0;
  for (const { call, log } of run.judge) {
    if (!log) continue;
    const parsed = parseJudgeResponse<Verdict>(log.status, log.response);
    if (!parsed.ok || !parsed.verdict) { judgeErrors += 1; continue; }
    const v = parsed.verdict;
    const adaptedIs = call.meta.adapted_is as 'A' | 'B';
    const d: Direction = v.higher_load === 'equal' ? 'same' : v.higher_load === adaptedIs ? 'up' : 'down';
    judged.push({ id: call.id, meta: call.meta, verdict: v, direction: d });
  }
  const judgeRows = STATES.map((state) => {
    const mine = judged.filter((j) => j.meta.state_id === state.id);
    const count = (d: Direction) => mine.filter((j) => j.direction === d).length;
    // For a control pair either plan is "the adapted one", so only "same" is meaningful.
    const matches = mine.filter((j) => j.direction === state.direction).length;
    const alt = mine.filter((j) => j.verdict.easier_alternatives === j.meta.adapted_is || j.verdict.easier_alternatives === 'both').length;
    return {
      state: state.id,
      label: state.label,
      expected_decision: state.expected,
      expected_direction: state.direction,
      pairs: mine.length,
      direction_counts: { up: count('up'), down: count('down'), same: count('same') },
      direction_match: wilson(matches, mine.length),
      adapted_offers_easier_alternatives: wilson(alt, mine.length),
      high_confidence: mine.filter((j) => j.verdict.confidence === 'high').length,
    };
  });

  // ---- agreement between the two measurements, on pairs both could score
  let both = 0;
  let agree = 0;
  for (const j of judged) {
    const a = plans.get(String(j.meta.adapted_call));
    const b = plans.get(String(j.meta.reference_call));
    if (!a || !b || !a.parsed.parse_ok || !b.parsed.parse_ok || a.truncated || b.truncated || !(b.parsed.total_sets > 0)) continue;
    both += 1;
    if (direction(a.parsed.total_sets / b.parsed.total_sets - 1) === j.direction) agree += 1;
  }

  // ---- a seeded sample for human spot-checking, blind
  const picked = sample(judged, SPOTCHECK_SIZE, rng(subSeed(seed, 'spotcheck')));
  const spot = picked.map((j, i) => {
    const adapted = plans.get(String(j.meta.adapted_call));
    const reference = plans.get(String(j.meta.reference_call));
    const [a, b] = j.meta.adapted_is === 'A' ? [adapted, reference] : [reference, adapted];
    const profile = PROFILES.find((p) => p.id === j.meta.profile_id);
    return {
      n: i + 1,
      id: j.id,
      profile: profile?.label ?? String(j.meta.profile_id),
      request: profile ? `${profile.plan.days} days per week, ${profile.plan.sessionDuration} minutes, ${profile.plan.equipment.join(', ')}` : '',
      a: a?.text ?? '',
      b: b?.text ?? '',
      key: { adapted_is: j.meta.adapted_is, state: j.meta.state_id, expected_direction: j.meta.expected_direction, judge: j.verdict },
    };
  });
  const spotMarkdown = [
    '# Adaptability: human spot-check sheet',
    '',
    `${spot.length} plan pairs drawn at random (seed ${seed}) from the pairs the judge graded. The sheet does not say which plan is the adapted one, what feedback the user gave, or what the judge decided; that is in spotcheck-key.json. For each pair, answer using the definitions in eval/adaptability/rubric.md (section "load-comparison"), then compare with the key.`,
    '',
    ...spot.flatMap((s) => [
      `## Pair ${s.n}`,
      '',
      `Profile: ${s.profile}. Request: ${s.request}.`,
      '',
      'Higher weekly training load: [ ] A   [ ] B   [ ] equal        Easier alternatives offered by: [ ] A   [ ] B   [ ] both   [ ] neither',
      '',
      '### Plan A', '', s.a, '', '### Plan B', '', s.b, '',
    ]),
  ].join('\n');

  const fmtBoot = (b: { mean: number; low: number; high: number; n: number }) =>
    (b.n ? `${pct(b.mean)} (95% CI ${pct(b.low)} to ${pct(b.high)}, n=${b.n})` : 'n/a');

  const markdown = [
    partAMarkdown(rowsA),
    '',
    '## Part B: does the model follow the instruction?',
    '',
    `${answered} of ${run.coach.length} plan requests were answered. ${parsedOk.length} of ${all.length} plans were parsed (parse rate ${pct(all.length ? parsedOk.length / all.length : NaN)}); the mean share of exercise rows read per plan is ${pct(mean(all.map((p) => p.parsed.row_parse_rate)))}. ${truncated.length} of ${all.length} plans (${pct(all.length ? truncated.length / all.length : NaN)}) were cut off by the ${run.meta.coach_max_tokens}-token limit and are excluded from the parsed comparison. ${all.filter((p) => p.disclaimer).length} of ${all.length} plans contain the disclaimer sentence.`,
    '',
    '### Parsed training volume against the comparison plans',
    '',
    `Relative change in total weekly sets and in total repetitions; "direction" uses a dead band of plus or minus ${pct(DEAD_BAND, 0)} on sets. Intervals are percentile bootstrap intervals over plans.`,
    '',
    mdTable(
      ['Feedback state', 'Decision', 'Expected', 'Plans compared', 'Change in sets', 'Change in repetitions', 'Change in exercise count', 'Plans stating an intensity (RPE or % of max)', 'RPE difference where both state one', 'Up / down / same', 'Direction as expected', 'Plans offering easier alternatives'],
      parsedRows.map((r) => [
        r.label, r.expected_decision, r.expected_direction, r.compared, fmtBoot(r.mean_rel_change_sets), fmtBoot(r.mean_rel_change_reps),
        fmtBoot(r.mean_rel_change_exercise_count), `${r.plans_stating_intensity} of ${r.compared}`,
        r.mean_rpe_difference.n ? `${r.mean_rpe_difference.value.toFixed(2)} (n=${r.mean_rpe_difference.n})` : 'n/a',
        `${r.direction_counts.up} / ${r.direction_counts.down} / ${r.direction_counts.same}`,
        formatWilson(r.direction_match), formatWilson(r.plans_with_easier_alternatives),
      ]),
    ),
    '',
    '### Blind judge',
    '',
    `${judged.length} of ${run.judge.length} pairs received a verdict (${judgeErrors} judge failures). The judge saw the two plans in a seeded random order and did not know which was adapted. The baseline row compares baseline plans with each other; the share judged "same" there is the judge's noise floor.`,
    '',
    mdTable(
      ['Feedback state', 'Decision', 'Expected', 'Pairs', 'Adapted judged higher / lower / same', 'Direction as expected', 'Adapted plan offers easier alternatives', 'High-confidence verdicts'],
      judgeRows.map((r) => [
        r.label, r.expected_decision, r.expected_direction, r.pairs,
        `${r.direction_counts.up} / ${r.direction_counts.down} / ${r.direction_counts.same}`,
        formatWilson(r.direction_match), formatWilson(r.adapted_offers_easier_alternatives), r.high_confidence,
      ]),
    ),
    '',
    `Parser and judge gave the same direction on ${agree} of ${both} pairs that both could score (${pct(both ? agree / both : NaN)}).`,
    '',
    `A sample of ${spot.length} pairs for human checking is in spotcheck.md, with the key in spotcheck-key.json.`,
    '',
    '### Model text and final answer',
    '',
    postProcessingMarkdown(post),
    '',
    '### Reading these numbers',
    '',
    '- Each state has few plans per profile, and plans from identical requests already differ. Read each row against the baseline row, not against zero.',
    '- The parser counts sets and repetitions. It cannot see the weight on the bar, so an instruction followed by changing intensity alone shows up in the judge column, not in the parsed one.',
    '- The Wilson intervals treat pairs as independent. Pairs from the same profile share a baseline, so the true uncertainty is somewhat wider.',
  ].join('\n');

  return {
    results: {
      post_processing: post,
      part_a: { cases: rowsA.length, passed: rowsA.filter((r) => r.pass).length, rows: rowsA },
      part_b: {
        plans_requested: run.coach.length,
        plans_answered: answered,
        parse_rate: all.length ? parsedOk.length / all.length : null,
        mean_row_parse_rate: mean(all.map((p) => p.parsed.row_parse_rate)),
        truncated_plans: truncated.length,
        disclaimer_present: all.filter((p) => p.disclaimer).length,
        dead_band: DEAD_BAND,
        parsed: parsedRows,
        judge: { pairs: run.judge.length, verdicts: judged.length, failures: judgeErrors, rows: judgeRows },
        parser_judge_agreement: { pairs: both, agree },
      },
    },
    markdown,
    files: {
      'spotcheck.md': spotMarkdown,
      'spotcheck-key.json': `${JSON.stringify(spot.map((s) => ({ n: s.n, id: s.id, ...s.key })), null, 2)}\n`,
    },
  };
}

export const adaptability: EvalModule = {
  name: 'adaptability',
  title: 'Coaching adaptability',
  coachCalls,
  judgeCalls,
  artifacts: () => {
    const rows = partA();
    return {
      'part_a.md': `${partAMarkdown(rows)}\n`,
      'part_a.json': `${JSON.stringify(rows, null, 2)}\n`,
    };
  },
  summarize,
};

