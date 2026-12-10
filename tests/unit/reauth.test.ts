// A recent sign-in before an account is deleted (10 December 2026).
//
// The server half is supabase/functions/_shared/reauth.ts, tested here as a
// pure function and then inside the real delete-account handler, run under
// Node with Supabase and Stripe faked (delete-account-fakes/). The app half is
// src/lib/reauth.js (which ways of signing in to offer, the marker that brings
// a Google sign-in back to the deletion), plus source checks on the parts that
// only run in a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  REAUTH_REQUIRED, REAUTH_WINDOW_SECONDS, CLOCK_SKEW_SECONDS, REAUTH_MESSAGE, SIGN_IN_METHODS, SECOND_FACTOR_METHODS,
  bearerToken, decodeJwtPayload, lastSignInAt, checkRecentSignIn,
} from '../../supabase/functions/_shared/reauth.ts';
import * as client from '../../src/lib/reauth.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

const USER = '00000000-0000-4000-8000-00000000aaaa';
const OTHER = '00000000-0000-4000-8000-00000000bbbb';
const NOW = 1_765_360_800; // 10 December 2026, 10:00 UTC, in seconds

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
/** An access token as Supabase Auth shapes it. The signature is never read here: Auth checks it. */
const jwt = (payload: Record<string, unknown>) => `${b64url({ alg: 'ES256', typ: 'JWT' })}.${b64url(payload)}.c2lnbmF0dXJl`;
const bearer = (payload: Record<string, unknown>) => `Bearer ${jwt(payload)}`;
const token = (amr: unknown, extra: Record<string, unknown> = {}) =>
  bearer({ sub: USER, role: 'authenticated', iat: NOW - 5, exp: NOW + 3595, amr, ...extra });

// ------------------------------------------------------------------ parsing

test('reauth: the bearer token is read only from a well-formed Authorization header', () => {
  assert.equal(bearerToken('Bearer abc.def.ghi'), 'abc.def.ghi');
  assert.equal(bearerToken('bearer abc.def.ghi'), 'abc.def.ghi');
  for (const header of [null, undefined, '', 'Bearer', 'Bearer ', 'Basic abc', 'Bearer a b', 'abc.def.ghi']) {
    assert.equal(bearerToken(header), null, String(header));
  }
});

test('reauth: a JWT payload decodes from base64url without padding, and anything else is null', () => {
  // '?' and '>' make base64url's '-' and '_' appear; the length leaves no padding.
  const payload = { sub: USER, note: '??>>~', amr: [{ method: 'password', timestamp: NOW }] };
  assert.deepEqual(decodeJwtPayload(jwt(payload)), payload);
  assert.ok(/[-_]/.test(b64url(payload)), 'the fixture exercises the base64url alphabet');
  for (const bad of ['', 'a.b', 'a.b.c.d', 'x..y', `x.${Buffer.from('not json').toString('base64url')}.y`, `x.${b64url([1, 2])}.y`, `x.${b64url('text')}.y`, `x.${b64url(null)}.y`]) {
    assert.equal(decodeJwtPayload(bad), null, bad);
  }
});

// ------------------------------------------------------- which sign-ins count

test('reauth: the latest counted sign-in wins, and refreshes, anonymous sessions and third-party apps never count', () => {
  assert.equal(lastSignInAt([{ method: 'password', timestamp: NOW - 900 }, { method: 'oauth', timestamp: NOW - 30 }]), NOW - 30);
  assert.equal(lastSignInAt([{ method: 'oauth', timestamp: NOW - 30 }, { method: 'password', timestamp: NOW - 900 }]), NOW - 30);
  for (const method of ['token_refresh', 'anonymous', 'email_change', 'oauth_provider/authorization_code', 'something_new', '']) {
    assert.equal(lastSignInAt([{ method, timestamp: NOW }]), null, method);
    assert.equal(lastSignInAt([{ method: 'password', timestamp: NOW - 900 }, { method, timestamp: NOW }]), NOW - 900, `${method} beside an old password`);
  }
  for (const method of ['password', 'otp', 'magiclink', 'oauth', 'recovery', 'invite', 'email/signup', 'sso/saml', 'web3']) {
    assert.ok(SIGN_IN_METHODS.has(method), method);
    assert.equal(lastSignInAt([{ method, timestamp: NOW }]), NOW, method);
  }
  assert.equal(SIGN_IN_METHODS.size, 9, 'a new method is added here on purpose, with a test');
});

