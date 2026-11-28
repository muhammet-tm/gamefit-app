// Coach G — the AI fitness coach.
// Server-side enforcement of the free-tier cap (10 requests/month), a
// fair-use daily ceiling for premium (a cost-abuse guard, not a product
// limit), premium verification against Stripe, prompt-injection
// sanitization, and age-appropriate safety behavior. The Anthropic key
// never leaves the server.
//
// Plans, nutrition plans and chat answers are adapted to the user: their
// recent workouts and the difficulty ratings they gave earlier answers are
// read here, server-side, and summarised into the system prompt. The rule
// lives in ../_shared/adaptation.ts.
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
  adaptationSuffix, buildAnthropicRequest, buildChatMessages, buildMealAnalysisMessages,
  buildNutritionMessages, buildPlanMessages, buildSystemPrompt, parseMealAnalysis, replyText,
  type CoachMessage,
} from '../_shared/coach-prompt.ts';

const FREE_MONTHLY_LIMIT = 10;
// Premium ceilings are per day, sized so no human hits them in normal use —
// they exist so one scripted or compromised premium account cannot run
// unbounded Anthropic spend. Meal analysis is capped separately because
// image requests cost an order of magnitude more tokens than text.
const PREMIUM_DAILY_TEXT_LIMIT = 100;
const PREMIUM_DAILY_MEAL_LIMIT = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
// A user can log at most 10 workouts a day (log_workout enforces it), so 14
// days can never hold more than 140 rows. The limit is a backstop, not a page.
const ADAPTATION_WORKOUT_ROWS = 200;
// Time budget for the two reads together. Past it the answer goes out
// unadapted rather than late.
const ADAPTATION_TIMEOUT_MS = 3000;

/**
 * The adaptive feedback loop: the user's recent difficulty ratings and recent
 * workouts, turned into a short block for the system prompt.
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
async function loadAdaptationContext(userId: string, now: Date): Promise<string> {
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
      return '';
    }
    return adaptationSuffix(ratings.data, workouts.data, now);
  } catch (e) {
    console.error('adaptation context skipped:', (e as Error)?.name ?? 'error');
    return '';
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

    const body = await req.json();
    const { type } = body;
    if (!['plan', 'nutrition', 'chat', 'meal_analysis'].includes(type)) {
      return json({ error: 'Invalid request type' }, 400);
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

    // ---- build the message payload per request type (the system prompt is
    // built further down, once the adaptation block has been read)
    let messages: CoachMessage[];

    if (type === 'plan') {
      messages = buildPlanMessages(body);
    } else if (type === 'nutrition') {
      messages = buildNutritionMessages(body);
    } else if (type === 'meal_analysis') {
      // premium-only (checked above): analyze a meal photo from storage
      const imagePath = String(body.image_path ?? '');
      if (!imagePath.startsWith(`${user.id}/`)) {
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
      // chat: forward the conversation, bounded to control cost
      messages = buildChatMessages(body);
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
        message: "You've used your free coaching for this month — upgrade to Premium for unlimited access.",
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
    const adaptationContext = type === 'meal_analysis'
      ? ''
      : await loadAdaptationContext(user.id, now);

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      // User context in the system prompt comes from the server-side profile,
      // never the client.
      body: JSON.stringify(
        buildAnthropicRequest(buildSystemPrompt(profile, adaptationContext), messages),
      ),
    });

    if (!response.ok) {
      // Log the status, not the body. The body is an upstream error document
      // that can echo request content back into our logs.
      console.error('Anthropic API error, status:', response.status);
      await refundCredit();
      return json({ error: 'AI request failed' }, 502);
    }

    const data = await response.json();
    const text = replyText(data);

    // The usage row was already written by consume_ai_credit above, before the
    // Anthropic call, so there is deliberately no insert here.

    if (type === 'meal_analysis') {
      try {
        const parsed = parseMealAnalysis(text);
        return json({ analysis: parsed, meta: { version: 1 } });
      } catch (_) {
        // The model answered, but not with the JSON the meal card needs, so
        // the user got nothing they can use: hand the credit back.
        await refundCredit();
        return json({ error: 'Could not analyze this photo — try a clearer shot.' }, 422);
      }
    }

    return json({ reply: text, meta: { version: 1 } });
  } catch (error) {
    console.error('coach-g error:', (error as Error).message);
    // The user got no answer, so they should not have been charged for one.
    await refundCredit();
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
}));
