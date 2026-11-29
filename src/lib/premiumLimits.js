// The AI limits the server enforces, for every screen and document that names
// them. The authority is supabase/functions/coach-g/index.ts
// (FREE_MONTHLY_LIMIT, PREMIUM_DAILY_TEXT_LIMIT, PREMIUM_DAILY_MEAL_LIMIT);
// tests/unit/premium-limits.test.mjs fails if these drift from it.
//
// Premium is capped. Copy that said it had no cap was replaced on
// 30 November 2026, and the same test fails if such a claim comes back.

/** Coaching requests (plan, meal plan, chat) a free account gets per Dubai calendar month. */
export const FREE_MONTHLY_LIMIT = 10;

/** Coaching requests (plan, meal plan, chat) a Premium account gets per Dubai day. */
export const PREMIUM_DAILY_TEXT_LIMIT = 100;

/** Meal-photo analyses a Premium account gets per Dubai day (free accounts get none). */
export const PREMIUM_DAILY_PHOTO_LIMIT = 30;