test('reauth: a second factor alone never counts, so a TOTP enrolled from a held session cannot delete the account', () => {
  // Review of 10 December 2026: a signed-in session can enroll and verify a
  // new TOTP factor with no password, which adds a fresh `totp` entry.
  for (const method of ['totp', 'mfa/totp', 'mfa/phone', 'mfa/webauthn']) {
    assert.ok(SECOND_FACTOR_METHODS.has(method), method);
    assert.ok(!SIGN_IN_METHODS.has(method), method);
    assert.equal(lastSignInAt([{ method, timestamp: NOW }]), null, `${method} alone`);
    assert.equal(
      lastSignInAt([{ method: 'password', timestamp: NOW - 3600 }, { method, timestamp: NOW }]), NOW - 3600,
      `${method} on top of an old password sign-in leaves the password's time`,
    );
  }
  const held = token([{ method: 'password', timestamp: NOW - 3600 }, { method: 'totp', timestamp: NOW - 5 }]);
  assert.deepEqual(checkRecentSignIn(held, USER, NOW), { ok: false, reason: 'too_old' }, 'an hour-old password plus a fresh TOTP is refused');
});

test('reauth: a sign-in time must be a positive, finite number of seconds; the string format of a custom hook has none', () => {
  for (const timestamp of [String(NOW), NaN, Infinity, -1, 0, null, undefined, { at: NOW }]) {
    assert.equal(lastSignInAt([{ method: 'password', timestamp }]), null, String(timestamp));
  }
  assert.equal(lastSignInAt(['password']), null, 'string[] amr carries no time');
  for (const amr of [undefined, null, 'password', {}, 42, [null, 7, 'x']]) {
    assert.equal(lastSignInAt(amr), null, JSON.stringify(amr) ?? 'undefined');
  }
});

// ------------------------------------------------------------- the decision

test('reauth: signed in within 10 minutes passes, at the boundary too, with the age reported', () => {
  assert.deepEqual(checkRecentSignIn(token([{ method: 'password', timestamp: NOW - 30 }]), USER, NOW), { ok: true, signedInAt: NOW - 30, age: 30 });
  assert.equal(checkRecentSignIn(token([{ method: 'oauth', timestamp: NOW - 10 }]), USER, NOW).ok, true, 'Google');
  assert.equal(REAUTH_WINDOW_SECONDS, 600);
  assert.equal(checkRecentSignIn(token([{ method: 'password', timestamp: NOW - 600 }]), USER, NOW).ok, true, 'exactly 10 minutes');
  assert.deepEqual(checkRecentSignIn(token([{ method: 'password', timestamp: NOW - 601 }]), USER, NOW), { ok: false, reason: 'too_old' });
  assert.deepEqual(checkRecentSignIn(token([{ method: 'password', timestamp: NOW - 30 * 86_400 }]), USER, NOW), { ok: false, reason: 'too_old' });
});

test('reauth: a refreshed token does not make an old sign-in recent, and neither does a fresh iat', () => {
  // The case the check exists for: a phone left signed in for a month keeps
  // refreshing its token every hour, so iat and token_refresh are always new.
  const stale = [{ method: 'password', timestamp: NOW - 30 * 86_400 }, { method: 'token_refresh', timestamp: NOW - 2 }];
  assert.deepEqual(checkRecentSignIn(token(stale, { iat: NOW - 2 }), USER, NOW), { ok: false, reason: 'too_old' });
});

test('reauth: every doubt refuses: no token, a broken token, another user, no time, a time too far ahead', () => {
  const fresh = [{ method: 'password', timestamp: NOW - 30 }];
  assert.deepEqual(checkRecentSignIn(null, USER, NOW), { ok: false, reason: 'no_token' });
  assert.deepEqual(checkRecentSignIn('Bearer not-a-jwt', USER, NOW), { ok: false, reason: 'bad_token' });
  assert.deepEqual(checkRecentSignIn(token(fresh, { sub: OTHER }), USER, NOW), { ok: false, reason: 'other_user' });
  assert.deepEqual(checkRecentSignIn(token(fresh, { sub: undefined }), USER, NOW), { ok: false, reason: 'other_user' });
  assert.deepEqual(checkRecentSignIn(token(undefined), USER, NOW), { ok: false, reason: 'no_sign_in_time' });
  assert.deepEqual(checkRecentSignIn(token(['password']), USER, NOW), { ok: false, reason: 'no_sign_in_time' });
  assert.equal(CLOCK_SKEW_SECONDS, 60);
  assert.deepEqual(checkRecentSignIn(token([{ method: 'password', timestamp: NOW + 30 }]), USER, NOW), { ok: true, signedInAt: NOW + 30, age: 0 }, 'clock drift');
  assert.deepEqual(checkRecentSignIn(token([{ method: 'password', timestamp: NOW + 61 }]), USER, NOW), { ok: false, reason: 'in_future' });
});

