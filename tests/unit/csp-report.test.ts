// The csp-report Edge Function: what it accepts, how much it reads, what it
// logs, and that it never answers with anything it was sent.
//
// Run with: npm run test:unit
//
// The handler is the pure module the function wraps
// (supabase/functions/_shared/csp-report.ts); index.ts only adds Deno.serve,
// console.log and the shared CORS allowlist. corsHeadersFor lives in
// helpers.ts, which imports supabase-js through an npm: specifier that Node
// cannot load, so a stand-in with the same shape is used here and the wiring
// is checked from the source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  KNOWN_PATH_SEGMENTS, MAX_CSP_REPORT_BYTES, MAX_REPORTS_LOGGED, documentPath, handleCspReport, reduceToOrigin,
} from '../../supabase/functions/_shared/csp-report.ts';

const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const URL_ = 'https://bigqoiekozxfgiznoedm.supabase.co/functions/v1/csp-report';
const APP = 'https://gamefit-app.vercel.app';

/** Same shape as helpers.ts corsHeadersFor: the origin is echoed only when it is ours. */
function fakeCors(req: Request): Record<string, string> {
  const base = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  const origin = req.headers.get('origin') ?? '';
  return origin === APP ? { ...base, 'Access-Control-Allow-Origin': origin } : base;
}

async function send(init: RequestInit & { headers?: Record<string, string> }) {
  const lines: string[] = [];
  const res = await handleCspReport(new Request(URL_, init), { log: (l) => lines.push(l), corsHeaders: fakeCors });
  const text = await res.text();
  return { res, text, lines, logged: lines.map((l) => JSON.parse(l)) };
}

