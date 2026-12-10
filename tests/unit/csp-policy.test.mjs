// The content security policy: pinned to the project's Supabase origin,
// reported to the csp-report function, and carried into the native shells as
// a meta element derived from the same header, so the two cannot drift.
//
// Run with: npm run test:unit
//
// What only a browser can show (that the key screens load with zero
// violations under this policy, as a header and as a meta element) is in
// tests/csp.spec.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build, loadConfigFromFile } from 'vite';
import {
  CSP_REPORT_GROUP, CSP_REPORT_URL, HEADER_ONLY_DIRECTIVES, NATIVE_MODE, ROOT, SUPABASE_ORIGIN, assertSupabaseAllowed,
  catchAllHeaders, directiveSources, injectCspMeta, metaPolicy, nativeCspPlugin, nativePolicy, parsePolicy,
  readVercelConfig, webPolicy,
} from '../../scripts/csp-policy.mjs';
import { headersFor, sourceToRegExp } from '../support/vercel-headers-server.mjs';

const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');
const vercel = readVercelConfig();
const WEB = webPolicy(vercel);
const NATIVE = nativePolicy(vercel);
const sources = (name, policy = WEB) => directiveSources(policy, name) ?? [];

/** Runs `fn` with these environment variables set (undefined deletes), then restores them. */
async function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

// ------------------------------------------------------------ vercel.json

test('vercel.json enforces exactly one policy on every path; nothing is report-only', () => {
  const all = (vercel.headers ?? []).flatMap((rule) => rule.headers.map((h) => h.key.toLowerCase()));
  assert.equal(all.filter((k) => k === 'content-security-policy').length, 1);
  assert.ok(!all.includes('content-security-policy-report-only'));
  assert.ok(catchAllHeaders(vercel).some((h) => h.key === 'Content-Security-Policy'));
});

test('Supabase is pinned to this project: no wildcard, no other project, no websocket', () => {
  assert.match(SUPABASE_ORIGIN, /^https:\/\/[a-z]{20}\.supabase\.co$/);
  for (const [name, list] of parsePolicy(WEB)) {
    for (const source of list) {
      assert.ok(!/\*\.supabase\./i.test(source), `${name} allows every Supabase project: ${source}`);
      if (/supabase\.(co|in)/i.test(source)) {
        assert.ok(source === SUPABASE_ORIGIN || source.startsWith(`${SUPABASE_ORIGIN}/`), `${name}: ${source}`);
      }
      // Realtime is not used (no channel in src/), so no ws: or wss: source.
      assert.ok(!/^wss?:/i.test(source), `${name}: ${source}`);
    }
  }
  assert.ok(sources('connect-src').includes(SUPABASE_ORIGIN), 'REST, auth, storage and functions');
  assert.ok(sources('img-src').includes(SUPABASE_ORIGIN), 'signed meal-photo URLs');
});

