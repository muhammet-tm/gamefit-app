// Sign-up details that have to survive email confirmation.
//
// A sign-up that needs the email confirmed first returns no session, so the
// name, age and goal typed on the form could not be written to the profile at
// that moment, and they were lost. They now travel in the account's user
// metadata instead. The first signed-in load (GameFitContext) copies them into
// the profile and clears the entry, so they do not stay in every access token.

export const SIGNUP_PROFILE_KEY = 'signup_profile';

// Same bounds as the sign-up form and src/lib/validation.js.
const MIN_AGE = 16;
const MAX_AGE = 100;
const MAX_TEXT = 50;

/** The metadata entry the sign-up form stores: only values that pass the form's own checks. */
export function signupProfileMetadata({ firstName, lastName, age, fitnessGoal }) {
  const out = {};
  const first = String(firstName ?? '').trim().slice(0, MAX_TEXT);
  const last = String(lastName ?? '').trim().slice(0, MAX_TEXT);
  const years = Number(age);
  const goal = String(fitnessGoal ?? '').trim().slice(0, MAX_TEXT);
  if (first) out.first_name = first;
  if (last) out.last_name = last;
  if (Number.isInteger(years) && years >= MIN_AGE && years <= MAX_AGE) out.age = years;
  if (goal) out.fitness_goal = goal;
  return out;
}

/**
 * The profile fields to write from pending sign-up metadata, or null for none.
 *
 * Only before onboarding is complete, and only into empty fields: a name or
 * age the person later changes on the Profile screen is never overwritten,
 * even if clearing the metadata failed once and the entry is still there.
 */
export function pendingSignupFields(pending, profile) {
  if (!pending || typeof pending !== 'object') return null;
  if (profile?.onboarding_complete) return null;
  const clean = signupProfileMetadata({
    firstName: pending.first_name,
    lastName: pending.last_name,
    age: pending.age,
    fitnessGoal: pending.fitness_goal,
  });
  const fields = {};
  if (clean.first_name && !profile?.first_name) fields.first_name = clean.first_name;
  if (clean.last_name && !profile?.last_name) fields.last_name = clean.last_name;
  if (clean.age && profile?.age == null) fields.age = clean.age;
  if (clean.fitness_goal && !profile?.fitness_goal) fields.fitness_goal = clean.fitness_goal;
  return Object.keys(fields).length ? fields : null;
}
