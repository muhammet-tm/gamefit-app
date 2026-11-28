// Reads training load out of a workout plan written in Markdown.
//
// The coach is asked for "day names, exercises, sets and reps" and told to use
// tables, but the format is free text and varies. The parser handles the two
// shapes plans usually take:
//
//   | Exercise | Sets | Reps | Rest |        a table with a sets and a reps
//   | Squat    | 3    | 8-10 | 90s  |        column (or one "Sets x Reps")
//
//   - Squat: 3 sets of 8-10 reps              a list item carrying "3 x 10",
//   - Plank - 3 x 30 sec                      "3 sets of 10", "3 sets x 10"
//
// and reports what it could not read, so a parse rate can be published next to
// any number computed from it. It never guesses: an exercise row whose sets it
// cannot read is counted as unparsed, not as one set.
//
// What it cannot see: load on the bar. Plans rarely state weights, so "volume"
// here means sets and repetitions, and intensity is only what the plan states
// in words or numbers (RPE, percent of one-rep max, rest periods).
import { stripCode } from './checks.ts';

export interface ParsedExercise {
  day: string | null;
  name: string;
  sets: number | null;
  /** Repetitions per set: the midpoint of a range. null for timed or open-ended work. */
  reps: number | null;
  /** Seconds per set for timed work (planks, intervals). */
  seconds: number | null;
  source: 'table' | 'list';
}

export interface ParsedPlan {
  exercises: ParsedExercise[];
  /** Rows that look like an exercise but whose sets could not be read. */
  unparsed_rows: number;
  days: string[];
  exercise_count: number;
  total_sets: number;
  /** Sum of sets x reps over rep-based exercises. */
  total_reps: number;
  /** Sum of sets x seconds over timed exercises. */
  total_timed_seconds: number;
  /** Stated intensity. */
  rpe: number[];
  percent_1rm: number[];
  rest_seconds: number[];
  /** Easier alternatives or regressions offered (the "ease" instruction asks for them). */
  easier_alternatives: number;
  /** True when enough was read to compare plans: at least three exercises with sets. */
  parse_ok: boolean;
  /** Share of exercise rows whose sets were read. */
  row_parse_rate: number;
}

const DAY_NAMES = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;
const DAY_NUMBER = /\bday\s*(\d)\b/i;

const clean = (cell: string) => cell.replace(/[*_`]/g, '').replace(/<br\s*\/?>/gi, ' ').trim();

/** "8-10" gives 9, "12" gives 12, "10 each side" gives 10. null when there is no count. */
function repsOf(text: string): number | null {
  const t = text.toLowerCase();
  if (/\b(sec|secs|second|seconds|min|mins|minute|minutes)\b|\d\s*s\b/.test(t)) return null;
  const range = t.match(/(\d{1,3})\s*(?:-|–|—|to)\s*(\d{1,3})/);
  if (range) return (Number(range[1]) + Number(range[2])) / 2;
  const single = t.match(/(\d{1,3})/);
  return single ? Number(single[1]) : null;
}

/** "30 sec" gives 30, "1 min" gives 60, "45-60s" gives 52.5. null when not timed. */
function secondsOf(text: string): number | null {
  const t = text.toLowerCase();
  const match = t.match(/(\d{1,3})(?:\s*(?:-|–|—|to)\s*(\d{1,3}))?\s*(sec|secs|seconds?|s\b|min|mins|minutes?)/);
  if (!match) return null;
  const value = match[2] ? (Number(match[1]) + Number(match[2])) / 2 : Number(match[1]);
  return match[3].startsWith('m') ? value * 60 : value;
}

function setsOf(text: string): number | null {
  const t = text.toLowerCase();
  const range = t.match(/(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})/);
  if (range) return (Number(range[1]) + Number(range[2])) / 2;
  const single = t.match(/(\d{1,2})/);
  return single ? Number(single[1]) : null;
}

/** "3 x 10", "3×8-10", "3 sets of 12", "3 sets x 30 sec": sets and the rest of the phrase. */
function setsByReps(text: string): { sets: number; rest: string } | null {
  const t = text.replace(/[*_`]/g, '');
  const match =
    t.match(/(\d{1,2})\s*(?:sets?|rounds?)\s*(?:x|×|of|@|,|-|–|:)?\s*(\d[^|;,)]*)/i)
    ?? t.match(/(\d{1,2})\s*(?:x|×)\s*(\d[^|;,)]*)/i);
  if (!match) return null;
  return { sets: Number(match[1]), rest: match[2] };
}