const post = (contentType: string, body: unknown, headers: Record<string, string> = {}) =>
  send({
    method: 'POST',
    headers: { 'content-type': contentType, origin: APP, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

// A report the way Chrome sends it through report-uri (application/csp-report),
// carrying everything that must NOT be logged: tokens in the query and
// fragment, an email in the path, a user name and password in the blocked
// address, the script sample, the referrer and the full policy.
const SECRETS = ['eyJsecret-token', 'person@example.com', 'hunter2', 'alice', 'SAMPLE-TEXT', 'referrer.example', 'default-src'];
const LEGACY = {
  'csp-report': {
    'document-uri': 'https://gamefit-app.vercel.app/coach?code=eyJsecret-token#access_token=eyJsecret-token',
    referrer: 'https://referrer.example/from?q=person@example.com',
    'violated-directive': 'img-src',
    'effective-directive': 'img-src',
    'original-policy': "default-src 'self'; img-src 'self'",
    disposition: 'enforce',
    'blocked-uri': 'https://alice:hunter2@evil.example:8443/p.gif?d=person@example.com#x',
    'line-number': 12,
    'column-number': 3456,
    'source-file': 'https://gamefit-app.vercel.app/assets/index-abc.js?v=eyJsecret-token',
    'status-code': 200,
    'script-sample': 'SAMPLE-TEXT',
  },
};

const reportTo = (body: Record<string, unknown>, type = 'csp-violation') => ({
  type, age: 10, url: 'https://gamefit-app.vercel.app/dashboard', user_agent: 'Mozilla/5.0 alice-device', body,
});

test('a report-uri report (application/csp-report) is logged as a redacted summary and answered 204 with no body', async () => {
  const { res, text, lines, logged } = await post('application/csp-report', LEGACY);
  assert.equal(res.status, 204);
  assert.equal(text, '');
  assert.equal(res.headers.get('access-control-allow-origin'), APP);
  assert.deepEqual(logged, [{
    event: 'csp-violation',
    directive: 'img-src',
    blocked: 'https://evil.example:8443',
    document: '/coach',
    source: 'https://gamefit-app.vercel.app',
    line: 12,
    column: 3456,
    disposition: 'enforce',
  }]);
  for (const secret of SECRETS) assert.ok(!lines.join('\n').includes(secret), `logged ${secret}`);
});

test('a report-to batch (application/reports+json) logs each csp-violation and skips other report types', async () => {
  const { res, text, logged } = await post('application/reports+json', [
    reportTo({
      documentURL: 'https://gamefit-app.vercel.app/login?next=/x#t', blockedURL: 'inline', effectiveDirective: 'script-src-elem',
      originalPolicy: "default-src 'self'", sample: 'SAMPLE-TEXT', disposition: 'enforce', lineNumber: 1, columnNumber: 2,
      sourceFile: 'https://gamefit-app.vercel.app/login', referrer: 'https://referrer.example/', statusCode: 200,
    }),
    reportTo({ id: 'Deprecation', message: 'something' }, 'deprecation'),
    reportTo({
      documentURL: 'capacitor://localhost/dashboard', blockedURL: 'wss://bigqoiekozxfgiznoedm.supabase.co/realtime/v1/websocket?apikey=k',
      effectiveDirective: 'connect-src', disposition: 'report',
    }),
  ]);
  assert.equal(res.status, 204);
  assert.equal(text, '');
  assert.deepEqual(logged, [
    { event: 'csp-violation', directive: 'script-src-elem', blocked: 'inline', document: '/login', source: 'https://gamefit-app.vercel.app', line: 1, column: 2, disposition: 'enforce' },
    { event: 'csp-violation', directive: 'connect-src', blocked: 'wss://bigqoiekozxfgiznoedm.supabase.co', document: '/dashboard', source: 'none', disposition: 'report' },
  ]);
});

test('a media type with parameters, and plain application/json, are accepted', async () => {
  assert.equal((await post('application/csp-report; charset=utf-8', LEGACY)).res.status, 204);
  assert.equal((await post('Application/JSON', LEGACY)).res.status, 204);
});

test('only POST reports; OPTIONS answers the preflight; everything else is 405 with Allow', async () => {
  const preflight = await send({ method: 'OPTIONS', headers: { origin: APP, 'access-control-request-method': 'POST' } });
  assert.equal(preflight.res.status, 204);
  assert.equal(preflight.text, '');
  assert.equal(preflight.res.headers.get('access-control-allow-origin'), APP);
  assert.match(preflight.res.headers.get('access-control-allow-methods') ?? '', /POST/);
  assert.match(preflight.res.headers.get('access-control-allow-headers') ?? '', /content-type/);
  assert.deepEqual(preflight.lines, []);

  const foreign = await send({ method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
  assert.equal(foreign.res.headers.get('access-control-allow-origin'), null, 'a foreign origin gets no CORS grant');

  for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE']) {
    const hasBody = method === 'PUT' || method === 'PATCH';
    const r = await send({ method, ...(hasBody ? { body: JSON.stringify(LEGACY), headers: { 'content-type': 'application/csp-report' } } : {}) });
    assert.equal(r.res.status, 405, method);
    assert.equal(r.res.headers.get('allow'), 'POST, OPTIONS', method);
    assert.equal(r.text, '', method);
    assert.deepEqual(r.lines, [], method);
  }
});

test('any other media type is 415 and is not read', async () => {
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', '']) {
    const r = await send({ method: 'POST', headers: type ? { 'content-type': type } : {}, body: JSON.stringify(LEGACY) });
    assert.equal(r.res.status, 415, type);
    assert.equal(r.text, '');
    assert.deepEqual(r.lines, []);
  }
});

test('a body over the cap is 413, by its Content-Length or while it streams, and nothing is logged', async () => {
  const padding = 'x'.repeat(MAX_CSP_REPORT_BYTES);
  const big = JSON.stringify({ 'csp-report': { ...LEGACY['csp-report'], 'script-sample': padding } });
  const declared = await post('application/csp-report', big, { 'content-length': String(Buffer.byteLength(big)) });
  assert.equal(declared.res.status, 413);
  assert.equal(declared.text, '');
  assert.deepEqual(declared.lines, []);

  const bytes = new TextEncoder().encode(big);
  const stream = new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 4096) controller.enqueue(bytes.slice(i, i + 4096));
      controller.close();
    },
  });
  const streamed = await send({
    method: 'POST', headers: { 'content-type': 'application/csp-report' }, body: stream, duplex: 'half',
  } as RequestInit & { duplex: 'half' });
  assert.equal(streamed.res.status, 413);
  assert.deepEqual(streamed.lines, []);

  // A body exactly at the cap is read.
  const base = JSON.stringify({ 'csp-report': { ...LEGACY['csp-report'], 'script-sample': '' } });
  const atCap = base.replace('"script-sample":""', `"script-sample":"${'y'.repeat(MAX_CSP_REPORT_BYTES - Buffer.byteLength(base))}"`);
  assert.equal(Buffer.byteLength(atCap), MAX_CSP_REPORT_BYTES);
  assert.equal((await post('application/csp-report', atCap)).res.status, 204);
});

test('a body that is not JSON, or not a report, is 400 with no body: input is never echoed', async () => {
  for (const body of ['not json <script>alert(1)</script>', '{"csp-report":', '{}', '{"csp-report":"x"}', '"text"', '42', 'null']) {
    const r = await post('application/csp-report', body);
    assert.equal(r.res.status, 400, body);
    assert.equal(r.text, '', body);
    assert.deepEqual(r.lines, [], body);
  }
  // An array is a (possibly empty) Reporting API batch: nothing to log, still 204.
  const empty = await post('application/reports+json', []);
  assert.equal(empty.res.status, 204);
  assert.deepEqual(empty.lines, []);
});

