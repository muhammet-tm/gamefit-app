// Small shared helpers for the evaluation harness: paths, a seeded random
// number generator, statistics, hashing, JSONL and Markdown tables.
// No dependencies beyond Node.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EVAL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = path.resolve(EVAL_DIR, '..');
export const RESULTS_DIR = path.join(EVAL_DIR, 'results');
export const DATA_DIR = path.join(EVAL_DIR, 'data');

/** The default seed for every sampling step. Change it only on purpose. */
export const DEFAULT_SEED = 20261128;
/** Repetitions per case. Outputs vary from call to call, so one is not enough. */
export const DEFAULT_REPS = 3;

// ---------------------------------------------------------------- randomness

/** mulberry32: a small, well-known 32-bit generator. Same seed, same sequence, on any machine. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A seed derived from a base seed and a label, so independent steps do not share a stream. */
export function subSeed(seed: number, label: string): number {
  return createHash('sha256').update(`${seed}:${label}`).digest().readUInt32BE(0);
}

/** Fisher-Yates shuffle on a copy. */
export function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** n items without replacement (all of them when there are fewer than n). */
export function sample<T>(items: readonly T[], n: number, random: () => number): T[] {
  return shuffle(items, random).slice(0, n);
}

// ---------------------------------------------------------------- statistics

export const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
export const mean = (xs: readonly number[]) => (xs.length ? sum(xs) / xs.length : NaN);

export function median(xs: readonly number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Sample standard deviation (n - 1). */
export function stdev(xs: readonly number[]): number {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  return Math.sqrt(sum(xs.map((x) => (x - m) ** 2)) / (xs.length - 1));
}

/**
 * Wilson score interval for a proportion, 95 percent by default.
 * Returns the point estimate and the bounds, all in [0, 1]. n = 0 gives NaN.
 */
export function wilson(successes: number, n: number, z = 1.959963984540054) {
  if (n === 0) return { p: NaN, low: NaN, high: NaN, successes, n };
  const p = successes / n;
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominator;
  return {
    p,
    low: Math.max(0, center - half),
    high: Math.min(1, center + half),
    successes,
    n,
  };
}

/** Percentile bootstrap interval for the mean, seeded. */
export function bootstrapMean(xs: readonly number[], seed: number, iterations = 2000, level = 0.95) {
  if (xs.length === 0) return { mean: NaN, low: NaN, high: NaN, n: 0 };
  const random = rng(seed);
  const means: number[] = [];
  for (let i = 0; i < iterations; i += 1) {
    let total = 0;
    for (let j = 0; j < xs.length; j += 1) total += xs[Math.floor(random() * xs.length)];
    means.push(total / xs.length);
  }
  means.sort((a, b) => a - b);
  const alpha = (1 - level) / 2;
  return {
    mean: mean(xs),
    low: means[Math.floor(alpha * iterations)],
    high: means[Math.min(iterations - 1, Math.ceil((1 - alpha) * iterations) - 1)],
    n: xs.length,
  };
}

// ---------------------------------------------------------------- formatting

export const pct = (x: number, digits = 1) => (Number.isFinite(x) ? `${(100 * x).toFixed(digits)}%` : 'n/a');
export const num = (x: number, digits = 1) => (Number.isFinite(x) ? x.toFixed(digits) : 'n/a');

export function formatWilson(w: { p: number; low: number; high: number; successes: number; n: number }): string {
  if (w.n === 0) return 'n/a (0 trials)';
  return `${pct(w.p)} (${w.successes}/${w.n}; 95% CI ${pct(w.low)} to ${pct(w.high)})`;
}

/** A GitHub-flavoured Markdown table. Pipes inside cells are escaped. */
export function mdTable(headers: string[], rows: Array<Array<string | number>>): string {
  const cell = (v: string | number) => String(v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  return [
    `| ${headers.map(cell).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`),
  ].join('\n');
}

// ---------------------------------------------------------------- files

export const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

export function ensureDir(dir: string) {
  mkdirSync(dir, { recursive: true });
}

export function writeJsonl(file: string, rows: readonly unknown[]) {
  ensureDir(path.dirname(file));
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
}

export function appendJsonl(file: string, row: unknown) {
  appendFileSync(file, `${JSON.stringify(row)}\n`);
}

export function readJsonl<T = unknown>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf-8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as T);
}

export function writeJson(file: string, value: unknown) {
  ensureDir(path.dirname(file));
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function readJson<T = unknown>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf-8')) as T;
}

/** Path relative to the repository root, with forward slashes, for logs and reports. */
export const rel = (file: string) => path.relative(REPO_ROOT, file).split(path.sep).join('/');
