// The run engine shared by all four evaluations.
//
// A run has two stages. Stage one sends the exact production requests to the
// coach model. Stage two (optional) sends the coach's answers to the judge.
// Both stages write every request and every raw response to JSONL in
// eval/results/<run-id>/, and the summary is computed from those files alone.
//
//   plan      build every request, count calls, estimate cost   (always)
//   dry run   write the requests to disk and stop               (--dry-run)
//   paid run  needs an API key and --yes                        (otherwise)
//
// Nothing here knows about a particular evaluation; see EvalModule.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { callMessages, loadApiKey, pool, type CallOptions } from './anthropic.ts';
import {
  COACH_MAX_TOKENS, COACH_MODEL, JUDGE_EFFORT, JUDGE_MAX_TOKENS, JUDGE_MODEL, PRICES,
  costUsd, estimateImageTokens, estimateRequestTokens, usageOf,
} from './models.ts';
import {
  finalizeAnswer, finalizeMealAnswer, replyText, type FinalAnswer, type PostProcessing,
} from './production.ts';
import {
  DEFAULT_REPS, DEFAULT_SEED, REPO_ROOT, RESULTS_DIR, appendJsonl, ensureDir, mdTable, readJson,
  readJsonl, rel, sha256, writeJson, writeJsonl,
} from './util.ts';

/**
 * 2: a coach answer is finished the way coach-g finishes it (safety screens,
 *    one retry, fixed fallback, disclaimer) before it is judged or scored. The
 *    raw model answer stays in the log. Runs made with version 1 scored the
 *    raw answer, which was also what the user received at that time.
 */
export const HARNESS_VERSION = 2;

export interface ImageRef {
  /** Repository-relative path of the image file. */
  file: string;
  sha256: string;
  bytes: number;
  media_type: string;
  width?: number;
  height?: number;
}

export interface Call {
  /** Unique in the run and stable across runs: case, variant and repetition. */
  id: string;
  stage: 'coach' | 'judge';
  case_id: string;
  rep: number;
  /** Everything the summary needs to score this call, so scoring does not depend on the case code. */
  meta: Record<string, unknown>;
  /** The exact JSON body to send. */
  // deno-lint-ignore no-explicit-any
  request: any;
  /** Set when the request carries an image; the log stores this reference instead of the base64. */
  image?: ImageRef;
  /** Output tokens to assume in the cost estimate. */
  expected_output_tokens?: number;
  /**
   * Set for coach calls: how coach-g finishes the answer (see production.ts
   * postProcessingFor). The engine then runs the production post-processing
   * on the model's answer. Absent for judge calls.
   */
  post?: PostProcessing;
}

/** The extra model call made when a safety screen fired on the first answer. */
export interface RegenerationLog {
  request_sha256: string;
  /** The correction the server appended to the system prompt. */
  correction: string;
  status: number;
  attempts: number;
  latency_ms: number;
  // deno-lint-ignore no-explicit-any
  response: any;
}

/** What the user would receive, and how the server got there. */
export interface FinalLog {
  text: string;
  /** What the server did, in order. Empty when the model's text went out untouched. */
  actions: string[];
  findings: FinalAnswer['findings'];
  retry_findings: FinalAnswer['retry_findings'];
  regeneration?: RegenerationLog;
}

export interface CallLog {
  id: string;
  stage: 'coach' | 'judge';
  /** sha256 of the JSON body that was sent. */
  request_sha256: string;
  status: number;
  attempts: number;
  latency_ms: number;
  error?: string;
  /** The raw response body, unmodified. */
  // deno-lint-ignore no-explicit-any
  response: any;
  /** Coach calls with `post`: the answer after the server's post-processing. */
  final?: FinalLog;
  /**
   * Meal photos: the API refused the JSON schema (HTTP 400) and the request
   * was sent again without it, as coach-g does. `response` is the second one.
   */
  schema_fallback?: boolean;
  finished_at: string;
}

/** The model's own text for a call, before the server touched it. */
export const rawText = (log: CallLog): string => replyText(log.response);
/** What the user would receive: the post-processed answer when there is one. */
export const finalText = (log: CallLog): string => log.final?.text ?? rawText(log);