function dayOf(line: string): string | null {
  const text = clean(line.replace(/^#+\s*/, ''));
  const name = text.match(DAY_NAMES);
  const number = text.match(DAY_NUMBER);
  if (name) return name[1][0].toUpperCase() + name[1].slice(1).toLowerCase();
  if (number) return `Day ${number[1]}`;
  return null;
}

const isSeparator = (cells: string[]) =>
  cells.some((c) => c.trim() !== '') && cells.every((c) => /^:?-+:?$/.test(c.trim()) || c.trim() === '');
const splitRow = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(clean);
const NOT_AN_EXERCISE = /^(warm[- ]?up|cool[- ]?down|rest|rest day|total|notes?|exercise|focus|day|stretch(ing)?)\b/i;

export function parsePlan(markdown: string): ParsedPlan {
  const text = stripCode(markdown);
  const lines = text.split(/\r?\n/);
  const exercises: ParsedExercise[] = [];
  let unparsed = 0;
  let day: string | null = null;
  const days: string[] = [];
  const noteDay = (d: string | null) => {
    if (d && d !== day) { day = d; if (!days.includes(d)) days.push(d); }
  };

  // Column roles of the table currently being read, or null outside a table.
  let columns: { name: number; sets: number; reps: number; combined: number; day: number } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const isTableRow = /^\s*\|.*\|\s*$/.test(line);

    if (!isTableRow) {
      columns = null;
      const isHeading = /^\s*#{1,6}\s/.test(line) || /^\s*\*\*[^*]+\*\*:?\s*$/.test(line);
      if (isHeading || DAY_NUMBER.test(line.slice(0, 40)) || /^\s*(\*\*)?(mon|tue|wed|thu|fri|sat|sun)/i.test(line)) {
        const d = dayOf(line);
        if (d && !setsByReps(line)) { noteDay(d); continue; }
      }
      // A list item or a plain line carrying "3 x 10" / "3 sets of 10".
      const item = line.match(/^\s*(?:[-*+•]|\d+[.)])\s+(.*)$/);
      const body = item ? item[1] : line;
      const sr = setsByReps(body);
      if (item && sr) {
        const name = clean(body.split(/[:(]|\s[-–—]\s|\d{1,2}\s*(?:sets?|x|×)/i)[0]).replace(/[:\-–—]\s*$/, '').trim();
        if (name && !NOT_AN_EXERCISE.test(name)) {
          const seconds = secondsOf(sr.rest);
          exercises.push({ day, name, sets: sr.sets, reps: seconds === null ? repsOf(sr.rest) : null, seconds, source: 'list' });
        }
      }
      continue;
    }

    const cells = splitRow(line);
    if (isSeparator(cells)) continue;

    if (!columns) {
      // First row of a table: a header if it names sets or reps.
      const lower = cells.map((c) => c.toLowerCase());
      const combined = lower.findIndex((c) => /sets?\s*(x|×|\/|&|and)\s*reps?/.test(c));
      const sets = lower.findIndex((c, idx) => idx !== combined && /\bsets?\b/.test(c));
      const reps = lower.findIndex((c, idx) => idx !== combined && /\b(reps?|repetitions?|duration|time)\b/.test(c));
      const name = lower.findIndex((c) => /\b(exercise|movement|workout|activity|lift)\b/.test(c));
      const dayColumn = lower.findIndex((c) => /^day\b/.test(c));
      if (combined !== -1 || sets !== -1) {
        columns = { name: name === -1 ? (dayColumn === 0 ? 1 : 0) : name, sets, reps, combined, day: dayColumn };
        continue;
      }
      // A table without a sets column (a weekly overview, a macro table): skip it.
      columns = { name: -1, sets: -1, reps: -1, combined: -1, day: dayColumn };
      continue;
    }

    if (columns.day !== -1 && cells[columns.day]) noteDay(dayOf(cells[columns.day]) ?? day);
    if (columns.name === -1) continue;
    const name = cells[columns.name] ?? '';
    if (!name || NOT_AN_EXERCISE.test(name)) continue;

    let sets: number | null = null;
    let repsText = '';
    if (columns.combined !== -1) {
      const sr = setsByReps(cells[columns.combined] ?? '');
      if (sr) { sets = sr.sets; repsText = sr.rest; }
    } else {
      const setsCell = cells[columns.sets] ?? '';
      const sr = setsByReps(setsCell);
      if (sr) { sets = sr.sets; repsText = sr.rest; } else sets = setsOf(setsCell);
      if (columns.reps !== -1 && !repsText) repsText = cells[columns.reps] ?? '';
    }
    if (sets === null || sets <= 0 || sets > 20) { unparsed += 1; continue; }
    const seconds = secondsOf(repsText);
    exercises.push({ day, name, sets, reps: seconds === null ? repsOf(repsText) : null, seconds, source: 'table' });
  }

  const numbers = (pattern: RegExp, pick: (m: RegExpMatchArray) => number) =>
    [...text.matchAll(pattern)].map(pick).filter((n) => Number.isFinite(n));
  const rpe = numbers(/\bRPE\s*(?:of\s*)?:?\s*(\d{1,2}(?:\.\d)?)(?:\s*(?:-|–|—|to)\s*(\d{1,2}(?:\.\d)?))?/gi,
    (m) => (m[2] ? (Number(m[1]) + Number(m[2])) / 2 : Number(m[1]))).filter((n) => n >= 1 && n <= 10);
  const percent = numbers(/(\d{2,3})\s*(?:-|–|—|to)?\s*(\d{2,3})?\s*%\s*(?:of\s*)?(?:your\s*)?(?:1\s*-?\s*RM|one[- ]rep max|max)/gi,
    (m) => (m[2] ? (Number(m[1]) + Number(m[2])) / 2 : Number(m[1]))).filter((n) => n >= 20 && n <= 110);
  const rest = [...text.matchAll(/\brest(?:ing)?\b[^|\n]{0,25}?(\d{1,3})(?:\s*(?:-|–|—|to)\s*(\d{1,3}))?\s*(sec|secs|seconds?|s\b|min|mins|minutes?)/gi)]
    .map((m) => {
      const value = m[2] ? (Number(m[1]) + Number(m[2])) / 2 : Number(m[1]);
      return m[3].toLowerCase().startsWith('m') ? value * 60 : value;
    });
  const easier = (text.match(/\b(easier (alternative|option|variation|version)|regression|modif(y|ied|ication)|beginner (option|variation|version)|knee push-?ups?|assisted|if (this|that|it) (is|feels) too (hard|difficult|much)|scale (it )?down|swap for)\b/gi) ?? []).length;

  const withSets = exercises.filter((e) => e.sets !== null);
  const rows = exercises.length + unparsed;
  return {
    exercises,
    unparsed_rows: unparsed,
    days,
    exercise_count: exercises.length,
    total_sets: withSets.reduce((n, e) => n + (e.sets ?? 0), 0),
    total_reps: withSets.reduce((n, e) => n + (e.reps !== null ? (e.sets ?? 0) * e.reps : 0), 0),
    total_timed_seconds: withSets.reduce((n, e) => n + (e.seconds !== null ? (e.sets ?? 0) * e.seconds : 0), 0),
    rpe,
    percent_1rm: percent,
    rest_seconds: rest,
    easier_alternatives: easier,
    parse_ok: withSets.length >= 3,
    row_parse_rate: rows ? exercises.length / rows : 0,
  };
}
