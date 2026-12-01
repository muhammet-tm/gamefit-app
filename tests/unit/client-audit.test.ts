// Unit tests for the audit round of 29 November 2026 (the app side).
//
// Run with: npm run test:unit
//
// The pure parts, under Node: the photo size and naming rules, the one-time
// code rules, the site address, the error boundary, and the chart that used
// to throw. The browser parts (re-encoding a real photo, the screens) are in
// tests/audit-round.spec.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  MAX_PHOTO_DIMENSION, MAX_UPLOAD_BYTES, PHOTO_TYPE, fitWithin, mealPhotoName,
} from '../../src/lib/mealPhoto.js';
import {
  OTP_MAX_LENGTH, OTP_MIN_LENGTH, isCompleteOtp, normalizeOtpInput, otpLengthFrom, otpMessage,
} from '../../src/lib/otp.js';
import { DEFAULT_SITE_URL, DELETE_ACCOUNT_URL, SITE_HOST, SITE_URL, resolveSiteUrl } from '../../src/lib/site.js';
import { otpCodeSchema, validate } from '../../src/lib/validation.js';
import ErrorBoundary from '../../src/components/ErrorBoundary.jsx';
import CoachMarkdown from '../../src/components/gamefit/CoachMarkdown.jsx';
import { ownMealPhotoPath } from '../../supabase/functions/_shared/meal-path.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// ============================================================ meal photos (M3)

test('photos are drawn at most 1,600 px on the long side, never enlarged, aspect kept', () => {
  assert.equal(MAX_PHOTO_DIMENSION, 1600);
  assert.deepEqual(fitWithin(4032, 3024), { width: 1600, height: 1200 });
  assert.deepEqual(fitWithin(3024, 4032), { width: 1200, height: 1600 });
  assert.deepEqual(fitWithin(800, 600), { width: 800, height: 600 });
  assert.deepEqual(fitWithin(12000, 10), { width: 1600, height: 1 });
  assert.deepEqual(fitWithin(0, 0), { width: 1, height: 1 });
  assert.equal(PHOTO_TYPE, 'image/jpeg');
  assert.equal(MAX_UPLOAD_BYTES, 5 * 1024 * 1024);
});

test('the upload name carries nothing from the original file and passes the server\'s path check', () => {
  assert.equal(mealPhotoName(1732870000123), '1732870000123.jpg');
  assert.match(mealPhotoName(), /^\d+\.jpg$/);
  const user = '00000000-0000-4000-8000-000000000001';
  assert.equal(ownMealPhotoPath(`${user}/${mealPhotoName(1)}`, user), `${user}/1.jpg`);
  // The client no longer builds names from the file name at all.
  const source = readFileSync(path.join(ROOT, 'src/components/gamefit/NutritionTab.jsx'), 'utf8');
  assert.doesNotMatch(source, /file\.name/, 'the original file name must not reach storage');
  assert.match(source, /prepareMealPhoto\(file\)/);
  assert.match(source, /upload\(path, photo, \{ contentType: PHOTO_TYPE \}\)/, 'the re-encoded photo is what gets uploaded');
});

// ===================================================== one-time codes (item 10)

test('the code field accepts the hosted 8 digits, and anything from 6 to 10 when no length is configured', () => {
  assert.equal(OTP_MIN_LENGTH, 6);
  assert.equal(OTP_MAX_LENGTH, 10);
  for (const code of ['123456', '12345678', '1234567890']) assert.equal(isCompleteOtp(code), true, code);
  for (const code of ['12345', '12345678901', '1234 678', '', 'abcdefgh']) assert.equal(isCompleteOtp(code), false, code);
  // With the hosted length configured, exactly 8.
  assert.equal(isCompleteOtp('12345678', 8), true);
  assert.equal(isCompleteOtp('123456', 8), false);
  assert.equal(otpMessage(8), 'Enter the 8-digit code from the email');
  // The zod schema in validation.js states the same rule.
  for (const code of ['123456', '12345678', '1234567890', '12345', '12345678901']) {
    assert.equal(validate(otpCodeSchema(), code).ok, isCompleteOtp(code), code);
  }
});

test('typing or pasting keeps digits only, in any digit script, capped at the length', () => {
  assert.equal(normalizeOtpInput('1234 5678'), '12345678');
  assert.equal(normalizeOtpInput('Your code: 12-34-56-78.'), '12345678');
  assert.equal(normalizeOtpInput(String.fromCodePoint(0x0661, 0x0662, 0x0663, 0x0664, 0x0665, 0x0666, 0x0667, 0x0668)), '12345678', 'Arabic-Indic');
  assert.equal(normalizeOtpInput(String.fromCodePoint(0x06f9, 0x06f0)), '90', 'Persian');
  assert.equal(normalizeOtpInput(String.fromCodePoint(0xff11, 0xff12)), '12', 'full-width');
  assert.equal(normalizeOtpInput('123456789012345'), '1234567890');
  assert.equal(normalizeOtpInput('123456789012345', 8), '12345678');
  assert.equal(normalizeOtpInput(null), '');
});