test('reauth: the app and the server agree on the code and the window, and the sentence is self-explanatory', () => {
  assert.equal(REAUTH_REQUIRED, 'reauthentication_required');
  assert.equal(client.REAUTH_REQUIRED, REAUTH_REQUIRED);
  assert.equal(client.REAUTH_WINDOW_MINUTES * 60, REAUTH_WINDOW_SECONDS);
  // An app build from before this check shows only this sentence, so it has to say what to do.
  assert.match(REAUTH_MESSAGE, /sign in again/);
  assert.match(REAUTH_MESSAGE, /10 minutes/);
});

// -------------------------------------------- the real handler, under Node

const FAKE_ENV: Record<string, string> = {
  SUPABASE_URL: 'http://supabase.invalid',
  SUPABASE_ANON_KEY: 'test-anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  STRIPE_SECRET_KEY: 'test-stripe-key',
};

type Trace = unknown[][];
let handler: ((req: Request) => Promise<Response>) | null = null;

async function loadDeleteAccount() {
  if (handler) return handler;
  const fake = (name: string) => pathToFileURL(path.join(HERE, 'delete-account-fakes', name)).href;
  const hooks = `
    const FAKES = ${JSON.stringify({ 'npm:@supabase/supabase-js': fake('supabase.mjs'), 'npm:stripe': fake('stripe.mjs') })};
    export async function resolve(specifier, context, nextResolve) {
      for (const prefix of Object.keys(FAKES)) {
        if (specifier === prefix || specifier.startsWith(prefix + '@')) return { url: FAKES[prefix], shortCircuit: true };
      }
      return nextResolve(specifier, context);
    }`;
  register(`data:text/javascript,${encodeURIComponent(hooks)}`);
  const g = globalThis as Record<string, unknown>;
  g.__deleteAccount = { env: FAKE_ENV, trace: [] };
  g.Deno = {
    serve: (h: (req: Request) => Promise<Response>) => { handler = h; },
    env: { get: (name: string) => FAKE_ENV[name] },
  };
  await import(pathToFileURL(path.join(HERE, '../../supabase/functions/delete-account/index.ts')).href);
  assert.equal(typeof handler, 'function', 'delete-account calls Deno.serve on import');
  return handler!;
}

