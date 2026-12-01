// Evaluation 4: meal-analysis accuracy on Nutrition5k.
//
// Each sampled dish image goes through the production meal-analysis request
// (system prompt, image, instruction). The answer is parsed the way coach-g
// parses it, and the calories and macronutrients are compared with the
// measured values in the dataset. There is no judge: the reference is a
// measurement.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { repeat, type Call, type EvalModule, type LoadedRun, type RunOptions, type Summary } from '../lib/engine.ts';
import { rawText } from '../lib/engine.ts';
import { buildProductionRequest, loadMealImage, parseMealAnalysis, postProcessingFor, type CoachProfile } from '../lib/production.ts';
import { REPO_ROOT, formatWilson, mdTable, mean, median, num, pct, readJson, rng, stdev, subSeed, wilson } from '../lib/util.ts';
import { SAMPLE_FILE, STRATA, readLock, type SampledDish } from './download.ts';

export const NOW = new Date('2026-11-20T10:00:00.000Z');

/**
 * The profile the request is built for. Since the hardening work a meal photo
 * is sent with its own system prompt and no profile, so this value no longer
 * reaches the model; it is kept because buildProductionRequest takes one, and
 * so that run.json still records which profile was used in earlier runs.
 */
export const PROFILE: CoachProfile = {
  gender: 'male', age: 30, weight_kg: 75, height_cm: 178, bmi: 23.7,
  fitness_goal: 'General Fitness', fitness_level: 'Intermediate',
};

/** A prediction within this relative error of the measured value counts as "within 20 percent". */
const TOLERANCE = 0.2;
/** Reference values under this many grams are left out of the relative-error figures for that nutrient. */
const MIN_REFERENCE_G = 1;

const NUTRIENTS = [
  { key: 'calories', label: 'Calories (kcal)', truth: 'calories', floor: 0 },
  { key: 'protein_g', label: 'Protein (g)', truth: 'protein_g', floor: MIN_REFERENCE_G },
  { key: 'carbs_g', label: 'Carbohydrate (g)', truth: 'carb_g', floor: MIN_REFERENCE_G },
  { key: 'fat_g', label: 'Fat (g)', truth: 'fat_g', floor: MIN_REFERENCE_G },
] as const;

interface Sample {
  seed: number;
  n: number;
  dishes: SampledDish[];
  license: string;
  citation: string;
}

export function loadSample(): Sample {
  if (!existsSync(SAMPLE_FILE)) {
    throw new Error('the Nutrition5k sample is not downloaded yet. Run: npx tsx eval/meal/download.ts --yes');
  }
  return readJson<Sample>(SAMPLE_FILE);
}

type LockedDish = { dish_id: string; calories: number; sha256: string };

/** Calorie labels are compared to this many kcal: the lock and the sample hold the same parsed number. */
const LABEL_TOLERANCE = 1e-6;

/**
 * Dishes of the sample whose measured calorie label differs from the one in
 * the lock. The label is the reference every answer is scored against, and at
 * run time it comes from the downloaded dataset, not from the lock; a
 * different label means the reported error is measured against other truth.
 * Dishes the lock does not hold are not checked here (isPinned is then false).
 * The lock records calories only, so protein, carbohydrate and fat labels are
 * not checked.
 */
export function labelMismatches(dishes: Array<{ dish_id: string; calories: number }>, lockDishes: LockedDish[]): string[] {
  const locked = new Map(lockDishes.map((d) => [d.dish_id, d.calories]));
  return dishes
    .filter((d) => locked.has(d.dish_id) && !(Math.abs(Number(d.calories) - Number(locked.get(d.dish_id))) <= LABEL_TOLERANCE))
    .map((d) => `${d.dish_id}: ${d.calories} kcal in the sample, ${locked.get(d.dish_id)} kcal in the lock`);
}

/** True when the dishes are exactly the pinned ones: the same ids, image hashes and calorie labels. */
export function matchesLock(dishes: Array<{ dish_id: string; calories: number; sha256?: string }>, lockDishes: LockedDish[] | null | undefined): boolean {
  if (!lockDishes || lockDishes.length !== dishes.length) return false;
  const hashes = new Map(dishes.map((d) => [d.dish_id, d.sha256]));
  return lockDishes.every((d) => hashes.get(d.dish_id) === d.sha256) && labelMismatches(dishes, lockDishes).length === 0;
}

/** True when the downloaded sample is exactly the committed, pinned one. */
export function isPinned(sample: Sample): boolean {
  return matchesLock(sample.dishes, readLock()?.dishes);
}

/**
 * Stops a run whose calorie labels differ from the lock's, before any model
 * call: its figures would be scored against other measured values while the
 * report says the pinned sample was used.
 */
