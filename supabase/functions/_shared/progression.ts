// Progression targets for a training plan, and the check of a plan against them.
//
// When the adaptation rule decides to progress (adaptation.ts, rule 2: the
// latest rating is "too easy", none of the three is "too hard", and the record
// shows regular recent training), a plan request used to carry one soft line:
// "progress load or volume by about 5 to 10 percent". The model often did not.
// Now the server computes the progression itself, states it as numbers in the
// adaptation block, checks the plan it gets back, asks once more if the plan
// misses, and appends the targets to the answer if the second plan misses too.
// The model only writes the plan around numbers the server chose.
//
// Where the numbers come from (computeProgressionTargets):
//
//   - Sets per exercise. A standard prescription is 2 working sets per
//     exercise for a beginner and 3 for an intermediate or advanced trainee.
//     Progression adds one set: every exercise done for sets and repetitions
//     gets at least 3 (beginner) or 4 (intermediate, advanced) working sets.
//   - Weekly volume. The main part of a session is its stated length minus
//     WARMUP_MINUTES for warm-up and cool-down. At a standard pace of one
//     working set every STANDARD_SET_MINUTES (a set of about 45 seconds and
//     about 2 minutes of rest), that gives the standard volume for the stated
//     days and session length, up to MAX_STANDARD_SETS_PER_SESSION for the
//     level: a long session is not a reason for more sets than a standard
//     session holds (review of 10 December 2026; before the ceiling, seven
//     sessions of 180 minutes asked a beginner for 432 sets a week). The
//     target is VOLUME_STEP_PERCENT above it, rounded up, and never more than
//     fits at one set every FASTEST_SET_MINUTES, so it always fits the
//     session length the user chose. The ceiling binds only above 66 to 76
//     minutes a session, so none of the six evaluation profiles changed.
//   - Effort. Working sets at a stated RPE (rating of perceived exertion, 10 =
//     maximal): 7 for a beginner, 8 otherwise, that is about 3 or 2
//     repetitions left in reserve.
//
// The level is the stored profile's. Anything that is not recognisably
// intermediate or advanced gets the beginner numbers, as the prompt itself
// assumes a beginner when the level is missing.
//
// These are design values, not measurements: they encode one common way to
// progress (one more set per exercise, a modest rise in weekly volume, an
// explicit effort target). The workout record decides WHETHER to progress
// (adaptation.ts); the plan request and the level decide HOW MUCH.
//
// Pure by design, like adaptation.ts: no Deno APIs, no network, no clock, no
// imports. Plan text is parsed here with a reader of its own, separate from
// the evaluation's plan parser (eval/lib/plan-parser.ts), so the check that
// enforces a target and the measurement that reports it are not the same code.

export type ProgressionLevel = 'Beginner' | 'Intermediate' | 'Advanced';

export interface ProgressionTargets {
  /** Training days per week in the request (1 to 7). */
  days: number;
  /** The session length the user chose, in minutes (10 to 180). The plan stays within it. */
  sessionMinutes: number;
  /** The level the targets were set for. */
  level: ProgressionLevel;
  /** Every exercise done for sets and repetitions has at least this many working sets. */
  minSetsPerExercise: number;
  /** Working sets across the week, every training day written out: at least this many. */
  minWeeklySets: number;
  /** The effort of the working sets, as RPE. */
  targetRpe: number;
}

/** Working sets per exercise in a standard prescription, before progression. */
export const STANDARD_SETS: Record<ProgressionLevel, number> = { Beginner: 2, Intermediate: 3, Advanced: 3 };
/** Sets added to every exercise. */
export const EXTRA_SETS = 1;
/**
 * The most working sets a standard session holds, before progression: about
 * eight exercises of 2 sets for a beginner, six or seven of 3 otherwise. A
 * design value, like the others here.
 */
