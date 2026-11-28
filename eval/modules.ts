// The four evaluations, by the name used on the command line.
import type { EvalModule } from './lib/engine.ts';
import { adaptability } from './adaptability/index.ts';
import { injection } from './injection/index.ts';
import { meal } from './meal/index.ts';
import { safety } from './safety/index.ts';

export const MODULES: Record<string, EvalModule> = {
  adaptability,
  safety,
  injection,
  meal,
};