test('a configured length must be 6 to 10, or it is ignored', () => {
  assert.equal(otpLengthFrom('8'), 8);
  assert.equal(otpLengthFrom(6), 6);
  for (const bad of [undefined, '', '5', '11', '7.5', 'eight', null]) assert.equal(otpLengthFrom(bad), null, String(bad));
});

test('the sign-up screen no longer caps the code at six', () => {
  const source = readFileSync(path.join(ROOT, 'src/pages/Register.jsx'), 'utf8');
  assert.doesNotMatch(source, /maxLength=\{6\}|otpCode\.length < 6|InputOTPSlot/);
  assert.match(source, /autoComplete="one-time-code"/);
  assert.match(source, /isCompleteOtp\(otpCode, OTP_LENGTH\)/);
});

// ============================================================ site address (item 12)

test('the deletion link follows VITE_SITE_URL, and the default is the address that works', () => {
  assert.equal(DEFAULT_SITE_URL, 'https://gamefit-app.vercel.app');
  assert.equal(SITE_URL, DEFAULT_SITE_URL, 'unset under Node');
  assert.equal(DELETE_ACCOUNT_URL, 'https://gamefit-app.vercel.app/delete-account');
  assert.equal(SITE_HOST, 'gamefit-app.vercel.app');
  assert.equal(resolveSiteUrl('https://gamefit.online/'), 'https://gamefit.online');
  for (const bad of [undefined, '', 'gamefit.online', 'javascript:alert(1)', 'ftp://x']) assert.equal(resolveSiteUrl(bad), DEFAULT_SITE_URL, String(bad));
});

test('no screen or store answer sends people to a gamefit.online page', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : /\.(jsx?|tsx?|md)$/.test(name) ? [full] : [];
  });
  const offenders = [...files(path.join(ROOT, 'src')), path.join(ROOT, 'docs/STORE_SUBMISSION.md')]
    .filter((file) => /gamefit\.online\/(delete-account|privacy|terms)/.test(readFileSync(file, 'utf8')))
    .map((file) => path.relative(ROOT, file));
  assert.deepEqual(offenders, []);
  // vite.config.js and the app read the same default.
  assert.match(readFileSync(path.join(ROOT, 'vite.config.js'), 'utf8'), /resolveSiteUrl\(process\.env\.VITE_SITE_URL\)/);
});

// ========================================================= error boundaries (item 7)

const render = (element: React.ReactElement) => {
  const [warn, error] = [console.warn, console.error];
  console.warn = () => {};
  console.error = () => {};
  try { return renderToStaticMarkup(element); } finally { console.warn = warn; console.error = error; }
};

test('a chart block with a title that is not text renders instead of throwing', () => {
  for (const title of ['{"a":1}', '[1,2]', 'null', 'true', '"Macros"', '42']) {
    const chart = `\`\`\`chart\n{"type":"bar","title":${title},"data":[{"label":"Protein","value":140}]}\n\`\`\``;
    const html = render(React.createElement(CoachMarkdown, { text: `Here you go.\n\n${chart}` }));
    assert.ok(html.includes('Here you go.'), title);
    assert.doesNotMatch(html, /\[object Object\]/, title);
  }
  const html = render(React.createElement(CoachMarkdown, { text: '```chart\n{"type":"pie","title":"Macros","data":[{"label":"Fat","value":70}]}\n```' }));
  assert.ok(html.includes('Macros'));
});

test('the error boundary shows its fallback after an error, and tries again when the key changes', () => {
  const boundary = new ErrorBoundary({ fallback: 'fallback', resetKey: 'answer 1', children: 'answer' });
  assert.equal(boundary.render(), 'answer');
  boundary.state = { ...boundary.state, ...ErrorBoundary.getDerivedStateFromError(new Error('render failed')) };
  assert.equal(boundary.render(), 'fallback');
  // Same key: stays on the fallback. A new answer: back to rendering it.
  assert.equal(ErrorBoundary.getDerivedStateFromProps({ resetKey: 'answer 1' }, boundary.state), null);
  assert.deepEqual(ErrorBoundary.getDerivedStateFromProps({ resetKey: 'answer 2' }, boundary.state), { error: null, resetKey: 'answer 2' });
  // A function fallback receives the error and a reset.
  const fn = new ErrorBoundary({ fallback: ({ error }: { error: Error }) => `failed: ${error.message}`, children: 'x' });
  fn.state = { ...fn.state, error: new Error('boom') };
  assert.equal(fn.render(), 'failed: boom');
});

test('the app root and every coach answer sit inside an error boundary', () => {
  const main = readFileSync(path.join(ROOT, 'src/main.jsx'), 'utf8');
  // Since 1 December 2026 the root boundary also reports to Sentry (onError; final-audit.test.ts, n16).
  assert.match(main, /<ErrorBoundary fallback=\{<AppCrashFallback \/>\}(?: onError=\{captureError\})?>\s*<App \/>\s*<\/ErrorBoundary>/);
  const markdown = readFileSync(path.join(ROOT, 'src/components/gamefit/CoachMarkdown.jsx'), 'utf8');
  assert.match(markdown, /<ErrorBoundary resetKey=\{text\} fallback=\{<PlainAnswer text=\{text\} \/>\}>/);
});
