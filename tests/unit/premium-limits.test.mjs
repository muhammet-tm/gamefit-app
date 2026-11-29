// What GameFit says about its AI limits, held to what the server enforces.
//
// Run with: npm run test:unit
//
// Premium is capped at 100 coaching requests and 30 meal-photo analyses a
// Dubai day (supabase/functions/coach-g/index.ts). Until 30 November 2026 the
// Premium page, the Premium sheet, the route description, the Terms, the
// generated llms.txt and the free-cap message all said Premium had no limit.
// These tests fail if a figure drifts from the server or if such a claim
// returns to anything a user, a store reviewer or a crawler reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FREE_MONTHLY_LIMIT, PREMIUM_DAILY_PHOTO_LIMIT, PREMIUM_DAILY_TEXT_LIMIT,
} from '../../src/lib/premiumLimits.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf-8');

function serverConstant(name) {
  const m = read('supabase/functions/coach-g/index.ts').match(new RegExp(`const ${name} = (\\d+);`));
  assert.ok(m, `${name} not found in coach-g/index.ts`);
  return Number(m[1]);
}

function walk(rel, exts) {
  const out = [];
  for (const name of readdirSync(path.join(ROOT, rel))) {
    const child = path.join(rel, name);
    if (statSync(path.join(ROOT, child)).isDirectory()) out.push(...walk(child, exts));
    else if (exts.some((e) => name.endsWith(e))) out.push(child);
  }
  return out;
}

test('the figures the app shows are the ones the server enforces', () => {
  assert.equal(FREE_MONTHLY_LIMIT, serverConstant('FREE_MONTHLY_LIMIT'));
  assert.equal(PREMIUM_DAILY_TEXT_LIMIT, serverConstant('PREMIUM_DAILY_TEXT_LIMIT'));
  assert.equal(PREMIUM_DAILY_PHOTO_LIMIT, serverConstant('PREMIUM_DAILY_MEAL_LIMIT'));
});

test('nothing a reader sees says Premium has no limit', () => {
  const files = [
    ...walk('src', ['.js', '.jsx', '.ts', '.tsx', '.css', '.html']),
    ...walk('supabase/functions', ['.ts']),
    ...walk('public', ['.txt', '.html', '.json', '.webmanifest', '.xml']),
    'index.html', 'vite.config.js', 'README.md', 'LAUNCH_CHECKLIST.md',
    'docs/STORE_SUBMISSION.md', 'docs/PROJECT_OVERVIEW.md', 'ARCHITECTURE.md',
  ];
  const claim = /unlimited|limitless|no (daily )?limit|without (a )?limit|uncapped/i;
  const hits = [];
  for (const file of files) {
    read(file).split(/\r?\n/).forEach((line, i) => {
      // One comment in coach-g explains why the meal refund is bounded ("a
      // photo that always fails could be sent without limit"): it is about
      // abuse, not about what Premium offers.
      if (claim.test(line) && !/could be sent without limit/.test(line)) hits.push(`${file}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(hits, []);
});

test('the Premium screens, the route description, the Terms and llms.txt use the shared limits', () => {
  for (const file of ['src/pages/Premium.jsx', 'src/components/gamefit/PremiumModal.jsx', 'src/lib/RouteMeta.jsx',
    'src/pages/legal/Terms.jsx', 'vite.config.js']) {
    assert.match(read(file), /PREMIUM_DAILY_TEXT_LIMIT/, `${file} does not use the shared limits`);
  }
  assert.match(read('supabase/functions/coach-g/index.ts'),
    /Premium raises the limit to \$\{PREMIUM_DAILY_TEXT_LIMIT\} coaching requests a day/);
});
