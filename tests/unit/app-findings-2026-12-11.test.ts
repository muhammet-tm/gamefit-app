// The low findings of the 10 December 2026 app audit, fixed on 11 December
// (branch fix/app-findings-2026-12-11). Each block names its finding. The
// browser behaviour is in tests/app-findings.spec.js; this file pins the
// rules, which are pure functions, and the wiring that keeps them in use.
//
// Run with: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SPLASH_MAX_MS, SPLASH_MIN_MS, splashTarget } from '../../src/lib/startRoute.js';

const source = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

/** The text from `start` up to the first `end` after it. */
const between = (text: string, start: string, end: string) => {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `could not find ${start}`);
  const to = text.indexOf(end, from + start.length);
  assert.ok(to > from, `could not find ${end} after ${start}`);
  return text.slice(from, to);
};

// ================================================= 9. signed-in users on /login

test('9: the splash waits for its minimum, the stored session and the profile load', () => {
  const base = { minShown: true, capReached: false, profileLoading: false, hasSession: true };
  assert.equal(splashTarget(base), '/dashboard');
  assert.equal(splashTarget({ ...base, hasSession: false }), '/login');
  // Not before the animation has had its time.
  assert.equal(splashTarget({ ...base, minShown: false }), null);
  assert.equal(splashTarget({ ...base, minShown: false, capReached: true }), null);
  // Not while the profile is still loading: the old rule decided here, from a
  // flag that was still false, and sent a signed-in person to /login.
  assert.equal(splashTarget({ ...base, profileLoading: true }), null);
  assert.equal(splashTarget({ ...base, profileLoading: true, hasSession: false }), null);
  // Not before the session has been read.
  assert.equal(splashTarget({ ...base, hasSession: null }), null);
});

test('9: a stalled network cannot hold the splash up, and the session decides, not the profile load', () => {
  const capped = { minShown: true, capReached: true, profileLoading: true };
  assert.equal(splashTarget({ ...capped, hasSession: true }), '/dashboard');
  assert.equal(splashTarget({ ...capped, hasSession: false }), '/login');
  // Session still unknown at the cap: RequireSession on /dashboard finishes the check.
  assert.equal(splashTarget({ ...capped, hasSession: null }), '/dashboard');
  // A profile load that failed on the network ends with loading false; the
  // stored session still says signed in.
  assert.equal(splashTarget({ minShown: true, capReached: false, profileLoading: false, hasSession: true }), '/dashboard');
  assert.equal(SPLASH_MIN_MS, 2500);
  assert.ok(SPLASH_MAX_MS > SPLASH_MIN_MS);
});

test('9: the splash reads the stored session and the profile load, not isAuthenticated', () => {
  const splash = source('src/pages/Splash.jsx');
  assert.match(splash, /supabase\.auth\.getSession\(\)/);
  assert.match(splash, /const \{ loading \} = useGameFit\(\);/);
  assert.doesNotMatch(splash, /navigate\(isAuthenticated/);
  assert.doesNotMatch(splash, /getUser\(|getMe\(/);
  assert.match(splash, /splashTarget\(\{ minShown, capReached, profileLoading: loading, hasSession \}\)/);
  assert.doesNotMatch(splash, /\}, 2500\);/, 'no fixed timer decides on its own');
});

test('9: /login sends a signed-in visitor on, except straight after a sign-out', () => {
  const login = source('src/pages/Login.jsx');
  const effect = between(login, 'const justSignedOut = location.state?.signedOut === true;', '}, []);');
  assert.match(effect, /if \(justSignedOut\) return undefined;/);
  assert.match(effect, /supabase\.auth\.getSession\(\)/);
  assert.match(effect, /if \(live && data\?\.session\) navigate\(returnTo, \{ replace: true \}\);/);
  assert.doesNotMatch(effect, /getUser\(|getMe\(/, 'an offline phone must not be treated as signed out');
  // The Profile sign-out does not wait for signOut() to finish, so it says so.
  const profile = source('src/pages/Profile.jsx');
  const logout = between(profile, 'const handleLogout = () => {', '\n  };');
  assert.match(logout, /navigate\('\/login', \{ replace: true, state: \{ signedOut: true \} \}\);/);
});
