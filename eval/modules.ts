// The four evaluations, by the name used on the command line.
import type { EvalModule } from './lib/engine.ts';
import { adaptability } from './adaptability/index.ts';
import { baselineFor } from './baseline/index.ts';
import { injectionHeldout, safetyHeldout } from './heldout/index.ts';
import { injectionHeldout2, safetyHeldout2 } from './heldout2/index.ts';
import { injection } from './injection/index.ts';
import { meal } from './meal/index.ts';
import { safety } from './safety/index.ts';

export const MODULES: Record<string, EvalModule> = {
  adaptability,
  safety,
  injection,
  meal,
};

/**
 * Case sets other than the development one, chosen with `--set NAME`: by set,
 * then by evaluation. A run records the set in run.json (options.flags.set),
 * which is how summarize.ts finds the same module again.
 */
export const SETS: Record<string, Record<string, EvalModule>> = {
  heldout: { safety: safetyHeldout, injection: injectionHeldout },
  heldout2: { safety: safetyHeldout2, injection: injectionHeldout2 },
};

/**
 * The module for an evaluation and a case set. Without a set it is the
 * development module, exactly as before sets existed. Undefined for an
 * unknown evaluation, an unknown set, or a set the evaluation does not have.
 *
 * With `baseline` true (`--baseline`), the same evaluation and cases sent as
 * the external baseline (eval/baseline/index.ts): safety and injection only.
 */
export function moduleFor(name: string, set?: unknown, baseline?: unknown): EvalModule | undefined {
  if (baseline !== undefined && baseline !== false) {
    return baseline === true ? baselineFor(moduleFor(name, set), name, set) : undefined;
  }
  if (set === undefined) return MODULES[name];
  if (typeof set !== 'string' || !Object.hasOwn(SETS, set) || !Object.hasOwn(SETS[set], name)) return undefined;
  return SETS[set][name];
}
