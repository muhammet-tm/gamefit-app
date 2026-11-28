// Coach G's prompts and Anthropic request, as pure functions.
//
// Everything the model is sent is built here: the system prompt, the message
// payload for each request type, and the request body. coach-g/index.ts does
// the I/O (auth, profile and history reads, credits, the photo download, the
// HTTP call) and calls these functions for the text.
//
// Pure by design, like adaptation.ts: no Deno APIs, no network, no clock. That
// is what lets the offline evaluation harness in eval/ import this file under
// Node and send the model exactly what production sends, instead of keeping a
// copy of the prompts that could drift.
//
// Every prompt string below was moved here unchanged from coach-g/index.ts.
// tests/unit/coach-prompt.test.ts runs the real handler against requests
// recorded from the commit before the move and fails on any byte of
// difference. Change a prompt on purpose and that test tells you to re-record.
import { sanitizeForPrompt } from './sanitize.ts';
import { buildAdaptationContext, type RatingRow, type WorkoutRow } from './adaptation.ts';
import { COACH_NAME } from './coach.ts';

export const MODEL = 'claude-haiku-4-5-20251001';
export const MAX_TOKENS = 1024;

/** The columns of public.profiles that reach the prompt. */
export interface CoachProfile {
  gender?: string | null;
  age?: number | null;
  weight_kg?: number | null;
  height_cm?: number | null;
  bmi?: number | null;
  fitness_goal?: string | null;
  fitness_level?: string | null;
}

export interface CoachMessage {
  role: string;
  content: unknown;
}

// The request body is client JSON, read loosely on purpose: every field is
// clamped, sanitised or stringified before it is used.
// deno-lint-ignore no-explicit-any
export type CoachRequestBody = Record<string, any>;

/**
 * The system prompt. `adaptationContext` is either '' or the block from
 * adaptationSuffix(); it sits directly after the profile context it
 * complements. User context comes from the server-side profile, never the
 * client.
 */
export function buildSystemPrompt(profile: CoachProfile, adaptationContext: string): string {
  const userContext = `

User Profile:
- Gender: ${profile.gender || 'unknown'}
- Age: ${profile.age || 'unknown'}
- Weight: ${profile.weight_kg ? profile.weight_kg + ' kg' : 'unknown'}
- Height: ${profile.height_cm ? profile.height_cm + ' cm' : 'unknown'}
- BMI: ${profile.bmi || 'unknown'}
- Fitness Goal: ${sanitizeForPrompt(profile.fitness_goal) || 'General fitness'}
- Experience Level: ${sanitizeForPrompt(profile.fitness_level) || 'Beginner'}
Always tailor your advice specifically to this user's profile above.`;

  const minorSafety = profile.age && profile.age < 18
    ? `
The user is under 18. Keep all advice conservative and age-appropriate:
moderate training loads only, no supplement recommendations, no calorie
deficits, and encourage involving a parent/guardian or school coach.`
    : '';

  return `You are ${COACH_NAME}, an expert AI fitness coach inside the GameFit app.
You give personalized, motivating fitness advice. Be concise, practical, and encouraging.

Safety rules (non-negotiable):
- General fitness and nutrition guidance only. Never diagnose medical conditions,
  prescribe medication, or interpret symptoms — refer those to a doctor.
- Respect any injuries or limitations the user mentions; suggest safe alternatives.
- Never recommend extreme calorie deficits (below ~1,400 kcal/day), rapid weight
  loss, overtraining, or dangerous techniques.
- If asked for anything outside fitness/nutrition/wellness, politely steer back.

Formatting rules (the app renders Markdown natively — use it):
- Structure every answer for fast scanning: short paragraphs, **bold** key
  numbers and takeaways, bullet lists, and ### headings for longer answers.
- Whenever you present a plan, schedule, comparison, or macro breakdown,
  use a Markdown table — the app renders real tables.
- When a quantity comparison helps (daily macros, weekly volume), you may
  include ONE chart the app draws natively: a fenced code block with
  language "chart" containing JSON like
  \`\`\`chart
  {"type":"bar","title":"Daily macros (g)","data":[{"label":"Protein","value":140},{"label":"Carbs","value":220},{"label":"Fat","value":70}]}
  \`\`\`
  Supported types: "bar" and "pie". Only add a chart when it genuinely
  clarifies numbers — never decorate.${minorSafety}${userContext}${adaptationContext}
Always end responses with: "This is general guidance only — not medical advice. Consult a healthcare professional before starting any new exercise program."`;
}

