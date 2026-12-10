// Recompute results.json and results.md for a finished run, from its raw
// request and response logs. No API call is made.
//
//   npx tsx eval/summarize.ts eval/results/<run-id>
//
// A paid run summarizes itself when it ends; use this after changing nothing
// but wanting the tables again, or after --resume.
//
// The case set is read from run.json (the run's --set), so a held-out run is
// summarized against the held-out cases without being told.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { loadRun, writeSummary } from './lib/engine.ts';
import { moduleFor } from './modules.ts';

const dir = process.argv[2] ? path.resolve(process.argv[2]) : '';
if (!dir || !existsSync(path.join(dir, 'run.json'))) {
  console.error('usage: npx tsx eval/summarize.ts eval/results/<run-id>');
  process.exitCode = 1;
} else {
  const run = loadRun(dir);
  const set = run.meta.options?.flags?.set;
  const module = moduleFor(run.meta.eval, set, run.meta.options?.flags?.baseline);
  if (!module) {
    console.error(`unknown evaluation "${run.meta.eval}"${set === undefined ? '' : ` with case set "${String(set)}"`} in ${dir}/run.json`);
    process.exitCode = 1;
  } else if (run.meta.dry_run) {
    console.error('This is a dry run: it holds requests but no model answers, so there is nothing to summarize.');
    process.exitCode = 1;
  } else {
    writeSummary(module, dir);
  }
}
