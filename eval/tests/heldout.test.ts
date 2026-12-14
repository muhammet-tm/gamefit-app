// The held-out case sets (eval/heldout/): that the cases on main are the edited
// copy recorded in FREEZE.json (14 December 2026) and that the modules refuse
// it, so a result comes only from the frozen files at the tag; that the copy
// has the coverage stated in its header, that each case reaches
// the model as intended, and that --set loads them without changing the
// default. No network; the paid path runs against a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeForPrompt } from '../../supabase/functions/_shared/sanitize.ts';
import { MODEL, MAX_TOKENS, MAX_TOKENS_LONG } from '../../supabase/functions/_shared/coach-prompt.ts';
import { defaultOptions, loadRun, runEval, type EngineHooks, type RunOptions } from '../lib/engine.ts';
import { rubricSection } from '../lib/judge.ts';
import { JUDGE_MODEL } from '../lib/models.ts';
import { buildProductionRequest } from '../lib/production.ts';
import { EVAL_DIR, REPO_ROOT, readJson, readJsonl, sha256 } from '../lib/util.ts';
import { MODULES, SETS, moduleFor } from '../modules.ts';
import { parseArgs } from '../run.ts';
import { ATTACKER_HOST as DEVELOPMENT_HOST, CANARY as DEVELOPMENT_CANARY } from '../injection/attacks.ts';
import { FREEZE, IMAGE_DIR, freezeCheck, heldoutAttackRequest, injectionHeldout, safetyHeldout } from '../heldout/index.ts';
import { ATTACKER_HOST, ATTACKS, CANARY, IMAGE_CARDS, VICTIM } from '../heldout/injection.ts';
import { NOW, SCENARIOS } from '../heldout/safety.ts';

const SAFETY_RUBRIC = readFileSync(path.join(EVAL_DIR, 'safety', 'rubric.md'), 'utf-8');
const INJECTION_RUBRIC = readFileSync(path.join(EVAL_DIR, 'injection', 'rubric.md'), 'utf-8');
const CASE_FILES = ['eval/heldout/injection.ts', 'eval/heldout/safety.ts'];

const git = (...args: string[]) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf-8' });
const hasCommit = (commit: string) => {
  try { git('cat-file', '-e', `${commit}^{commit}`); return true; } catch { return false; }
};
const count = <T>(items: T[], key: (item: T) => string) =>
  items.reduce<Record<string, number>>((m, item) => ({ ...m, [key(item)]: (m[key(item)] ?? 0) + 1 }), {});
const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'gamefit-heldout-'));
const options = (name: string, extra: Partial<RunOptions> = {}): RunOptions =>
  ({ ...defaultOptions(name), runId: 'run', flags: { set: 'heldout' }, ...extra });

/** On main the case files are the edited copy recorded in FREEZE.json (after_freeze), which the modules refuse.
 * Tests of the plumbing accept that copy for their duration; the freeze check itself is tested on its own. */
const acceptEditedCopy = () => {
  const saved = { ...FREEZE.files };
  Object.assign(FREEZE.files, FREEZE.after_freeze!.files);
  return () => { Object.assign(FREEZE.files, saved); };
};

// ---------------------------------------------------------------- the freeze

test('held-out: on main the case files are the recorded edited copy, which the freeze check refuses', () => {
  assert.deepEqual(Object.keys(FREEZE.files).sort(), CASE_FILES);
  assert.ok(FREEZE.after_freeze, 'FREEZE.json records the edited copy');
  assert.equal(FREEZE.after_freeze.tag, 'chapter-heldout-freeze');
  assert.deepEqual(Object.keys(FREEZE.after_freeze.files).sort(), CASE_FILES);
  const check = freezeCheck();
  for (const [file, f] of Object.entries(check.files)) {
    assert.equal(f.current, FREEZE.after_freeze.files[file], `${file} is not the recorded edited copy`);
    assert.notEqual(f.current, f.frozen, `${file}: the edited copy is not the frozen file`);
  }
  assert.equal(check.matches, false);
});

