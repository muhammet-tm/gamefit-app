// Client-side validation with human-readable messages. The database has
// matching CHECK constraints — this layer exists so users see a friendly
// sentence instead of a rejected request.
import { z } from 'zod';
import { OTP_MESSAGE_ANY, otpLengthFrom, otpMessage, otpPattern, toAsciiDigits } from './otp.js';

// The app's Content-Security-Policy has no 'unsafe-eval'. Zod 4 speeds up
// object schemas with `new Function` where it can, and finds out by trying; the
// browser reports that attempt as a CSP violation even though zod catches it.
// jitless skips the attempt. Results and messages are the same either way.
z.config({ jitless: true });

// Whole-number checks use Number.isInteger, not zod's .int(). Since zod 4,
// .int() also rejects integers beyond 2^53 and reports them with its own
// message, so a 20-digit age would be told it is not a whole number instead of
// reaching the range message below it.

export const profileSchema = z.object({
  first_name: z.string().trim().min(1, 'Please enter your first name').max(50, 'First name is too long'),
  last_name: z.string().trim().max(50, 'Last name is too long'),
  age: z.coerce.number({ error: 'Age must be a number' })
    .refine(Number.isInteger, 'Age must be a whole number')
    .min(16, 'You must be at least 16 to use GameFit')
    .max(100, 'Please enter a valid age'),
  height_cm: z.coerce.number({ error: 'Height must be a number' })
    .min(100, 'Height should be between 100 and 250 cm')
    .max(250, 'Height should be between 100 and 250 cm'),
  weight_kg: z.coerce.number({ error: 'Weight must be a number' })
    .min(30, 'Weight should be between 30 and 300 kg')
    .max(300, 'Weight should be between 30 and 300 kg'),
});

export const prSchema = z.object({
  exercise: z.string().trim()
    .min(2, 'Exercise name must be at least 2 characters')
    .max(60, 'Exercise name is too long'),
  weight_kg: z.coerce.number({ error: 'Weight must be a number' })
    .positive('Weight must be above 0')
    .max(600, 'Weight is capped at 600 kg'),
  reps: z.coerce.number({ error: 'Reps must be a number' })
    .refine(Number.isInteger, 'Reps must be a whole number')
    .min(1, 'At least 1 rep')
    .max(100, 'Reps are capped at 100'),
});

export const workoutDurationSchema = z.coerce
  .number({ error: 'Duration must be a number' })
  .refine(Number.isInteger, 'Duration must be whole minutes')
  .min(1, 'Workouts must be at least 1 minute')
  .max(600, 'Workouts are capped at 600 minutes (10 hours) per session');

// The daily calorie goal on the Nutrition tab. profiles.calorie_goal has a
// CHECK of 800 to 8000 (20260706120001_schema.sql), and the tab used to send
// any positive number and ignore the refusal, so a goal of 500 looked saved
// until the next visit (app audit of 10 December 2026, finding 10).
export const CALORIE_GOAL_MIN = 800;
export const CALORIE_GOAL_MAX = 8000;
const CALORIE_GOAL_RANGE = 'Set a goal between 800 and 8,000 kcal';
export const calorieGoalSchema = z.coerce
  .number({ error: 'Calorie goal must be a number' })
  .refine(Number.isInteger, 'Calorie goal must be a whole number')
  .min(CALORIE_GOAL_MIN, CALORIE_GOAL_RANGE)
  .max(CALORIE_GOAL_MAX, CALORIE_GOAL_RANGE);

// A friend's email address for an invite. invite_friend() in the database
// checks the same three things again (it is the check that counts); this one
// exists so the person sees a sentence. The address is trimmed and lowercased
// because that is how the server stores and compares it.
export const FRIEND_EMAIL_MAX_LENGTH = 254;
const FRIEND_EMAIL_INVALID = 'Enter a valid email address, like name@example.com';
export const friendEmailSchema = z
  .string({ error: FRIEND_EMAIL_INVALID })
  .trim()
  .toLowerCase()
  .min(1, "Enter your friend's email address")
  .max(FRIEND_EMAIL_MAX_LENGTH, 'That email address is too long')
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/, FRIEND_EMAIL_INVALID);

export const CHAT_MAX_LENGTH = 500;

// ── Meals ────────────────────────────────────────────────────────────────────
// One schema for a meal typed by hand and for a meal-photo estimate the user
// corrects before saving. The bounds are the CHECK constraints on
// public.meal_logs (20260706120001_schema.sql), so a value this accepts is one
// the database accepts. An empty macro field means 0 g, as it always did; an
// empty calorie field is a missing value, not 0 kcal.
//
// A number field's text is trimmed before the blank check, so spaces alone
// are blank: before 1 December 2026 they reached Number(''), and calories of
// "   " were saved as 0 kcal (final audit, n11). Arabic-Indic, Persian and
// full-width digits, and the Arabic decimal separator, are read as the same
// numbers (toAsciiDigits in otp.js, which the code field's normalizer shares).
export const MEAL_TYPES = ['Breakfast', 'Morning Snack', 'Lunch', 'Afternoon Snack', 'Dinner', 'Evening Snack'];
export const MEAL_NAME_MAX_LENGTH = 80;
const numberText = (v) => (typeof v === 'string' ? toAsciiDigits(v).trim() : v);
const isBlank = (v) => v === '' || v === null || v === undefined;
const blankToUndefined = (raw) => {
  const v = numberText(raw);
  return isBlank(v) ? undefined : typeof v === 'string' ? Number(v) : v;
};
const blankToZero = (raw) => {
  const v = numberText(raw);
  return isBlank(v) ? 0 : typeof v === 'string' ? Number(v) : v;
};
const grams = (label) => z.preprocess(
  blankToZero,
  z.number({ error: `${label} must be a number` })
    .min(0, `${label} cannot be negative`)
    .max(1000, `${label} is capped at 1,000 g`),
);
export const mealEntrySchema = z.object({
  meal_name: z.string({ error: 'Please enter a meal name' }).trim()
    .min(1, 'Please enter a meal name')
    .max(MEAL_NAME_MAX_LENGTH, 'Meal name is too long'),
  meal_type: z.enum(MEAL_TYPES, { error: 'Choose a meal type' }),
  calories: z.preprocess(
    blankToUndefined,
    z.number({ error: (issue) => (issue.input === undefined ? 'Please enter the calories' : 'Calories must be a number') })
      .refine(Number.isInteger, 'Calories must be a whole number')
      .min(0, 'Calories cannot be negative')
      .max(10000, 'Calories are capped at 10,000 kcal'),
  ),
  protein_g: grams('Protein'),
  carbs_g: grams('Carbs'),
  fat_g: grams('Fat'),
});

// ── One-time codes ────────────────────────────────────────────────────────────
// The rules live in otp.js, which imports nothing, so the sign-up screen
// checks a code without loading zod. This schema states the same rule for
// scripts/check-validation.mjs, which pins every message.
export { OTP_MIN_LENGTH, OTP_MAX_LENGTH, otpLengthFrom, normalizeOtpInput } from './otp.js';

/** The schema a code must pass before Verify is offered. `length` null means 6 to 10 digits. */
export function otpCodeSchema(length = null) {
  const exact = otpLengthFrom(length);
  return z.string({ error: OTP_MESSAGE_ANY }).regex(otpPattern(exact), otpMessage(exact));
}

/** Returns { ok, data } or { ok:false, message } with the first human message. */
export function validate(schema, value) {
  const res = schema.safeParse(value);
  if (res.success) return { ok: true, data: res.data };
  return { ok: false, message: res.error.issues[0]?.message || 'Please check your input' };
}
