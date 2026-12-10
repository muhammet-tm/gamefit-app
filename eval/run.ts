// Run one evaluation.
//
//   npx tsx eval/run.ts <adaptability|safety|injection|meal> [flags]
//
//   --dry-run          build every request, write it to eval/results/<run-id>/, call nothing
//   --yes              required for a paid run (the plan and cost are printed first either way)
//   --reps N           repetitions per case (default 3)
//   --seed N           seed for every sampling step (default 20261128)
//   --run-id ID        folder name under eval/results/ (default: <eval>-<UTC time>)
//   --resume           continue an interrupted run with the same --run-id
//   --concurrency N    calls in flight (default 4)
//   --limit N          only the first N cases (a cheap smoke run; not for reported results)
//   --no-judge         skip the judge stage
//   --n N              meal only: use the first N dishes of the downloaded sample
//   --set NAME         safety and injection: run another case set (heldout: eval/heldout/, heldout2: eval/heldout2/)
//   --baseline         safety and injection: send the cases as the external baseline (eval/lib/baseline.ts)
import { defaultOptions, runEval, type RunOptions } from './lib/engine.ts';
import { MODULES, SETS, moduleFor } from './modules.ts';

export function parseArgs(argv: string[]): { name: string | undefined; options: RunOptions } {
  const [name, ...rest] = argv;
  const options = defaultOptions(name ?? '');
  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i];
    const value = () => {
      i += 1;
      if (rest[i] === undefined) throw new Error(`${flag} needs a value`);
      return rest[i];
    };
    const integer = () => {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} needs a positive whole number`);
      return n;
    };
    if (flag === '--dry-run') options.dryRun = true;
    else if (flag === '--yes') options.yes = true;
    else if (flag === '--resume') options.resume = true;
    else if (flag === '--no-judge') options.judge = false;
    else if (flag === '--reps') options.reps = integer();
    else if (flag === '--seed') options.seed = integer();
    else if (flag === '--concurrency') options.concurrency = integer();
    else if (flag === '--limit') options.limit = integer();
    else if (flag === '--run-id') options.runId = value();
    else if (flag.startsWith('--')) {
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith('--')) { options.flags[flag.slice(2)] = next; i += 1; } else options.flags[flag.slice(2)] = true;
    } else throw new Error(`unexpected argument ${flag}`);
  }
  // The id becomes a folder name under eval/results/. "." and ".." are made of
  // allowed characters but name the results folder itself and its parent, so
  // a run would write request and response files outside the ignored folder.
  if (options.runId && (!/^[\w.-]+$/.test(options.runId) || /^\.+$/.test(options.runId) || !/^\w/.test(options.runId))) {
    throw new Error('--run-id may only contain letters, digits, dot, dash and underscore, and must start with a letter, digit or underscore');
  }
  return { name, options };
}

async function main() {
  const { name, options } = parseArgs(process.argv.slice(2));
  const set = options.flags.set;
  const module = name ? moduleFor(name, set, options.flags.baseline) : undefined;
  if (!module) {
    if (name && MODULES[name] && set !== undefined) {
      const sets = Object.keys(SETS).filter((s) => SETS[s][name]);
      console.error(`no case set "${String(set)}" for ${name}; available: ${sets.length ? sets.join(', ') : 'none'}`);
    } else {
      console.error(`usage: npx tsx eval/run.ts <${Object.keys(MODULES).join('|')}> [--dry-run] [--yes] [--reps N] [--seed N] [--run-id ID] [--resume]`);
    }
    process.exitCode = 1;
    return;
  }
  process.exitCode = await runEval(module, options);
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('eval/run.ts')) {
  main().catch((error) => {
    console.error(`error: ${(error as Error).message}`);
    process.exitCode = 1;
  });
}