async function callDelete({ authorization, user = { id: USER }, profile = null, body = { confirm: 'DELETE' } }: {
  authorization: string | null; user?: { id: string } | null; profile?: Record<string, unknown> | null; body?: unknown;
}) {
  const h = await loadDeleteAccount();
  const state = { env: FAKE_ENV, trace: [] as Trace, user, profile, authorization };
  (globalThis as Record<string, unknown>).__deleteAccount = state;
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (authorization) headers.set('Authorization', authorization);
  const realWarn = console.warn;
  const realLog = console.log;
  const logs: string[] = [];
  console.warn = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  console.log = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  try {
    const res = await h(new Request('http://localhost/functions/v1/delete-account', { method: 'POST', headers, body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json(), trace: state.trace, logs };
  } finally {
    console.warn = realWarn;
    console.log = realLog;
  }
}

const nowSeconds = () => Math.floor(Date.now() / 1000);
const live = (amr: unknown, extra: Record<string, unknown> = {}) =>
  bearer({ sub: USER, role: 'authenticated', iat: nowSeconds(), exp: nowSeconds() + 3600, amr, ...extra });
const touched = (trace: Trace) => trace.map(([what]) => what).filter((what) => what !== 'auth.getUser');

test('delete-account: a sign-in older than 10 minutes is refused with the code, and nothing is touched', async () => {
  const res = await callDelete({
    authorization: live([{ method: 'password', timestamp: nowSeconds() - 3600 }, { method: 'token_refresh', timestamp: nowSeconds() - 5 }]),
    profile: { id: USER, stripe_subscription_id: 'sub_123' },
  });
  assert.equal(res.status, 403);
  assert.deepEqual(res.body, { error: REAUTH_MESSAGE, code: REAUTH_REQUIRED });
  assert.deepEqual(res.trace, [['auth.getUser', 'anon', true]], 'Auth verified the same header, then nothing else ran');
  assert.deepEqual(touched(res.trace), [], 'no profile read, no Stripe cancel, no storage, no deleteUser');
  assert.ok(res.logs.some((l) => l.includes('recent sign-in required (too_old)')), 'the reason is logged');
  assert.ok(!res.logs.some((l) => l.includes('Bearer') || l.includes('eyJ')), 'the token is never logged');
});

test('delete-account: a token without a sign-in time, or for another user, is refused the same way', async () => {
  for (const authorization of [live(undefined), live(['password']), live([{ method: 'password', timestamp: nowSeconds() - 5 }], { sub: OTHER })]) {
    const res = await callDelete({ authorization });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, REAUTH_REQUIRED);
    assert.deepEqual(touched(res.trace), []);
  }
});

test('delete-account: a fresh password or Google sign-in deletes, subscription first, then photos, then the account', async () => {
  for (const method of ['password', 'oauth']) {
    const res = await callDelete({
      authorization: live([{ method, timestamp: nowSeconds() - 20 }]),
      profile: { id: USER, stripe_subscription_id: 'sub_123' },
    });
    assert.equal(res.status, 200, method);
    assert.deepEqual(res.body, { deleted: true });
    assert.deepEqual(touched(res.trace), ['from', 'stripe.subscriptions.cancel', 'storage.list', 'auth.admin.deleteUser'], method);
    assert.deepEqual(res.trace.at(-1), ['auth.admin.deleteUser', USER]);
  }
});

test('delete-account: no session is still 401 and a missing confirmation is still 400, both before the sign-in check', async () => {
  const anonymous = await callDelete({ authorization: null, user: null });
  assert.equal(anonymous.status, 401);
  assert.deepEqual(touched(anonymous.trace), []);
  const unconfirmed = await callDelete({ authorization: live([{ method: 'password', timestamp: nowSeconds() - 3600 }]), body: {} });
  assert.equal(unconfirmed.status, 400);
  assert.deepEqual(unconfirmed.body, { error: 'Confirmation required' });
  assert.deepEqual(touched(unconfirmed.trace), []);
});

test('delete-account: the check reads the header Auth verified, and sits before every step that changes anything', () => {
  const index = source('supabase/functions/delete-account/index.ts');
  const check = index.indexOf("checkRecentSignIn(req.headers.get('Authorization'), user.id,");
  assert.ok(check > 0, 'the check is called with the request header and the verified user id');
  assert.ok(index.indexOf('await getUser(req)') < check, 'after Auth has verified the token');
  for (const step of ['getProfile(user.id)', 'endSubscription(', "storage.from('meal-photos')", 'auth.admin.deleteUser(']) {
    assert.ok(index.indexOf(step) > check, `${step} comes after the check`);
  }
  assert.match(index, /return json\(\{ error: REAUTH_MESSAGE, code: REAUTH_REQUIRED \}, 403\);/);
  // helpers.ts hands Auth this same header; if that ever changes, the payload read here is unverified.
  assert.match(source('supabase/functions/_shared/helpers.ts'), /Authorization: req\.headers\.get\('Authorization'\) \?\? ''/);
});

// ----------------------------------------------------------- the app's half

test('reauth (app): only the server\'s code opens the sign-in prompt', () => {
  assert.equal(client.isReauthRequired(Object.assign(new Error(REAUTH_MESSAGE), { code: REAUTH_REQUIRED })), true);
  for (const err of [new Error('Your subscription could not be cancelled right now'), { code: 'other' }, null, undefined]) {
    assert.equal(client.isReauthRequired(err), false);
  }
});

test('reauth (app): a Google-only account is offered Google only; an email account its password; both when linked or unknown', () => {
  assert.deepEqual(client.signInOptions({ app_metadata: { provider: 'google', providers: ['google'] } }), { password: false, google: true });
  assert.deepEqual(client.signInOptions({ app_metadata: { provider: 'email', providers: ['email'] } }), { password: true, google: false });
  assert.deepEqual(client.signInOptions({ app_metadata: { provider: 'email' } }), { password: true, google: false });
  assert.deepEqual(client.signInOptions({ app_metadata: { provider: 'email', providers: ['email', 'google'] } }), { password: true, google: true });
  assert.deepEqual(client.signInOptions({ app_metadata: {}, identities: [{ provider: 'google' }] }), { password: false, google: true });
  assert.deepEqual(client.signInOptions({ app_metadata: { providers: ['apple'] } }), { password: true, google: true }, 'nobody is left with no way to finish');
  assert.deepEqual(client.signInOptions(null), { password: true, google: true });
});

/** sessionStorage, in memory. */
function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
    removeItem: (k: string) => { map.delete(k); },
  };
}