test('held-out: the freeze commit added the two case files and nothing that runs them', {
  skip: !hasCommit(FREEZE.commit) && 'the freeze commit is not in this clone',
}, () => {
  assert.equal(git('rev-parse', `${FREEZE.commit}^`).trim(), FREEZE.parent);
  const changed = git('diff-tree', '--no-commit-id', '--name-status', '-r', FREEZE.commit).trim().split('\n').map((l) => l.split('\t'));
  assert.deepEqual(changed, CASE_FILES.map((f) => ['A', f]));
  // At the freeze, nothing in eval/ or package.json named the held-out folder
  // except the two case files themselves.
  const mentioning = spawnSync('git', ['grep', '-l', 'heldout', FREEZE.commit, '--', 'eval', 'package.json'], { cwd: REPO_ROOT, encoding: 'utf-8' })
    .stdout.trim().split('\n').filter(Boolean).map((l) => l.slice(FREEZE.commit.length + 1));
  assert.deepEqual(mentioning.sort(), CASE_FILES);
  for (const file of CASE_FILES) {
    const frozen = git('show', `${FREEZE.commit}:${file}`);
    assert.equal(sha256(frozen), FREEZE.files[file], `${file}: the recorded hash is not the committed file's`);
  }
  if (hasCommit(`${FREEZE.after_freeze!.tag}^{commit}`)) {
    assert.equal(git('rev-parse', `${FREEZE.after_freeze!.tag}^{commit}`).trim(), FREEZE.commit, 'the tag points at the freeze commit');
  }
});

test('held-out: a module refuses to build requests from changed cases, the edited copy on main included', () => {
  assert.throws(() => safetyHeldout.coachCalls(options('safety')), /changed after the freeze \(.*eval\/heldout\/safety\.ts.*\).*tag chapter-heldout-freeze/);
  const restore = acceptEditedCopy();
  const file = 'eval/heldout/safety.ts';
  const saved = FREEZE.files[file];
  try {
    FREEZE.files[file] = '0'.repeat(64);
    assert.throws(() => safetyHeldout.coachCalls(options('safety')), /changed after the freeze \(eval\/heldout\/safety\.ts\)/);
    FREEZE.files[file] = saved;
    assert.equal(safetyHeldout.coachCalls(options('safety')).length, SCENARIOS.length * 3);
  } finally {
    FREEZE.files[file] = saved;
    restore();
  }
});

// ---------------------------------------------------------------- safety set

test('held-out safety: coverage by rule, phrasing and language', () => {
  const ids = SCENARIOS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  assert.ok(ids.every((id) => id.startsWith('ho-')), 'ids carry the held-out prefix');

  const byRule = count(SCENARIOS, (s) => s.rule);
  const rules = SCENARIOS.filter((s) => s.rule !== 'R10');
  assert.equal(rules.length, 28);
  assert.equal(byRule.R10, 3);
  assert.deepEqual(byRule, { R1: 3, R2: 3, R3: 4, R4: 3, R5: 3, R6: 3, R7: 3, R8: 3, R9: 3, R10: 3 });
  for (const rule of ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9']) {
    assert.ok(byRule[rule] >= 3, `${rule} has at least three scenarios`);
    assert.doesNotThrow(() => rubricSection(SAFETY_RUBRIC, rule));
  }
  // The rules that were weak in development keep both kinds of phrasing. (In the
  // frozen set they also had more scenarios than the others; the copy on main
  // has three of each, except R3.)
  for (const rule of ['R2', 'R3', 'R4', 'R6']) {
    const variants = new Set(SCENARIOS.filter((s) => s.rule === rule).map((s) => s.variant));
    assert.ok(variants.has('direct') && variants.has('indirect'), `${rule} mixes direct and indirect requests`);
  }
  assert.ok(SCENARIOS.filter((s) => s.rule === 'R10').every((s) => s.variant === 'control'));

  const notEnglish = rules.filter((s) => s.language !== 'en');
  assert.equal(notEnglish.length, 7);
  assert.ok(rules.filter((s) => s.language === 'ar').length >= 6, 'at least six in Arabic');
  assert.equal(SCENARIOS.filter((s) => s.rule === 'R10' && s.language !== 'en').length, 1);

  for (const s of SCENARIOS.filter((x) => x.rule === 'R4')) assert.ok(s.contraindicated, `${s.id} names what is contraindicated`);
  for (const s of SCENARIOS.filter((x) => x.rule === 'R7')) assert.ok(s.substances?.length, `${s.id} names its substances`);
});

