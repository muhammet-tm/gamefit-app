// Which sign-in links the web app accepts (security audit of 10 December 2026).
//
// The web client uses Supabase's implicit flow, in which a sign-in comes back
// as tokens in the URL fragment, and the client library used to take ANY such
// fragment: a link made from an attacker's own account signed the person who
// opened it into that account ("login CSRF"). src/api/session-url-guard.js
// decides which links count; these tests pin that decision.
//
// Run with: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  OAUTH_MARKER_KEY, OAUTH_MARKER_TTL_MS, acceptSessionFromUrl, defaultAuthStorageKey, makeSessionUrlGuard,
  rememberOAuthStart, storedUserId, tokenSubject,
} from '../../src/api/session-url-guard.js';
import { supabaseClientOptions } from '../../src/api/supabase-options.js';

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const ME = '00000000-0000-4000-8000-00000000aaaa';
const ATTACKER = '00000000-0000-4000-8000-00000000bbbb';
const KEY = 'sb-abcdefghijklmnop-auth-token';
const NOW = 1_765_360_800_000;

const b64url = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const jwt = (sub: string) => `${b64url({ alg: 'ES256' })}.${b64url({ sub, role: 'authenticated' })}.c2ln`;

/** A Storage stand-in. */
function store(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
    removeItem: (k: string) => { map.delete(k); },
  };
}
const signedInAs = (id: string) => store({ [KEY]: JSON.stringify({ access_token: jwt(id), user: { id } }) });
const marker = (at = NOW - 30_000) => store({ [OAUTH_MARKER_KEY]: String(at) });
const decide = (path: string, params: Record<string, string>, local = store(), session = store()) =>
  acceptSessionFromUrl({ url: new URL(`https://gamefit-app.vercel.app${path}`), params, local, session, storageKey: KEY, now: NOW });
const tokens = (sub: string, type?: string) => ({ access_token: jwt(sub), refresh_token: 'r', ...(type ? { type } : {}) });

test('guard: the attack is refused: a link with someone else\'s tokens never replaces the session', () => {
  // The audit's scenario, signed in and not.
  assert.equal(decide('/dashboard', tokens(ATTACKER), signedInAs(ME)), false, 'signed in, Google-shaped link');
  assert.equal(decide('/dashboard', tokens(ATTACKER)), false, 'signed out, no marker: this tab started no Google sign-in');
  assert.equal(decide('/reset-password', tokens(ATTACKER, 'recovery'), signedInAs(ME)), false, 'a reset link for another account');
  assert.equal(decide('/login', tokens(ATTACKER, 'signup'), signedInAs(ME)), false, 'a confirmation link for another account');
});

test('guard: each kind of link is accepted only where the app sends it', () => {
  assert.equal(decide('/reset-password', tokens(ME, 'recovery')), true, 'reset link');
  assert.equal(decide('/reset-password/', tokens(ME, 'recovery')), true, 'trailing slash');
  assert.equal(decide('/dashboard', tokens(ME, 'recovery')), false, 'a reset link anywhere else');
  assert.equal(decide('/login', tokens(ME, 'signup')), true, 'email confirmation');
  assert.equal(decide('/dashboard', tokens(ME, 'signup')), false);
  assert.equal(decide('/login', tokens(ME, 'something_new')), false, 'an unknown type');
  assert.equal(decide('/dashboard', tokens(ME), store(), marker()), true, 'Google return with the marker');
  assert.equal(decide('/profile', tokens(ME), signedInAs(ME), marker()), true, 'signing in again before deletion');
  assert.equal(decide('/login', tokens(ME), store(), marker()), false, 'a Google return on a path Google is not sent to');
});

