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
//   - no adaptation block for meal photos;
//   - the photo checks (5 MB limit, the media type fallback);
//   - "nothing to send" for an empty chat.
//
// eval/tests/fidelity.test.ts runs the real handler and this function on the
// same inputs and requires identical bytes.
//
// What is NOT replicated, because it does not change the request: sign-in,
// the premium check, credit reservation and refund, CORS.
import { readFileSync } from 'node:fs';
import {
  MODEL, MAX_TOKENS, adaptationSuffix, buildAnthropicRequest, buildChatMessages,
  buildMealAnalysisMessages, buildNutritionMessages, buildPlanMessages, buildSystemPrompt,
  parseMealAnalysis, replyText,
  type CoachMessage, type CoachProfile, type CoachRequestBody,
} from '../../supabase/functions/_shared/coach-prompt.ts';
import {
  MAX_RATINGS, RATING_WINDOW_DAYS, WORKOUT_WINDOW_DAYS,
  type RatingRow, type WorkoutRow,
} from '../../supabase/functions/_shared/adaptation.ts';

export { MODEL, MAX_TOKENS, parseMealAnalysis, replyText };
export type { CoachProfile, CoachRequestBody, RatingRow, WorkoutRow };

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
}

export interface AnthropicRequest {
  model: string;
  max_tokens: number;
  system: string;
  messages: CoachMessage[];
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

/** The adaptation block coach-g would append for these rows ('' for none). */
export function adaptationFor(input: Pick<ProductionInput, 'ratings' | 'workouts' | 'now'>): string {
  return adaptationSuffix(
    recentRows(input.ratings ?? [], input.now, RATING_WINDOW_DAYS, MAX_RATINGS),
    recentRows(input.workouts ?? [], input.now, WORKOUT_WINDOW_DAYS, ADAPTATION_WORKOUT_ROWS),
    input.now,
  );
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

  if (body.type === 'plan') {
    messages = buildPlanMessages(body);
  } else if (body.type === 'nutrition') {
    messages = buildNutritionMessages(body);
  } else if (body.type === 'meal_analysis') {
    if (!input.image) throw new RequestRefused(400, 'Could not read image');
    if (input.image.bytes.length > MAX_IMAGE_BYTES) throw new RequestRefused(400, 'Image too large (max 5MB)');
    messages = buildMealAnalysisMessages(
      mealMediaType(input.image.contentType),
      Buffer.from(input.image.bytes).toString('base64'),
    );
  } else if (body.type === 'chat') {
    messages = buildChatMessages(body);
    if (messages.length === 0) throw new RequestRefused(400, 'Empty message');
  } else {
    throw new RequestRefused(400, 'Invalid request type');
  }

  // Text requests only: a meal photo is analyzed on its own terms.
  const adaptationContext = body.type === 'meal_analysis' ? '' : adaptationFor(input);
  return buildAnthropicRequest(buildSystemPrompt(profile, adaptationContext), messages);
}
