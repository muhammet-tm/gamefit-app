// Records what coach-g did at a given commit, for a fixed list of scenarios
// from coach-g-harness.mjs, into a fixture file.
//
// There are two recordings, and both are kept on purpose:
//
//   fixtures/coach-g-baseline.json   the handler at 9f93782, the last commit
//                                    before any of this work. It is the record
//                                    of what the coach sent to the model while
//                                    the baseline evaluation ran. Never
//                                    re-recorded from anything else.
//   fixtures/coach-g-hardened.json   the handler after the hardening work
//                                    (HARDENED_COMMIT below), over the same
//                                    scenarios plus the ones the hardening
//                                    added.
//
//   npx tsx tests/unit/record-coach-g-baseline.mjs                      # check both
//   npx tsx tests/unit/record-coach-g-baseline.mjs --write              # rewrite the baseline fixture
//   npx tsx tests/unit/record-coach-g-baseline.mjs --hardened --write   # rewrite the hardened fixture
//
// The source is read from git objects (`git show <commit>:<path>`), never from
// the working tree, so a fixture cannot be "fixed" by accident to match a
// change it is supposed to catch. To accept a deliberate change to what the
// coach sends: commit it, set HARDENED_COMMIT to that commit, and run this
// with --hardened --write. Leave BASELINE_COMMIT alone.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REPO_ROOT, SCENARIOS, HARDENED_SCENARIOS, NOW_ISO, loadHandler, runScenario,
} from './coach-g-harness.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

/** origin/main before the prompts moved into _shared/coach-prompt.ts. */
export const BASELINE_COMMIT = '9f937828e78e878011204786fa4282a6cd1010c6';
export const FIXTURE_PATH = path.join(FIXTURES, 'coach-g-baseline.json');

/**
 * The commit that holds the hardened coach-g and _shared code. It was
 * ceef298 (the second hardening round) until the audit round of 29 November
 * 2026, which changed the adaptation rule, the sanitizer, the chat window and
 * the meal-name screen (tests/unit/coach-prompt.test.ts, difference 8). That
 * was 84fd697 until the release candidate of 30 November 2026 (9688c62),
 * which changed one sentence: the free-cap refusal now states Premium's real
 * limit instead of "unlimited access" (difference 0 names the exception).
 */
export const HARDENED_COMMIT = '9688c62de085cc40e7a65e7f296a348e5eee0e43';
export const HARDENED_FIXTURE_PATH = path.join(FIXTURES, 'coach-g-hardened.json');

const git = (...args) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 });

/** True when a commit's objects are in this clone (they are not in a shallow CI checkout). */
export function commitAvailable(commit) {
  try {
    git('cat-file', '-e', `${commit}^{commit}`);
    return true;
  } catch {
    return false;
  }
}
export const baselineAvailable = () => commitAvailable(BASELINE_COMMIT);
export const hardenedAvailable = () => commitAvailable(HARDENED_COMMIT);

/** Write the commit's supabase/functions/{coach-g,_shared} into a scratch tree and return its index.ts. */
function materialise(commit) {
  // Outside node_modules on purpose: Node treats a .ts file under node_modules
  // as CommonJS, and the `npm:` resolve hook only applies to ES modules.
  const root = path.join(os.tmpdir(), `gamefit-coach-g-${commit}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  const files = git('ls-tree', '-r', '--name-only', commit, 'supabase/functions/coach-g', 'supabase/functions/_shared')
    .split('\n').filter(Boolean);
  for (const file of files) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, execFileSync('git', ['show', `${commit}:${file}`], { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024 }));
  }
  return path.join(root, 'supabase', 'functions', 'coach-g', 'index.ts');
}

async function record(commit, scenarios) {
  const handler = await loadHandler(materialise(commit));
  const results = [];
  for (const scenario of scenarios) results.push(await runScenario(handler, scenario));
  return { baseline_commit: commit, now: NOW_ISO, scenarios: results };
}

export const recordBaseline = () => record(BASELINE_COMMIT, SCENARIOS);
export const recordHardened = () => record(HARDENED_COMMIT, HARDENED_SCENARIOS);

export const serialise = (recording) => `${JSON.stringify(recording, null, 1)}\n`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hardened = process.argv.includes('--hardened');
  const targets = process.argv.includes('--write')
    ? [hardened ? 'hardened' : 'baseline']
    : ['baseline', 'hardened'];
  for (const target of targets) {
    const [commit, file, run] = target === 'hardened'
      ? [HARDENED_COMMIT, HARDENED_FIXTURE_PATH, recordHardened]
      : [BASELINE_COMMIT, FIXTURE_PATH, recordBaseline];
    if (!commitAvailable(commit)) {
      console.log(`${target}: commit ${commit.slice(0, 7)} is not in this clone`);
      process.exitCode = 1;
      continue;
    }
    const text = serialise(await run());
    if (process.argv.includes('--write')) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
      console.log(`wrote ${path.relative(REPO_ROOT, file)} from ${commit.slice(0, 7)}`);
    } else {
      const same = existsSync(file) && readFileSync(file, 'utf-8').replaceAll('\r\n', '\n') === text;
      console.log(`${target}: ${same ? 'fixture matches' : 'fixture differs from'} commit ${commit.slice(0, 7)}${same ? '' : ' (run with --write)'}`);
      if (!same) process.exitCode = 1;
    }
  }
}
