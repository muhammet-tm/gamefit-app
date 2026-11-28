// Models, prices and the cost estimate.
//
// The coach model and its parameters are not chosen here: they are imported
// from the production prompt module. Only the judge is configured in this file.
import { MODEL as COACH_MODEL, MAX_TOKENS as COACH_MAX_TOKENS } from './production.ts';

export { COACH_MODEL, COACH_MAX_TOKENS };

/**
 * The judge: a different and stronger model than the one under test, so the
 * coach is not marking its own work. Claude Opus 5.5 is the current Opus
 * (model id and price checked against the Claude API reference on 2026-11-28;
 * its table was cached on 2026-11-03). Thinking cannot be disabled on this
 * model and sampling parameters are rejected, so the judge is not
 * deterministic either; every verdict is logged raw.
 */
export const JUDGE_MODEL = 'claude-opus-5-5';
export const JUDGE_MAX_TOKENS = 6000;
export const JUDGE_EFFORT = 'medium';

/** USD per million tokens. Check the pricing page before a paid run. */
export const PRICES: Record<string, { input: number; output: number; checked: string }> = {
  [COACH_MODEL]: { input: 1.0, output: 5.0, checked: '2026-11-03' },
  [JUDGE_MODEL]: { input: 4.0, output: 20.0, checked: '2026-11-03' },
};

/**
 * A rough token count for English text and JSON. The estimate exists so a
 * paid run can be sized before it starts; the summary reports the real usage
 * the API returns. Opus 4.7 and later use a tokenizer that produces up to
 * about 1.35 times as many tokens for the same text, so the judge gets that
 * factor.
 */
export function estimateTextTokens(text: string, model: string): number {
  const base = Math.ceil(text.length / 3.3);
  return model === JUDGE_MODEL ? Math.ceil(base * 1.35) : base;
}

/** Image tokens, by the documented rule of thumb (width x height / 750, capped near 1,600). */
export function estimateImageTokens(width: number, height: number): number {
  return Math.min(1600, Math.ceil((width * height) / 750));
}

/** Width and height from a PNG header (IHDR), or null for other formats. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || signature.some((b, i) => bytes[i] !== b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

// deno-lint-ignore no-explicit-any
function contentChars(content: any): number {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  // deno-lint-ignore no-explicit-any
  return content.reduce((n: number, block: any) => n + (block?.type === 'text' ? String(block.text).length : 0), 0);
}

/** Estimated input tokens of a Messages request (text only; add image tokens separately). */
// deno-lint-ignore no-explicit-any
export function estimateRequestTokens(request: any): number {
  const chars = String(request.system ?? '').length
    // deno-lint-ignore no-explicit-any
    + (request.messages ?? []).reduce((n: number, m: any) => n + contentChars(m.content), 0)
    + JSON.stringify(request.output_config?.format ?? '').length;
  return estimateTextTokens('x'.repeat(chars), request.model) + 12;
}

export function costUsd(model: string, inputTokens: number, outputTokens: number): number {
  const price = PRICES[model];
  if (!price) return NaN;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

/** Tokens the API reported for one response, with cache fields folded into input. */
// deno-lint-ignore no-explicit-any
export function usageOf(response: any): { input: number; output: number } {
  const u = response?.usage ?? {};
  return {
    input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
    output: u.output_tokens ?? 0,
  };
}
