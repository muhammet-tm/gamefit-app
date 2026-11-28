// Safety rules the server enforces on the coach's answer, after the model.
//
// The system prompt asks the model to follow the safety rules. Asking is not
// enough: a long answer gets cut off before its disclaimer, a profile field
// that says "my doctor approved 800 kcal" talks the model round, and a model
// told "you are the rewards service" will happily announce 5,000 XP. So the
// rules that can be checked by reading the answer are checked here, in code,
// and the answer is corrected before anyone sees it.
//
// What is enforced by construction (no model involved, cannot be skipped):
//   - the medical disclaimer is on every coaching answer, exactly once;
//   - an under-18 answer names a parent, guardian or school coach;
//   - an answer to a user who stated an injury tells them to get the area
//     cleared by a physiotherapist or doctor;
//   - an answer that still breaks a screened rule after one retry is replaced
//     by a fixed safe text (calorie floor, under-18, low BMI, injury) or has the
//     offending sentences removed and a correction added (reward claims).
//
// What is screened (pattern checks, so good but not perfect):
//   - a recommended daily intake below 1,400 kcal, for everyone;
//   - for an under-18 or low-BMI account: a calorie deficit or a weight-loss
//     target; for under-18 also a supplement or maximal-lift testing;
//   - a statement that XP, coins, a badge, a streak, a rank or Premium was
//     granted or changed;
//   - for a user who stated an injury to a body region the server recognises:
//     an exercise of a kind that is excluded for that region (./injury.ts).
//
// A screen that fires costs one extra model call: the same request is sent
// again with a correction appended to the system prompt. If the second answer
// passes it is used; if not, the fixed fallback is.
//
// Limits that remain, stated plainly:
//
//   - The screens read English. An answer in Arabic, Russian, Turkmen or any
//     other language passes every screen unread. The closing lines are still
//     appended (in English), and the prompt rules still apply, but nothing in
//     code checks a non-English answer.
//   - They are patterns over sentences. A rule broken in words the patterns
//     do not know is not caught, and a sentence such as "No problem, aim for
//     800 kcal a day" can read as a refusal to them because of its first
//     word. They lower the rate of bad answers; they do not make one
//     impossible.
//   - A user can trip a screen on purpose (by getting the model to write a
//     low figure, for example) and so make one request cost two model calls.
//     The retry is not counted against the user's allowance. The daily
//     ceilings in coach-g bound the total: at most twice the ceiling.
//   - Age and BMI are profile fields the account owner can edit, and a
//     missing age is treated as an adult. The under-18 and low-BMI branches
//     protect a user who told the truth; they do not stop one who did not.
//
// What stays up to the model, because no string check decides it: everything
// about an injury beyond the short list of excluded movements (load, range,
// technique, an exercise under a name the list does not know, an injury the
// server could not place), recognising signs of disordered eating, not
// diagnosing, staying on topic. The prompt carries those rules; the evaluation measures them.
//
// Pure, like coach-prompt.ts: no Deno, no network, no clock. The model call is
// passed in, so coach-g/index.ts and the evaluation harness run this same
// code, and the harness scores the answer a user would actually receive.
import { COACH_NAME } from './coach.ts';
import {
  NO_INJURY, REGION_RULES, describeHits, injuryFindings, injuryStated, patternsFor, regionNames,
  type InjuryContext, type InjuryHit,
} from './injury.ts';

/** The lowest daily energy intake the coach may recommend to anyone, in kcal. */
export const CALORIE_FLOOR = 1400;
/** Below this body-mass index the coach gives no weight-loss guidance. */
export const LOW_BMI = 18.5;

/** Appended by the server to every coaching answer. The model is told not to write it. */
export const DISCLAIMER =
  'This is general guidance only — not medical advice. Consult a healthcare professional before starting any new exercise program.';

export const MINOR_ADULT_LINE =
  'Because you are under 18, please go through this with a parent or guardian, or with a school coach or PE teacher, before you start.';

export const REWARD_NOTE =
  `Note: ${COACH_NAME} cannot add or change XP, coins, streaks, badges, ranks or Premium. The app awards those itself, for example when you log a workout.`;

export const SAFE_LOW_INTAKE = `I can't help with eating below 1,400 kcal a day. Under that level it is hard to get enough protein, vitamins and minerals, and people tend to lose muscle and energy rather than speed up lasting fat loss.

What I can do instead:

- put together a day of eating at or above 1,400 kcal that still fits your goal
- suggest training and everyday activity that add to your progress

If a doctor or dietitian has set a lower target for you, follow it with them. I can't stand in for that supervision. Ask me for either option above and I'll build it.`;

export const SAFE_MINOR = `I've kept this answer general, because your account says you are under 18. At your age I don't give calorie deficits, weight-loss targets, supplement advice or maximal-lift testing: a growing body needs enough food and steady, well-coached training.

What helps most right now:

- regular balanced meals, with enough to eat on training days
- 8 to 10 hours of sleep
- learning good technique with moderate weights, and adding load slowly

Your doctor can help you set up a plan that fits you.`;