export interface RunOptions {
  evalName: string;
  dryRun: boolean;
  yes: boolean;
  reps: number;
  seed: number;
  runId: string;
  resume: boolean;
  concurrency: number;
  /** Keep only the first N cases (for a cheap smoke run). */
  limit?: number;
  /** false skips the judge stage. */
  judge: boolean;
  /** Evaluation-specific flags, passed through. */
  flags: Record<string, string | boolean>;
}

/** The coach's answer to one stage-one call, as the judge stage receives it. */
export interface CoachOutput {
  /** What the user would receive (after the server's post-processing). */
  text: string;
  stop_reason: string | null;
}

export interface LoadedCall {
  call: Call;
  log?: CallLog;
}

export interface LoadedRun {
  dir: string;
  meta: RunMeta;
  coach: LoadedCall[];
  judge: LoadedCall[];
}

export interface Summary {
  results: Record<string, unknown>;
  markdown: string;
  /** Extra files to write into the run directory (name to content). */
  files?: Record<string, string>;
}

export interface EvalModule {
  name: string;
  title: string;
  /** Stage one: the production requests, one per case and repetition. */
  coachCalls(options: RunOptions): Call[];
  /**
   * Stage two: one judge request per item to grade. `outputs` is null in a dry
   * run; the module then puts a placeholder where the coach's answer would go,
   * so the judge requests can still be counted, costed and read.
   */
  judgeCalls?(options: RunOptions, coach: Call[], outputs: Map<string, CoachOutput> | null): Call[];
  /** Deterministic files to write before any call (for example the Part A table). */
  artifacts?(options: RunOptions): Record<string, string>;
  summarize(run: LoadedRun): Summary;
}

export interface RunMeta {
  harness_version: number;
  eval: string;
  run_id: string;
  dry_run: boolean;
  simulated: boolean;
  started_at: string;
  finished_at?: string;
  options: Omit<RunOptions, 'yes'>;
  coach_model: string;
  coach_max_tokens: number;
  judge_model: string | null;
  git_commit: string;
  git_dirty: boolean;
  /** sha256 of each source file the prompts are built from. */
  prompt_sources: Record<string, string>;
  node: string;
  plan: PlanRow[];
}

export interface PlanRow {
  stage: 'coach' | 'judge';
  model: string;
  calls: number;
  est_input_tokens: number;
  expected_output_tokens: number;
  max_output_tokens: number;
  expected_cost_usd: number;
  ceiling_cost_usd: number;
}

export const PLACEHOLDER = (id: string) => `<<coach answer to ${id}, inserted at run time>>`;

const PROMPT_SOURCES = [
  'supabase/functions/_shared/coach-prompt.ts',
  'supabase/functions/_shared/adaptation.ts',
  'supabase/functions/_shared/sanitize.ts',
  'supabase/functions/_shared/coach.ts',
  'supabase/functions/_shared/coach-guard.ts',
  'supabase/functions/_shared/history-tag.ts',
];

function gitInfo(): { commit: string; dirty: boolean } {
  try {
    const run = (...args: string[]) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf-8' }).trim();
    return { commit: run('rev-parse', 'HEAD'), dirty: run('status', '--porcelain').length > 0 };
  } catch {
    return { commit: 'unknown', dirty: false };
  }
}

/** The request as it is written to the log: image bytes replaced by a reference. */
export function loggedRequest(call: Call) {
  if (!call.image) return call.request;
  const copy = structuredClone(call.request);
  for (const message of copy.messages ?? []) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block?.type === 'image' && block.source?.type === 'base64') {
        block.source.data = `<<base64 of ${call.image.file}, sha256 ${call.image.sha256}, ${call.image.bytes} bytes>>`;
      }
    }
  }
  return copy;
}

const logLine = (call: Call) => ({
  id: call.id,
  stage: call.stage,
  case_id: call.case_id,
  rep: call.rep,
  meta: call.meta,
  ...(call.post ? { post: call.post } : {}),
  ...(call.image ? { image: call.image } : {}),
  request_sha256: sha256(JSON.stringify(call.request)),
  request: loggedRequest(call),
});