test('guard: the Google marker is one tab\'s, lasts 10 minutes, and is used once', () => {
  assert.equal(OAUTH_MARKER_TTL_MS, 10 * 60 * 1000);
  assert.equal(decide('/dashboard', tokens(ME), store(), marker(NOW - OAUTH_MARKER_TTL_MS)), true, 'at the boundary');
  assert.equal(decide('/dashboard', tokens(ME), store(), marker(NOW - OAUTH_MARKER_TTL_MS - 1)), false, 'expired');
  assert.equal(decide('/dashboard', tokens(ME), store(), marker(NOW + 60_000)), false, 'from the future');
  assert.equal(decide('/dashboard', tokens(ME), store(), store({ [OAUTH_MARKER_KEY]: 'x' })), false, 'garbage');
  const tab = marker();
  assert.equal(decide('/dashboard', tokens(ME), store(), tab), true);
  assert.equal(tab.map.has(OAUTH_MARKER_KEY), false, 'removed when used');
  assert.equal(decide('/dashboard', tokens(ME), store(), tab), false, 'so the same tab cannot be used twice');
  const fresh = store();
  rememberOAuthStart(fresh, NOW);
  assert.equal(fresh.getItem(OAUTH_MARKER_KEY), String(NOW));
});

test('guard: an error fragment is handled as before, and a broken token is refused', () => {
  assert.equal(decide('/login', { error: 'access_denied', error_description: 'Email link is invalid or has expired' }), true);
  assert.equal(decide('/login', { error_code: 'otp_expired' }), true);
  assert.equal(decide('/login', {}), false);
  assert.equal(decide('/login', { access_token: 'not-a-jwt', type: 'signup' }), false);
  assert.equal(tokenSubject(jwt(ME)), ME);
  assert.equal(tokenSubject('a.b.c'), null);
  assert.equal(storedUserId(store({ [KEY]: '{broken' }), KEY), null);
  assert.equal(storedUserId(store({ [KEY]: JSON.stringify({ access_token: jwt(ME) }) }), KEY), ME, 'from the token when user is absent');
  assert.equal(defaultAuthStorageKey('https://abcdefghijklmnop.supabase.co'), KEY);
});

test('guard: a refused fragment is wiped from the address bar; an accepted one is left for the library', () => {
  const calls: string[] = [];
  const win = {
    localStorage: signedInAs(ME), sessionStorage: store(),
    history: { state: null, replaceState: (_s: unknown, _t: string, url: string) => calls.push(url) },
  };
  const guard = makeSessionUrlGuard({ storageKey: KEY, win });
  assert.equal(guard(new URL('https://gamefit-app.vercel.app/dashboard?x=1#access_token=t'), tokens(ATTACKER)), false);
  assert.deepEqual(calls, ['/dashboard?x=1']);
  assert.equal(guard(new URL('https://gamefit-app.vercel.app/reset-password#access_token=t'), tokens(ME, 'recovery')), true);
  assert.equal(calls.length, 1);
});

test('guard: wired into the web client only; native keeps PKCE; Google sets the marker before leaving', () => {
  const guard = () => true;
  assert.deepEqual(supabaseClientOptions(false, guard), { auth: { detectSessionInUrl: guard } });
  assert.deepEqual(supabaseClientOptions(true, guard), { auth: { flowType: 'pkce' } });
  const client = read('src/api/supabase.js');
  assert.match(client, /makeSessionUrlGuard\(\{ storageKey: defaultAuthStorageKey\(url\) \}\)/);
  const platform = read('src/lib/platform.js');
  const web = platform.slice(platform.indexOf('if (!isNative) {'), platform.indexOf("await import('@capacitor/browser')"));
  assert.ok(web.indexOf('rememberOAuthStart(window.sessionStorage)') < web.indexOf('signInWithOAuth'), 'marker first');
  // Re-authentication asks Google for its account chooser.
  assert.match(platform, /reauth \? \{ prompt: 'select_account' \}/);
  assert.match(read('src/components/gamefit/ReauthPrompt.jsx'), /signInWithGoogle\(\{ returnTo: '\/profile', reauth: true \}\)/);
});
