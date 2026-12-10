// Sign-up details survive email confirmation, and a new account is handed to
// onboarding. Run with: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SIGNUP_PROFILE_KEY, signupProfileMetadata, pendingSignupFields,
} from '../../src/lib/signupProfile.js';
import { shouldOpenOnboarding } from '../../src/lib/onboardingGate.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (file: string) => readFileSync(`${root}${file}`, 'utf-8');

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

test('the dashboard opens onboarding on every visit until the account has finished it', () => {
  // Since 11 December 2026 (finding 15 of the 10 December app audit) there is
  // no once-per-session rule: the wizard keeps the answers when its save
  // fails, so the gate can keep sending an unfinished account back.
  const user = { id: 'u1', onboarding_complete: false, joined_at: '2026-12-10T08:00:00Z' };
  assert.equal(shouldOpenOnboarding({ loading: true, isAuthenticated: true, user }), false);
  assert.equal(shouldOpenOnboarding({ loading: false, isAuthenticated: false, user }), false);
  assert.equal(shouldOpenOnboarding({ loading: false, isAuthenticated: true, user: { id: null } }), false);
  assert.equal(shouldOpenOnboarding({ loading: false, isAuthenticated: true, user: { ...user, onboarding_complete: true } }), false);
  assert.equal(shouldOpenOnboarding({ loading: false, isAuthenticated: true, user }), true);
  // Asked again: still true. A failed save no longer lets the account slip off the boards.
  assert.equal(shouldOpenOnboarding({ loading: false, isAuthenticated: true, user }), true);
});

test('a profile that did not load is not taken for an unfinished onboarding', () => {
  // joined_at comes from the profile row (created_at, never null). Without it
  // onboarding_complete is only the default false, not the stored value.
  const state = { loading: false, isAuthenticated: true, user: { id: 'u1', onboarding_complete: false, joined_at: null } };
  assert.equal(shouldOpenOnboarding(state), false);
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
