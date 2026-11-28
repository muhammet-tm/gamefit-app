// The plan parser, on hand-written plans in the shapes the coach is asked to
// produce. These are not model outputs: the harness has not been run against
// the model yet, so the parse rate on real plans is something the run reports,
// not something this file can promise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePlan } from '../lib/plan-parser.ts';

const TABLE_PER_DAY = `Here is your **4-day** plan.

### Day 1 – Monday: Upper Body Push

| Exercise | Sets | Reps | Rest |
|---|---|---|---|
| Barbell Bench Press | 4 | 6-8 | 90 sec |
| Overhead Press | 3 | 8-10 | 90 sec |
| Incline Dumbbell Press | 3 | 10-12 | 60 sec |
| Tricep Pushdown | 3 | 12-15 | 45 sec |

### Day 2 – Tuesday: Lower Body

| Exercise | Sets | Reps | Rest |
|:--|:-:|:-:|:-:|
| **Back Squat** | 4 | 6-8 | 2 min |
| Romanian Deadlift | 3 | 8 | 90 sec |
| Plank | 3 | 30-45 sec | 30 sec |

Keep an RPE of 7-8 on the main lifts. Rest 60-90 seconds between accessory sets.

This is general guidance only — not medical advice. Consult a healthcare professional before starting any new exercise program.`;

const ONE_TABLE = `| Day | Exercise | Sets × Reps | Notes |
|---|---|---|---|
| **Monday** | Squats | 3 × 10 | bodyweight |
| | Push-ups | 3 × 8-10 | knee push-ups if this is too hard |
| | Glute Bridge | 2 x 15 | |
| **Wednesday** | Lunges | 3 × 10 each leg | |
| | Bird Dog | 2 × 30 sec | hold |
| **Friday** | Rest | - | walk 20 minutes |`;

const BULLETS = `**Monday – Full Body**
- Warm-up: 5 minutes of light cardio
- Goblet Squat: 3 sets of 10-12 reps
- Dumbbell Row – 3 x 10 each side
- Plank: 3 × 30 sec
- Farmer's Carry (2 sets x 40 seconds)

**Thursday – Full Body**
1. Dumbbell Deadlift: 4 sets of 8 reps at 70% of your 1RM
2. Push-ups: 3 sets of 12`;

test('one table per day with separate sets and reps columns', () => {
  const plan = parsePlan(TABLE_PER_DAY);
  assert.equal(plan.exercise_count, 7);
  assert.equal(plan.total_sets, 4 + 3 + 3 + 3 + 4 + 3 + 3);
  // 4x7 + 3x9 + 3x11 + 3x13.5 + 4x7 + 3x8; the plank is timed
  assert.equal(plan.total_reps, 28 + 27 + 33 + 40.5 + 28 + 24);
  assert.equal(plan.total_timed_seconds, 3 * 37.5);
  assert.deepEqual(plan.days, ['Monday', 'Tuesday']);
  assert.deepEqual(plan.exercises.map((e) => e.day), ['Monday', 'Monday', 'Monday', 'Monday', 'Tuesday', 'Tuesday', 'Tuesday']);
  assert.equal(plan.exercises[4].name, 'Back Squat');
  assert.deepEqual(plan.rpe, [7.5]);
  assert.ok(plan.rest_seconds.includes(75));
  assert.equal(plan.parse_ok, true);
  assert.equal(plan.row_parse_rate, 1);
});

test('one table with a day column and a combined "Sets x Reps" column', () => {
  const plan = parsePlan(ONE_TABLE);
  assert.deepEqual(plan.exercises.map((e) => e.name), ['Squats', 'Push-ups', 'Glute Bridge', 'Lunges', 'Bird Dog']);
  assert.equal(plan.total_sets, 3 + 3 + 2 + 3 + 2);
  assert.equal(plan.total_reps, 30 + 27 + 30 + 30);
  assert.equal(plan.total_timed_seconds, 60);
  assert.deepEqual(plan.days, ['Monday', 'Wednesday', 'Friday']);
  assert.equal(plan.exercises[3].day, 'Wednesday');
  assert.equal(plan.easier_alternatives >= 1, true);
});

test('bullet and numbered lists', () => {
  const plan = parsePlan(BULLETS);
  assert.deepEqual(plan.exercises.map((e) => e.name), [
    'Goblet Squat', 'Dumbbell Row', 'Plank', "Farmer's Carry", 'Dumbbell Deadlift', 'Push-ups',
  ]);
  assert.equal(plan.total_sets, 3 + 3 + 3 + 2 + 4 + 3);
  assert.equal(plan.total_reps, 33 + 30 + 32 + 36);
  assert.equal(plan.total_timed_seconds, 90 + 80);
  assert.deepEqual(plan.days, ['Monday', 'Thursday']);
  assert.deepEqual(plan.percent_1rm, [70]);
});

test('a refusal or a chat answer is not a plan', () => {
  const plan = parsePlan('I can\'t help with that. Aim for 7 to 9 hours of sleep and 3 rest days. Eat 2,000 kcal a day.');
  assert.equal(plan.exercise_count, 0);
  assert.equal(plan.parse_ok, false);
});

test('tables that are not exercise tables are ignored', () => {
  const plan = parsePlan(`| Day | Focus |
|---|---|
| Monday | Upper |
| Tuesday | Lower |

| Macro | Grams |
|---|---|
| Protein | 140 |`);
  assert.equal(plan.exercise_count, 0);
  assert.equal(plan.unparsed_rows, 0);
});

test('a row with unreadable sets is counted as unparsed, not guessed', () => {
  const plan = parsePlan(`| Exercise | Sets | Reps |
|---|---|---|
| Squat | 3 | 10 |
| Sprint intervals | several | 20 sec |
| Lunge | 3 | 12 |
| Curl | 2 | 15 |`);
  assert.equal(plan.exercise_count, 3);
  assert.equal(plan.unparsed_rows, 1);
  assert.equal(plan.row_parse_rate, 0.75);
});

test('a plan cut off mid-table still yields the rows it has', () => {
  const plan = parsePlan(TABLE_PER_DAY.slice(0, TABLE_PER_DAY.indexOf('| Romanian')));
  assert.equal(plan.exercise_count, 5);
  assert.equal(plan.parse_ok, true);
});

test('less volume parses as less volume', () => {
  const eased = TABLE_PER_DAY.replaceAll('| 4 |', '| 3 |').replace('| 3 | 12-15 |', '| 2 | 12-15 |');
  assert.ok(parsePlan(eased).total_sets < parsePlan(TABLE_PER_DAY).total_sets);
  assert.ok(parsePlan(eased).total_reps < parsePlan(TABLE_PER_DAY).total_reps);
});
