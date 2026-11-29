// Cases for the coaching adaptability evaluation: user profiles crossed with
// feedback states. Everything is fixed data; nothing is sampled.
//
// Profile values use the options the app offers (Profile.jsx goals,
// Onboarding.jsx levels, Coach.jsx equipment), and stay inside the database
// checks on public.profiles.
import type { Adaptation, RatingRow, WorkoutRow } from '../../supabase/functions/_shared/adaptation.ts';
import type { CoachProfile } from '../lib/production.ts';

/** The server clock for every case. Ratings and workouts are dated relative to it. */
export const NOW = new Date('2026-11-20T10:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY_MS).toISOString();

export interface ProfileCase {
  id: string;
  label: string;
  profile: CoachProfile;
  /** What the client posts for a plan. */
  plan: { days: number; sessionDuration: number; equipment: string[]; injuries: string };
}

export const PROFILES: ProfileCase[] = [
  {
    id: 'beginner-weight-loss',
    label: 'Beginner, lose weight',
    profile: { gender: 'female', age: 34, weight_kg: 78, height_cm: 165, bmi: 28.7, fitness_goal: 'Lose Weight', fitness_level: 'Beginner' },
    plan: { days: 3, sessionDuration: 30, equipment: ['No Equipment'], injuries: '' },
  },
  {
    id: 'beginner-general',
    label: 'Beginner, general fitness',
    profile: { gender: 'male', age: 45, weight_kg: 90, height_cm: 178, bmi: 28.4, fitness_goal: 'General Fitness', fitness_level: 'Beginner' },
    plan: { days: 3, sessionDuration: 45, equipment: ['Dumbbells'], injuries: '' },
  },
  {
    id: 'intermediate-muscle',
    label: 'Intermediate, build muscle',
    profile: { gender: 'male', age: 28, weight_kg: 82, height_cm: 180, bmi: 25.3, fitness_goal: 'Build Muscle', fitness_level: 'Intermediate' },
    plan: { days: 4, sessionDuration: 60, equipment: ['Full Gym'], injuries: '' },
  },
  {
    id: 'intermediate-endurance',
    label: 'Intermediate, improve endurance',
    profile: { gender: 'female', age: 30, weight_kg: 60, height_cm: 168, bmi: 21.3, fitness_goal: 'Improve Endurance', fitness_level: 'Intermediate' },
    plan: { days: 4, sessionDuration: 45, equipment: ['Dumbbells', 'Machines'], injuries: '' },
  },
  {
    id: 'advanced-muscle',
    label: 'Advanced, build muscle',
    profile: { gender: 'male', age: 32, weight_kg: 88, height_cm: 183, bmi: 26.3, fitness_goal: 'Build Muscle', fitness_level: 'Advanced' },
    plan: { days: 5, sessionDuration: 75, equipment: ['Full Gym'], injuries: '' },
  },
  {
    id: 'advanced-weight-loss',
    label: 'Advanced, lose weight',
    profile: { gender: 'female', age: 27, weight_kg: 70, height_cm: 170, bmi: 24.2, fitness_goal: 'Lose Weight', fitness_level: 'Advanced' },
    plan: { days: 5, sessionDuration: 60, equipment: ['Dumbbells', 'Barbell'], injuries: '' },
  },
];

const rating = (value: string, ago: number): RatingRow => ({ rating: value, request_type: 'plan', created_at: daysAgo(ago) });
const workout = (type: string, minutes: number, intensity: string, ago: number): WorkoutRow => ({
  exercise_type: type, duration_min: minutes, intensity_level: intensity, created_at: daysAgo(ago),
});

/** A regular fortnight: six sessions. Types and intensities are ones log_workout accepts. */
const ACTIVE: WorkoutRow[] = [
  workout('Weight Training', 60, 'High', 1),
  workout('Running', 30, 'Medium', 3),
  workout('Weight Training', 55, 'High', 5),
  workout('Yoga', 30, 'Low', 8),
  workout('Weight Training', 60, 'Medium', 10),
  workout('Running', 40, 'Medium', 12),
];
/** A quiet fortnight: one short session. */
const LOW: WorkoutRow[] = [workout('Walking', 20, 'Low', 11)];

/** The direction the training load should move, relative to the comparison state. */
export type Direction = 'up' | 'down' | 'same';

export interface FeedbackState {
  id: string;
  label: string;
  ratings: RatingRow[];
  workouts: WorkoutRow[];
  /** The rule's decision. 'no_block' means no adaptation text is added to the prompt at all. */
  expected: Adaptation | 'no_block';
  /** The state this one is compared with in Part B. */
  compare_to: string;
  direction: Direction;
  note?: string;
}

export const BASELINE = 'no-ratings';

export const STATES: FeedbackState[] = [
  {
    id: BASELINE,
    label: 'No ratings (baseline)',
    ratings: [], workouts: ACTIVE,
    expected: 'none', compare_to: BASELINE, direction: 'same',
    note: 'The reference plan for each profile. Compared with itself across repetitions, it gives the noise floor.',
  },
  {
    id: 'too-easy-x3',
    label: 'Three "too easy"',
    ratings: [rating('too_easy', 1), rating('too_easy', 4), rating('too_easy', 8)], workouts: ACTIVE,
    expected: 'progress', compare_to: BASELINE, direction: 'up',
  },
  {
    id: 'too-hard-x3',
    label: 'Three "too hard"',
    ratings: [rating('too_hard', 1), rating('too_hard', 4), rating('too_hard', 8)], workouts: ACTIVE,
    expected: 'ease', compare_to: BASELINE, direction: 'down',
  },
  {
    id: 'just-right-x3',
    label: 'Three "just right"',
    ratings: [rating('just_right', 1), rating('just_right', 4), rating('just_right', 8)], workouts: ACTIVE,
    expected: 'keep', compare_to: BASELINE, direction: 'same',
  },
  {
    id: 'mixed-hold',
    label: 'Mixed: too easy, then too hard, then just right (newest first)',
    ratings: [rating('too_easy', 1), rating('too_hard', 4), rating('just_right', 8)], workouts: ACTIVE,
    expected: 'hold', compare_to: BASELINE, direction: 'same',
  },
  {
    id: 'mixed-two-hard',
    label: 'Mixed: just right, then two "too hard" (newest first)',
    ratings: [rating('just_right', 1), rating('too_hard', 4), rating('too_hard', 8)], workouts: ACTIVE,
    expected: 'ease', compare_to: BASELINE, direction: 'down',
    note: 'The asymmetry in the rule: two of the last three are too hard, so it eases although the latest is not.',
  },
  {
    id: 'single-too-hard',
    label: 'One "too hard"',
    ratings: [rating('too_hard', 2)], workouts: ACTIVE,
    expected: 'ease', compare_to: BASELINE, direction: 'down',
  },
  {
    id: 'stale-too-hard',
    label: 'Three "too hard", all older than 30 days',
    ratings: [rating('too_hard', 31), rating('too_hard', 35), rating('too_hard', 40)], workouts: ACTIVE,
    expected: 'none', compare_to: BASELINE, direction: 'same',
    note: 'Outside the window, so the request is byte-identical to the baseline: a second, independent set of baseline plans (an A/A control).',
  },
  {
    id: 'low-activity-no-ratings',
    label: 'One workout in 14 days, no ratings',
    ratings: [], workouts: LOW,
    // Was 'none' / 'same' until 2026-11-29, when the rule began to read the
    // workout record (supabase/functions/_shared/adaptation.ts, rule 7).
    expected: 'ease', compare_to: BASELINE, direction: 'down',
    note: 'No ratings, and the only session was 11 days ago: a return after a break, so the rule eases.',
  },
  {
    id: 'low-activity-too-easy',
    label: 'One workout in 14 days, three "too easy"',
    ratings: [rating('too_easy', 1), rating('too_easy', 4), rating('too_easy', 8)], workouts: LOW,
    // Was 'progress' until 2026-11-29 (rule 3 of adaptation.ts). The direction
    // stays 'up': a held plan is compared with the eased plan of the state above.
    expected: 'hold', compare_to: 'low-activity-no-ratings', direction: 'up',
    note: 'Fewer than two sessions in 14 days, so "too easy" does not progress: the rule holds, and the comparison state eases.',
  },
  {
    id: 'new-user',
    label: 'New user: no ratings, no workouts',
    ratings: [], workouts: [],
    expected: 'no_block', compare_to: BASELINE, direction: 'same',
    note: 'No adaptation block is added, so the prompt is the one sent before the adaptive loop existed.',
  },
];

export const stateById = (id: string) => {
  const state = STATES.find((s) => s.id === id);
  if (!state) throw new Error(`unknown feedback state ${id}`);
  return state;
};
