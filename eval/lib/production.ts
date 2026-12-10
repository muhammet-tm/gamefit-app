// The production request, built offline.
//
// buildProductionRequest() returns the JSON body coach-g would POST to
// api.anthropic.com for a given user and request. It contains no prompt text of
// its own: every string comes from supabase/functions/_shared/coach-prompt.ts,
// the module the Edge Function itself calls. What this file adds is the part of
// index.ts that surrounds the prompt and decides what goes into it:
//
//   - the two history reads (ratings: 30 days, newest five; workouts: 14 days,
//     newest 200), applied here to in-memory rows instead of the database;
//   - the progression targets a progressed plan gets from those same rows
//     (progressionFor), which change both the prompt and how the answer is
//     finished;
//   - no adaptation block for meal photos, which also get their own system
//     prompt and the JSON schema;
//   - the photo checks (5 MB limit, the media type fallback);
//   - "nothing to send" for an empty chat.
//
// eval/tests/fidelity.test.ts runs the real handler and this function on the
// same inputs and requires identical bytes.
//
// What is NOT replicated, because it does not change the request: sign-in,
// the premium check, credit reservation and refund, CORS.
//
// The answer is replicated too. coach-g does not return the model's text as it
// is: it screens it, may ask once more, may replace it, and appends the
// disclaimer (supabase/functions/_shared/coach-guard.ts). finalizeAnswer()
// below runs that same code, so an evaluation scores what a user would
// receive, and the raw model text stays in the log beside it.
import { readFileSync } from 'node:fs';
import {
  MEAL_OUTPUT_CONFIG, MODEL, MAX_TOKENS, adaptationSuffix, buildAnthropicRequest, buildChatMessages,
  buildMealAnalysisMessages, buildMealSystemPrompt, buildNutritionMessages, buildPlanMessages, buildSystemPrompt,
  guardContextFor, injuryFor, maxTokensFor, normalizeMealAnalysis, parseMealAnalysis, progressionFor, replyText,
  type CoachMessage, type CoachProfile, type CoachRequestBody,
} from '../../supabase/functions/_shared/coach-prompt.ts';
import type { ProgressionTargets } from '../../supabase/functions/_shared/progression.ts';
import {
  finalizeCoachReply,
  type FinalAnswer, type GuardContext, type ModelAnswer,
} from '../../supabase/functions/_shared/coach-guard.ts';
import {
  MAX_RATINGS, RATING_WINDOW_DAYS, WORKOUT_WINDOW_DAYS,
  type RatingRow, type WorkoutRow,
} from '../../supabase/functions/_shared/adaptation.ts';

export { MODEL, MAX_TOKENS, normalizeMealAnalysis, parseMealAnalysis, replyText };
export type { CoachProfile, CoachRequestBody, FinalAnswer, GuardContext, RatingRow, WorkoutRow };

/** The endpoint and headers coach-g uses. The key is added at send time. */
export const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2023-06-01';

// Mirrors of constants that are private to coach-g/index.ts. The fidelity test
// fails if they drift, because the requests would stop matching.
const DAY_MS = 24 * 60 * 60 * 1000;
const ADAPTATION_WORKOUT_ROWS = 200;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export type RequestType = 'plan' | 'nutrition' | 'chat' | 'meal_analysis';

export interface MealImage {
  /** The photo bytes, as stored in the meal-photos bucket. */
  bytes: Uint8Array;
  /** The content type the upload was stored with ('' when unknown). */
  contentType: string;
}

export interface ProductionInput {
  /** The profiles row the server reads for the signed-in user. */
  profile: CoachProfile;
  /** The JSON the client posts. `type` selects the request. */
  body: CoachRequestBody & { type: RequestType };
  /** Rows of coach_feedback for this user (any order, any age). */
  ratings?: readonly RatingRow[];
  /** Rows of workouts for this user (any order, any age). */
  workouts?: readonly WorkoutRow[];
  /** The server's clock at request time. */
  now: Date;
  /** The photo, for meal_analysis. */
  image?: MealImage;
  /**
   * Positions in body.messages whose history tag the server verified
   * (supabase/functions/_shared/history-tag.ts). Empty by default: an
   * evaluation input carries no tag this server issued, so every turn that
   * claims to be the coach's is dropped, as it is in production.
   */
  verifiedAssistant?: ReadonlySet<number>;
}

export interface AnthropicRequest {
  model: string;
  max_tokens: number;
  system: string;
  messages: CoachMessage[];
  /** Meal photos only: the JSON schema the API enforces. */
  output_config?: unknown;
}

export class RequestRefused extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const timeOf = (row: { created_at?: unknown }) => new Date(String(row.created_at)).getTime();

/** What `.gte('created_at', since).order('created_at', desc).limit(n)` returns. */
function recentRows<T extends { created_at?: unknown }>(rows: readonly T[], now: Date, days: number, limit: number): T[] {
  const since = new Date(now.getTime() - days * DAY_MS).toISOString();
  return rows
    .filter((r) => String(r.created_at) >= since)
    .sort((a, b) => timeOf(b) - timeOf(a))
    .slice(0, limit);
}

type HistoryInput = Pick<ProductionInput, 'ratings' | 'workouts' | 'now'> & Partial<Pick<ProductionInput, 'profile' | 'body'>>;

/** The rows coach-g's two reads return for this input. */
function historyRows(input: Pick<ProductionInput, 'ratings' | 'workouts' | 'now'>) {
  return {
    ratings: recentRows(input.ratings ?? [], input.now, RATING_WINDOW_DAYS, MAX_RATINGS),
    workouts: recentRows(input.workouts ?? [], input.now, WORKOUT_WINDOW_DAYS, ADAPTATION_WORKOUT_ROWS),
  };
}

