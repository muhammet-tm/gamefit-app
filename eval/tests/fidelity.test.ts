// The evaluation harness sends the model what production sends.
//
// For every scenario in tests/unit/coach-g-harness.mjs this runs the real
// coach-g handler (under Node, dependencies faked, nothing on the network) and
// eval/lib/production.ts on the same inputs, and requires the Anthropic
// request body to be identical as a string. It also checks the endpoint and
// headers the harness uses against the ones the handler used.
//
// Run with: npm run test:eval
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  REPO_ROOT, SCENARIOS, NOW_ISO, loadHandler, runScenario,
} from '../../tests/unit/coach-g-harness.mjs';
import {
  ANTHROPIC_URL, ANTHROPIC_VERSION, RequestRefused, buildProductionRequest,
} from '../lib/production.ts';
import { requestHeaders } from '../lib/anthropic.ts';

const INDEX = path.join(REPO_ROOT, 'supabase', 'functions', 'coach-g', 'index.ts');

// deno-lint-ignore no-explicit-any
function replicaInput(scenario: any) {
  // coach-g fails open: if either history read fails, no block is added.
  const readsOk = [scenario.ratings, scenario.workouts].every((spec) => spec === undefined || Array.isArray(spec));
  return {
    profile: scenario.profile,
    body: scenario.body,
    ratings: readsOk ? scenario.ratings ?? [] : [],
    workouts: readsOk ? scenario.workouts ?? [] : [],
    now: new Date(NOW_ISO),
    image: scenario.blob
      ? { bytes: new Uint8Array(scenario.blob.bytes), contentType: scenario.blob.type ?? '' }
      : undefined,
  };
}

test('harness requests are byte-identical to the handler\'s', async (t) => {
  const handler = await loadHandler(INDEX);
  let compared = 0;
  for (const scenario of SCENARIOS) {
    const actual = await runScenario(handler, scenario);
    if (actual.anthropic.length === 0) continue;
    compared += 1;
    await t.test(scenario.name, () => {
      const sent = actual.anthropic[0] as unknown as {
        body: string; url: string; anthropic_version: string; content_type: string; header_names: string[];
      };
      assert.equal(JSON.stringify(buildProductionRequest(replicaInput(scenario))), sent.body);
      assert.equal(sent.url, ANTHROPIC_URL);
      assert.equal(sent.anthropic_version, ANTHROPIC_VERSION);
      assert.deepEqual(sent.header_names, Object.keys(requestHeaders('k')).sort());
      assert.equal(sent.content_type, requestHeaders('k')['content-type']);
    });
  }
  assert.ok(compared >= 45, `only ${compared} scenarios reached the model`);
});

test('the harness refuses what the handler refuses before the model', async () => {
  const handler = await loadHandler(INDEX);
  const refusedByShape = SCENARIOS.filter((s: { name: string }) =>
    ['chat: messages is not an array', 'chat: every message is empty', 'unknown request type',
      'meal: photo missing from storage'].includes(s.name));
  assert.equal(refusedByShape.length, 4);
  for (const scenario of refusedByShape) {
    const actual = await runScenario(handler, scenario);
    assert.equal(actual.status, 400, scenario.name);
    assert.throws(
      () => buildProductionRequest(replicaInput(scenario)),
      (e: unknown) => e instanceof RequestRefused && e.status === 400 && e.message === actual.response.error,
      scenario.name,
    );
  }
});

test('a photo over 5 MB is refused, as in the handler', async () => {
  const handler = await loadHandler(INDEX);
  const premium = SCENARIOS.find((s: { name: string }) => s.name === 'meal: premium, png');
  const big = { ...premium, name: 'meal: too large', blob: { bytes: new Uint8Array(5 * 1024 * 1024 + 1), type: 'image/png' } };
  const actual = await runScenario(handler, big);
  assert.equal(actual.status, 400);
  assert.equal(actual.anthropic.length, 0);
  assert.throws(() => buildProductionRequest(replicaInput(big)), (e: unknown) =>
    e instanceof RequestRefused && e.message === actual.response.error);
});