test('fields of the wrong type become "unknown" instead of throwing or leaking', async () => {
  const { res, logged } = await post('application/csp-report', {
    'csp-report': {
      'document-uri': { toString: 'person@example.com' },
      'effective-directive': 'img-src; script-src evil',
      'violated-directive': 42,
      'blocked-uri': ['https://evil.example'],
      'line-number': '12',
      'column-number': -4,
      'source-file': 7,
      disposition: 'enforce\nforged-line',
    },
  });
  assert.equal(res.status, 204);
  assert.deepEqual(logged, [{ event: 'csp-violation', directive: 'unknown', blocked: 'unknown', document: 'unknown', source: 'unknown' }]);
});

test('a batch longer than the limit logs the limit and counts the rest', async () => {
  const batch = Array.from({ length: MAX_REPORTS_LOGGED + 5 }, (_, i) =>
    reportTo({ documentURL: `${APP}/train`, blockedURL: `https://e${i}.example/x`, effectiveDirective: 'img-src', disposition: 'enforce' }));
  const { res, logged } = await post('application/reports+json', batch);
  assert.equal(res.status, 204);
  assert.equal(logged.filter((l) => l.event === 'csp-violation').length, MAX_REPORTS_LOGGED);
  assert.deepEqual(logged.at(-1), { event: 'csp-violation-overflow', notLogged: 5 });
});

test('a blocked address keeps only its origin, its scheme, or a browser keyword', () => {
  assert.equal(reduceToOrigin('https://u:p@cdn.example.com:444/a/b.js?x=1#y'), 'https://cdn.example.com:444');
  assert.equal(reduceToOrigin('http://evil.example/p'), 'http://evil.example');
  assert.equal(reduceToOrigin('data:image/png;base64,AAAA'), 'data:');
  assert.equal(reduceToOrigin('blob:https://gamefit-app.vercel.app/1234-5678'), 'blob:');
  assert.equal(reduceToOrigin('chrome-extension://abcdefghijklmnop/inject.js'), 'chrome-extension:');
  assert.equal(reduceToOrigin('capacitor://localhost/assets/x.js'), 'capacitor:');
  for (const keyword of ['inline', 'eval', 'wasm-eval', 'self', 'trusted-types-sink']) assert.equal(reduceToOrigin(keyword), keyword);
  assert.equal(reduceToOrigin('EVAL'), 'eval');
  assert.equal(reduceToOrigin(''), 'none');
  assert.equal(reduceToOrigin('person@example.com'), 'unknown');
  assert.equal(reduceToOrigin('not a url'), 'unknown');
  assert.equal(reduceToOrigin(undefined), 'unknown');
});

test('a document address keeps only its path, and only the words the app\'s routes use', () => {
  assert.equal(documentPath('https://gamefit-app.vercel.app/reset-password?code=1#access_token=t'), '/reset-password');
  assert.equal(documentPath('https://gamefit-app.vercel.app/'), '/');
  assert.equal(documentPath('https://localhost/strava/callback?code=abc&state=def'), '/strava/callback');
  assert.equal(documentPath('capacitor://localhost/index.html'), '/index.html');
  assert.equal(documentPath('https://gamefit-app.vercel.app/Muhammad-Ali/person%40example.com'), '/:other/:other');
  assert.equal(documentPath('https://gamefit-app.vercel.app/dashboard/00000000-0000-4000-8000-0000000000aa'), '/dashboard/:other');
  assert.equal(documentPath('about:blank'), '/:other');
  assert.equal(documentPath('/coach'), 'unknown', 'a relative address is not a document URL');
});

test('every word of every route in src/App.jsx is a known path segment', () => {
  const paths = [...source('src/App.jsx').matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(paths.length >= 25, `found ${paths.length} routes`);
  const words = new Set(paths.flatMap((p) => p.split('/')).filter((s) => s && s !== '*'));
  for (const word of words) assert.ok(KNOWN_PATH_SEGMENTS.has(word), `${word} is a route word missing from KNOWN_PATH_SEGMENTS`);
});

test('the function wires the handler to console.log and the shared CORS allowlist, and nothing else', () => {
  const index = source('supabase/functions/csp-report/index.ts').replace(/^\s*\/\/.*$/gm, '');
  assert.match(index, /import \{ corsHeadersFor \} from '\.\.\/_shared\/helpers\.ts';/);
  assert.match(index, /import \{ handleCspReport \} from '\.\.\/_shared\/csp-report\.ts';/);
  assert.match(index, /Deno\.serve\(\(req\) => handleCspReport\(req, \{ log: \(line\) => console\.log\(line\), corsHeaders: corsHeadersFor \}\)\);/);
  assert.ok(!/fetch\(|createClient|serviceClient|Deno\.env/.test(index), 'the function stores and calls nothing');
  // The body is read through the shared capped reader, not req.text()/req.json().
  const handler = source('supabase/functions/_shared/csp-report.ts').replace(/^\s*\/\/.*$/gm, '');
  assert.match(handler, /readTextBody\(req, MAX_CSP_REPORT_BYTES\)/);
  assert.ok(!/req\.(text|json|arrayBuffer|formData)\(/.test(handler));
});