test('the app uses no Supabase realtime or other websocket, so dropping wss: removed nothing it needs', () => {
  const files = readdirSync(path.join(ROOT, 'src'), { recursive: true })
    .filter((f) => /\.(jsx?|mjs|tsx?)$/.test(f))
    .map((f) => path.join('src', f));
  assert.ok(files.length > 100, `${files.length} source files`);
  for (const file of files) {
    assert.ok(!/\.channel\(|\.realtime\b|postgres_changes|new WebSocket\(|wss?:\/\//.test(read(file)), file);
  }
});

test('everything the app loads today is still allowed, and the protective directives are unchanged', () => {
  assert.deepEqual(sources('default-src'), ["'self'"]);
  // Turnstile (src/components/Turnstile.jsx): script, frame and its calls.
  const turnstile = new URL(/SCRIPT_SRC = '([^']+)'/.exec(read('src/components/Turnstile.jsx'))[1]).origin;
  assert.equal(turnstile, 'https://challenges.cloudflare.com');
  assert.deepEqual(sources('script-src'), ["'self'", turnstile]);
  assert.ok(sources('frame-src').includes(turnstile));
  assert.ok(sources('connect-src').includes(turnstile));
  // Google Fonts (@import at the top of src/index.css).
  assert.match(read('src/index.css'), /@import url\('https:\/\/fonts\.googleapis\.com\//);
  assert.ok(sources('style-src').includes('https://fonts.googleapis.com'));
  assert.ok(sources('font-src').includes('https://fonts.gstatic.com'));
  // Radix, sonner and framer-motion write style elements and attributes.
  assert.ok(sources('style-src').includes("'unsafe-inline'"));
  // PostHog's default host (src/lib/analytics.js) and Sentry ingest, both inert until their keys are set.
  const posthog = new URL(/POSTHOG_HOST = import\.meta\.env\.VITE_POSTHOG_HOST \|\| '([^']+)'/.exec(read('src/lib/analytics.js'))[1]).hostname;
  assert.ok(posthog.endsWith('.posthog.com') && sources('connect-src').includes('https://*.posthog.com'));
  assert.ok(sources('connect-src').includes('https://*.sentry.io'), 'covers o1.ingest.sentry.io and o1.ingest.de.sentry.io');
  // A meal photo preview is a blob: URL (src/lib/mealPhoto.js); data: images are drawn inline.
  assert.ok(sources('img-src').includes('blob:') && sources('img-src').includes('data:'));
  assert.deepEqual(sources('worker-src'), ["'self'"]);
  assert.deepEqual(sources('manifest-src'), ["'self'"]);
  // The protective ones.
  assert.deepEqual(sources('frame-ancestors'), ["'none'"]);
  assert.deepEqual(sources('object-src'), ["'none'"]);
  assert.deepEqual(sources('base-uri'), ["'self'"]);
  assert.deepEqual(sources('form-action'), ["'self'"]);
  for (const weak of ["'unsafe-inline'", "'unsafe-eval'", "'strict-dynamic'", 'data:', 'blob:', '*', 'https:']) {
    assert.ok(!sources('script-src').includes(weak), `script-src must not allow ${weak}`);
  }
});

test('violations are reported to the csp-report function, through report-uri and report-to', () => {
  assert.equal(CSP_REPORT_URL, `${SUPABASE_ORIGIN}/functions/v1/csp-report`);
  assert.deepEqual(sources('report-uri'), [CSP_REPORT_URL]);
  assert.deepEqual(sources('report-to'), [CSP_REPORT_GROUP]);
  // Reporting-Endpoints is a structured-field dictionary: name="url".
  const endpoints = catchAllHeaders(vercel).find((h) => h.key === 'Reporting-Endpoints')?.value ?? '';
  assert.equal(endpoints, `${CSP_REPORT_GROUP}="${CSP_REPORT_URL}"`);
  // The function exists, and runs without a JWT (browsers send none).
  assert.ok(existsSync(path.join(ROOT, 'supabase', 'functions', 'csp-report', 'index.ts')));
  assert.match(read('supabase/config.toml'), /\[functions\.csp-report\][^[]*?verify_jwt = false/);
});

// ------------------------------------------------------------ native policy

test('the native policy is the web policy minus the four directives a meta element cannot carry', () => {
  const web = new Map(parsePolicy(WEB));
  const native = new Map(parsePolicy(NATIVE));
  assert.deepEqual(HEADER_ONLY_DIRECTIVES, ['frame-ancestors', 'report-uri', 'report-to', 'sandbox']);
  // The drop is real: the web policy has three of the four.
  for (const name of ['frame-ancestors', 'report-uri', 'report-to']) assert.ok(web.has(name), name);
  assert.deepEqual([...native.keys()], [...web.keys()].filter((n) => !HEADER_ONLY_DIRECTIVES.includes(n)));
  for (const [name, list] of native) assert.deepEqual(list, web.get(name), name);
});

test('the meta element round-trips and refuses an index.html the Android shell would break on', () => {
  const html = '<!doctype html><html><head>\n<meta charset="UTF-8" />\n<script src="/a.js"></script></head></html>';
  const out = injectCspMeta(html, NATIVE);
  assert.equal(metaPolicy(out), NATIVE);
  assert.ok(out.indexOf('<meta charset') < out.indexOf('Content-Security-Policy'));
  assert.ok(out.indexOf('Content-Security-Policy') < out.indexOf('<script'));
  // Quotes and angle brackets are escaped inside the attribute.
  assert.equal(metaPolicy(injectCspMeta(html, `img-src 'self' "x" <y> &z`)), `img-src 'self' "x" <y> &z`);
  assert.throws(() => injectCspMeta('<html><head lang="en"><meta charset="UTF-8"></head></html>', NATIVE), /literal <head>/);
  assert.throws(() => injectCspMeta(out, NATIVE), /already has a CSP meta/);
  assert.throws(() => parsePolicy("img-src 'self'; img-src *"), /twice/);
});

/**
 * A real Vite build of the real index.html through the real plugin, with the
 * app entry replaced by a one-line stub so it takes a second, not a minute.
 */
async function buildIndex(mode) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gamefit-csp-'));
  try {
    const index = read('index.html');
    assert.ok(index.includes('<script type="module" src="/src/main.jsx"></script>'));
    writeFileSync(path.join(dir, 'index.html'), index.replace('/src/main.jsx', '/main.js'));
    writeFileSync(path.join(dir, 'main.js'), 'document.title = "stub";\n');
    await build({
      configFile: false, root: dir, envDir: dir, publicDir: false, logLevel: 'silent', mode,
      plugins: [nativeCspPlugin()],
      build: { outDir: path.join(dir, 'out'), emptyOutDir: true },
    });
    return readFileSync(path.join(dir, 'out', 'index.html'), 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a native build (mode "native") writes the policy into index.html, before anything it governs', async () => {
  const html = await withEnv({ VITE_SUPABASE_URL: undefined, VERCEL: undefined }, () => buildIndex(NATIVE_MODE));
  assert.equal(metaPolicy(html), NATIVE);
  const meta = html.indexOf('http-equiv="Content-Security-Policy"');
  // Android's bridge goes right after the literal <head>, ahead of the policy.
  assert.ok(html.indexOf('<head>') !== -1 && html.indexOf('<head>') < meta);
  assert.ok(html.indexOf('<meta charset') < meta);
  for (const tag of ['<script', '<link', '<title']) assert.ok(meta < html.indexOf(tag), `${tag} comes after the policy`);
  assert.equal(html.match(/Content-Security-Policy/g).length, 1);
});

test('the web build (any other mode) carries no meta policy: the header is its policy', async () => {
  const html = await withEnv({ VITE_SUPABASE_URL: undefined, VERCEL: undefined }, () => buildIndex('production'));
  assert.equal(metaPolicy(html), null);
  assert.ok(!/Content-Security-Policy/i.test(html));
});

test('a native build refuses to run on Vercel', async () => {
  await withEnv({ VITE_SUPABASE_URL: undefined, VERCEL: '1' }, async () => {
    await assert.rejects(buildIndex(NATIVE_MODE), /must not run on Vercel/);
    // The web build is what Vercel runs, and it is unaffected.
    assert.equal(metaPolicy(await buildIndex('production')), null);
  });
});

test('every build stops when VITE_SUPABASE_URL is a project the policy does not allow, without printing it', async () => {
  assert.doesNotThrow(() => assertSupabaseAllowed(WEB, SUPABASE_ORIGIN));
  assert.doesNotThrow(() => assertSupabaseAllowed(WEB, `${SUPABASE_ORIGIN}/`));
  assert.doesNotThrow(() => assertSupabaseAllowed(WEB, undefined));
  assert.doesNotThrow(() => assertSupabaseAllowed(WEB, ''));
  assert.throws(() => assertSupabaseAllowed(WEB, 'https://otherproject.supabase.co'), (error) => {
    assert.match(error.message, /connect-src/);
    assert.ok(!error.message.includes('otherproject'), 'the value is not printed');
    return true;
  });
  assert.throws(() => assertSupabaseAllowed(WEB, 'not a url'), /not a URL/);
  for (const mode of [NATIVE_MODE, 'production']) {
    await withEnv({ VITE_SUPABASE_URL: 'https://otherproject.supabase.co', VERCEL: undefined }, () =>
      assert.rejects(buildIndex(mode), /VITE_SUPABASE_URL is not in the CSP's connect-src/, mode));
  }
});

test('vite.config.js registers the plugin, and package.json builds the native app in mode "native"', async () => {
  const loaded = await loadConfigFromFile({ command: 'build', mode: NATIVE_MODE }, path.join(ROOT, 'vite.config.js'), ROOT, 'silent');
  const names = loaded.config.plugins.flat(Infinity).filter(Boolean).map((p) => p.name);
  assert.ok(names.includes('gamefit-native-csp'), names.join(', '));
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.equal(scripts['build:native'], `vite build --mode ${NATIVE_MODE}`);
  assert.equal(scripts.build, 'vite build');
  // The store guide's rebuild step uses it.
  const guide = read('docs/STORE_SUBMISSION.md');
  assert.match(guide, /npm run build:native && npx cap sync/);
  assert.ok(!/npm run build && npx cap sync/.test(guide));
});

// ------------------------------------------------------------ e2e header server

test('the e2e header server applies vercel.json the way Vercel does', () => {
  assert.ok(sourceToRegExp('/(.*)').test('/'));
  assert.ok(sourceToRegExp('/(.*)').test('/login'));
  assert.ok(sourceToRegExp('/assets/(.*)').test('/assets/index-abc.js'));
  assert.ok(!sourceToRegExp('/assets/(.*)').test('/login'));
  assert.ok(sourceToRegExp('/admin').test('/admin') && !sourceToRegExp('/admin').test('/admins'));
  assert.ok(!sourceToRegExp('/a.b').test('/aXb'), 'a dot is literal');
  assert.throws(() => sourceToRegExp('/:path*'), /unsupported/);
  for (const rule of vercel.headers) sourceToRegExp(rule.source);

  const sink = 'http://localhost:1/__csp-report';
  const asset = headersFor(vercel, '/assets/index-abc.js', sink);
  assert.equal(asset['Content-Security-Policy'], WEB.replaceAll(CSP_REPORT_URL, sink));
  assert.equal(asset['Cache-Control'], 'public, max-age=31536000, immutable');
  const page = headersFor(vercel, '/login', sink);
  assert.equal(page['Cache-Control'], undefined);
  assert.equal(page['Reporting-Endpoints'], `${CSP_REPORT_GROUP}="${sink}"`);
  assert.equal(page['X-Frame-Options'], 'DENY');
});