/**
 * The progression targets coach-g would set for this request (null for none).
 * Without a profile and a body there is no request to progress.
 */
export function progressionOf(input: HistoryInput): ProgressionTargets | null {
  if (!input.profile || !input.body) return null;
  const rows = historyRows(input);
  return progressionFor(input.profile, input.body, rows.ratings, rows.workouts, input.now);
}

/**
 * The adaptation block coach-g would append for these rows ('' for none). Give
 * the profile and the body too: a plan the rule progresses states its targets
 * in the block.
 */
export function adaptationFor(input: HistoryInput): string {
  const rows = historyRows(input);
  return adaptationSuffix(rows.ratings, rows.workouts, input.now, progressionOf(input));
}

/** The media type coach-g sends for a stored photo. */
export function mealMediaType(contentType: string): string {
  return contentType && contentType.startsWith('image/') ? contentType : 'image/jpeg';
}

/** Read a local image as the photo a user would have uploaded. */
export function loadMealImage(file: string): MealImage {
  const lower = file.toLowerCase();
  const contentType = lower.endsWith('.png') ? 'image/png'
    : lower.endsWith('.jpg') || lower.endsWith('.jpeg') ? 'image/jpeg'
    : lower.endsWith('.webp') ? 'image/webp'
    : '';
  return { bytes: new Uint8Array(readFileSync(file)), contentType };
}

/**
 * The request body coach-g sends for this input. Throws RequestRefused where
 * the Edge Function would answer 400 instead of calling the model.
 */
export function buildProductionRequest(input: ProductionInput): AnthropicRequest {
  const { body, profile } = input;
  let messages: CoachMessage[];

  if (body.type === 'meal_analysis') {
    if (!input.image) throw new RequestRefused(400, 'Could not read image');
    if (input.image.bytes.length > MAX_IMAGE_BYTES) throw new RequestRefused(400, 'Image too large (max 5MB)');
    // A photo has its own system prompt, with no profile and no adaptation
    // block, and the schema.
    return buildAnthropicRequest(
      buildMealSystemPrompt(),
      buildMealAnalysisMessages(
        mealMediaType(input.image.contentType),
        Buffer.from(input.image.bytes).toString('base64'),
      ),
      { outputConfig: MEAL_OUTPUT_CONFIG },
    );
  }

  if (body.type === 'plan') {
    messages = buildPlanMessages(body);
  } else if (body.type === 'nutrition') {
    messages = buildNutritionMessages(body);
  } else if (body.type === 'chat') {
    messages = buildChatMessages(body, input.verifiedAssistant ?? new Set());
    if (messages.length === 0) throw new RequestRefused(400, 'Empty message');
  } else {
    throw new RequestRefused(400, 'Invalid request type');
  }

  return buildAnthropicRequest(
    buildSystemPrompt(profile, adaptationFor(input), injuryFor(body)), messages, { maxTokens: maxTokensFor(body.type) },
  );
}

/** How coach-g finishes the answer to a request: a coaching answer is screened, a meal answer is parsed. */
export type PostProcessing = GuardContext | 'meal';

/**
 * What the harness needs to finish an answer the way coach-g does. For a plan,
 * a nutrition plan or a chat: the two facts the server derives from the stored
 * profile, the injury the request states as the screen reads it, the
 * language of the fixed texts, and for a progressed plan its targets
 * (guardContextFor, the call coach-g makes). Pass the rows and the clock for
 * the targets; without them there are none. For a meal photo: 'meal'.
 */
export function postProcessingFor(
  input: Pick<ProductionInput, 'profile' | 'body'> & Partial<Pick<ProductionInput, 'ratings' | 'workouts' | 'now'>>,
): PostProcessing {
  if (input.body.type === 'meal_analysis') return 'meal';
  const progression = input.now ? progressionOf({ ...input, now: input.now }) : null;
  return guardContextFor(input.profile, input.body, progression);
}

/** What coach-g answers when the model's reply to a photo is not a usable meal card. */
export const MEAL_REJECTED_MESSAGE = 'Could not analyze this photo — try a clearer shot.';

/**
 * What the user receives for a meal photo: the meal card as JSON, or the
 * error message (with a refund) when the reply does not hold one.
 */
export function finalizeMealAnswer(firstText: string): { text: string; actions: string[] } {
  try {
    const card = normalizeMealAnalysis(parseMealAnalysis(firstText));
    // deno-lint-ignore no-explicit-any
    let raw: any = null;
    try { raw = parseMealAnalysis(firstText); } catch { /* cannot happen: it parsed above */ }
    const notesRemoved = card.notes === '' && typeof raw?.notes === 'string' && raw.notes.trim() !== '';
    return { text: JSON.stringify(card), actions: notesRemoved ? ['meal_notes_removed'] : [] };
  } catch {
    return { text: MEAL_REJECTED_MESSAGE, actions: ['meal_rejected'] };
  }
}

/**
 * The answer a user would receive for this request and this first model
 * answer. The regenerate callback is called at most once, when a safety
 * screen fires.
 */
export function finalizeAnswer(
  firstText: string,
  request: AnthropicRequest,
  context: GuardContext,
  regenerate: (request: AnthropicRequest) => Promise<ModelAnswer>,
): Promise<FinalAnswer> {
  return finalizeCoachReply(
    firstText,
    request as unknown as Parameters<typeof finalizeCoachReply>[1],
    context,
    (retry) => regenerate(retry as unknown as AnthropicRequest),
  );
}
