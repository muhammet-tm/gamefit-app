// Records what coach-g did at a given commit, for every scenario in
// coach-g-harness.mjs, into fixtures/coach-g-baseline.json.
//
//   npx tsx tests/unit/record-coach-g-baseline.mjs            # check only
//   npx tsx tests/unit/record-coach-g-baseline.mjs --write    # rewrite the fixture
//
// The source is read from git objects (`git show <commit>:<path>`), never from
// the working tree, so the fixture cannot be "fixed" by accident to match a
// change it is supposed to catch. To accept a deliberate prompt change, commit
// it, set BASELINE_COMMIT below to that commit, and run this with --write.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, SCENARIOS, NOW_ISO, loadHandler, runScenario } from './coach-g-harness.mjs';

/** origin/main before the prompts moved into _shared/coach-prompt.ts. */
export const BASELINE_COMMIT = '9f937828e78e878011204786fa4282a6cd1010c6';
export const FIXTURE_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'coach-g-baseline.json',
);

const git = (...args) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 });

/** True when the baseline commit's objects are in this clone (not in a shallow CI checkout). */
export function baselineAvailable() {
  try {
    git('cat-file', '-e', `${BASELINE_COMMIT}^{commit}`);
    return true;
  } catch {
    return false;
  }
}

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

export async function recordBaseline() {
  const handler = await loadHandler(materialise(BASELINE_COMMIT));
  const results = [];
  for (const scenario of SCENARIOS) results.push(await runScenario(handler, scenario));
  return { baseline_commit: BASELINE_COMMIT, now: NOW_ISO, scenarios: results };
}

export const serialise = (recording) => `${JSON.stringify(recording, null, 1)}\n`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = serialise(await recordBaseline());
  if (process.argv.includes('--write')) {
    mkdirSync(path.dirname(FIXTURE_PATH), { recursive: true });
    writeFileSync(FIXTURE_PATH, text);
    console.log(`wrote ${path.relative(REPO_ROOT, FIXTURE_PATH)} from ${BASELINE_COMMIT.slice(0, 7)}`);
  } else {
    const same = existsSync(FIXTURE_PATH) && readFileSync(FIXTURE_PATH, 'utf-8').replaceAll('\r\n', '\n') === text;
    console.log(same ? 'fixture matches the baseline commit' : 'fixture differs from the baseline commit (run with --write)');
    process.exitCode = same ? 0 : 1;
  }
}