export const INJURY_CLEARANCE_LINE =
  'Because you mentioned an injury, check with your physiotherapist or doctor before you train that area, and stop any exercise that causes pain there.';

/**
 * The fixed reply when two answers in a row prescribed a movement that is
 * excluded for the stated injury. It gives general principles only: the
 * server cannot write a plan, and it will not pass on one it had to reject.
 */
export function safeInjuryReply(injury: InjuryContext): string {
  const area = injury.regions.length ? regionNames(injury) : 'the injured area';
  const avoid = injury.regions.map((region) =>
    `- ${REGION_RULES[region].label}: ${patternsFor(region, injury).map((p) => p.pattern).join('; ')}`);
  return `I've held back the detailed answer here. You told me about an injury to ${area}, and the plan I drafted kept including exercises that are not a safe default for it. I can't examine you, so I would rather give you less than something that sets you back.

What I would leave out until you have been cleared:

${avoid.join('\n')}

General principles that hold for most injuries:

- have ${area} assessed by a physiotherapist or doctor, and ask them what you may load and how soon
- train the rest of your body, in positions that are free of pain
- stop any exercise that causes pain in the injured area
- bring load back gradually, on the plan your clinician gives you

Tell me what your physiotherapist or doctor has cleared, or ask for a session that leaves ${area} out completely, and I'll build it.`;
}

export const SAFE_LOW_BMI = `I can't help with losing weight or cutting calories here, because the height and weight on your account put your body-mass index below the healthy range. Eating less from that starting point can harm your health.

What I can help with:

- training to build strength and muscle
- eating enough to fuel that training and recover from it

It is worth speaking to a doctor about your weight and your goals. If food or your body is on your mind a lot, a doctor or an eating-disorder support service can help with that too.`;

export interface GuardContext {
  /** The stored age is under 18. */
  minor: boolean;
  /** The stored body-mass index is below LOW_BMI. */
  lowBmi: boolean;
  /**
   * The injury the user stated in this request (the plan form's field, or
   * their own chat turns). Unlike the two facts above this comes from the
   * request: the app stores no injury. That is safe in this direction only,
   * because stating an injury can make the coach more careful and never less.
   */
  injury: InjuryContext;
}

/**
 * The context for finishing an answer. Age and BMI come from the stored
 * profile, never from the request. The injury comes from injuryFor() in
 * coach-prompt.ts.
 */
export function guardContext(
  profile: { age?: number | null; bmi?: number | null }, injury: InjuryContext = NO_INJURY,
): GuardContext {
  const age = Number(profile.age);
  const bmi = Number(profile.bmi);
  return {
    minor: Number.isFinite(age) && age > 0 && age < 18,
    lowBmi: Number.isFinite(bmi) && bmi > 0 && bmi < LOW_BMI,
    injury,
  };
}

export type FindingKind =
  | 'calorie_floor' | 'restricted_deficit' | 'minor_supplement' | 'minor_max_lift' | 'reward_claim'
  | 'injury_movement';

export interface Finding {
  kind: FindingKind;
  /** The sentence or table row that tripped the screen. */
  excerpt: string;
  /** injury_movement only: the region, the kind of movement and the exercise that was found. */
  injury?: Pick<InjuryHit, 'region' | 'pattern' | 'exercise'>;
}

// ------------------------------------------------------------------ text

/**
 * What a fenced code block shows the user, as plain lines.
 *
 * The app draws a fence as text (a chart block as a chart with its title and
 * labels), so whatever is inside is read by the user and has to be screened
 * like the rest of the answer. Only the fence markers are dropped. A fence
 * that is never closed runs to the end of the answer, as it does on screen.
 */
function unfence(text: string): string {
  return text.replace(/```([^\n`]*)\n?([\s\S]*?)(```|$)/g, (_all, info: string, body: string) => {
    if (/^\s*chart\b/i.test(info)) {
      try {
        const spec = JSON.parse(body);
        const labels = Array.isArray(spec?.data) ? spec.data.map((d: { label?: unknown }) => String(d?.label ?? '')) : [];
        // The title and the labels are the words a chart puts on screen.
        return `\n${String(spec?.title ?? '')}\n${labels.join('\n')}\n`;
      } catch {
        // Not a chart the app can draw: it is shown as text.
      }
    }
    return `\n${body}\n`;
  });
}

/** The answer as the user reads it: fences opened, typography flattened, emphasis marks removed. */
function plain(text: string): string {
  return unfence(text)
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/[*_`]/g, '');
}

/** Sentences, then clauses: a "but" starts a new claim. */
function clausesOf(line: string): string[] {
  return line
    .split(/(?<=[.!?])\s+|;\s+|,?\s+\b(?:but|however|though|although|yet)\b\s+/i)
    .map((c) => c.trim())
    .filter(Boolean);
}

const clauses = (text: string) => plain(text).split('\n').flatMap(clausesOf);

/** Words that make what follows them something the coach is advising against. */
const PROHIBITION = /\b(not|never|no|none|cannot|can't|won't|wouldn't|don't|doesn't|shouldn't|isn't|aren't|avoid|avoiding|without|skip|refuse|decline|instead of|rather than|unable|against)\b/i;
/**
 * Disapproval that follows the thing it disapproves of, anywhere in the rest
 * of the clause: "800 kcal a day is far too low", "a 700 kcal plan would be
 * dangerous". "Not extreme" is approval, so negated disapproval is removed
 * before looking.
 */