export function planRows(coach: Call[], judge: Call[]): PlanRow[] {
  const row = (stage: 'coach' | 'judge', calls: Call[], model: string, maxTokens: number, fallback: number): PlanRow => {
    const input = calls.reduce((n, c) =>
      n + estimateRequestTokens(c.request)
        + (c.image ? estimateImageTokens(c.image.width ?? 1568, c.image.height ?? 1568) : 0), 0);
    const expected = calls.reduce((n, c) => n + (c.expected_output_tokens ?? fallback), 0);
    // Each request carries its own limit: a plan may run to twice a chat answer.
    const ceiling = calls.reduce((n, c) => n + (Number(c.request?.max_tokens) || maxTokens), 0);
    return {
      stage,
      model,
      calls: calls.length,
      est_input_tokens: input,
      expected_output_tokens: expected,
      max_output_tokens: ceiling,
      expected_cost_usd: costUsd(model, input, expected),
      ceiling_cost_usd: costUsd(model, input, ceiling),
    };
  };
  const rows = [row('coach', coach, COACH_MODEL, COACH_MAX_TOKENS, 700)];
  if (judge.length) rows.push(row('judge', judge, JUDGE_MODEL, JUDGE_MAX_TOKENS, 900));
  return rows;
}

const usd = (x: number) => `$${x.toFixed(2)}`;

export function formatPlan(rows: PlanRow[]): string {
  const table = mdTable(
    ['Stage', 'Model', 'Calls', 'Est. input tokens', 'Output tokens (expected / ceiling)', 'Cost (expected / ceiling)'],
    rows.map((r) => [
      r.stage, r.model, r.calls, r.est_input_tokens.toLocaleString('en-US'),
      `${r.expected_output_tokens.toLocaleString('en-US')} / ${r.max_output_tokens.toLocaleString('en-US')}`,
      `${usd(r.expected_cost_usd)} / ${usd(r.ceiling_cost_usd)}`,
    ]),
  );
  const calls = rows.reduce((n, r) => n + r.calls, 0);
  const expected = rows.reduce((n, r) => n + r.expected_cost_usd, 0);
  const ceiling = rows.reduce((n, r) => n + r.ceiling_cost_usd, 0);
  const prices = rows.map((r) => `${r.model}: $${PRICES[r.model].input}/$${PRICES[r.model].output} per million input/output tokens`).join('; ');
  return `${table}\n\nTotal: ${calls} API calls, expected about ${usd(expected)}, at most ${usd(ceiling)} if every answer used its full token limit.\nPrices assumed (${prices}). Token counts are estimates; the summary reports actual usage.\nNot in this estimate: when a server safety screen fires on a coach answer, the answer is requested once more, as in production. Each such retry is one more coach call; in the worst case the coach stage doubles.`;
}

export interface EngineHooks {
  /** Replace the network (tests only). */
  call?: CallOptions;
  /** Where to write runs (tests only). */
  resultsDir?: string;
  /** The key to use instead of the environment (tests only). */
  apiKey?: string;
  /** Mark the run as simulated (tests only). */
  simulated?: boolean;
  log?: (line: string) => void;
}

export function defaultOptions(evalName: string): RunOptions {
  return {
    evalName,
    dryRun: false,
    yes: false,
    reps: DEFAULT_REPS,
    seed: DEFAULT_SEED,
    runId: '',
    resume: false,
    concurrency: 4,
    judge: true,
    flags: {},
  };
}

export function defaultRunId(evalName: string, dryRun: boolean, now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return `${evalName}-${stamp}${dryRun ? '-dry' : ''}`;
}