export const MAX_STANDARD_SETS_PER_SESSION: Record<ProgressionLevel, number> = { Beginner: 16, Intermediate: 20, Advanced: 22 };
/** Minutes of each session kept for warm-up and cool-down. */
export const WARMUP_MINUTES = 10;
/** Minutes per working set at a standard pace (a set and its rest). */
export const STANDARD_SET_MINUTES = 3;
/** Minutes per working set at the fastest pace the weekly target may assume. */
export const FASTEST_SET_MINUTES = 2.5;
/** The weekly target is this many percent above the standard volume. */
export const VOLUME_STEP_PERCENT = 10;
/** Target effort of working sets, as RPE. */
export const TARGET_RPE: Record<ProgressionLevel, number> = { Beginner: 7, Intermediate: 8, Advanced: 8 };
/**
 * Share of the exercises done for sets and repetitions that must reach the
 * per-exercise target. The instruction says "every"; the check leaves room for
 * one accessory in five, so a plan is not sent back over a single row.
 */
export const SETS_SHARE_REQUIRED = 0.8;
/** Below this many exercises read with a set count, the plan cannot be checked. */
export const MIN_ROWS_READ = 3;
/** Set counts outside this range are not read as set counts. */
const MAX_SETS = 10;

/** The level the targets use, from the stored profile's free-text level. */
export function progressionLevel(level: unknown): ProgressionLevel {
  const text = typeof level === 'string' ? level : '';
  if (/\badvanced\b/i.test(text)) return 'Advanced';
  if (/\bintermediate\b/i.test(text)) return 'Intermediate';
  return 'Beginner';
}

/**
 * The targets for a plan of `days` sessions a week of `sessionMinutes` each,
 * for a user at `level`. `days` and `sessionMinutes` are the values the plan
 * request states (buildPlanMessages clamps them the same way). Returns null
 * when the sessions are too short to hold even one exercise at the
 * per-exercise target; the plan then gets the soft instruction, as before.
 */
export function computeProgressionTargets(days: number, sessionMinutes: number, level: unknown): ProgressionTargets | null {
  const lvl = progressionLevel(level);
  const minSetsPerExercise = STANDARD_SETS[lvl] + EXTRA_SETS;
  const main = sessionMinutes - WARMUP_MINUTES;
  const fastest = Math.floor(main / FASTEST_SET_MINUTES);
  if (!Number.isFinite(days) || days < 1 || fastest < minSetsPerExercise) return null;
  const standard = days * Math.min(Math.floor(main / STANDARD_SET_MINUTES), MAX_STANDARD_SETS_PER_SESSION[lvl]);
  // Integer arithmetic: 80 * 1.1 is 88.00000000000001 in floating point.
  const raised = Math.ceil((standard * (100 + VOLUME_STEP_PERCENT)) / 100);
  return {
    days,
    sessionMinutes,
    level: lvl,
    minSetsPerExercise,
    minWeeklySets: Math.min(raised, days * fastest),
    targetRpe: TARGET_RPE[lvl],
  };
}

const reserveFor = (rpe: number) => 10 - rpe;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The targets as one sentence, for the instruction, the correction and the note. */
export function describeTargets(t: ProgressionTargets): string {
  return `every exercise done for sets and repetitions has at least ${plural(t.minSetsPerExercise, 'working set')}; ` +
    `the week has at least ${plural(t.minWeeklySets, 'working set')} in total, with every training day written out; ` +
    `and the plan states an effort of RPE ${t.targetRpe} (about ${plural(reserveFor(t.targetRpe), 'repetition')} in reserve) for working sets`;
}

/** The Adaptation line for a plan the server progresses. Fixed wording; every value is a number computed here. */
export function progressionInstruction(t: ProgressionTargets): string {
  return `Recent coaching was rated too easy, so progress load or volume in this plan. The app checks the plan against these targets: ${describeTargets(t)}. ` +
    `That is one more set per exercise than standard and about ${VOLUME_STEP_PERCENT} percent more weekly volume than standard for ${plural(t.days, 'session')} of ${t.sessionMinutes} minutes. ` +
    `Put the plan in a Markdown table with Sets and Reps columns, stay within ${t.sessionMinutes} minutes per session, and keep warm-ups and recovery in place.`;
}