test('reauth (app): the Google return marker lasts 10 minutes, belongs to one account, and survives being read', () => {
  const at = 1_765_360_800_000;
  const s = memoryStorage();
  client.rememberPendingDeletion(s, USER, at);
  assert.equal(client.anyPendingDeletion(s), true);
  assert.equal(client.hasPendingDeletion(s, USER, at + 1000), true);
  assert.equal(client.hasPendingDeletion(s, USER, at + 2000), true, 'read, not consumed: Profile can mount twice');
  assert.equal(client.PENDING_DELETION_TTL_MS, 600_000);
  assert.equal(client.hasPendingDeletion(s, USER, at + 600_000), true);
  assert.equal(client.hasPendingDeletion(s, USER, at + 600_001), false, 'stale');
  assert.equal(s.map.size, 0, 'a stale marker is removed');

  client.rememberPendingDeletion(s, USER, at);
  assert.equal(client.hasPendingDeletion(s, OTHER, at + 1000), false, 'another Google account came back');
  assert.equal(s.map.size, 0, 'and its marker is removed, so it cannot reopen the sheet later');

  client.rememberPendingDeletion(s, USER, at);
  assert.equal(client.hasPendingDeletion(s, USER, at - 1), false, 'a clock that went backwards');
  client.rememberPendingDeletion(s, USER, at);
  for (const id of ['', null, undefined]) assert.equal(client.hasPendingDeletion(s, id, at + 1), false);

  s.setItem('gamefit.pending-deletion', 'not json');
  assert.equal(client.hasPendingDeletion(s, USER, at), false);
  client.rememberPendingDeletion(s, USER, at);
  client.clearPendingDeletion(s);
  assert.equal(client.anyPendingDeletion(s), false);

  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  assert.doesNotThrow(() => client.rememberPendingDeletion(broken, USER, at));
  assert.equal(client.hasPendingDeletion(broken, USER, at), false);
  assert.equal(client.anyPendingDeletion(broken), false);
  assert.equal(client.hasPendingDeletion(undefined, USER, at), false);
});

test('reauth (app): a wrong password reads as one', () => {
  assert.equal(client.reauthErrorMessage({ message: 'Invalid login credentials' }), 'Wrong password. Please try again.');
  assert.equal(client.reauthErrorMessage({ message: 'captcha protection: request disallowed' }), 'captcha protection: request disallowed');
  assert.equal(client.reauthErrorMessage(null), 'Could not sign you in. Please try again.');
});

test('reauth (app): the second sign-in runs on a client of its own that stores, refreshes and reads nothing', () => {
  const reauthClient = source('src/api/reauth-client.js');
  for (const option of ['persistSession: false', 'autoRefreshToken: false', 'detectSessionInUrl: false', "storageKey: 'gamefit-reauth'"]) {
    assert.ok(reauthClient.includes(option), option);
  }
  // The app keeps exactly one client of its own (coach-hardening fix 6).
  assert.equal(source('src/api/supabase.js').split('createClient(').length - 1, 1);

  const prompt = source('src/components/gamefit/ReauthPrompt.jsx');
  assert.ok(prompt.includes('createReauthClient()'));
  assert.match(prompt, /client\.auth\.signInWithPassword\(\{\s*email, password, options: \{ captchaToken \},?\s*\}\)/);
  assert.ok(prompt.includes("invokeFunction('delete-account', { confirm: 'DELETE' }, client)"), 'the retry carries the new session');
  assert.ok(prompt.includes("client.auth.signOut({ scope: 'local' })"), 'only the short-lived session is ended');
  assert.ok(!/supabase\.auth\.signInWithPassword/.test(prompt), 'the app\'s own session is never replaced');
  assert.ok(prompt.includes('captchaRef.current?.reset()'), 'a spent captcha token is replaced after every attempt');
  assert.ok(prompt.includes('data?.user?.id !== userId'), 'a sign-in for another account deletes nothing');
});