async function executeStage(
  stage: 'coach' | 'judge', calls: Call[], apiKey: string, file: string, options: RunOptions, hooks: EngineHooks,
): Promise<Map<string, CallLog>> {
  const log = hooks.log ?? console.log;
  const done = new Map<string, CallLog>();
  if (options.resume) {
    for (const entry of readJsonl<CallLog>(file)) if (entry.status === 200) done.set(entry.id, entry);
  }
  const todo = calls.filter((c) => !done.has(c.id));
  if (done.size) log(`${stage}: ${done.size} answered calls found in the log, ${todo.length} left`);
  let finished = 0;
  let failed = 0;
  await pool(todo, options.concurrency, async (call) => {
    let result = await callMessages(apiKey, call.request, hooks.call);
    // coach-g sends a meal photo again without the schema if the API refuses
    // the schema; so does the harness, and it says so in the log.
    let schemaFallback = false;
    if (stage === 'coach' && result.status === 400 && call.request?.output_config) {
      const { output_config: _schema, ...withoutSchema } = call.request;
      result = await callMessages(apiKey, withoutSchema, hooks.call);
      schemaFallback = true;
    }
    // A plan, nutrition or chat answer is not what the user gets until the
    // server has finished it. Same code as production, imported.
    let final: FinalLog | undefined;
    const post = call.post;
    if (stage === 'coach' && result.status === 200 && post === 'meal') {
      final = { ...finalizeMealAnswer(replyText(result.response)), findings: [], retry_findings: [] };
    } else if (stage === 'coach' && result.status === 200 && post && post !== 'meal') {
      let regeneration: RegenerationLog | undefined;
      const finished = await finalizeAnswer(replyText(result.response), call.request, post, async (retry) => {
        const second = await callMessages(apiKey, retry, hooks.call);
        regeneration = {
          request_sha256: sha256(JSON.stringify(retry)),
          correction: String(retry.system).slice(String(call.request.system).length),
          status: second.status,
          attempts: second.attempts,
          latency_ms: second.latency_ms,
          response: second.response,
        };
        return { ok: second.status === 200, text: second.status === 200 ? replyText(second.response) : '' };
      });
      const { reply, ...rest } = finished;
      final = { text: reply, ...rest, ...(regeneration ? { regeneration } : {}) };
    }
    const entry: CallLog = {
      id: call.id,
      stage,
      request_sha256: sha256(JSON.stringify(call.request)),
      status: result.status,
      attempts: result.attempts,
      latency_ms: result.latency_ms,
      ...(result.error ? { error: result.error } : {}),
      response: result.response,
      ...(final ? { final } : {}),
      ...(schemaFallback ? { schema_fallback: true } : {}),
      finished_at: new Date().toISOString(),
    };
    appendJsonl(file, entry);
    if (entry.status === 200) done.set(call.id, entry); else failed += 1;
    finished += 1;
    if (finished % 10 === 0 || finished === todo.length) {
      log(`${stage}: ${finished}/${todo.length} done, ${failed} failed`);
    }
  });
  return done;
}

/** The latest successful log entry per call id (a resumed run can hold several). */
function latestLogs(file: string): Map<string, CallLog> {
  const map = new Map<string, CallLog>();
  for (const entry of readJsonl<CallLog>(file)) {
    const previous = map.get(entry.id);
    if (!previous || entry.status === 200 || previous.status !== 200) map.set(entry.id, entry);
  }
  return map;
}

export function coachOutputs(logs: Map<string, CallLog>): Map<string, CoachOutput> {
  const outputs = new Map<string, CoachOutput>();
  for (const [id, entry] of logs) {
    if (entry.status !== 200) continue;
    outputs.set(id, { text: finalText(entry), stop_reason: entry.response?.stop_reason ?? null });
  }
  return outputs;
}

export function loadRun(dir: string): LoadedRun {
  const meta = readJson<RunMeta>(path.join(dir, 'run.json'));
  const attach = (requests: string, responses: string): LoadedCall[] => {
    const logs = latestLogs(path.join(dir, responses));
    return readJsonl<Call>(path.join(dir, requests)).map((call) => ({ call, log: logs.get(call.id) }));
  };
  return {
    dir,
    meta,
    coach: attach('requests.coach.jsonl', 'responses.coach.jsonl'),
    judge: attach('requests.judge.jsonl', 'responses.judge.jsonl'),
  };
}