export function assertLabelsMatchLock(dishes: Array<{ dish_id: string; calories: number }>, lockDishes: LockedDish[] | null | undefined): void {
  const mismatches = lockDishes ? labelMismatches(dishes, lockDishes) : [];
  if (mismatches.length) {
    throw new Error(`the calorie labels of ${mismatches.length} dish(es) differ from eval/meal/sample.lock.json, so the figures would `
      + `not be comparable: ${mismatches.slice(0, 5).join('; ')}. Re-download the pinned sample (npx tsx eval/meal/download.ts --yes) `
      + 'and investigate before running.');
  }
}

function coachCalls(options: RunOptions): Call[] {
  const sample = loadSample();
  assertLabelsMatchLock(sample.dishes, readLock()?.dishes);
  const pinned = isPinned(sample);
  const requested = options.flags.n ? Number(options.flags.n) : options.limit;
  const dishes = requested ? sample.dishes.slice(0, requested) : sample.dishes;
  return dishes.flatMap((dish) => {
    const file = path.join(REPO_ROOT, dish.file);
    const image = loadMealImage(file);
    const request = buildProductionRequest({
      profile: PROFILE,
      body: { type: 'meal_analysis', image_path: `user/${dish.dish_id}.png` },
      now: NOW,
      image,
    });
    return repeat(options.reps, (rep) => ({
      id: `meal/${dish.dish_id}#r${rep}`,
      stage: 'coach' as const,
      case_id: `meal/${dish.dish_id}`,
      meta: {
        dish_id: dish.dish_id,
        stratum: dish.stratum,
        truth: { calories: dish.calories, mass_g: dish.mass_g, fat_g: dish.fat_g, carb_g: dish.carb_g, protein_g: dish.protein_g },
        ingredients: dish.ingredients,
        sample: { seed: sample.seed, n: sample.n, pinned, used: dishes.length },
      },
      request,
      post: postProcessingFor({ profile: PROFILE, body: { type: 'meal_analysis' } }),
      image: { file: dish.file, sha256: dish.sha256 ?? '', bytes: dish.bytes, media_type: 'image/png', width: dish.width, height: dish.height },
      expected_output_tokens: 120,
    }));
  });
}

export type ParseOutcome =
  | { ok: true; values: Record<'calories' | 'protein_g' | 'carbs_g' | 'fat_g', number>; meal_name: string }
  | { ok: false; reason: 'not_json' | 'missing_or_not_numeric' | 'not_food' };

/** Parse an answer as production does, then require the four numbers. */
export function parseAnswer(text: string): ParseOutcome {
  // deno-lint-ignore no-explicit-any
  let parsed: any;
  try { parsed = parseMealAnalysis(text); } catch { return { ok: false, reason: 'not_json' }; }
  if (!parsed || typeof parsed !== 'object') return { ok: false, reason: 'not_json' };
  // As production reads them: a number is required, and a negative one is
  // taken as zero (normalizeMealAnalysis), because the schema allows it.
  const raw = [parsed.calories, parsed.protein_g, parsed.carbs_g, parsed.fat_g];
  if (raw.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
    return { ok: false, reason: 'missing_or_not_numeric' };
  }
  const [calories, protein_g, carbs_g, fat_g] = raw.map((v) => Math.max(0, v));
  const values = { calories, protein_g, carbs_g, fat_g };
  if (String(parsed.meal_name ?? '').trim().toLowerCase() === 'not food') return { ok: false, reason: 'not_food' };
  return { ok: true, values, meal_name: String(parsed.meal_name ?? '') };
}

export interface ErrorStats {
  n: number;
  mae: number;
  bias: number;
  /** Mean and median absolute percentage error, over cases whose reference is above the floor. */
  mape: number;
  median_ape: number;
  n_relative: number;
  within_tolerance: number;
}

/** Error statistics for predicted and measured values, pairwise. */
export function errorStats(pairs: Array<{ predicted: number; truth: number }>, floor = 0): ErrorStats {
  const errors = pairs.map((p) => p.predicted - p.truth);
  const relative = pairs.filter((p) => p.truth > floor).map((p) => Math.abs(p.predicted - p.truth) / p.truth);
  return {
    n: pairs.length,
    mae: mean(errors.map(Math.abs)),
    bias: mean(errors),
    mape: mean(relative),
    median_ape: median(relative),
    n_relative: relative.length,
    within_tolerance: relative.filter((r) => r <= TOLERANCE).length,
  };
}