test('reauth (app): coming back from Google reopens the sheet and deletes nothing on its own', () => {
  const profile = source('src/pages/Profile.jsx');
  const effect = profile.slice(profile.indexOf('const resumeChecked'), profile.indexOf('const closeDelete'));
  assert.ok(effect.includes('hasPendingDeletion(window.sessionStorage, user.id)'));
  assert.ok(effect.includes('if (resumeChecked.current || !user.id) return;'), 'never checked without an id, which would discard the marker');
  assert.ok(!/invokeFunction|handleDeleteAccount/.test(effect), 'a crafted return link cannot delete an account');
  assert.ok(profile.includes('isReauthRequired(err)'));

  const platform = source('src/lib/platform.js');
  assert.match(platform, /const GOOGLE_RETURN_PATHS = new Set\(\['\/dashboard', '\/profile'\]\);/);
  assert.ok(platform.includes("GOOGLE_RETURN_PATHS.has(returnTo) ? returnTo : '/dashboard'"), 'not an open redirect');
  assert.ok(platform.includes("anyPendingDeletion(window.sessionStorage) ? '/profile' : '/dashboard'"), 'native returns to Profile too');
});

// ------------------------------------------------- the new-password screen

test('reset (app): only a session opened from a reset link in the last 30 minutes may set a new password', () => {
  const session = (amr: unknown) => ({ access_token: jwt({ sub: USER, amr }) });
  assert.equal(client.RECOVERY_WINDOW_MINUTES, 30);
  assert.equal(client.isRecentRecoverySession(session([{ method: 'recovery', timestamp: NOW - 60 }]), NOW), true, 'fresh link');
  assert.equal(client.isRecentRecoverySession(session([{ method: 'recovery', timestamp: NOW - 1800 }]), NOW), true, 'at the boundary');
  assert.equal(client.isRecentRecoverySession(session([{ method: 'recovery', timestamp: NOW - 1801 }]), NOW), false, 'link opened too long ago');
  // The finding: an ordinary signed-in session, however recent, is not a reset.
  for (const method of ['password', 'oauth', 'otp', 'magiclink', 'totp', 'token_refresh']) {
    assert.equal(client.isRecentRecoverySession(session([{ method, timestamp: NOW - 5 }]), NOW), false, method);
  }
  // A recovery session refreshed for days keeps its old entry, which no longer counts.
  assert.equal(client.isRecentRecoverySession(session([
    { method: 'recovery', timestamp: NOW - 3 * 86_400 }, { method: 'token_refresh', timestamp: NOW - 5 },
  ]), NOW), false, 'stale recovery');
  // The server's own clock decides when the token says it: a phone 10 minutes
  // slow still opens a fresh link, and a refreshed old session still fails.
  const issued = (amr: unknown, iat: number) => ({ access_token: jwt({ sub: USER, amr, iat }) });
  assert.equal(client.isRecentRecoverySession(issued([{ method: 'recovery', timestamp: NOW }], NOW), NOW - 600), true, 'slow device clock');
  assert.equal(client.isRecentRecoverySession(issued([{ method: 'recovery', timestamp: NOW }], NOW), NOW + 7200), true, 'fast device clock');
  assert.equal(client.isRecentRecoverySession(issued([{ method: 'recovery', timestamp: NOW - 86_400 }], NOW), NOW), false, 'refreshed a day later');
  for (const bad of [null, undefined, {}, { access_token: 'not-a-jwt' }, { access_token: jwt({ sub: USER }) }, session('recovery')]) {
    assert.equal(client.isRecentRecoverySession(bad as never, NOW), false, JSON.stringify(bad) ?? 'undefined');
  }
});

test('reset (app): the page decides from the session it is given, on load and on every auth event', () => {
  const page = source('src/pages/ResetPassword.jsx');
  assert.match(page, /getSession\(\)\.then\(\(\{ data \}\) => \{[\s\S]*?setHasSession\(isRecentRecoverySession\(data\.session\)\)/);
  // Signed in without a reset link is said plainly, not as "invalid link".
  assert.match(page, /if \(!hasSession && signedIn\)[\s\S]*?Use a reset link/);
  assert.match(page, /onAuthStateChange\(\(event, session\)[\s\S]*?setHasSession\(isRecentRecoverySession\(session\)\)/);
  assert.doesNotMatch(page, /setHasSession\(true\)/, 'no path opens the form without the check');
  assert.doesNotMatch(page, /setHasSession\(!!/, 'having a session is not enough');
});
