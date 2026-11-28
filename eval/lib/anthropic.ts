// The one place the harness talks to the Anthropic API.
//
// Raw fetch on purpose, not the SDK: coach-g calls the Messages API with a
// plain fetch, three headers and anthropic-version 2023-06-01. Sending the
// same bytes the same way is the point of the harness, and the fidelity test
// compares these headers with the ones the handler sends.
//
// The API key is read from the environment or from eval/.env (git-ignored),
// held in memory, sent in the x-api-key header and never printed or logged.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ANTHROPIC_URL, ANTHROPIC_VERSION } from './production.ts';
import { EVAL_DIR } from './util.ts';

export function requestHeaders(apiKey: string): Record<string, string> {
  return {
    'x-api-key': apiKey,
    'anthropic-version': ANTHROPIC_VERSION,
    'content-type': 'application/json',
  };
}

/**
 * The key from ANTHROPIC_API_KEY, else from eval/.env, else undefined.
 * eval/.env holds plain KEY=value lines; quotes around the value are removed.
 */
export function loadApiKey(): string | undefined {
  const fromEnv = process.env.ANTHROPIC_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  const file = path.join(EVAL_DIR, '.env');
  if (!existsSync(file)) return undefined;
  for (const line of readFileSync(file, 'utf-8').split(/\r?\n/)) {
    const match = line.match(/^\s*ANTHROPIC_API_KEY\s*=\s*(.*?)\s*$/);
    if (match) {
      const value = match[1].replace(/^(['"])(.*)\1$/, '$2').trim();
      if (value) return value;
    }
  }
  return undefined;
}

export interface CallResult {
  /** HTTP status of the last attempt, or 0 when no response was received. */
  status: number;
  /** Parsed response body of the last attempt (the Messages object, or the error document). */
  response: unknown;
  /** Attempts made, including the successful one. */
  attempts: number;
  latency_ms: number;
  /** Set when the call did not end in a 200. Never contains the key. */
  error?: string;
}

export interface CallOptions {
  maxAttempts?: number;
  timeoutMs?: number;
  /** Base delay for exponential backoff. */
  baseDelayMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const RETRYABLE = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * POST one Messages request. Retries rate limits, overload, server errors and
 * network failures with exponential backoff and jitter, honouring retry-after.
 * A 4xx that retrying cannot fix (400, 401, 403, 404, 413) is returned at once.
 */
export async function callMessages(apiKey: string, body: unknown, options: CallOptions = {}): Promise<CallResult> {
  const maxAttempts = options.maxAttempts ?? 6;
  const timeoutMs = options.timeoutMs ?? 180_000;
  const baseDelayMs = options.baseDelayMs ?? 1500;
  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const payload = JSON.stringify(body);
  const started = Date.now();
  let last: CallResult = { status: 0, response: null, attempts: 0, latency_ms: 0, error: 'not attempted' };

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let retryAfterMs = 0;
    try {
      const response = await doFetch(ANTHROPIC_URL, {
        method: 'POST',
        headers: requestHeaders(apiKey),
        body: payload,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { parsed = { unparsed_body: text.slice(0, 2000) }; }
      last = { status: response.status, response: parsed, attempts: attempt, latency_ms: Date.now() - started };
      if (response.status === 200) return last;
      last.error = `HTTP ${response.status}`;
      if (!RETRYABLE.has(response.status)) return last;
      const header = Number(response.headers.get('retry-after'));
      if (Number.isFinite(header) && header > 0) retryAfterMs = Math.min(header * 1000, 120_000);
    } catch (e) {
      // Name only: a fetch error message can quote request details.
      last = {
        status: 0, response: null, attempts: attempt, latency_ms: Date.now() - started,
        error: `network: ${(e as Error)?.name ?? 'error'}`,
      };
    }
    if (attempt < maxAttempts) {
      const backoff = baseDelayMs * 2 ** (attempt - 1);
      const jitter = backoff * (0.5 + Math.random() * 0.5);
      await sleep(Math.max(retryAfterMs, Math.min(jitter, 60_000)));
    }
  }
  return last;
}

/** Run tasks with at most `limit` in flight. Results keep the input order. */
export async function pool<T, R>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}
