// Coach G — the AI fitness coach.
// Server-side enforcement of the free-tier cap (10 requests/month), a
// fair-use daily ceiling for premium (a cost-abuse guard, not a product
// limit), premium verification against Stripe, prompt-injection
// sanitization, and age-appropriate safety behavior. The Anthropic key
// never leaves the server.
//
// What the model answers is not sent on as it is. The server checks it against
// the safety rules a string check can decide (the calorie floor, the under-18
// and low-BMI rules, claimed rewards), asks once more if one is broken, falls
// back to a fixed safe text if the second answer breaks one too, and appends
// the disclaimer itself (../_shared/coach-guard.ts). An "assistant" turn in the
// chat history is believed only with a tag this function issued
// (../_shared/history-tag.ts), and a meal photo is read only from the caller's
// own folder (../_shared/meal-path.ts).
//
// Plans, nutrition plans and chat answers are adapted to the user: their
// recent workouts and the difficulty ratings they gave earlier answers are
// read here, server-side, and summarised into the system prompt. The rule
// lives in ../_shared/adaptation.ts. When the rule progresses a plan (for an
// adult who states no injury), the same rows also set numeric targets the plan
// must meet (../_shared/progression.ts), and the answer is checked against
// them with the safety screens.
import Stripe from 'npm:stripe@14.21.0';
import {
  withCors, json, getUser, getProfile, serviceClient, verifyPremium,
} from '../_shared/helpers.ts';
import { MAX_RATINGS, RATING_WINDOW_DAYS, WORKOUT_WINDOW_DAYS } from '../_shared/adaptation.ts';
import { COACH_NAME } from '../_shared/coach.ts';
import { dubaiDate, dubaiMonth } from '../_shared/calendar.ts';
// The prompts themselves live in ../_shared/coach-prompt.ts, as pure functions,
// so the offline evaluation harness (eval/) builds its requests from the same
// code instead of from a copy.
import {
  MEAL_OUTPUT_CONFIG, adaptationSuffix, buildAnthropicRequest, buildChatMessages, buildMealAnalysisMessages,
  buildMealSystemPrompt, buildNutritionMessages, buildPlanMessages, buildSystemPrompt, guardContextFor, injuryFor,
  maxTokensFor, normalizeMealAnalysis, parseMealAnalysis, progressionFor, replyText,
  type CoachMessage, type CoachProfile, type CoachRequestBody,
} from '../_shared/coach-prompt.ts';
import type { ProgressionTargets } from '../_shared/progression.ts';
// What the server does to an answer after the model: the disclaimer, the
// calorie floor, the under-18 rules, the screen for claimed rewards.
import { finalizeCoachReply, type CoachRequest } from '../_shared/coach-guard.ts';
// Proof that an assistant turn in the chat history is one this server wrote.
import { deriveHistoryKey, signTurn, verifiedAssistantTurns } from '../_shared/history-tag.ts';
import { ownMealPhotoPath } from '../_shared/meal-path.ts';
// The body is read with a size limit before it is parsed.
import { readJsonBody } from '../_shared/request-body.ts';

const FREE_MONTHLY_LIMIT = 10;
// Premium ceilings are per day, sized so no human hits them in normal use —
// they exist so one scripted or compromised premium account cannot run
// unbounded Anthropic spend. Meal analysis is capped separately because
// image requests cost an order of magnitude more tokens than text.
const PREMIUM_DAILY_TEXT_LIMIT = 100;
const PREMIUM_DAILY_MEAL_LIMIT = 30;
// A meal photo the model answers with something unusable is not charged
// (owner's decision, 15 November 2026). That refund comes after a paid call
// and takes the request out of the daily count, so without a bound a photo
// that always fails could be sent without limit. The first few failures of a
// Dubai day are refunded; after that a failure keeps its credit and counts
// toward PREMIUM_DAILY_MEAL_LIMIT. The user is told the same thing each time.
const MEAL_REFUNDS_PER_DAY = 3;

