// Coach G sends the model exactly what it sent before its prompts moved into
// supabase/functions/_shared/coach-prompt.ts.
//
// Run with: npm run test:unit
//
// fixtures/coach-g-baseline.json holds what the handler did at the commit
// before the move (origin/main, 9f93782), for every scenario in
// coach-g-harness.mjs: the HTTP answer, the bytes of the Anthropic request
// body, the database calls in order, and the log lines. This test runs the
// handler in the working tree through the same scenarios and compares
// everything. One changed character in a prompt fails it.
//
// The fixture was recorded from git objects, not from a working tree; when the
// baseline commit is present in the clone (it is not in a shallow CI checkout)
// the last test re-records it and checks the file on disk is that recording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, SCENARIOS, NOW_ISO, loadHandler, runScenario } from './coach-g-harness.mjs';
import {
  BASELINE_COMMIT, FIXTURE_PATH, baselineAvailable, recordBaseline, serialise,
} from './record-coach-g-baseline.mjs';

// Line endings are normalised because git may check the file out with CRLF on
// Windows. Prompt newlines are JSON escapes inside strings, so this cannot hide
// a difference in a prompt.
const fixtureText = readFileSync(FIXTURE_PATH, 'utf-8').replaceAll('\r\n', '\n');
const fixture = JSON.parse(fixtureText);
const INDEX = path.join(REPO_ROOT, 'supabase', 'functions', 'coach-g', 'index.ts');

test('the fixture is the recording of the baseline commit, for these scenarios', () => {
  assert.equal(fixture.baseline_commit, BASELINE_COMMIT);
  assert.equal(fixture.now, NOW_ISO);
  assert.deepEqual(
    fixture.scenarios.map((s: { name: string }) => s.name),
    SCENARIOS.map((s: { name: string }) => s.name),
  );
});

test('the fixture covers every request type and both outcomes', () => {
  const sent = fixture.scenarios.filter((s: { anthropic: unknown[] }) => s.anthropic.length === 1);
  const refused = fixture.scenarios.filter((s: { anthropic: unknown[] }) => s.anthropic.length === 0);
  assert.ok(sent.length >= 45, `only ${sent.length} scenarios reach the model`);
  assert.ok(refused.length >= 10, `only ${refused.length} scenarios are refused before the model`);
  for (const kind of ['plan', 'nutrition', 'chat', 'meal']) {
    assert.ok(sent.some((s: { name: string }) => s.name.startsWith(`${kind}:`)), `no ${kind} request in the fixture`);
  }
});

test('coach-g behaves exactly as it did at the baseline commit', async (t) => {
  const handler = await loadHandler(INDEX);
  for (let i = 0; i < SCENARIOS.length; i += 1) {
    const scenario = SCENARIOS[i];
    const expected = fixture.scenarios[i];
    await t.test(scenario.name, async () => {
      const actual = JSON.parse(JSON.stringify(await runScenario(handler, scenario)));
      // The request body first, as a string: this is the byte-for-byte claim.
      assert.deepEqual(
        actual.anthropic.map((r: { body: string }) => r.body),
        expected.anthropic.map((r: { body: string }) => r.body),
      );
      assert.deepEqual(actual, expected);
    });
  }
});

test('the prompt module is pure: no Deno, no network, no npm: imports', () => {
  const source = readFileSync(
    path.join(REPO_ROOT, 'supabase', 'functions', '_shared', 'coach-prompt.ts'), 'utf-8',
  ).replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(source, /\bDeno\b/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /from\s+['"](npm:|https?:|jsr:)/);
  assert.doesNotMatch(source, /new Date\(\s*\)|Date\.now\(/);
  const imports = [...source.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ['./adaptation.ts', './coach.ts', './sanitize.ts']);
});

test('the fixture on disk is what the baseline commit produces', { skip: !baselineAvailable() && 'baseline commit not in this clone (shallow checkout)' }, async () => {
  assert.equal(serialise(await recordBaseline()), fixtureText);
});