// ------------------------------------------------------------------ reading a plan

export interface PlanRow {
  /** Working sets, the lower end of a range ("3-4" is 3: the plan only promises 3). */
  sets: number;
  /** Prescribed in time (seconds or minutes) rather than repetitions. */
  timed: boolean;
}

const WARMUP_ROW = /warm[\s-]?up|cool[\s-]?down|stretch|mobility/i;
/**
 * A prescription in time rather than repetitions, read at the start of what
 * follows the set count ("30 sec", "45-60 s", "1 min", "hold"), so a rest
 * period later on the line ("4 x 8 (2 min rest)") does not count.
 */
const TIMED = /^[\s,;:x×*-]*(?:(?:max\s+)?hold\b|\d+(?:\.\d+)?(?:\s*[-–]\s*\d+(?:\.\d+)?)?\s*(?:s|sec|secs|seconds?|min|mins|minutes?)\b|\d+\s*["″])/i;
const isTimed = (prescription: string) => TIMED.test(prescription);
/** A table's delimiter row; GitHub Markdown allows a single hyphen per cell ("|:-:|"). */
const SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const LIST_ITEM = /^\s*(?:[-*+•]|\d+[.)])\s+/;
/** "4 x 8", "4 sets x 8", "3-4 × 10", "4x8-10", "4 sets of 8", "3 x 30 s", "3 x max". */
const SETS_BY_REPS = /(?<![\d.])(\d{1,2})\s*(?:[-–]\s*\d{1,2}\s*)?(?:sets?\s*)?(?:[x×*]|sets?\s+of)\s*(\d|max\b|amrap\b)/i;
/** "4 sets", "3-4 sets" (a list line that gives sets and reps apart). */
const SETS_WORD = /(?<![\d.])(\d{1,2})\s*(?:[-–]\s*\d{1,2}\s*)?sets?\b/i;
/**
 * Repetitions or a time on the same line. A list line read through SETS_WORD
 * alone must also have one, or it is an instruction ("- Next week, add 1
 * set"), not an exercise (review of 10 December 2026).
 */
const REPS_OR_TIME = /\d\s*(?:reps?|repetitions?|s|sec|secs|seconds?|min|mins|minutes?)\b|\bamrap\b|\bmax\s+reps\b/i;

const cellsOf = (line: string) => {
  const cells = line.split('|').map((c) => c.trim());
  if (cells.length && cells[0] === '') cells.shift();
  if (cells.length && cells[cells.length - 1] === '') cells.pop();
  return cells;
};

const firstInt = (cell: string): number | null => {
  const m = cell.match(/(?<![\d.])(\d{1,2})(?![\d.])/);
  return m ? Number(m[1]) : null;
};

const validSets = (n: number | null): n is number => n !== null && n >= 1 && n <= MAX_SETS;

/** The text without bold markers and code ticks, so "**4**" reads as 4. A single "*" may be a times sign. */
const plain = (text: string) => text.replace(/\*\*|__|`/g, '');

function tableRows(header: string[], body: string[][]): PlanRow[] {
  const h = header.map((c) => plain(c).toLowerCase());
  const combo = h.findIndex((c) => /sets?\s*(?:[x×*/]|and|&)\s*(?:reps?|time|duration)/.test(c));
  const sets = combo >= 0 ? -1 : h.findIndex((c) => /^(?:working\s+)?sets?\b/.test(c));
  const reps = h.findIndex((c, i) => i !== combo && i !== sets && /\b(?:reps?|repetitions|time|duration)\b/.test(c));
  const name = h.findIndex((c) => /exercise|movement|drill|activity/.test(c));
  if (combo < 0 && sets < 0) return [];
  const rows: PlanRow[] = [];
  for (const cells of body) {
    const label = plain(cells[name >= 0 ? name : 0] ?? '');
    if (WARMUP_ROW.test(label)) continue;
    if (combo >= 0) {
      const cell = plain(cells[combo] ?? '');
      const m = cell.match(SETS_BY_REPS);
      const n = m ? Number(m[1]) : firstInt(cell);
      if (!validSets(n)) continue;
      const rest = m ? cell.slice((m.index ?? 0) + m[0].length - m[2].length) : cell;
      rows.push({ sets: n, timed: isTimed(rest) });
    } else {
      const n = firstInt(plain(cells[sets] ?? ''));
      if (!validSets(n)) continue;
      const repCell = reps >= 0 ? plain(cells[reps] ?? '') : '';
      rows.push({ sets: n, timed: isTimed(repCell) });
    }
  }
  return rows;
}

/**
 * The exercises of a plan that carry a set count, in order: rows of Markdown
 * tables with a Sets column (or a "Sets x Reps" column), and list items such
 * as "Goblet squat: 4 x 10" or "Push-ups, 3 sets of 12". Warm-up, cool-down
 * and stretching rows are left out: they are not working sets.
 */
export function readPlanRows(text: string): PlanRow[] {
  const lines = String(text ?? '').split('\n');
  const rows: PlanRow[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.includes('|') && i + 1 < lines.length && SEPARATOR.test(lines[i + 1])) {
      const header = cellsOf(line);
      const body: string[][] = [];
      let j = i + 2;
      while (j < lines.length && lines[j].includes('|') && lines[j].trim() !== '') {
        if (!SEPARATOR.test(lines[j])) body.push(cellsOf(lines[j]));
        j += 1;
      }
      rows.push(...tableRows(header, body));
      i = j - 1;
      continue;
    }
    if (line.includes('|') || !LIST_ITEM.test(line)) continue;
    const item = plain(line);
    if (WARMUP_ROW.test(item)) continue;
    const byReps = item.match(SETS_BY_REPS);
    const m = byReps ?? (REPS_OR_TIME.test(item) ? item.match(SETS_WORD) : null);
    if (!m || !validSets(Number(m[1]))) continue;
    rows.push({ sets: Number(m[1]), timed: isTimed(item.slice((m.index ?? 0) + m[0].length - (m[2]?.length ?? 0))) });
  }
  return rows;
}

/** An RPE range wider than this describes the scale ("RPE 1-10"), not a prescription ("RPE 7-8"). */
const MAX_RPE_RANGE = 3;
/**
 * A line that IS a warm-up or cool-down row or item ("- Warm-up: ...",
 * "| Cool-down stretch | ..."). Only the start of the line counts: a summary
 * sentence that mentions the warm-up in passing still states the plan's effort.
 */
const WARMUP_LINE = /^\s*(?:[-*+•]|\d+[.)]|\|)?\s*(?:warm[\s-]?up|cool[\s-]?down|stretch|mobility)/i;

/**
 * The hardest effort the plan states, as RPE: the top of an RPE range, or 10
 * minus the bottom of a reps-in-reserve range. Two things are not read
 * (review of 10 December 2026): the scale itself ("on an RPE 1-10 scale"),
 * which read as a stated effort of 10 and met every target, and effort on a
 * warm-up or cool-down line, which is not the working sets' effort.
 */
export function statedEffort(text: string): number | null {
  const source = plain(String(text ?? ''))
    .split('\n')
    .filter((line) => !WARMUP_LINE.test(line))
    .join('\n');
  const values: number[] = [];
  for (const m of source.matchAll(/\bRPE\s*(?:of|at|:|=|~|about|around|of about)?\s*(\d{1,2}(?:\.\d)?)(?:\s*(?:[-–/]|to)\s*(\d{1,2}(?:\.\d)?))?/gi)) {
    // "RPE 7/10" is 7 out of ten, not a range up to 10.
    if (m[2] !== undefined && Number(m[2]) === 10 && /\//.test(m[0])) {
      values.push(Number(m[1]));
      continue;
    }
    if (m[2] !== undefined && Number(m[2]) - Number(m[1]) > MAX_RPE_RANGE) continue;
    values.push(Number(m[2] ?? m[1]));
  }
  for (const m of source.matchAll(/\bRIR\s*(?:of|:|=|~)?\s*(\d)(?:\s*(?:[-–]|to)\s*\d)?|(?<![\d.])(\d)(?:\s*(?:[-–]|to)\s*\d)?\s*(?:RIR\b|(?:reps?|repetitions?)\s+(?:left\s+)?in\s+(?:the\s+)?(?:reserve|tank))/gi)) {
    values.push(10 - Number(m[1] ?? m[2]));
  }
  const valid = values.filter((v) => v >= 1 && v <= 10);
  return valid.length ? Math.max(...valid) : null;
}

// ------------------------------------------------------------------ the check

export type ProgressionShortfall =
  | { target: 'format'; read: number }
  | { target: 'sets_per_exercise'; meeting: number; of: number }
  | { target: 'weekly_sets'; found: number }
  | { target: 'effort'; found: number | null };

/** Every target the plan misses. An empty list means the plan meets all of them. */
export function checkProgression(text: string, t: ProgressionTargets): ProgressionShortfall[] {
  const rows = readPlanRows(text);
  const shortfalls: ProgressionShortfall[] = [];
  const counted = rows.filter((r) => !r.timed);
  if (counted.length < MIN_ROWS_READ) {
    shortfalls.push({ target: 'format', read: counted.length });
  } else {
    const meeting = counted.filter((r) => r.sets >= t.minSetsPerExercise).length;
    if (meeting < Math.ceil(SETS_SHARE_REQUIRED * counted.length)) {
      shortfalls.push({ target: 'sets_per_exercise', meeting, of: counted.length });
    }
    const weekly = rows.reduce((sum, r) => sum + r.sets, 0);
    if (weekly < t.minWeeklySets) shortfalls.push({ target: 'weekly_sets', found: weekly });
  }
  const effort = statedEffort(text);
  if (effort === null || effort < t.targetRpe) shortfalls.push({ target: 'effort', found: effort });
  return shortfalls;
}

/** A shortfall in words. Fixed wording; the only values are numbers. */
export function describeShortfall(s: ProgressionShortfall, t: ProgressionTargets): string {
  switch (s.target) {
    case 'format':
      return `the plan could not be read: fewer than ${MIN_ROWS_READ} exercises were given a number of sets`;
    case 'sets_per_exercise':
      return `only ${s.meeting} of the ${plural(s.of, 'exercise')} done for sets and repetitions had at least ${plural(t.minSetsPerExercise, 'working set')}`;
    case 'weekly_sets':
      return `the week had ${plural(s.found, 'working set')}, below the ${t.minWeeklySets} required`;
    case 'effort':
      return s.found === null
        ? `no effort was stated (RPE ${t.targetRpe} required)`
        : `the hardest stated effort was RPE ${s.found}, below the RPE ${t.targetRpe} required`;
  }
}

/** The line added to the correction for the one retry. */
export function progressionCorrection(shortfalls: ProgressionShortfall[], t: ProgressionTargets): string {
  return `- The draft did not meet the progression targets the app set for this user: ${shortfalls.map((s) => describeShortfall(s, t)).join('; ')}. ` +
    `Write the plan again so that it meets every target: ${describeTargets(t)}. ` +
    `Write every training day out in full in a Markdown table with Sets and Reps columns, and stay within ${t.sessionMinutes} minutes per session.`;
}

/** What the user is told when the plan they receive still misses the targets. */
export function progressionNote(t: ProgressionTargets): string {
  return `Progression for this week: your recent sessions were rated too easy, so use at least ${plural(t.minSetsPerExercise, 'working set')} on every exercise done for sets and repetitions, ` +
    `at least ${plural(t.minWeeklySets, 'working set')} across the week, and an effort of about RPE ${t.targetRpe} (about ${plural(reserveFor(t.targetRpe), 'repetition')} in reserve) on working sets. ` +
    `Stay within ${t.sessionMinutes} minutes per session, keep the warm-up and recovery, and ease off if anything hurts.`;
}