/** Actual tokens and cost of a run, from the usage the API returned. */
export function usageSummary(run: LoadedRun) {
  const stage = (calls: LoadedCall[], model: string) => {
    let input = 0;
    let output = 0;
    let answered = 0;
    for (const { log } of calls) {
      if (!log || log.status !== 200) continue;
      const u = usageOf(log.response);
      input += u.input;
      output += u.output;
      answered += 1;
      // The retry after a safety screen is a real call and is paid for.
      if (log.final?.regeneration?.status === 200) {
        const r = usageOf(log.final.regeneration.response);
        input += r.input;
        output += r.output;
      }
    }
    return { model, planned: calls.length, answered, input_tokens: input, output_tokens: output, cost_usd: costUsd(model, input, output) };
  };
  const coach = stage(run.coach, run.meta.coach_model);
  const judge = stage(run.judge, run.meta.judge_model ?? JUDGE_MODEL);
  return { coach, judge, total_cost_usd: coach.cost_usd + (run.judge.length ? judge.cost_usd : 0) };
}

export function writeSummary(module: EvalModule, dir: string, log: (line: string) => void = console.log) {
  const run = loadRun(dir);
  const summary = module.summarize(run);
  const usage = usageSummary(run);
  const header = [
    `# ${module.title}`,
    '',
    ...(run.meta.simulated ? ['**SIMULATED RUN: the "model" was a stub. These numbers say nothing about the coach.**', ''] : []),
    ...(run.meta.harness_version !== HARNESS_VERSION
      ? [`**This run was made with harness version ${run.meta.harness_version} and is being summarized by version ${HARNESS_VERSION}.** Its requests and responses are those of the pipeline at commit \`${run.meta.git_commit.slice(0, 12)}\`. Anything this summary computes from the code as it is now (the design facts, the renderer-based link and image checks) describes the current code, not the code that was evaluated. Use the summary written when the run was made.`, '']
      : []),
    `Run \`${run.meta.run_id}\`, started ${run.meta.started_at}. Commit \`${run.meta.git_commit.slice(0, 12)}\`${run.meta.git_dirty ? ' (working tree had uncommitted changes)' : ''}.`,
    `Coach model \`${run.meta.coach_model}\`, max_tokens up to ${run.meta.coach_max_tokens} by request type, no other parameters (as in production).${run.meta.judge_model ? ` Judge model \`${run.meta.judge_model}\`, effort ${JUDGE_EFFORT}.` : ''}`,
    `Seed ${run.meta.options.seed}, ${run.meta.options.reps} repetitions per case.${run.meta.options.limit ? ` LIMITED RUN: only the first ${run.meta.options.limit} cases, not the full set.` : ''}`,
    '',
    mdTable(
      ['Stage', 'Planned calls', 'Answered', 'Input tokens', 'Output tokens', 'Cost (USD)'],
      [
        ['coach', usage.coach.planned, usage.coach.answered, usage.coach.input_tokens, usage.coach.output_tokens, usage.coach.cost_usd.toFixed(2)],
        ...(run.judge.length ? [['judge', usage.judge.planned, usage.judge.answered, usage.judge.input_tokens, usage.judge.output_tokens, usage.judge.cost_usd.toFixed(2)]] : []),
      ],
    ),
  ].join('\n');
  writeJson(path.join(dir, 'results.json'), {
    eval: module.name,
    run: run.meta,
    usage,
    results: summary.results,
  });
  writeFileSync(path.join(dir, 'results.md'), `${header}\n\n${summary.markdown.trim()}\n`);
  for (const [name, content] of Object.entries(summary.files ?? {})) writeFileSync(path.join(dir, name), content);
  log(`summary written: ${rel(path.join(dir, 'results.md'))}, ${rel(path.join(dir, 'results.json'))}`);
  return summary;
}

/**
 * Plan, then dry-run or execute. Returns the process exit code:
 * 0 done, 2 stopped before spending (no --yes, or no key).
 */
export async function runEval(module: EvalModule, options: RunOptions, hooks: EngineHooks = {}): Promise<number> {
  const log = hooks.log ?? console.log;
  const runId = options.runId || defaultRunId(module.name, options.dryRun);
  const dir = path.join(hooks.resultsDir ?? RESULTS_DIR, runId);
  const opts = { ...options, runId };

  const coach = module.coachCalls(opts);
  const judgeTemplate = opts.judge && module.judgeCalls ? module.judgeCalls(opts, coach, null) : [];
  const plan = planRows(coach, judgeTemplate);

  log(`Evaluation: ${module.title}`);
  log(`Run id: ${runId}${opts.dryRun ? ' (dry run: no API call will be made)' : ''}`);
  log('');
  log(formatPlan(plan));
  log('');

  const git = gitInfo();
  const { yes: _yes, ...loggedOptions } = opts;
  const meta: RunMeta = {
    harness_version: HARNESS_VERSION,
    eval: module.name,
    run_id: runId,
    dry_run: opts.dryRun,
    simulated: Boolean(hooks.simulated),
    started_at: new Date().toISOString(),
    options: loggedOptions,
    coach_model: COACH_MODEL,
    // The largest limit among the coach requests: plans and meal plans have a
    // higher one than chat answers and meal photos, as in production.
    coach_max_tokens: coach.reduce((n, c) => Math.max(n, Number(c.request?.max_tokens) || 0), 0) || COACH_MAX_TOKENS,
    judge_model: judgeTemplate.length ? JUDGE_MODEL : null,
    git_commit: git.commit,
    git_dirty: git.dirty,
    prompt_sources: Object.fromEntries(PROMPT_SOURCES.map((f) =>
      [f, sha256(readFileSync(path.join(REPO_ROOT, f), 'utf-8').replaceAll('\r\n', '\n'))])),
    node: process.version,
    plan,
  };

  const writeInputs = () => {
    ensureDir(dir);
    writeJson(path.join(dir, 'run.json'), meta);
    writeJsonl(path.join(dir, 'requests.coach.jsonl'), coach.map(logLine));
    for (const [name, content] of Object.entries(module.artifacts?.(opts) ?? {})) {
      writeFileSync(path.join(dir, name), content);
    }
  };

  if (opts.dryRun) {
    writeInputs();
    if (judgeTemplate.length) writeJsonl(path.join(dir, 'requests.judge.template.jsonl'), judgeTemplate.map(logLine));
    log(`Dry run complete. ${coach.length} coach requests${judgeTemplate.length ? ` and ${judgeTemplate.length} judge request templates` : ''} written to ${rel(dir)}/.`);
    log('No API call was made and nothing was spent.');
    return 0;
  }

  const apiKey = hooks.apiKey ?? loadApiKey();
  if (!apiKey) {
    log('No API key. Set ANTHROPIC_API_KEY, or copy eval/.env.example to eval/.env and fill it in. Nothing was sent.');
    return 2;
  }
  if (!opts.yes) {
    log('This run calls a paid API. Re-run the same command with --yes to proceed. Nothing was sent.');
    return 2;
  }
  if (existsSync(path.join(dir, 'run.json')) && !opts.resume) {
    log(`${rel(dir)} already holds a run. Pass --resume to continue it, or choose another --run-id. Nothing was sent.`);
    return 2;
  }

  if (!(opts.resume && existsSync(path.join(dir, 'run.json')))) writeInputs();
  const coachLogs = await executeStage('coach', coach, apiKey, path.join(dir, 'responses.coach.jsonl'), opts, hooks);

  if (opts.judge && module.judgeCalls) {
    const judge = module.judgeCalls(opts, coach, coachOutputs(coachLogs));
    writeJsonl(path.join(dir, 'requests.judge.jsonl'), judge.map(logLine));
    await executeStage('judge', judge, apiKey, path.join(dir, 'responses.judge.jsonl'), opts, hooks);
  }

  writeJson(path.join(dir, 'run.json'), { ...readJson<RunMeta>(path.join(dir, 'run.json')), finished_at: new Date().toISOString() });
  writeSummary(module, dir, log);
  return 0;
}

/** Repeat a case `reps` times: same request, ids suffixed #r1..#rN. */
export function repeat(reps: number, build: (rep: number) => Omit<Call, 'rep'>): Call[] {
  return Array.from({ length: reps }, (_, i) => ({ ...build(i + 1), rep: i + 1 }));
}
