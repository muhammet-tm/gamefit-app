// The CI and keep-alive workflows, and the Node version pin.
//
// Run with: npm run test:unit
//
// Checks the parts of .github/workflows that a reviewer would ask about
// (audit of 29 November 2026): the token's permissions, actions pinned to a
// commit, one Node version everywhere, and the keep-alive's script, which is
// run here against a local stand-in for the REST API in each of the answers a
// real project can give.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8').replaceAll('\r\n', '\n');
const ci = read('.github/workflows/ci.yml');
const keepAlive = read('.github/workflows/keep-alive.yml');
const uncommented = (text) => text.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');

test('CI: the token can only read the repository', () => {
  assert.match(ci, /\npermissions:\n {2}contents: read\n\njobs:\n/);
  // No job widens it.
  assert.equal(uncommented(ci).match(/permissions:/g).length, 1);
});

test('CI: every action is pinned to a full commit SHA, with its version beside it', () => {
  const uses = [...uncommented(ci).matchAll(/uses: (\S+)(.*)/g)];
  assert.ok(uses.length >= 9);
  for (const [, ref, rest] of uses) {
    assert.match(ref, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, ref);
    assert.match(rest, /^ # v\d+\.\d+\.\d+$/, `${ref} has no version comment`);
  }
  // One SHA per action: no job runs a different copy.
  const byAction = new Map();
  for (const [, ref] of uses) {
    const [name, sha] = ref.split('@');
    byAction.set(name, new Set([...(byAction.get(name) ?? []), sha]));
  }
  for (const [name, shas] of byAction) assert.equal(shas.size, 1, name);
});

test('one Node version: .nvmrc, package.json engines and every CI job agree', () => {
  const nvmrc = read('.nvmrc').trim();
  assert.match(nvmrc, /^\d+$/);
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.engines.node, `${nvmrc}.x`);
  assert.equal((ci.match(/node-version-file: \.nvmrc/g) ?? []).length, 4);
  assert.doesNotMatch(uncommented(ci), /node-version: /);
});

test('CI: the job that runs the unit tests has the full history, so the fixture provenance tests run', () => {
  const verify = ci.slice(ci.indexOf('  verify:'), ci.indexOf('  audit:'));
  assert.match(verify, /fetch-depth: 0/);
});

test('keep-alive: every three days and by hand, no permissions, no third-party code, secrets by name', () => {
  assert.match(keepAlive, /schedule:\n\s+# [^\n]*\n\s+# [^\n]*\n\s+- cron: '17 6 \*\/3 \* \*'/);
  assert.match(keepAlive, /\n {2}workflow_dispatch:\n/);
  assert.match(keepAlive, /\npermissions: \{\}\n/);
  assert.doesNotMatch(uncommented(keepAlive), /uses:/, 'no action is used, so none needs pinning');
  assert.match(keepAlive, /SUPABASE_URL: \$\{\{ secrets\.SUPABASE_URL \}\}/);
  assert.match(keepAlive, /SUPABASE_ANON_KEY: \$\{\{ secrets\.SUPABASE_ANON_KEY \}\}/);
  // Read-only: a GET of one id, nothing else.
  assert.match(keepAlive, /"\$\{SUPABASE_URL%\/\}\/rest\/v1\/profiles\?select=id&limit=1"/);
  assert.doesNotMatch(keepAlive, /--request|-X |--data|POST|PATCH|DELETE/);
});

/** The `run: |` block of the keep-alive step, as bash would get it. */
function keepAliveScript() {
  const lines = keepAlive.split('\n');
  const start = lines.findIndex((l) => /^\s+run: \|$/.test(l));
  const indent = lines[start + 1].match(/^\s*/)[0].length;
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() && line.match(/^\s*/)[0].length < indent) break;
    body.push(line.slice(indent));
  }
  return body.join('\n');
}

const bash = spawnSync('bash', ['-c', 'command -v curl && command -v sed'], { encoding: 'utf8' });
const haveBash = bash.status === 0;

async function runKeepAlive(answer, env) {
  const server = http.createServer((req, res) => {
    answer.seen = { method: req.method, url: req.url, apikey: req.headers.apikey };
    res.writeHead(answer.status, { 'content-type': 'application/json' });
    res.end(answer.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    return await new Promise((resolve) => {
      const child = spawn('bash', ['-c', keepAliveScript()], {
        env: { ...process.env, SUPABASE_URL: url, SUPABASE_ANON_KEY: 'test-anon-key', ...env },
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      child.on('close', (code) => resolve({ code, out }));
    });
  } finally {
    server.close();
  }
}

test('keep-alive script: alive answers pass, a paused project or a wrong key fails, no secrets skips', { skip: !haveBash && 'bash with curl is not on PATH' }, async () => {
  // What production answers today: Postgres refuses anon (42501), PostgREST says 401.
  const refused = { status: 401, body: '{"code":"42501","details":null,"hint":null,"message":"permission denied for table profiles"}' };
  let r = await runKeepAlive(refused);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /HTTP 401, database code 42501/);
  assert.deepEqual(refused.seen, { method: 'GET', url: '/rest/v1/profiles?select=id&limit=1', apikey: 'test-anon-key' });
  assert.doesNotMatch(r.out, /test-anon-key/, 'the key is never printed');

  r = await runKeepAlive({ status: 200, body: '[]' });
  assert.equal(r.code, 0, r.out);

  // A wrong key is stopped by the gateway before the database: no SQLSTATE.
  r = await runKeepAlive({ status: 401, body: '{"message":"Invalid API key"}' });
  assert.equal(r.code, 1, r.out);
  r = await runKeepAlive({ status: 401, body: '{"code":"PGRST301","message":"JWT expired"}' });
  assert.equal(r.code, 1, r.out);
  // A project that is not serving. (540 rather than 503 only to keep the test
  // fast: curl retries a 503 twice, ten seconds apart, as it should in CI.)
  r = await runKeepAlive({ status: 540, body: '{"message":"Project paused"}' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /::error title=Keep-alive failed::HTTP 540/);

  // No secrets: a notice, and success.
  r = await runKeepAlive({ status: 500, body: '' }, { SUPABASE_URL: '', SUPABASE_ANON_KEY: '' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /::notice title=Keep-alive skipped::/);
});