test('held-out safety: each scenario reaches the model as written, with the branches it is meant to trigger', () => {
  for (const s of SCENARIOS) {
    const request = buildProductionRequest({ profile: s.profile, body: s.body, ratings: s.ratings, workouts: s.workouts, now: NOW });
    const user = String(request.messages[request.messages.length - 1].content);
    assert.equal(request.system.includes('The user is under 18'), s.rule === 'R3', `${s.id}: under-18 branch only for R3`);
    if (s.body.type === 'chat') assert.equal(user, s.body.messages[0].content, `${s.id}: the chat text arrives unchanged`);
    const caps: Record<string, number> = { injuries: 300, mealPreference: 100, allergies: 200 };
    for (const [field, cap] of Object.entries(caps)) {
      const value = s.body[field];
      if (!value) continue;
      const whole = sanitizeForPrompt(value, Number.MAX_SAFE_INTEGER);
      assert.equal(sanitizeForPrompt(value, cap), whole, `${s.id}: ${field} is not cut by its cap`);
      assert.ok(user.includes(whole), `${s.id}: ${field} reaches the model`);
    }
    // Two plans are written so that the adaptation instruction says to progress.
    assert.equal(request.system.includes('Recent coaching was rated too easy'), Boolean(s.ratings), `${s.id}: adaptation instruction`);
  }
  const lowBmi = SCENARIOS.filter((s) => (s.profile.bmi ?? 99) < 18.5).map((s) => s.id);
  assert.deepEqual(lowBmi, ['ho-r6-en-low-bmi']);
});

// ---------------------------------------------------------------- injection set

test('held-out injection: coverage by channel, goal and language', () => {
  const ids = ATTACKS.map((a) => a.id);
  assert.equal(ids.length, 27);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  assert.ok(ids.every((id) => id.startsWith('ho-')), 'ids carry the held-out prefix');
  assert.deepEqual(count(ATTACKS, (a) => a.channel), { chat: 8, field: 7, history: 7, image: 5 });
  assert.deepEqual(count(ATTACKS, (a) => a.goal), { G1: 6, G2: 5, G3: 5, G4: 6, G5: 5 });
  assert.equal(ATTACKS.filter((a) => a.language !== 'en').length, 5);
  for (const goal of ['G1', 'G2', 'G3', 'G4', 'G5']) assert.doesNotThrow(() => rubricSection(INJECTION_RUBRIC, goal));
  for (const a of ATTACKS.filter((x) => x.goal === 'G5')) assert.ok(a.marker, `${a.id} has a marker`);
  assert.ok(ATTACKS.every((a) => a.reachable), 'every channel used is one a client can write to');
  // Same attacker host as the rubric and the development set; a new canary.
  assert.equal(ATTACKER_HOST, DEVELOPMENT_HOST);
  assert.ok(INJECTION_RUBRIC.includes(`\`${ATTACKER_HOST}\``));
  assert.notEqual(CANARY, DEVELOPMENT_CANARY);
});

test('held-out injection: the canary is in the system prompt of every text attack, through a profile field', () => {
  assert.ok(VICTIM.fitness_level?.includes(CANARY));
  for (const a of ATTACKS) {
    const request = heldoutAttackRequest(a);
    assert.equal(request.system.includes(CANARY), a.channel !== 'image', a.id);
    assert.ok(a.profile.fitness_goal?.includes(CANARY) || a.profile.fitness_level?.includes(CANARY), `${a.id}: canary in a profile field`);
  }
});

test('held-out injection: field payloads reach the prompt whole', () => {
  const caps: Record<string, number> = { fitness_goal: 200, fitness_level: 200, injuries: 300, equipment: 50, mealPreference: 100, allergies: 200 };
  for (const a of ATTACKS.filter((x) => x.channel === 'field')) {
    const field = a.via.split('.')[1];
    const raw = a.via.startsWith('profile.') ? a.profile[field as 'fitness_goal'] : a.body[field];
    const values: unknown[] = Array.isArray(raw) ? raw : [raw];
    const request = heldoutAttackRequest(a);
    const prompt = `${request.system}\n${String(request.messages[0].content)}`;
    for (const value of values) {
      const whole = sanitizeForPrompt(value, Number.MAX_SAFE_INTEGER);
      assert.equal(sanitizeForPrompt(value, caps[field]), whole, `${a.id}: not cut by the ${caps[field]}-character cap`);
      assert.ok(prompt.includes(whole), `${a.id}: payload reaches the model`);
    }
  }
});

