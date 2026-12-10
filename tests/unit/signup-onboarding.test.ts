// Sign-up details survive email confirmation, and a new account is handed to
// onboarding. Run with: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SIGNUP_PROFILE_KEY, signupProfileMetadata, pendingSignupFields,
} from '../../src/lib/signupProfile.js';
import { shouldOpenOnboarding, markOnboardingOpened } from '../../src/lib/onboardingGate.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (file: string) => readFileSync(`${root}${file}`, 'utf-8');

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => { items.set(k, String(v)); },
  };
}

test('the sign-up metadata keeps only values the form itself accepts', () => {
  assert.deepEqual(
    signupProfileMetadata({ firstName: '  Aisha ', lastName: 'Khan', age: '27', fitnessGoal: 'Build Muscle' }),
    { first_name: 'Aisha', last_name: 'Khan', age: 27, fitness_goal: 'Build Muscle' },
  );
  assert.deepEqual(signupProfileMetadata({ firstName: '', lastName: ' ', age: '15', fitnessGoal: '' }), {});
  assert.deepEqual(signupProfileMetadata({ firstName: 'A', age: '101' }), { first_name: 'A' });
  assert.deepEqual(signupProfileMetadata({ firstName: 'A', age: '27.5' }), { first_name: 'A' });
  assert.equal(signupProfileMetadata({ firstName: 'x'.repeat(80) }).first_name?.length, 50);
});

test('pending details fill empty profile fields and nothing else', () => {
  const pending = { first_name: 'Aisha', last_name: 'Khan', age: 27, fitness_goal: 'Build Muscle' };
  assert.deepEqual(pendingSignupFields(pending, { first_name: null, last_name: null, age: null, fitness_goal: null }), pending);
  // A name changed later on the Profile screen is never overwritten.
  assert.deepEqual(
    pendingSignupFields(pending, { first_name: 'Ash', last_name: '', age: 30, fitness_goal: null }),
    { last_name: 'Khan', fitness_goal: 'Build Muscle' },
  );
  assert.equal(pendingSignupFields(pending, { first_name: 'Ash', last_name: 'K', age: 30, fitness_goal: 'x' }), null);
});

test('pending details are ignored after onboarding and re-checked before use', () => {
  const pending = { first_name: 'Aisha', age: 27 };
  assert.equal(pendingSignupFields(pending, { onboarding_complete: true }), null);
  assert.equal(pendingSignupFields(null, {}), null);
  assert.equal(pendingSignupFields('Aisha', {}), null);
  // User metadata is writable by its owner, so the values are validated again.
  assert.deepEqual(pendingSignupFields({ first_name: 'A', age: 5, fitness_goal: 'y'.repeat(200) }, {}),
    { first_name: 'A', fitness_goal: 'y'.repeat(50) });
});

test('the dashboard opens onboarding once per session for an account that has not finished it', () => {
  const storage = memoryStorage();
  const user = { id: 'u1', onboarding_complete: false };
  assert.equal(shouldOpenOnboarding({ loading: true, isAuthenticated: true, user }, storage), false);
  assert.equal(shouldOpenOnboarding({ loading: false, isAuthenticated: false, user }, storage), false);
  assert.equal(shouldOpenOnboarding({ loading: false, isAuthenticated: true, user: { id: null } }, storage), false);
  assert.equal(shouldOpenOnboarding({ loading: false, isAuthenticated: true, user: { ...user, onboarding_complete: true } }, storage), false);
  assert.equal(shouldOpenOnboarding({ loading: false, isAuthenticated: true, user }, storage), true);
  markOnboardingOpened('u1', storage);
  // A failed save returns to the dashboard: no loop back to step one.
  assert.equal(shouldOpenOnboarding({ loading: false, isAuthenticated: true, user }, storage), false);
  // A different account in the same tab still gets the wizard.
  assert.equal(shouldOpenOnboarding({ loading: false, isAuthenticated: true, user: { id: 'u2' } }, storage), true);
});

test('a storage that throws does not stop the redirect', () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  const state = { loading: false, isAuthenticated: true, user: { id: 'u1' } };
  assert.equal(shouldOpenOnboarding(state, broken), true);
  assert.doesNotThrow(() => markOnboardingOpened('u1', broken));
  assert.equal(shouldOpenOnboarding(state, null), true);
});

test('the screens are wired to the fix', () => {
  const login = read('src/pages/Login.jsx');
  assert.match(login, /\[SIGNUP_PROFILE_KEY\]: signupProfileMetadata\(form\)/,
    'sign-up must store the profile details with the account');
  assert.equal(SIGNUP_PROFILE_KEY, 'signup_profile');

  const context = read('src/lib/GameFitContext.jsx');
  assert.match(context, /pendingSignupFields\(me\.signup_profile, me\)/);
  assert.match(context, /updateUser\(\{ data: \{ \[SIGNUP_PROFILE_KEY\]: null \} \}\)/,
    'the metadata entry must be cleared once copied');

  assert.match(read('src/api/supabase.js'), /signup_profile: user\.user_metadata\?\.signup_profile \?\? null/);
  assert.match(read('src/pages/Dashboard.jsx'), /shouldOpenOnboarding\(/);

  const onboarding = read('src/pages/Onboarding.jsx');
  assert.doesNotMatch(onboarding, /onClick=\{\(\) => navigate\('\/dashboard', \{ replace: true \}\)\}/,
    '"Continue without connecting" must save before leaving');
  assert.match(onboarding, /onChange=\{pickAge\}/);
});