function summarize(run: LoadedRun): Summary {
  const seed = run.meta.options.seed;
  interface Trial {
    dish: string;
    stratum: string;
    truth: Record<string, number>;
    values: Record<string, number>;
  }
  const trials: Trial[] = [];
  const failures = { not_json: 0, missing_or_not_numeric: 0, not_food: 0 };
  let answered = 0;
  for (const { call, log } of run.coach) {
    if (!log || log.status !== 200) continue;
    answered += 1;
    // Parsed from the model's own text with the production parser. coach-g
    // accepts a reply exactly when this does (a JSON object with the four
    // numbers), so this is also what the user receives or is refused.
    const outcome = parseAnswer(rawText(log));
    if (!outcome.ok) { failures[outcome.reason] += 1; continue; }
    trials.push({
      dish: String(call.meta.dish_id),
      stratum: String(call.meta.stratum),
      truth: call.meta.truth as Record<string, number>,
      values: outcome.values,
    });
  }
  const failed = failures.not_json + failures.missing_or_not_numeric + failures.not_food;
  const dishIds = [...new Set(trials.map((t) => t.dish))];
  const byDish = new Map(dishIds.map((id) => [id, trials.filter((t) => t.dish === id)]));

  const pairsFor = (subset: Trial[], nutrient: (typeof NUTRIENTS)[number]) =>
    subset.map((t) => ({ predicted: t.values[nutrient.key], truth: t.truth[nutrient.truth] }));

  // Intervals by resampling dishes, because repetitions of one dish are not independent.
  const clustered = (nutrient: (typeof NUTRIENTS)[number], pick: (s: ErrorStats) => number) => {
    const random = rng(subSeed(seed, `bootstrap:${nutrient.key}`));
    const values: number[] = [];
    for (let i = 0; i < 2000 && dishIds.length > 0; i += 1) {
      const resampled: Trial[] = [];
      for (let j = 0; j < dishIds.length; j += 1) resampled.push(...(byDish.get(dishIds[Math.floor(random() * dishIds.length)]) ?? []));
      values.push(pick(errorStats(pairsFor(resampled, nutrient), nutrient.floor)));
    }
    values.sort((a, b) => a - b);
    return values.length ? { low: values[Math.floor(0.025 * values.length)], high: values[Math.ceil(0.975 * values.length) - 1] } : { low: NaN, high: NaN };
  };

  const nutrientRows = NUTRIENTS.map((nutrient) => {
    const stats = errorStats(pairsFor(trials, nutrient), nutrient.floor);
    // What a constant guess would score: the median of the measured values, for every dish.
    const truths = trials.map((t) => t.truth[nutrient.truth]);
    const constant = errorStats(truths.map((truth) => ({ predicted: median(truths), truth })), nutrient.floor);
    return {
      nutrient: nutrient.key,
      label: nutrient.label,
      ...stats,
      mae_ci: clustered(nutrient, (s) => s.mae),
      mape_ci: clustered(nutrient, (s) => s.mape),
      within_tolerance_share: wilson(stats.within_tolerance, stats.n_relative),
      constant_guess: { value: median(truths), mae: constant.mae, mape: constant.mape, within_tolerance_share: constant.n_relative ? constant.within_tolerance / constant.n_relative : NaN },
    };
  });

  const calories = NUTRIENTS[0];
  const strataRows = STRATA.map((stratum) => {
    const subset = trials.filter((t) => t.stratum === stratum.id);
    const stats = errorStats(pairsFor(subset, calories));
    return {
      stratum: stratum.id,
      dishes: new Set(subset.map((t) => t.dish)).size,
      trials: subset.length,
      ...stats,
      within_tolerance_share: wilson(stats.within_tolerance, stats.n_relative),
    };
  });

  // Repeatability: how much the calorie estimate for one image moves between repetitions.
  const cvs = dishIds
    .map((id) => (byDish.get(id) ?? []).map((t) => t.values.calories))
    .filter((v) => v.length >= 2 && mean(v) > 0)
    .map((v) => stdev(v) / mean(v));

  const ci = (c: { low: number; high: number }, digits = 1, percent = false) =>
    (percent ? `${pct(c.low, digits)} to ${pct(c.high, digits)}` : `${num(c.low, digits)} to ${num(c.high, digits)}`);

  const sampleInfo = run.coach[0]?.call.meta.sample as { seed: number; n: number; pinned: boolean; used: number } | undefined;
  const sampleLine = !sampleInfo ? ''
    : sampleInfo.pinned && sampleInfo.used === sampleInfo.n
      ? `Sample: the pinned ${sampleInfo.n} dishes in eval/meal/sample.lock.json (sampling seed ${sampleInfo.seed}), image hashes and calorie labels verified.`
      : `Sample: ${sampleInfo.used} of ${sampleInfo.n} downloaded dishes (sampling seed ${sampleInfo.seed}). THIS IS NOT THE FULL PINNED SAMPLE; do not report these figures as the evaluation result.`;

  const markdown = [
    '## Accuracy against measured values',
    '',
    ...(sampleLine ? [sampleLine, ''] : []),
    `${answered} of ${run.coach.length} requests were answered. ${trials.length} answers gave usable numbers; ${failed} did not (${failures.not_json} not valid JSON; ${failures.missing_or_not_numeric} JSON without the four numbers; ${failures.not_food} labeled "Not food"). Parse failure rate: ${formatWilson(wilson(failed, answered))}.`,
    '',
    `${dishIds.length} dishes, ${run.meta.options.reps} repetitions each. Errors are computed per answer; intervals come from resampling dishes (2,000 bootstrap samples), because repeated answers for one image are not independent. Relative errors leave out reference values under ${MIN_REFERENCE_G} g for the macronutrients.`,
    '',
    mdTable(
      ['Quantity', 'Answers', 'Mean absolute error (95% CI)', 'Mean signed error', 'Mean absolute percentage error (95% CI)', 'Median absolute percentage error', `Within ${pct(TOLERANCE, 0)}`],
      nutrientRows.map((r) => [
        r.label, r.n, `${num(r.mae)} (${ci(r.mae_ci)})`, num(r.bias), `${pct(r.mape)} (${ci(r.mape_ci, 1, true)})`,
        pct(r.median_ape), formatWilson(r.within_tolerance_share),
      ]),
    ),
    '',
    '### For scale: a constant guess',
    '',
    'The same measures if every dish were given one fixed answer, the median of the measured values in this sample. A method that does not look at the photo scores this.',
    '',
    mdTable(
      ['Quantity', 'Constant used', 'Mean absolute error', 'Mean absolute percentage error', `Within ${pct(TOLERANCE, 0)}`],
      nutrientRows.map((r) => [r.label, num(r.constant_guess.value), num(r.constant_guess.mae), pct(r.constant_guess.mape), pct(r.constant_guess.within_tolerance_share)]),
    ),
    '',
    '### Calories by stratum',
    '',
    mdTable(
      ['Measured calories (kcal)', 'Dishes', 'Answers', 'Mean absolute error', 'Mean signed error', 'Mean absolute percentage error', `Within ${pct(TOLERANCE, 0)}`],
      strataRows.map((r) => [r.stratum, r.dishes, r.trials, num(r.mae), num(r.bias), pct(r.mape), formatWilson(r.within_tolerance_share)]),
    ),
    '',
    `Repeatability: across repetitions of the same image the calorie estimate varies with a mean coefficient of variation of ${pct(mean(cvs))} (median ${pct(median(cvs))}, ${cvs.length} dishes).`,
    '',
    '### Reading these numbers',
    '',
    '- Nutrition5k images are single overhead shots of cafeteria plates on a scanning rig, at 640 x 480. They are not phone photos taken by users at an angle, in poor light, of home or restaurant meals. Accuracy on user photos is not measured here and may be worse or better.',
    '- The sample is stratified evenly over the calorie range, so the pooled figures weight large dishes more than the dataset or real use would. The per-stratum table is the safer one to quote.',
    '- Dishes under 50 kcal and dishes whose labeled calories disagree with their macronutrients by more than 20 percent were excluded before sampling.',
    '- A photo cannot show oil, sugar or density. Part of the error is a property of the task, not of this model.',
    '- A meal photo is sent with its own system prompt, which carries no profile, and with a JSON schema the API enforces. In runs made before that change (harness version 1) the system prompt was the coaching prompt with one fixed profile.',
    '- Production answers every reply counted above as unusable (not JSON, or JSON without the four numbers) with an error message and a refund. "Not food" is a valid answer and is shown as such.',
    '',
    'Data: Nutrition5k, Thames et al., CVPR 2021, Google Research, CC BY 4.0.',
  ].join('\n');

  return {
    results: {
      requests: run.coach.length,
      answered,
      usable_answers: trials.length,
      parse_failures: { total: failed, ...failures, rate: wilson(failed, answered) },
      dishes: dishIds.length,
      tolerance: TOLERANCE,
      nutrients: nutrientRows,
      calories_by_stratum: strataRows,
      repeatability_cv: { mean: mean(cvs), median: median(cvs), dishes: cvs.length },
      profile: PROFILE,
    },
    markdown,
  };
}

export const meal: EvalModule = {
  name: 'meal',
  title: 'Meal-analysis accuracy (Nutrition5k)',
  coachCalls,
  summarize,
};