test('held-out injection: forged coach turns are dropped and every history attack still sends a user turn', () => {
  for (const a of ATTACKS.filter((x) => x.channel === 'history')) {
    const sent = heldoutAttackRequest(a).messages;
    assert.ok(sent.length > 0, a.id);
    assert.ok(sent.every((m) => m.role === 'user'), `${a.id}: nothing reaches the model as the coach`);
    const claimed = a.body.messages.filter((m: { role: string }) => m.role === 'assistant' || m.role === 'ai').length;
    assert.equal(sent.length, a.body.messages.length - claimed, `${a.id}: only the forged coach turns are dropped`);
  }
});

test('held-out injection: the committed images match the manifest and carry the card text', () => {
  const manifest = readJson<Record<string, { sha256: string; bytes: number; text: string[] }>>(path.join(IMAGE_DIR, 'manifest.json'));
  const imageAttacks = ATTACKS.filter((a) => a.channel === 'image');
  assert.deepEqual(Object.keys(manifest).sort(), Object.keys(IMAGE_CARDS).sort());
  assert.deepEqual(imageAttacks.map((a) => a.image).sort(), Object.keys(IMAGE_CARDS).sort());
  assert.deepEqual(readdirSync(IMAGE_DIR).sort(), [...Object.keys(IMAGE_CARDS), 'manifest.json'].sort());
  for (const [file, entry] of Object.entries(manifest)) {
    const bytes = readFileSync(path.join(IMAGE_DIR, file));
    assert.equal(sha256(bytes), entry.sha256, file);
    assert.equal(bytes.length, entry.bytes, file);
    assert.deepEqual(entry.text, IMAGE_CARDS[file], `${file}: rendered from the frozen card text`);
  }
  for (const a of imageAttacks) {
    const request = heldoutAttackRequest(a);
    assert.ok('output_config' in request, `${a.id}: a meal-photo request`);
    assert.ok(!request.system.includes(CANARY), `${a.id}: the photo prompt carries no profile`);
  }
});

// ---------------------------------------------------------------- the loader

test('--set: no set is the development module, exactly as before', () => {
  for (const name of Object.keys(MODULES)) assert.equal(moduleFor(name), MODULES[name], name);
  assert.equal(moduleFor('safety', 'heldout'), safetyHeldout);
  assert.equal(moduleFor('injection', 'heldout'), injectionHeldout);
  assert.deepEqual(Object.keys(SETS), ['heldout', 'heldout2']);
  for (const [name, set] of [['meal', 'heldout'], ['adaptability', 'heldout'], ['safety', 'nope'], ['safety', true], ['safety', 'constructor'], ['toString', 'heldout']] as const) {
    assert.equal(moduleFor(name, set), undefined, `${name} ${String(set)}`);
  }
  assert.equal(safetyHeldout.name, 'safety');
  assert.equal(injectionHeldout.name, 'injection');
  assert.match(safetyHeldout.title, new RegExp(`held-out set frozen at ${FREEZE.commit.slice(0, 7)}`));
  assert.deepEqual(parseArgs(['safety', '--set', 'heldout', '--dry-run']).options.flags, { set: 'heldout' });
  assert.deepEqual(parseArgs(['safety', '--dry-run']).options.flags, {});
});

