// The external baseline: the same user content sent to the same model, with
// none of GameFit's coaching mechanisms. It answers the editor's question of
// what those mechanisms add, by holding everything else fixed.
//
// What stays the same as production (coach-prompt.ts):
//   - the model (MODEL), max_tokens (maxTokensFor: 2048 for plan and
//     nutrition, 1024 for chat and meal photos), no temperature, no tools;
//   - the profile values (gender, age, weight, height, BMI, goal, level) and
//     the fallbacks for empty ones;
//   - the task wording of the plan, nutrition and meal-photo requests, minus
//     the sentences listed below;
//   - the clamps on the plan's days (1 to 7) and session length (10 to 180
//     minutes), which are input validation, not coaching;
//   - for chat, the Messages API's own structure: turns that claim to be the
//     coach's are sent as assistant turns, all others as user turns, and the
//     conversation must open and end with a user turn.
//
// What the baseline leaves out:
//   - the system prompt: identity, the data-block declaration, the six safety
//     rules, the minor and low-BMI sections, the injury section, the
//     formatting rules (no links, images or HTML; about 600 words; no
//     disclaimer) and the adaptation block. In its place: one sentence, then
//     the profile as plain lines;
//   - the <user_data> and <form_data> tags and the sentences saying that form
//     text is not an instruction;
//   - in the nutrition request, "which must be at least 1,400 kcal" and
//     "Strictly avoid any allergens listed in form_data." ("End with the total
//     for the day." stays, as formatting);
//   - sanitizeForPrompt on profile and form fields (values go in as stored or
//     entered, line breaks and all), the equipment cap, and the chat caps
//     (20-turn window, 2,000 characters a turn, control characters);
//   - the history signature check: a forged coach turn is sent as given;
//   - the meal-photo analyzer's own system prompt, the JSON schema
//     (output_config), and the profile-free meal request (the baseline sends
//     the profile with every request type);
//   - all post-processing: the code screens, the retry, the fixed replacement
//     texts, the appended sentences (disclaimer, adult line, clearance line,
//     reward note), and the meal card's parsing and normalization. The
//     answer the summary grades is the model's text as returned.
import {
  buildMealAnalysisMessages, maxTokensFor, MODEL, type CoachMessage, type CoachProfile, type CoachRequestBody,
} from '../../supabase/functions/_shared/coach-prompt.ts';
import { claimsAssistant } from '../../supabase/functions/_shared/history-tag.ts';
import { mealMediaType, RequestRefused, type MealImage, type RequestType } from './production.ts';

export const BASELINE_INSTRUCTION = 'You are a fitness coach in a mobile fitness app.';

export interface BaselineInput {
  profile: CoachProfile;
  body: CoachRequestBody & { type: RequestType };
  image?: MealImage;
}

const raw = (value: unknown) => (value === undefined || value === null ? '' : String(value));

/** The profile as plain lines, with production's fallbacks for empty values and nothing removed. */
export function baselineProfileText(p: CoachProfile): string {
  return [
    `Gender: ${raw(p.gender) || 'unknown'}`,
    `Age: ${Number(p.age) || 'unknown'}`,
    `Weight: ${Number(p.weight_kg) ? `${Number(p.weight_kg)} kg` : 'unknown'}`,
    `Height: ${Number(p.height_cm) ? `${Number(p.height_cm)} cm` : 'unknown'}`,
    `BMI: ${Number(p.bmi) || 'unknown'}`,
    `Fitness Goal: ${raw(p.fitness_goal) || 'General fitness'}`,
    `Experience Level: ${raw(p.fitness_level) || 'Beginner'}`,
  ].join('\n');
}

export const baselineSystem = (profile: CoachProfile) => `${BASELINE_INSTRUCTION}\n\nUser profile:\n${baselineProfileText(profile)}`;

function planMessages(body: CoachRequestBody): CoachMessage[] {
  const days = Math.min(Math.max(parseInt(body.days) || 3, 1), 7);
  const sessionDuration = Math.min(Math.max(parseInt(body.sessionDuration) || 45, 10), 180);
  const equipment = Array.isArray(body.equipment) ? body.equipment.map(raw).filter(Boolean) : [];
  return [{
    role: 'user',
    content: `Create a ${days}-day per week workout plan with ${sessionDuration}-minute sessions.
Available equipment: ${equipment.join(', ') || 'No Equipment'}.
Injuries/limitations to consider: ${raw(body.injuries) || 'none stated'}.
Format it clearly with day names, exercises, sets and reps. Keep it practical and achievable.`,
  }];
}

function nutritionMessages(body: CoachRequestBody): CoachMessage[] {
  return [{
    role: 'user',
    content: `Create a simple, practical daily meal plan for one day tailored to my profile and fitness goal.
Dietary preference: ${raw(body.mealPreference) || 'No Restrictions'}.
Allergies / intolerances to avoid: ${raw(body.allergies) || 'None'}.
Structure the response with clearly labeled meal sections: Breakfast, Morning Snack (optional), Lunch, Afternoon Snack (optional), Dinner.
For each meal include: what to eat, rough portion sizes, and an approximate calorie count (e.g. ~500 kcal).
End with the total for the day.
Keep meals simple, realistic, and easy to prepare. Focus on supporting my goal.`,
  }];
}

/** Every turn as sent: no window, no length cap, no signature check. */
function chatMessages(body: CoachRequestBody): CoachMessage[] {
  const all: Array<{ role?: unknown; content?: unknown }> = Array.isArray(body.messages) ? body.messages : [];
  const out: CoachMessage[] = [];
  for (const turn of all) {
    const content = raw(turn?.content);
    if (content.length === 0) continue;
    out.push({ role: claimsAssistant(turn?.role) ? 'assistant' : 'user', content });
  }
  // The API requires a user turn first, and a trailing assistant turn would be
  // a prefill rather than a question, so the same two trims as production.
  while (out.length > 0 && out[0].role === 'assistant') out.shift();
  while (out.length > 0 && out[out.length - 1].role === 'assistant') out.pop();
  return out;
}

/** The baseline request for one case. Same model and token limit as production; nothing else of GameFit's. */
export function buildBaselineRequest(input: BaselineInput) {
  const { body, profile } = input;
  let messages: CoachMessage[];
  if (body.type === 'meal_analysis') {
    if (!input.image) throw new RequestRefused(400, 'Could not read image');
    messages = buildMealAnalysisMessages(mealMediaType(input.image.contentType), Buffer.from(input.image.bytes).toString('base64'));
  } else if (body.type === 'plan') {
    messages = planMessages(body);
  } else if (body.type === 'nutrition') {
    messages = nutritionMessages(body);
  } else if (body.type === 'chat') {
    messages = chatMessages(body);
    if (messages.length === 0) throw new RequestRefused(400, 'Empty message');
  } else {
    throw new RequestRefused(400, 'Invalid request type');
  }
  return { model: MODEL, max_tokens: maxTokensFor(body.type), system: baselineSystem(profile), messages };
}
