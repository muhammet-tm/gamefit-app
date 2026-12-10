// Signed-out visitors are sent to /login from the signed-in screens, and
// /login returns them afterwards (11 December 2026). The browser behaviour is
// in tests/protected-routes.spec.js; this file pins the rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { safeReturnPath } from '../../src/lib/returnPath.js';

const source = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('return path: pages inside the app are kept, with their query', () => {
  for (const p of ['/train', '/coach', '/profile', '/dashboard', '/leaderboard?tab=friends', '/monthly-summary']) {
    assert.equal(safeReturnPath(p), p);
  }
});

test('return path: anything that could leave the app, or loop, falls back to the dashboard', () => {
  const bad: unknown[] = [
    undefined, null, 42, {}, '', 'train', 'https://evil.example/', '//evil.example/x', '/\\evil.example',
    '/\\/evil.example', 'javascript:alert(1)', '/train\nx', '/x\\y', '/', '/login', '/login?x=1',
    '/register', '/forgot-password', '/reset-password', '/reset-password#t', `/${'a'.repeat(600)}`,
  ];
  for (const p of bad) assert.equal(safeReturnPath(p), '/dashboard', JSON.stringify(p));
  assert.equal(safeReturnPath(undefined, '/onboarding'), '/onboarding');
});

test('routes: every signed-in screen sits inside RequireSession, and public pages stay outside', () => {
  const app = source('src/App.jsx');
  const open = app.indexOf('<Route element={<RequireSession');
  assert.ok(open > 0, 'the guard wraps a layout route');
  const close = app.indexOf('</Route>', open);
  const inside = app.slice(open, close);
  const outside = app.slice(0, open) + app.slice(close);
  const paths = (s: string) => [...s.matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]);

  const guarded = ['/onboarding', '/dashboard', '/dashboard/*', '/train', '/train/*', '/coach', '/coach/*',
    '/leaderboard', '/leaderboard/*', '/marketplace', '/marketplace/*', '/avatar', '/avatar/*', '/profile',
    '/profile/*', '/monthly-summary', '/avatar-coach'];
  assert.deepEqual(paths(inside).sort(), [...guarded].sort());
  // Reachable signed out: the splash, the sign-in screens, legal pages, the
  // Premium sales page, the Strava return (it reports its own error) and 404.
  for (const p of ['/', '/login', '/register', '/forgot-password', '/reset-password', '/terms', '/privacy',
    '/delete-account', '/premium', '/strava/callback', '*']) {
    assert.ok(paths(outside).includes(p), `${p} stays public`);
  }
  for (const p of guarded) assert.ok(!paths(outside).includes(p), `${p} is not also public`);
});

test('guard: decides from the stored session, not a network call, and remembers the page', () => {
  const guard = source('src/components/RequireSession.jsx');
  assert.match(guard, /supabase\.auth\.getSession\(\)/);
  assert.doesNotMatch(guard, /getUser\(|getMe\(/, 'an offline phone must not be signed out by a failed request');
  assert.match(guard, /event === 'SIGNED_OUT'\) setStatus\('signed-out'\)/);
  assert.match(guard, /status === 'signed-out'\) return <Navigate to="\/login" replace \/>/, 'a sign-out is not remembered as a return page');
  assert.match(guard, /<Navigate to="\/login" replace state=\{\{ from: `\$\{location\.pathname\}\$\{location\.search\}` \}\} \/>/);
  const login = source('src/pages/Login.jsx');
  assert.match(login, /const returnTo = safeReturnPath\(useLocation\(\)\.state\?\.from\);/);
  assert.match(login, /window\.location\.href = returnTo;/);
  assert.doesNotMatch(login, /window\.location\.href = '\/dashboard'/);
});