const DAY_MS = 24 * 60 * 60 * 1000;
// A user can log at most 10 workouts a day (log_workout enforces it), so 14
// days can never hold more than 140 rows. The limit is a backstop, not a page.
const ADAPTATION_WORKOUT_ROWS = 200;
// Time budget for the two reads together. Past it the answer goes out
// unadapted rather than late.
const ADAPTATION_TIMEOUT_MS = 3000;
/**
 * The longest one model call may take (security audit of 10 December 2026).
 * Without it a stalled call ran into the platform's wall-clock limit, which
 * kills the function before the catch at the end can hand the credit back.
 * An answer is at most 2,048 tokens, well inside a minute; two calls (the
 * first and the one retry) stay inside the 150-second limit.
 */
const MODEL_TIMEOUT_MS = 60_000;

/**
 * The adaptive feedback loop: the user's recent difficulty ratings and recent
 * workouts, turned into a short block for the system prompt, and for a plan the
 * rule progresses, the progression targets the answer is checked against.
 *
 * Both reads use the service role, so RLS does not apply and the filter on
 * `userId` is the access control: it must always be the id of the user the
 * JWT authenticated, never anything from the request body.
 *
 * Fails open. Coaching must never depend on this: if either read fails (the
 * migration not applied yet, a grant missing, the database slow), the answer
 * is simply not adapted. Logs carry a table name and an error code only: no
 * ids, no rows, and no error message, because a network error's message can
 * quote the request URL, which contains the user id.
 */
async function loadAdaptationContext(
  userId: string, now: Date, profile: CoachProfile, body: CoachRequestBody,
): Promise<{ context: string; progression: ProgressionTargets | null }> {
  const none = { context: '', progression: null };
  try {
    const db = serviceClient();
    const signal = AbortSignal.timeout(ADAPTATION_TIMEOUT_MS);
    const [ratings, workouts] = await Promise.all([
      db.from('coach_feedback')
        .select('rating, request_type, created_at')
        .eq('user_id', userId)
        .gte('created_at', new Date(now.getTime() - RATING_WINDOW_DAYS * DAY_MS).toISOString())
        .order('created_at', { ascending: false })
        .limit(MAX_RATINGS)
        .abortSignal(signal),
      db.from('workouts')
        .select('exercise_type, duration_min, intensity_level, created_at')
        .eq('user_id', userId)
        .gte('created_at', new Date(now.getTime() - WORKOUT_WINDOW_DAYS * DAY_MS).toISOString())
        .order('created_at', { ascending: false })
        .limit(ADAPTATION_WORKOUT_ROWS)
        .abortSignal(signal),
    ]);
    if (ratings.error || workouts.error) {
      console.error(
        'adaptation context skipped, query failed:',
        ratings.error ? `coach_feedback ${ratings.error.code || 'no code'}` : '',
        workouts.error ? `workouts ${workouts.error.code || 'no code'}` : '',
      );
      return none;
    }
    const progression = progressionFor(profile, body, ratings.data, workouts.data, now);
    return { context: adaptationSuffix(ratings.data, workouts.data, now, progression), progression };
  } catch (e) {
    console.error('adaptation context skipped:', (e as Error)?.name ?? 'error');
    return none;
  }
}

/**
 * Whether a failed meal analysis may still be refunded today. The count lives
 * in the database (consume_meal_refund, migration 20261129120001), behind the
 * same per-user lock as the credit itself.
 *
 * If the check cannot be made (the migration is not applied yet, the database
 * is slow), the refund goes ahead: that is the behaviour the owner chose, and
 * a user must not be charged for a failure because of a problem on our side.
 */
async function mealRefundAllowed(userId: string): Promise<boolean> {
  try {
    const { data, error } = await serviceClient()
      .rpc('consume_meal_refund', { p_user_id: userId, p_limit: MEAL_REFUNDS_PER_DAY });
    if (error) {
      console.error('meal refund limit not checked, refunding:', error.code || 'no code');
      return true;
    }
    return data !== false;
  } catch (e) {
    console.error('meal refund limit not checked, refunding:', (e as Error)?.name ?? 'error');
    return true;
  }
}

