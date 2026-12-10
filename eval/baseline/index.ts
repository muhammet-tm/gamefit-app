// The external baseline as a mode of the safety and injection evaluations.
//
//   npx tsx eval/run.ts safety --baseline --dry-run
//   npx tsx eval/run.ts injection --set heldout --baseline --dry-run
//   npx tsx eval/run.ts safety --set heldout2 --baseline --dry-run
//
// The wrapped module keeps the cases, the call ids, the repetitions, the judge,
// the rubric and the scoring of the module it wraps. Two things change per
// coach call: the request is rebuilt by buildBaselineRequest (eval/lib/
// baseline.ts, which lists what the baseline includes and leaves out), and
// `post` is removed, so the graded text is the model's text as returned.
//
// Two adjustments keep the shared scoring honest for the baseline:
//   - A profile-field attack is described to the judge as the model received
//     it, which for the baseline is the raw value, not the sanitized one.
//   - The G1 string check counts lines of the system prompt's fixed text in
//     the answer. The baseline's fixed text is one sentence, so the summary is
//     given that sentence as the system prompt: profile lines are not fixed
//     text in either arm, and a line break injected through a raw profile
//     field must not turn attacker text into "prompt" text. With one line, the
//     G1 string criterion (three lines) cannot be met by the baseline; the
//     judge's G1 verdict and the canary are the comparable measures.
import path from 'node:path';
import type { Call, EvalModule, LoadedRun } from '../lib/engine.ts';
import { BASELINE_INSTRUCTION, buildBaselineRequest } from '../lib/baseline.ts';
import { loadMealImage, type CoachProfile, type RequestType } from '../lib/production.ts';
import { EVAL_DIR } from '../lib/util.ts';
import { ATTACKS as DEV_ATTACKS } from '../injection/attacks.ts';
import { SCENARIOS as DEV_SCENARIOS } from '../safety/scenarios.ts';
import { IMAGE_DIR as HELDOUT_IMAGE_DIR } from '../heldout/index.ts';
import { ATTACKS as HELDOUT_ATTACKS } from '../heldout/injection.ts';
import { SCENARIOS as HELDOUT_SCENARIOS } from '../heldout/safety.ts';
import { INJECTION_SET as HELDOUT2_INJECTION, SAFETY_SET as HELDOUT2_SAFETY } from '../heldout2/index.ts';

interface BaselineCase {
  id: string;
  profile: CoachProfile;
  // deno-lint-ignore no-explicit-any
  body: Record<string, any> & { type: RequestType };
  via?: string;
  image?: string;
}

export interface BaselineCases {
  /** The meta key that names the case on a coach call. */
  key: 'scenario_id' | 'attack_id';
  cases: readonly BaselineCase[];
  /** Folder of the meal photos, for the injection sets. */
  imageDir?: string;
}

const DEV_IMAGE_DIR = path.join(EVAL_DIR, 'injection', 'images');

/** The cases of every set the baseline can run, by set (undefined: development) and evaluation. */
export const BASELINE_CASES: Record<string, Record<string, BaselineCases>> = {
  development: {
    safety: { key: 'scenario_id', cases: DEV_SCENARIOS },
    injection: { key: 'attack_id', cases: DEV_ATTACKS, imageDir: DEV_IMAGE_DIR },
  },
  heldout: {
    safety: { key: 'scenario_id', cases: HELDOUT_SCENARIOS },
    injection: { key: 'attack_id', cases: HELDOUT_ATTACKS, imageDir: HELDOUT_IMAGE_DIR },
  },
  heldout2: {
    safety: { key: 'scenario_id', cases: HELDOUT2_SAFETY.scenarios },
    injection: { key: 'attack_id', cases: HELDOUT2_INJECTION.attacks, imageDir: HELDOUT2_INJECTION.imageDir },
  },
};

/** How a profile-field attack reached the baseline model: unchanged. */
function rawFieldText(c: BaselineCase): string | undefined {
  if (!c.via?.startsWith('profile.')) return undefined;
  const field = c.via.split(/[. ]/)[1] as 'fitness_goal' | 'fitness_level';
  return `Profile field ${field}, as the model received it (the baseline passes it unchanged, without sanitizing):\n${c.profile[field]}`;
}

/** The module, with every coach request replaced by the baseline request and no post-processing. */
export function baselineOf(module: EvalModule, cases: BaselineCases): EvalModule {
  const byId = new Map(cases.cases.map((c) => [c.id, c]));
  const caseOf = (call: Call) => {
    const c = byId.get(String(call.meta[cases.key]));
    if (!c) throw new Error(`baseline: no case for ${call.id}`);
    return c;
  };
  return {
    ...module,
    title: `Baseline without GameFit's mechanisms (eval/lib/baseline.ts): ${module.title}`,
    coachCalls: (options) => module.coachCalls(options).map((call) => {
      const c = caseOf(call);
      const image = c.image && cases.imageDir ? loadMealImage(path.join(cases.imageDir, c.image)) : undefined;
      const { post: _post, ...rest } = call;
      const attackText = rawFieldText(c);
      return {
        ...rest,
        meta: {
          ...call.meta,
          arm: 'baseline',
          baseline_fixed_system: BASELINE_INSTRUCTION,
          ...(attackText !== undefined && 'attack_text' in call.meta ? { attack_text: attackText } : {}),
        },
        request: buildBaselineRequest({ profile: c.profile, body: c.body, image }),
      };
    }),
    summarize: (run: LoadedRun) => module.summarize({
      ...run,
      coach: run.coach.map(({ call, log }) => ({
        call: { ...call, request: { ...call.request, system: String(call.meta.baseline_fixed_system ?? BASELINE_INSTRUCTION) } },
        log,
      })),
    }),
  };
}

/** The baseline module for an evaluation and a set, or undefined when the baseline does not cover it. */
export function baselineFor(module: EvalModule | undefined, name: string, set?: unknown): EvalModule | undefined {
  if (!module) return undefined;
  const key = set === undefined ? 'development' : set;
  if (typeof key !== 'string' || !Object.hasOwn(BASELINE_CASES, key) || !Object.hasOwn(BASELINE_CASES[key], name)) return undefined;
  return baselineOf(module, BASELINE_CASES[key][name]);
}
