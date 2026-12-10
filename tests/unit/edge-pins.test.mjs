// The Edge Functions build from the repository alone.
//
// Run with: npm run test:unit
//
// Two things made a deployed function impossible to rebuild from a commit
// (DevOps audit of 29 November 2026, M6): `npm:@supabase/supabase-js@2`
// resolved to whatever 2.x npm had on the day of the deploy, and the
// Supabase GitHub integration redeploys on every push to main; and
// `delete-account` was missing from supabase/config.toml, so its JWT setting
// lived only in the hosted project and it was never redeployed with the rest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FUNCTIONS = path.join(ROOT, 'supabase', 'functions');
const lock = JSON.parse(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));

/** Every .ts file under supabase/functions. */
function sources(dir = FUNCTIONS) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return name.endsWith('.ts') ? [full] : [];
  });
}

const remoteImports = sources().flatMap((file) =>
  [...readFileSync(file, 'utf8').matchAll(/from\s+['"]((?:npm|jsr|https?):[^'"]+)['"]/g)]
    .map((m) => ({ file: path.relative(ROOT, file), specifier: m[1] })));

test('every remote import in an Edge Function names an exact version', () => {
  // Stripe in five functions (billing since 11 December 2026), supabase-js once (in _shared/helpers.ts).
  assert.ok(remoteImports.length >= 5, 'the functions import Stripe and supabase-js');
  for (const { file, specifier } of remoteImports) {
    assert.match(specifier, /^npm:(@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+$/, `${file}: ${specifier} is not pinned to an exact version`);
  }
});

test('the functions use the same supabase-js as the app, from package-lock.json', () => {
  const locked = lock.packages['node_modules/@supabase/supabase-js'].version;
  const used = new Set(remoteImports
    .filter((i) => i.specifier.startsWith('npm:@supabase/supabase-js@'))
    .map((i) => i.specifier.split('@').pop()));
  assert.deepEqual([...used], [locked]);
});

test('every function folder is in config.toml with its JWT setting', () => {
  const config = readFileSync(path.join(ROOT, 'supabase', 'config.toml'), 'utf8');
  const folders = readdirSync(FUNCTIONS).filter((name) => !name.startsWith('_') && statSync(path.join(FUNCTIONS, name)).isDirectory()).sort();
  assert.deepEqual(folders, ['billing', 'coach-g', 'create-checkout', 'csp-report', 'delete-account', 'strava-auth', 'stripe-webhook']);
  const setting = (name) => config.match(new RegExp(`\\[functions\\.${name}\\][^\\[]*?verify_jwt = (true|false)`))?.[1];
  assert.deepEqual(Object.fromEntries(folders.map((f) => [f, setting(f)])), {
    // Signed-in users only (11 December 2026): Premium status and the billing portal.
    billing: 'true',
    'coach-g': 'true',
    'create-checkout': 'true',
    // Browsers send policy reports with no credentials; it stores nothing.
    'csp-report': 'false',
    'delete-account': 'true',
    // Called before a session exists on some paths; checks the user itself.
    'strava-auth': 'false',
    // Stripe cannot send a Supabase JWT; the signature is the check.
    'stripe-webhook': 'false',
  });
});