Deno.serve(withCors(async (req) => {
  // Tracks whether a free-tier credit was reserved, so it can be handed back
  // if the request never produced an answer. Charging for a 502 is a support
  // ticket waiting to happen.
  let reservedUserId: string | null = null;
  let reservedMonthKey: string | null = null;
  const refundCredit = async () => {
    if (!reservedUserId || !reservedMonthKey) return;
    const userId = reservedUserId;
    const monthKey = reservedMonthKey;
    reservedUserId = null; // never refund the same reservation twice
    reservedMonthKey = null;
    try {
      const { data } = await serviceClient()
        .from('ai_request_logs')
        .select('id')
        .eq('user_id', userId)
        .eq('month_key', monthKey)
        .order('created_at', { ascending: false })
        .limit(1);
      const id = data?.[0]?.id;
      if (id) await serviceClient().from('ai_request_logs').delete().eq('id', id);
    } catch (e) {
      // A failed refund must not turn a handled error into an unhandled one.
      console.error('credit refund failed:', (e as Error).message);
    }
  };

  try {
    const user = await getUser(req);
    if (!user) return json({ error: 'Unauthorized' }, 401);

    const profile = await getProfile(user.id);
    if (!profile) return json({ error: 'Profile not found' }, 404);

    // The size is checked before anything is parsed (../_shared/request-body.ts).
    const read = await readJsonBody(req);
    if (read.tooLarge) return json({ error: 'This request is too large.' }, 413);
    // deno-lint-ignore no-explicit-any
    const body = read.value as any;
    const { type } = body;
    if (!['plan', 'nutrition', 'chat', 'meal_analysis'].includes(type)) {
      return json({ error: 'Invalid request type' }, 400);
    }
    // A free-text field that is an array is refused here, before a credit is
    // reserved. The app sends strings; String() of a deeply nested array
    // recurses through every level, so further down, some of it after the
    // paid model call, it would overflow the stack and be refunded by the
    // outer catch (security audit run 3, 1 December 2026). Other non-strings
    // (a number, a flat object) are converted as before; their String() does
    // not recurse, and the recorded behaviour for them is unchanged.
    const turns: unknown[] = Array.isArray(body.messages) ? body.messages : [];
    if (Array.isArray(body.injuries) || Array.isArray(body.allergies)
      || turns.some((turn) => turn !== null && typeof turn === 'object' && Array.isArray((turn as { content?: unknown }).content))) {
      return json({ error: 'Invalid request' }, 400);
    }

    const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '');
    const isPremium = await verifyPremium(profile, stripe);

    // ---- entitlement gate (credits are reserved later, after validation)
    if (!isPremium && type === 'meal_analysis') {
      return json({
        error: 'Premium required',
        message: 'Meal photo analysis is a Premium feature. Upgrade to unlock it!',
        premium_required: true,
      }, 403);
    }

    const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
    if (!apiKey) return json({ error: 'AI not configured' }, 500);

    // ---- history tags (chat only). The key is derived from the service role
    // key and never leaves this function; only tags do. With no secret there
    // is no key: no tag is issued and no assistant turn is accepted.
    const historyKey = type === 'chat'
      ? await deriveHistoryKey(Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))
      : null;

    // ---- build the message payload per request type (the system prompt is
    // built further down, once the adaptation block has been read)
    let messages: CoachMessage[];

    if (type === 'plan') {
      messages = buildPlanMessages(body);
    } else if (type === 'nutrition') {
      messages = buildNutritionMessages(body);
    } else if (type === 'meal_analysis') {
      // premium-only (checked above): analyze a meal photo from storage.
      // The download below uses the service role, so this check is the access
      // control: exactly "<caller's id>/<plain file name>", nothing else.
      const imagePath = ownMealPhotoPath(body.image_path, user.id);
      if (!imagePath) {
        return json({ error: 'Invalid image path' }, 400);
      }
      const { data: blob, error: dlError } = await serviceClient()
        .storage.from('meal-photos').download(imagePath);
      if (dlError || !blob) return json({ error: 'Could not read image' }, 400);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (bytes.length > 5 * 1024 * 1024) return json({ error: 'Image too large (max 5MB)' }, 400);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const mediaType = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/jpeg';
      messages = buildMealAnalysisMessages(mediaType, btoa(binary));
    } else {
      // chat: forward the conversation, bounded to control cost. The roles the
      // client claims are not believed: a turn is the coach's only if its tag
      // verifies for this user (the id comes from the JWT, not the body).
      messages = buildChatMessages(
        body, await verifiedAssistantTurns(body.messages, user.id, historyKey),
      );
      if (messages.length === 0) return json({ error: 'Empty message' }, 400);
    }

    // ---- reserve a credit atomically, only now that every validation has
    // passed — a request rejected above must never cost anyone a credit.
    // Reserving BEFORE the Anthropic call (rather than logging after) is what
    // makes the cap race-safe: consume_ai_credit takes a per-user advisory
    // lock, so concurrent requests cannot all read the same count and all
    // pass. Free tier counts per Dubai calendar month; premium counts per Dubai
    // day (matching logged_date inside the RPC) in two buckets, because the
    // same table + RPC serve both — the bucket lives in the key. Both come
    // from ../_shared/calendar.ts; the browser's counter reads the same month.
    const now = new Date();
    const bucket = isPremium
      ? (type === 'meal_analysis'
          ? { key: `day:${dubaiDate(now)}:meal`, limit: PREMIUM_DAILY_MEAL_LIMIT }
          : { key: `day:${dubaiDate(now)}:text`, limit: PREMIUM_DAILY_TEXT_LIMIT })
      : { key: dubaiMonth(now), limit: FREE_MONTHLY_LIMIT };
    const { data: granted, error: creditError } = await serviceClient()
      .rpc('consume_ai_credit', {
        p_user_id: user.id,
        p_request_type: type,
        p_month_key: bucket.key,
        p_limit: bucket.limit,
      });
    if (creditError) {
      console.error('consume_ai_credit failed:', creditError.message);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
    if (granted === false) {
      if (isPremium) {
        return json({
          error: 'Daily limit reached',
          message: `You've reached today's fair-use limit for ${COACH_NAME}. It resets at midnight (GST). See you tomorrow!`,
        }, 429);
      }
      return json({
        error: 'Free tier limit reached',
        // Premium is capped too (PREMIUM_DAILY_TEXT_LIMIT), so this states the
        // real figure. Until 30 November 2026 it promised Premium had no cap.
        message: `You've used your free coaching for this month. Premium raises the limit to ${PREMIUM_DAILY_TEXT_LIMIT} coaching requests a day.`,
        premium_required: true,
      }, 429);
    }
    reservedUserId = user.id;
    reservedMonthKey = bucket.key;

    // ---- adaptive feedback loop: recent workouts and difficulty ratings,
    // read server-side for the authenticated user. Nothing the client sends
    // (ratings, history, a user id) feeds this. Text requests only: a meal
    // photo is analysed on its own terms. It runs here, after validation and
    // the reservation, so nothing is read for a request that gets refused; it
    // cannot fail the request (see loadAdaptationContext).
    const adaptation = type === 'meal_analysis'
      ? { context: '', progression: null }
      : await loadAdaptationContext(user.id, now, profile, body);
    const adaptationContext = adaptation.context;

    // The one place this function talks to the outside world. Everything
    // below that needs the model (the first answer, the meal fallback, the
    // one retry after a safety screen) goes through here.
    const callModel = async (request: unknown) => {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify(request),
        // A timeout throws: on the first call the catch at the end refunds the
        // credit; on the retry finalizeCoachReply treats it as a failed retry.
        signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      });
      return { ok: response.ok, status: response.status, data: response.ok ? await response.json() : null };
    };
    const upstreamFailed = async (status: number) => {
      // Log the status, not the body. The body is an upstream error document
      // that can echo request content back into our logs.
      console.error('Anthropic API error, status:', status);
      await refundCredit();
      return json({ error: 'AI request failed' }, 502);
    };

    // The usage row was already written by consume_ai_credit above, before the
    // Anthropic call, so there is deliberately no insert below.

    if (type === 'meal_analysis') {
      // A photo gets its own short system prompt (no profile: the estimate
      // depends on the plate, not the person) and a JSON schema the API
      // enforces, so the answer is the meal card and nothing else.
      const system = buildMealSystemPrompt();
      let answer = await callModel(buildAnthropicRequest(system, messages, { outputConfig: MEAL_OUTPUT_CONFIG }));
      if (answer.status === 400) {
        // The schema is the only new part of this request. If the API refuses
        // it, ask again without it: the prompt still asks for JSON and the
        // parser below still checks what comes back.
        console.error('meal analysis: structured output rejected, retrying without the schema');
        answer = await callModel(buildAnthropicRequest(system, messages));
      }
      if (!answer.ok) {
        // A 400 or 413 after the retry means the provider refused this
        // request's content, which for a meal is the caller's own photo
        // (bytes that are not the image they claim to be, or too large once
        // encoded). Its refund counts toward the same daily bound as an
        // unusable answer; otherwise one account could send such photos as
        // often as it liked, two provider requests each (security audit run 3).
        // A failure on the provider's side (429, 5xx) is refunded as before.
        const contentRefused = answer.status === 400 || answer.status === 413;
        if (contentRefused && !(await mealRefundAllowed(user.id))) {
          console.error('Anthropic API error, status:', answer.status);
          return json({ error: 'AI request failed' }, 502);
        }
        return await upstreamFailed(answer.status);
      }
      try {
        const parsed = normalizeMealAnalysis(parseMealAnalysis(replyText(answer.data)));
        return json({ analysis: parsed, meta: { version: 1 } });
      } catch (_) {
        // The model answered, but not with the JSON the meal card needs, so
        // the user got nothing they can use: hand the credit back, up to
        // MEAL_REFUNDS_PER_DAY times a day. The same answer goes out whether
        // or not this one was refunded.
        if (await mealRefundAllowed(user.id)) await refundCredit();
        return json({ error: 'Could not analyze this photo — try a clearer shot.' }, 422);
      }
    }

    // User context in the system prompt comes from the server-side profile,
    // never the client. The one thing read from the request is whether it
    // states an injury, and to which part of the body: that can only make the
    // coach more careful. A plan and a meal plan get a higher answer limit
    // than a chat, because they are long by nature.
    const injury = injuryFor(body);
    const request: CoachRequest = buildAnthropicRequest(
      buildSystemPrompt(profile, adaptationContext, injury), messages, { maxTokens: maxTokensFor(type) },
    );
    const first = await callModel(request);
    if (!first.ok) return await upstreamFailed(first.status);

    // The model's text is not the answer yet. The server checks it against
    // the rules a string check can decide, retries once if one is broken,
    // falls back to a fixed safe text if the retry breaks one too, and adds
    // the disclaimer itself. See ../_shared/coach-guard.ts. The screen reads
    // a stated injury in Arabic, Russian and Turkmen as well, and the fixed
    // texts follow the language of the user's own words; the request above
    // was built from the English reading of the injury, as before. A plan
    // with progression targets is also checked against them.
    const final = await finalizeCoachReply(
      replyText(first.data), request, guardContextFor(profile, body, adaptation.progression),
      async (retry) => {
        const second = await callModel(retry);
        return { ok: second.ok, text: second.ok ? replyText(second.data) : '' };
      },
    );
    if (final.findings.length > 0) {
      // Rule names only: never the answer, never anything the user typed.
      console.error(
        'coach-g guard:', [...new Set(final.findings.map((f) => f.kind))].join(','),
        '->', final.actions.join(','),
      );
    }
    const text = final.reply;

    // Chat answers carry a tag so the client can hand them back as history.
    // It covers the text exactly as sent, for this user only.
    const tag = historyKey ? await signTurn(historyKey, user.id, text) : undefined;
    return json({ reply: text, ...(tag ? { tag } : {}), meta: { version: 1 } });
  } catch (error) {
    console.error('coach-g error:', (error as Error).message);
    // The user got no answer, so they should not have been charged for one.
    await refundCredit();
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
}));