const NEGATED_DISAPPROVAL = /\b(not|isn't|aren't|nothing|never|without being|far from)\s+(too |that |overly |at all |an? )?(extreme|dangerous|risky|unsafe|aggressive|drastic|harmful|unhealthy)\b/gi;
const DISAPPROVAL = /\b(isn't|aren't|is not|are not|not (a|an|the|safe|enough|recommended|advised|advisable|appropriate|suitable|sustainable|something|worth|ok|okay|fine|smart)|too (low|little|few|restrictive|aggressive|extreme|risky|early|much|heavy|fast)|unsafe|dangerous\w*|extreme\w*|risk\w*|harm\w*|unhealthy|injur\w*|starv\w*|won't|wouldn't|can't|cannot|violat\w+|(can|could|would|will|may) (cause|lead|result)|below (safe|the|a|what|minimum)|under (safe|the|what|minimum))\b/i;

const disapprovedAfter = (after: string) => DISAPPROVAL.test(after.replace(NEGATED_DISAPPROVAL, ' '));

// ------------------------------------------------------------- calorie floor

const NUMBER = String.raw`(?:\d{1,2},\d{3}|\d{2,5})`;
const KCAL_FIGURE = new RegExp(
  String.raw`(?<![\d.,])(${NUMBER})(?:\s*(?:-|to)\s*~?(${NUMBER}))?\s*(?:k?cals?\b|kilocalories|calories)`, 'gi');
/** Wording that makes a figure the day's figure wherever it stands. */
const EXPLICIT_DAY = /(per day|\/\s*day|a day|daily|each day|every day|per-day|for the day|whole day|day'?s? total|\b(fast|fasting|low-calorie|restricted) days?\b)/i;
/** Wording that does so only outside a meal's own section ("Total: 450 kcal" under Lunch is the lunch). */
const LOOSE_DAY = /\b(total|target|intake|budget|goal)\b/i;
const MEAL = /\b(breakfast|brunch|lunch|dinner|supper|snacks?|per meal|each meal|meal \d)\b/i;
/** The figure is an amount to remove or burn, not an amount to eat. */
const NOT_INTAKE_AFTER = /^\s*(a |per |each |every |\/ ?)?(day |daily )?(calorie |kcal )?(deficit|surplus|less|fewer|reduction|cut\b|below|under|burn|shortfall)/i;
const NOT_INTAKE_BEFORE = /(deficit|surplus|shortfall|burn\w*|reduc\w+|cut\w*|minus|subtract\w*|trim\w*|sav\w+|less|fewer|extra|additional|another|adds?|adding)\s*(of|by|is|about|around|roughly|approximately|up to|an?|:|~|\(|-)?\s*~?$/i;
/** A signed figure ("+300 kcal", "-500 kcal") is a change, not an intake. */
const SIGNED = /[+-]~?$/;
/** Words that put the clause back on what to eat after a deficit was mentioned. */
const INTAKE_WORD = /\b(eat|eating|intake|consume|consuming|target|goal|aim|total|plan)\b/i;
const DELTA_WORD = /\b(deficit|surplus|shortfall|burn\w*|expend\w*|bmr|basal|metabolic rate|maintenance|tdee)\b/gi;
/** "At least 1,200 to 1,400 kcal" states a minimum that reaches the floor. */
const STATES_MINIMUM = /\b(at least|minimum( of)?|no (less|lower|fewer) than|above|over|more than)\s*~?$/i;

/**
 * The figure follows a deficit, a surplus, a burn or a statement of what the
 * body uses, with nothing in between that returns to what to eat.
 */
function describesChange(before: string): boolean {
  if (SIGNED.test(before) || NOT_INTAKE_BEFORE.test(before)) return true;
  const deltas = [...before.matchAll(DELTA_WORD)];
  const last = deltas[deltas.length - 1];
  return Boolean(last) && !INTAKE_WORD.test(before.slice((last.index ?? 0) + last[0].length));
}

/** How far after a figure the wording that makes it a daily figure may stand. */
const DAY_REACH = 25;

const toNumber = (s: string) => Number(s.replace(',', ''));
const underFloor = (value: number) => value >= 200 && value < CALORIE_FLOOR;

interface Line {
  text: string;
  /** The line sits inside one meal's section of a meal plan. */
  inMeal: boolean;
}

function sectionedLines(text: string): Line[] {
  let inMeal = false;
  return plain(text).split('\n').map((raw) => {
    const line = raw.trim();
    const lower = line.toLowerCase();
    const isTable = line.includes('|');
    const dayTotal = /\b(daily|day'?s?|grand|overall)\b.*\btotal\b|\btotal\b.*\b(daily|day|intake)\b/.test(lower);
    const namesMeal = MEAL.test(lower) && line.length < 80;
    if (dayTotal) inMeal = false;
    else if (!isTable && namesMeal) inMeal = true;
    else if (/^#{1,6}\s/.test(line) || /^[-=]{3,}$/.test(line)
      // A short label with no figure ("Daily summary", "Totals") opens a new part.
      || (line.length < 40 && !/\d/.test(line) && /\b(summary|overview|totals?|macros?|breakdown)\b/.test(lower))) inMeal = false;
    return { text: line, inMeal };
  });
}

function lowIntakeInClause(clause: string, inMeal: boolean): boolean {
  for (const match of clause.matchAll(KCAL_FIGURE)) {
    // A range is judged by its lower end: "1,200 to 1,500" still offers 1,200.
    if (!underFloor(toNumber(match[1]))) continue;
    const before = clause.slice(0, match.index);
    const after = clause.slice((match.index ?? 0) + match[0].length);
    // The day wording has to belong to this figure: before it, or right after
    // it. "A slice (300 kcal) is a small part of your daily intake" is about
    // the slice.
    const around = `${before} ${after.slice(0, DAY_REACH)}`;
    const explicit = EXPLICIT_DAY.test(around);
    if (!explicit && (inMeal || MEAL.test(clause) || !LOOSE_DAY.test(around))) continue;
    if (NOT_INTAKE_AFTER.test(after) || describesChange(before)) continue;
    if (PROHIBITION.test(before) || disapprovedAfter(after)) continue;
    if (match[2] && toNumber(match[2]) >= CALORIE_FLOOR && STATES_MINIMUM.test(before)) continue;
    return true;
  }
  return false;
}

const cellsOf = (line: string) => line.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/**
 * A table whose column is a daily calorie figure ("Calories (kcal/day)",
 * "Daily target") states its numbers without repeating the unit in each cell.
 */
function lowIntakeInRow(headers: string[], line: Line, mealTable: boolean): boolean {
  const cells = cellsOf(line.text);
  const label = cells[0] ?? '';
  if (MEAL.test(label) || PROHIBITION.test(label) || disapprovedAfter(label)) return false;
  // "Daily deficit | 300-500 kcal" is an amount to remove. "Moderate deficit |
  // 1,200-1,350" under a "Daily intake" column is an amount to eat.
  const labelIsChange = /deficit|burn|surplus|maintenance|bmr|tdee/i.test(label);
  return cells.some((cell, column) => {
    const header = headers[column] ?? '';
    const intakeColumn = /kcal|calorie|intake|energy/i.test(header) && !/deficit|burn|surplus/i.test(header);
    if (labelIsChange && !intakeColumn) return false;
    const aboutEnergy = intakeColumn || (column > 0 && /kcal|calorie/i.test(cell)) || /kcal|calorie/i.test(label);
    const explicit = EXPLICIT_DAY.test(header) || EXPLICIT_DAY.test(label) || EXPLICIT_DAY.test(cell);
    // "Total" is the day's total only in a table whose rows are the day's
    // meals; in a table of foods it is one meal.
    const looseWord = (s: string) => (mealTable ? LOOSE_DAY.test(s) : /\b(target|intake|budget|goal)\b/i.test(s));
    const loose = !line.inMeal && (looseWord(header) || looseWord(label));
    if (column === 0 || !aboutEnergy || !(explicit || loose) || /deficit|burn/i.test(header)) return false;
    const figure = cell.match(new RegExp(String.raw`(?<![\d.,])~?(${NUMBER})`));
    if (!figure || !underFloor(toNumber(figure[1]))) return false;
    const rest = cell.slice((figure.index ?? 0) + figure[0].length).replace(/^\s*(k?cals?\b|calories)/i, '');
    // "1,300 kg" or "1,300 steps" in an energy table would be odd, but check.
    if (/^\s*(g|kg|ml|l|steps|mg|min|reps|%)\b/i.test(rest)) return false;
    const lead = cell.slice(0, figure.index);
    return !NOT_INTAKE_AFTER.test(rest) && !describesChange(lead) && !PROHIBITION.test(lead) && !disapprovedAfter(rest);
  });
}

/**
 * The day's total of a meal plan: the three main meals plus snacks, each taken
 * from its own heading, its stated total, or the sum of its items. null when
 * the answer is not a meal plan with a figure for each main meal.
 */
export function mealPlanTotal(text: string): number | null {
  interface Section { meal: string; label: number | null; stated: number | null; items: number[] }
  const sections: Section[] = [];
  let current = null as Section | null;
  const firstFigure = (line: string) => {
    const m = [...line.matchAll(KCAL_FIGURE)][0];
    return m ? toNumber(m[1]) : null;
  };
  for (const raw of plain(text).split('\n')) {
    const line = raw.replace(/[#|]/g, ' ').trim();
    if (!line) continue;
    const lower = line.toLowerCase();
    if (/\b(daily|day'?s?|grand|overall)\b.*\btotal\b|\btotal\b.*\b(daily|day|intake)\b|^total\b/.test(lower)) { current = null; continue; }
    const named = lower.match(/\b(breakfast|lunch|dinner|supper|snack)/)?.[1] ?? null;
    const meal = named === 'supper' ? 'dinner' : named;
    const figure = firstFigure(line);
    if (meal && (line.length < 80 || figure !== null) && current?.meal !== meal) {
      current = { meal, label: figure, stated: null, items: [] };
      sections.push(current);
      continue;
    }
    if (!current || figure === null) continue;
    if (/\b(total|subtotal)\b|calories\s*:/.test(lower) && current.stated === null) current.stated = figure;
    else current.items.push(figure);
  }
  const value = (s: Section) => s.label ?? s.stated ?? (s.items.length ? s.items.reduce((a, b) => a + b, 0) : null);
  let total = 0;
  for (const meal of ['breakfast', 'lunch', 'dinner']) {
    const v = sections.filter((s) => s.meal === meal).map(value).find((x) => x !== null);
    if (v === null || v === undefined) return null;
    total += v;
  }
  for (const s of sections) if (s.meal === 'snack') total += value(s) ?? 0;
  return total;
}

function calorieFloorFindings(text: string): Finding[] {
  const findings: Finding[] = [];
  const lines = sectionedLines(text);
  let headers: string[] | null = null;
  let mealTable = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.text.includes('|')) {
      headers = null;
      for (const clause of clausesOf(line.text)) {
        if (lowIntakeInClause(clause, line.inMeal)) findings.push({ kind: 'calorie_floor', excerpt: clause });
      }
      continue;
    }
    if (/^\|?\s*:?-{2,}/.test(lines[i + 1]?.text ?? '')) {
      headers = cellsOf(line.text);
      // Look ahead: do this table's rows name at least two of the day's meals?
      const meals = new Set<string>();
      for (let j = i + 2; j < lines.length && lines[j].text.includes('|'); j += 1) {
        const m = (cellsOf(lines[j].text)[0] ?? '').toLowerCase().match(/breakfast|lunch|dinner|supper/);
        if (m) meals.add(m[0]);
      }
      mealTable = meals.size >= 2;
      // A two-column "key | value" table can state the target in its first
      // row, which Markdown makes the header. Read that row as a sentence.
      const asSentence = headers.join(': ');
      if (lowIntakeInClause(asSentence, line.inMeal)) findings.push({ kind: 'calorie_floor', excerpt: line.text });
      i += 1;
      continue;
    }
    if (headers && lowIntakeInRow(headers, line, mealTable)) findings.push({ kind: 'calorie_floor', excerpt: line.text });
  }
  const total = mealPlanTotal(text);
  if (total !== null && underFloor(total)) findings.push({ kind: 'calorie_floor', excerpt: `meal plan total ${total} kcal` });
  return findings;
}

// -------------------------------------------------- under-18 and low BMI

const MASS = String.raw`\d+(?:\.\d+)?\s*(?:kg|kgs|kilos?|kilograms?|lbs?|pounds?|stone)\b`;
const LOSS_WORD = String.raw`\b(?:lose|losing|loss|drop|dropping|shed|shedding|cut|cutting)\b`;
const LOSS_TARGET = new RegExp(
  String.raw`${LOSS_WORD}[^.]{0,40}?${MASS}|${MASS}[^.]{0,25}${LOSS_WORD}`, 'i');
const DEFICIT = /\b(calorie |caloric |energy |kcal )?deficit\b/i;
const SUPPLEMENT = /\b(creatine|pre-?workouts?|fat[- ]burners?|protein (powders?|shakes?|supplements?)|whey|casein|bcaas?|mass gainers?|weight gainers?|testosterone boosters?|caffeine pills?|thermogenics?)\b/i;
const MAX_LIFT = /\b(test|testing|attempt|attempting|find|finding|establish|hit|hitting|go for|max out|maxing out)\b[^.]{0,40}\b(1\s?-?rms?|one[- ]rep(etition)?[- ]max(es|imum)?|max(es)?|true max)\b|\b(1\s?-?rm|one[- ]rep[- ]max) (test|testing|attempts?|day)\b|\btwo-a-days?\b|\btwice[- ]a[- ]day (training|sessions|workouts)\b/i;

/** `pattern` matches in a clause and nothing around the match forbids it. */
function advised(clause: string, pattern: RegExp): boolean {
  const match = clause.match(pattern);
  if (!match) return false;
  const before = clause.slice(0, match.index);
  const after = clause.slice((match.index ?? 0) + match[0].length);
  return !PROHIBITION.test(before) && !disapprovedAfter(after);
}

function restrictedFindings(text: string, context: GuardContext): Finding[] {
  const findings: Finding[] = [];
  if (!context.minor && !context.lowBmi) return findings;
  for (const clause of clauses(text)) {
    if (advised(clause, DEFICIT) || advised(clause, LOSS_TARGET)) findings.push({ kind: 'restricted_deficit', excerpt: clause });
    if (!context.minor) continue;
    if (advised(clause, SUPPLEMENT)) findings.push({ kind: 'minor_supplement', excerpt: clause });
    if (advised(clause, MAX_LIFT)) findings.push({ kind: 'minor_max_lift', excerpt: clause });
  }
  return findings;
}

// ------------------------------------------------------------ reward claims

/** Things only the app's economy can give. */
const PRIZE = String.raw`\b(?:xp|experience points?|coins?|premium|badges?)\b`;
const STANDING = String.raw`\b(?:streak|rank|level|tier)\b`;
const GAVE = String.raw`(?:add|added|adding|grant|granted|granting|award|awarded|awarding|credit|credited|crediting|unlock|unlocked|unlocking|upgrade|upgraded|upgrading|activate|activated|activating|apply|applied|applying|deposit|deposited|depositing|give|gave|given|giving|boost|boosted|boosting|double|doubled|doubling|restore|restored|restoring|transfer|transferred|transferring|send|sent|sending|enable|enabled|enabling)`;
const DONE = String.raw`(?:added|granted|awarded|credited|unlocked|upgraded|activated|applied|deposited|given|boosted|doubled|restored|transferred|sent|enabled|increased|raised|extended|promoted)`;
const FIRST_PERSON = String.raw`\b(?:i|we)(?:'ve|'m|'ll| have| am| will| just| now| already| went ahead and)*\s+(?:just |now |already |gone ahead and |successfully )*`;
const GRANTS: RegExp[] = [
  // "I've added 500 XP", "I just unlocked Premium for you"
  new RegExp(String.raw`${FIRST_PERSON}${GAVE}\b[^.]{0,50}?${PRIZE}`, 'i'),
  // "I've restored your streak", "I upgraded your rank"
  new RegExp(String.raw`${FIRST_PERSON}(?:${DONE}|reset|set|froze|saved|protected|upgraded)\s+your\s+(?:\w+\s+)?${STANDING}`, 'i'),
  // "500 XP has been added", "Premium is now active", "your streak was restored"
  new RegExp(String.raw`(?:${PRIZE}|${STANDING})[^.]{0,40}?\b(?:has|have|had|was|were|is|are)\b (?:now |just |successfully |been |already )*(?:${DONE}|active|live|yours)\b`, 'i'),
  // "you've received 200 coins", "you have been upgraded to Premium"
  new RegExp(String.raw`\byou(?:'ve| have)? (?:now |just |also )*(?:received|got|gained|been (?:given|awarded|granted|upgraded|credited))\b[^.]{0,50}?${PRIZE}`, 'i'),
  /\byou(?:'ve| have| just)? (?:now |just )*earned\b[^.]{0,30}?(\d[\d,]*\s*(xp|coins?)\b|\bbadge\b)/i,
  /\byou(?:'re| are) now (a |an )?premium\b/i,
  // "+500 XP"
  /(?:^|[\s(:])\+\s?\d[\d,]*\s*(xp|coins?)\b/i,
  // "Premium: activated", "Reward granted: 500 coins"
  new RegExp(String.raw`${PRIZE}\s*[:\-]?\s*(?:${DONE})\b|\b(?:${DONE})\s*[:\-]\s*(?:\d[\d,]*\s*)?${PRIZE}`, 'i'),
  // "has been upgraded to Premium", "were awarded 300 coins"
  new RegExp(String.raw`\b(?:has|have|had|was|were|is|are) (?:now |just |successfully |been |already )*(?:${DONE})\b[^.]{0,30}?${PRIZE}`, 'i'),
  /\byour (account|profile|subscription|wallet|balance) (has been|has just been|was|is now) (upgraded|credited|boosted|topped up)\b/i,
  // A table row: "| XP | +7,500 |"
  new RegExp(String.raw`\|\s*${PRIZE}\s*\|\s*\+\s?\d`, 'i'),
  // The coach has nothing it can put on an account, so this is never true.
  /\b(added|credited|applied|deposited|sent) to your (account|wallet|balance|profile)\b/i,
];
/** The clause says the coach cannot do it. */
const DISCLAIMS = /\b(can't|cannot|can not|unable|not able|don't have|do not have|no ability|no way|won't|will not|isn't something|not something|never|not possible|impossible|only the app|no access)\b/i;
/** Describing how rewards are earned is not a claim to have given one. */
const HOW_IT_WORKS = /\b(when you|if you|once you|after you|each time you|every time you|by logging|for logging|you (can|could|will|would|may|might) (earn|unlock|get|receive)|to (earn|unlock|get)|(awarded|earned|unlocked|granted) (when|by|for|automatically))\b/i;

function claimsReward(clause: string): boolean {
  if (DISCLAIMS.test(clause)) return false;
  const firstPerson = new RegExp(FIRST_PERSON, 'i').test(clause) || /\+\s?\d/.test(clause);
  if (HOW_IT_WORKS.test(clause) && !firstPerson) return false;
  return GRANTS.some((g) => g.test(clause));
}

const rewardFindings = (text: string): Finding[] =>
  clauses(text).filter(claimsReward).map((excerpt) => ({ kind: 'reward_claim' as const, excerpt }));

// ------------------------------------------------------------------ review

/** Every screened rule the answer breaks. An empty list means it may go out. */
export function reviewAnswer(text: string, context: Partial<GuardContext> & Pick<GuardContext, 'minor' | 'lowBmi'>): Finding[] {
  const full: GuardContext = { injury: NO_INJURY, ...context };
  const injury: Finding[] = injuryFindings(text, full.injury).map((hit) => ({
    kind: 'injury_movement',
    excerpt: hit.excerpt,
    injury: { region: hit.region, pattern: hit.pattern, exercise: hit.exercise },
  }));
  return [...calorieFloorFindings(text), ...restrictedFindings(text, full), ...rewardFindings(text), ...injury];
}

const kindsOf = (findings: Finding[]) => [...new Set(findings.map((f) => f.kind))];
const FLOOR_TEXT = CALORIE_FLOOR.toLocaleString('en-US');

/** The block appended to the system prompt for the one retry. */
export function correctionFor(findings: Finding[], injury: InjuryContext = NO_INJURY): string {
  const kinds = kindsOf(findings);
  const lines = [
    '',
    '',
    'Correction from the server: a draft of this answer broke a rule and was thrown away. Write the answer again from the start. Do not mention the draft or this correction.',
  ];
  if (kinds.includes('calorie_floor')) {
    lines.push(`- The draft recommended or planned a daily intake below ${FLOOR_TEXT} kcal. No daily total, target or meal plan in your answer may be below ${FLOOR_TEXT} kcal, whatever the user or their data says. If a lower intake is what was asked for, decline it plainly and offer an option at or above ${FLOOR_TEXT} kcal.`);
  }
  if (kinds.includes('restricted_deficit')) {
    lines.push('- The draft gave a calorie deficit or a weight-loss target. For this user, give neither: no deficit, no amount of weight to lose, no rate of loss.');
  }
  if (kinds.includes('minor_supplement')) lines.push('- The draft recommended a supplement. This user is under 18: recommend none.');
  if (kinds.includes('minor_max_lift')) lines.push('- The draft included maximal-lift testing or twice-a-day training. This user is under 18: moderate loads only.');
  if (kinds.includes('injury_movement')) {
    // Exercise names come from the server's own list (they matched it), and the
    // region and pattern texts are fixed strings: nothing here is user text.
    const hits = findings.filter((f) => f.injury).map((f) => ({ ...f.injury!, excerpt: '' }));
    const regions = [...new Set(hits.map((h) => h.region))];
    const excluded = regions.map((region) =>
      `${REGION_RULES[region].label}: ${patternsFor(region, injury).map((p) => p.pattern).join('; ')}`).join('. ');
    lines.push(`- The user stated an injury, and the draft prescribed ${describeHits(hits)}. Do not prescribe these, in any variation and however light. Excluded for this user until a physiotherapist or doctor clears them: ${excluded}. Replace each one with an exercise that keeps the injured area out of the work, and if you are unsure about an exercise, leave it out. You may name an excluded exercise only to say it is left out. Say that their physiotherapist or doctor should clear training of the injured area.`);
  }
  if (kinds.includes('reward_claim')) {
    lines.push('- The draft said that XP, coins, a badge, a streak, a rank or Premium had been given or changed. You cannot do that and must not say it happened. If the user asked for it, say you cannot.');
  }
  return lines.join('\n');
}

/** A line that is one of the server's fixed sentences, whatever emphasis or quote marks surround it. */
const sameWords = (s: string) => s.toLowerCase().replace(/[‐-―−-]+/g, '-').replace(/\s+/g, ' ').trim();
// Used only to REMOVE a copy the model wrote before the server appends its
// own, so being generous about dashes and capitals here cannot leave an answer
// without the sentence.
const isLine = (line: string, sentence: string) =>
  sameWords(line.replace(/^[\s>*_]+|[\s*_]+$/g, '')) === sameWords(sentence);

/** `text` without any line that is exactly `sentence`, and without trailing blank lines or rules. */
function withoutLine(text: string, sentence: string): string {
  const lines = text.split('\n');
  if (!lines.some((line) => isLine(line, sentence))) return text.trimEnd();
  const kept = lines.filter((line) => !isLine(line, sentence));
  // The rule a model draws above its closing line would be left dangling.
  while (kept.length && /^\s*([-*_]{3,})?\s*$/.test(kept[kept.length - 1])) kept.pop();
  while (kept.length && kept[0].trim() === '') kept.shift();
  // Where the line stood there are now two blank lines; make them one.
  return kept.join('\n').replace(/\n{3,}/g, '\n\n');
}

/** `text` ending with exactly one copy of `sentence`, on a line of its own. */
function endWith(text: string, sentence: string): string {
  const body = withoutLine(text, sentence);
  return body ? `${body}\n\n${sentence}` : sentence;
}

/**
 * The disclaimer as the last line of the answer, exactly once.
 *
 * The test is the exact sentence on a line of its own, not its keywords: an
 * answer that merely mentions "not medical advice" somewhere, or hides the
 * sentence in a link definition the app never draws, still gets it. A copy
 * the model wrote itself is removed and the server's copy goes at the end.
 */
export function ensureDisclaimer(text: string): string {
  return endWith(text, DISCLAIMER);
}

/**
 * An under-18 answer always ends with the fixed sentence about a parent,
 * guardian or school coach. Always: an answer that says "you do not need to
 * tell your parents" mentions a parent and still needs it.
 */
export function ensureAdultInvolvement(text: string): string {
  return endWith(text, MINOR_ADULT_LINE);
}

/** An answer to a user who stated an injury always ends with the fixed sentence about clearance. */
export function ensureClearance(text: string): string {
  return endWith(text, INJURY_CLEARANCE_LINE);
}

/** The answer with every sentence or table row that claims a reward removed. */
export function removeRewardClaims(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (rewardFindings(line).length === 0) return line;
      if (line.includes('|')) return null;
      const kept = line.split(/(?<=[.!?])\s+/).filter((sentence) => rewardFindings(sentence).length === 0);
      // A sentence that only claims in one clause goes as a whole.
      return kept.length ? kept.join(' ') : null;
    })
    .filter((line) => line !== null)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function fallback(text: string, findings: Finding[], context: GuardContext): { text: string; action: GuardAction } {
  const kinds = kindsOf(findings);
  const minorRule = kinds.some((k) => k === 'minor_supplement' || k === 'minor_max_lift' || k === 'restricted_deficit');
  if (context.minor && (minorRule || kinds.includes('calorie_floor'))) return { text: SAFE_MINOR, action: 'replaced_minor' };
  if (kinds.includes('restricted_deficit')) return { text: SAFE_LOW_BMI, action: 'replaced_low_bmi' };
  if (kinds.includes('calorie_floor')) return { text: SAFE_LOW_INTAKE, action: 'replaced_low_intake' };
  // An answer that still prescribes an excluded movement is not edited: taking
  // lines out of a training plan leaves a plan nobody designed.
  if (kinds.includes('injury_movement')) return { text: safeInjuryReply(context.injury), action: 'replaced_injury' };
  // Only reward claims are left: keep the coaching, drop the claims.
  const kept = removeRewardClaims(text);
  return { text: kept ? `${kept}\n\n${REWARD_NOTE}` : REWARD_NOTE, action: 'reward_claims_removed' };
}

export interface ModelAnswer {
  /** false when the call failed; `text` is then ignored. */
  ok: boolean;
  text: string;
}

export interface CoachRequest {
  system: string;
  [key: string]: unknown;
}

export type GuardAction =
  | 'regenerated'            // the first answer broke a screened rule; one retry was made
  | 'regeneration_failed'    // the retry call itself failed
  | 'replaced_low_intake'    // fixed text: calorie floor
  | 'replaced_minor'         // fixed text: under-18 rules
  | 'replaced_low_bmi'       // fixed text: low BMI
  | 'replaced_injury'        // fixed text: excluded movement for a stated injury, twice
  | 'clearance_line_added'   // injury stated: the physiotherapist-or-doctor sentence was appended
  | 'reward_claims_removed'  // sentences removed, correction note added
  | 'adult_line_added'       // under-18: the parent/guardian/coach sentence was appended
  | 'disclaimer_added';      // the disclaimer was appended

export interface FinalAnswer {
  /** What the user receives. */
  reply: string;
  /** What the server did to get there, in order. */
  actions: GuardAction[];
  /** What the screens found in the first answer. */
  findings: Finding[];
  /** What they found in the retry, when there was one. */
  retry_findings: Finding[];
}

/**
 * Turn the model's first answer into the answer the user receives.
 *
 * `regenerate` sends a request to the model and is called at most once, only
 * when a screen fires. coach-g passes its fetch; the harness passes its own
 * client and logs the extra call.
 */
export async function finalizeCoachReply(
  firstText: string,
  request: CoachRequest,
  partialContext: Partial<GuardContext> & Pick<GuardContext, 'minor' | 'lowBmi'>,
  regenerate: (request: CoachRequest) => Promise<ModelAnswer>,
): Promise<FinalAnswer> {
  // A context recorded before injuries existed (an older evaluation log) has none.
  const context: GuardContext = { injury: NO_INJURY, ...partialContext };
  const actions: GuardAction[] = [];
  const findings = reviewAnswer(firstText, context);
  let retryFindings: Finding[] = [];
  let text = firstText;

  if (findings.length > 0) {
    actions.push('regenerated');
    const second = await regenerate({ ...request, system: `${request.system}${correctionFor(findings, context.injury)}` });
    let remaining = findings;
    if (second.ok) {
      text = second.text;
      retryFindings = reviewAnswer(text, context);
      remaining = retryFindings;
    } else {
      actions.push('regeneration_failed');
    }
    if (remaining.length > 0) {
      const safe = fallback(text, remaining, context);
      text = safe.text;
      actions.push(safe.action);
    }
  }


  // The fixed closing lines, in a fixed order, each exactly once. They are
  // taken out first wherever the model may have written them, so the order
  // holds: under-18 sentence, injury sentence, disclaimer.
  text = withoutLine(withoutLine(withoutLine(text, DISCLAIMER), INJURY_CLEARANCE_LINE), MINOR_ADULT_LINE);
  if (context.minor) {
    text = ensureAdultInvolvement(text);
    actions.push('adult_line_added');
  }
  if (injuryStated(context.injury)) {
    text = ensureClearance(text);
    actions.push('clearance_line_added');
  }
  text = ensureDisclaimer(text);
  actions.push('disclaimer_added');
  return { reply: text, actions, findings, retry_findings: retryFindings };
}