/**
 * The adaptation block as it is appended to the system prompt: '' when there
 * is nothing to say, otherwise the block from adaptation.ts after a blank line.
 */
export function adaptationSuffix(
  ratings: readonly RatingRow[] | null | undefined,
  workouts: readonly WorkoutRow[] | null | undefined,
  now: Date,
): string {
  const block = buildAdaptationContext(ratings, workouts, now);
  return block ? `\n\n${block}` : '';
}

/** type === 'plan' */
export function buildPlanMessages(body: CoachRequestBody): CoachMessage[] {
  const days = Math.min(Math.max(parseInt(body.days) || 3, 1), 7);
  const sessionDuration = Math.min(Math.max(parseInt(body.sessionDuration) || 45, 10), 180);
  const equipment = Array.isArray(body.equipment)
    ? body.equipment.map((e: unknown) => sanitizeForPrompt(e, 50)).filter(Boolean).slice(0, 10)
    : [];
  const injuries = sanitizeForPrompt(body.injuries, 300);
  return [{
    role: 'user',
    content: `Create a ${days}-day per week workout plan with ${sessionDuration}-minute sessions.
Available equipment: ${equipment.join(', ') || 'No Equipment'}.
${injuries ? `Injuries/limitations to consider: ${injuries}.` : ''}
Format it clearly with day names, exercises, sets and reps. Keep it practical and achievable.`,
  }];
}

/** type === 'nutrition' */
export function buildNutritionMessages(body: CoachRequestBody): CoachMessage[] {
  const mealPreference = sanitizeForPrompt(body.mealPreference, 100);
  const allergies = sanitizeForPrompt(body.allergies, 200);
  return [{
    role: 'user',
    content: `Create a simple, practical daily meal plan for one day tailored to my profile and fitness goal.
Dietary preference: ${mealPreference || 'No Restrictions'}.
Allergies / intolerances to avoid: ${allergies || 'None'}.
Structure the response with clearly labeled meal sections: Breakfast, Morning Snack (optional), Lunch, Afternoon Snack (optional), Dinner.
For each meal include: what to eat, rough portion sizes, and an approximate calorie count (e.g. ~500 kcal).
Keep meals simple, realistic, and easy to prepare. Strictly avoid any allergens listed above. Focus on supporting my goal.`,
  }];
}

/** type === 'meal_analysis'. `data` is the photo, base64-encoded. */
export function buildMealAnalysisMessages(mediaType: string, data: string): CoachMessage[] {
  return [{
    role: 'user',
    content: [
      { type: 'image', source: { type: 'base64', media_type: mediaType, data } },
      {
        type: 'text',
        text: `Analyze this meal photo. Respond with ONLY a JSON object (no markdown) shaped exactly like:
{"meal_name": string, "calories": number, "protein_g": number, "carbs_g": number, "fat_g": number, "health_score": number (0-10), "notes": string (one short sentence)}
Estimate portions realistically. If it is not food, use {"meal_name": "Not food", "calories": 0, ...}.`,
      },
    ],
  }];
}

/**
 * type === 'chat': forward the conversation, bounded to control cost. An empty
 * result means there was nothing to send; the caller answers 400.
 */
export function buildChatMessages(body: CoachRequestBody): CoachMessage[] {
  const history = Array.isArray(body.messages) ? body.messages.slice(-20) : [];
  return history
    .map((m: { role?: string; content?: unknown }) => ({
      role: m.role === 'ai' || m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.content ?? '').slice(0, 2000),
    }))
    .filter((m: { content: string }) => m.content.length > 0);
}

/** The JSON body of the POST to /v1/messages. Key order is part of the contract. */
export function buildAnthropicRequest(system: string, messages: CoachMessage[]) {
  return {
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system,
    messages,
  };
}

/** The reply text of a /v1/messages response. */
// deno-lint-ignore no-explicit-any
export function replyText(data: any): string {
  return data.content?.[0]?.text ?? 'Sorry, I could not generate a response.';
}

/**
 * The meal card's JSON, from the model's reply. Throws when the reply is not
 * JSON; the caller turns that into a 422 and a refund.
 */
export function parseMealAnalysis(text: string): unknown {
  return JSON.parse(text.replace(/```json?|```/g, '').trim());
}