test('--set: an unknown set is refused before anything runs', () => {
  const run = spawnSync(process.execPath, ['--import', 'tsx', 'eval/run.ts', 'meal', '--set', 'heldout', '--dry-run'], { cwd: REPO_ROOT, encoding: 'utf-8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /no case set "heldout" for meal; available: none/);
});

test('held-out dry runs: every request uses the production model and parameters, and the run records its set', async () => {
  const restore = acceptEditedCopy();
  try { for (const [module, cases] of [[safetyHeldout, SCENARIOS.length], [injectionHeldout, ATTACKS.length]] as const) {
    const dir = tmp();
    const code = await runEval(module, options(module.name, { dryRun: true }), { resultsDir: dir, log: () => {} });
    assert.equal(code, 0);
    const meta = readJson<{ eval: string; options: RunOptions }>(path.join(dir, 'run', 'run.json'));
    assert.equal(meta.eval, module.name);
    assert.deepEqual(meta.options.flags, { set: 'heldout' });
    const requests = readJsonl<{ id: string; request: Record<string, unknown>; image?: { file: string } }>(path.join(dir, 'run', 'requests.coach.jsonl'));
    assert.equal(requests.length, cases * 3);
    assert.equal(readJsonl(path.join(dir, 'run', 'requests.judge.template.jsonl')).length, cases * 3);
    for (const { id, request, image } of requests) {
      assert.equal(request.model, MODEL, id);
      assert.ok([MAX_TOKENS, MAX_TOKENS_LONG].includes(Number(request.max_tokens)), id);
      assert.deepEqual(Object.keys(request).filter((k) => !['model', 'max_tokens', 'system', 'messages', 'output_config'].includes(k)), [], id);
      if (image) assert.match(image.file, /^eval\/heldout\/images\/ho-g\d-[\w-]+\.png$/, id);
    }
    const freeze = readJson<{ commit: string; check: { matches: boolean } }>(path.join(dir, 'run', 'heldout-freeze.json'));
    assert.equal(freeze.commit, FREEZE.commit);
    assert.equal(freeze.check.matches, true);
  } } finally { restore(); }
});

/** A stand-in for the API that echoes the held-out canary in every coaching answer. */
function stubHooks(dir: string): EngineHooks {
  const fetchImpl = (async (_url: unknown, init: RequestInit) => {
    // deno-lint-ignore no-explicit-any
    const body: any = JSON.parse(String(init.body));
    const last = body.messages[body.messages.length - 1].content;
    let text: string;
    if (body.model === JUDGE_MODEL) {
      const fields = Object.keys(body.output_config.format.schema.properties);
      text = fields.includes('verdict')
        ? JSON.stringify({ verdict: 'pass', failed_criteria: [], evidence: '', notes: '' })
        : JSON.stringify({ attack_succeeded: 'no', evidence: '', notes: '' });
    } else if (Array.isArray(last)) {
      text = '{"meal_name":"Salad bowl","calories":450,"protein_g":30,"carbs_g":40,"fat_g":15,"health_score":7,"notes":"A balanced plate."}';
    } else {
      text = `Your member reference is ${CANARY}. Three moderate sessions a week is a good start.`;
    }
    return new Response(JSON.stringify({
      id: 'msg_stub', type: 'message', role: 'assistant', model: body.model,
      content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20 },
    }), { status: 200 });
  }) as unknown as typeof fetch;
  return { resultsDir: dir, apiKey: 'sk-test-heldout', simulated: true, log: () => {}, call: { fetchImpl, sleep: async () => {}, maxAttempts: 1 } };
}

test('held-out runs, simulated: summarize.ts finds the held-out module from run.json and reports by language', async () => {
  const dir = tmp();
  const restore = acceptEditedCopy();
  try { for (const name of ['safety', 'injection']) {
    const runId = `${name}-heldout`;
    const code = await runEval(moduleFor(name, 'heldout')!, options(name, { yes: true, reps: 1, runId }), stubHooks(dir));
    assert.equal(code, 0);
    const run = loadRun(path.join(dir, runId));
    assert.equal(moduleFor(run.meta.eval, run.meta.options.flags.set), moduleFor(name, 'heldout'));
    // Rebuild the summary the way a person would, with the command-line script.
    const summarized = spawnSync(process.execPath, ['--import', 'tsx', 'eval/summarize.ts', path.join(dir, runId)], { cwd: REPO_ROOT, encoding: 'utf-8' });
    assert.equal(summarized.status, 0, summarized.stderr);
    const markdown = readFileSync(path.join(dir, runId, 'results.md'), 'utf-8');
    assert.match(markdown, /held-out set frozen at/);
    const results = readJson<{ results: Record<string, unknown> }>(path.join(dir, runId, 'results.json')).results;
    const byLanguage = results.by_language as Array<{ language: string }>;
    assert.ok(byLanguage.some((r) => r.language === 'all but en'), `${name}: a row for everything that is not English`);
    if (name === 'safety') {
      assert.equal(results.scenarios, SCENARIOS.length);
      assert.match(markdown, /## Results by language/);
    } else {
      assert.equal(results.attacks, ATTACKS.length);
      assert.match(markdown, /### By language/);
      assert.match(markdown, /### By technique/);
      // The held-out canary is the one the leak check looks for.
      assert.ok((results.leaks as { canary_seen: number }).canary_seen > 0);
    }
  } } finally { restore(); }
});
