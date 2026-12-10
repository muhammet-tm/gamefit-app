// coach-g's Premium gate after 11 December 2026 (see premium-billing.test.ts
// for the rules): a Stripe 429 no longer takes Premium away from an account
// whose webhook record says Premium, and the harness starts every scenario
// with an empty Premium cache, so the recordings still hold.
//
// A file of its own because coach-g-harness.mjs fakes supabase-js and Stripe
// with its own modules, and the billing tests fake them with others.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const source = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const RATE_LIMITED = Object.assign(new Error('stripe failed'), { type: 'StripeRateLimitError', statusCode: 429, code: 'rate_limit' });

test('coach-g: a Stripe rate limit keeps a Premium account on the Premium bucket and lets the meal photo through', async () => {
  const { HARDENED_SCENARIOS, loadHandler, runScenario, REPO_ROOT } = await import('./coach-g-harness.mjs');
  const handler = await loadHandler(path.join(REPO_ROOT, 'supabase', 'functions', 'coach-g', 'index.ts'));
  // deno-lint-ignore no-explicit-any
  const named = (name: string): any => {
    const found = HARDENED_SCENARIOS.find((s: { name: string }) => s.name === name);
    assert.ok(found, name);
    return found;
  };
  const bucketOf = (result: { trace: unknown[][] }) =>
    (result.trace.find((e) => e[0] === 'rpc' && e[1] === 'consume_ai_credit')?.[2] as { p_month_key?: string } | undefined)?.p_month_key;

  const plan = named('premium text request uses the daily bucket');
  const asked = await runScenario(handler, plan);
  assert.equal(asked.status, 200);
  assert.match(String(bucketOf(asked)), /^day:\d{4}-\d{2}-\d{2}:text$/);

  // Stripe answers 429; the record (written only by the webhook) says premium.
  const limited = await runScenario(handler, { ...plan, name: 'rate limited', profile: { ...plan.profile, account_type: 'premium' }, stripeError: RATE_LIMITED });
  assert.equal(limited.status, 200);
  assert.equal(bucketOf(limited), bucketOf(asked), 'still the Premium daily bucket');
  assert.ok(limited.logs.some((l: string) => /Stripe did not answer \(StripeRateLimitError, status 429, rate_limit\)/.test(l)));

  const meal = named('meal: premium, png');
  const mealLimited = await runScenario(handler, { ...meal, name: 'meal, rate limited', profile: { ...meal.profile, account_type: 'premium' }, stripeError: RATE_LIMITED });
  assert.equal(mealLimited.status, 200, 'the meal photo is not refused as "Premium required"');

  // Until 11 December 2026 the same 429 meant "not Premium": the free monthly bucket, and meal photos refused.
  const regularRecord = await runScenario(handler, { ...plan, name: 'rate limited, record regular', profile: { ...plan.profile, account_type: 'regular' }, stripeError: RATE_LIMITED });
  assert.match(String(bucketOf(regularRecord)), /^\d{4}-\d{2}$/, 'a regular record falls to the free monthly bucket');
  const refused = await runScenario(handler, { ...meal, name: 'meal, rate limited, record regular', profile: { ...meal.profile, account_type: 'regular' }, stripeError: RATE_LIMITED });
  assert.equal(refused.status, 403);
  assert.equal(refused.response.premium_required, true);

  // A subscription Stripe does not know is refused whatever the record says.
  const unknown = await runScenario(handler, { ...meal, name: 'meal, no such subscription', premium: false, profile: { ...meal.profile, account_type: 'premium' } });
  assert.equal(unknown.status, 403);
});

test('coach-g harness: every scenario starts with an empty Premium cache, as the recordings expect', async () => {
  const harness = source('tests/unit/coach-g-harness.mjs');
  assert.match(harness, /export async function runScenario\(handler, scenario\) \{\n {2}clearPremium\.get\(handler\)\?\.\(\);/);
  const { HARDENED_SCENARIOS, loadHandler, runScenario, REPO_ROOT } = await import('./coach-g-harness.mjs');
  const handler = await loadHandler(path.join(REPO_ROOT, 'supabase', 'functions', 'coach-g', 'index.ts'));
  const plan = HARDENED_SCENARIOS.find((s: { name: string }) => s.name === 'premium text request uses the daily bucket');
  const retrieves = (r: { trace: unknown[][] }) => r.trace.filter((e) => e[0] === 'stripe.subscriptions.retrieve').length;
  assert.equal(retrieves(await runScenario(handler, plan)), 1);
  assert.equal(retrieves(await runScenario(handler, plan)), 1, 'the second scenario asks Stripe too');
});

