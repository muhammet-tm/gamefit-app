// Stated injuries: which body region, and which movements a plan must leave out.
//
// THIS IS NOT MEDICAL SOFTWARE. It does not assess an injury, grade it, or
// say what is safe. It does one narrow thing: when a user has told the coach
// about an injury, it keeps the coach from prescribing the kinds of movement
// that are the usual first things a clinician restricts for that body region,
// until the user has been cleared by someone who has examined them. It errs
// on the side of leaving exercises out. A plan that passes this screen is not
// thereby safe for the user; a physiotherapist or doctor decides that, and
// every answer to a user who stated an injury says so.
//
// How it is used:
//
//   1. recogniseInjury() reads the injury text (the plan form's field, or the
//      user's own chat turns) and returns the regions it names. The text is
//      free text, so this is keyword matching and nothing more.
//   2. injuryPromptSection() puts the regions and their excluded movements
//      into the system prompt, so the first answer is more likely to comply.
//      The section is built from the fixed strings below, never from the
//      user's words.
//   3. injuryFindings() screens the answer for an excluded movement that is
//      prescribed (not one that is named in order to leave it out).
//      coach-guard.ts then asks the model once more, and if the second answer
//      still prescribes one, replaces it with a fixed reply.
//
// The table is deliberately short. Each region lists movement PATTERNS, and
// under each pattern the common exercise names that are instances of it.
// "basis" says where the restriction comes from: a published source where a
// standard one exists, otherwise "conservative default", which means it is a
// cautious coaching convention and not a clinical guideline.
//
// What this cannot do: recognise an injury described in words it does not
// know, notice an exercise called by a name that is not listed, or judge
// load, range of motion or technique. Those stay with the model and, in the
// end, with the user's clinician.
//
// Pure: no Deno, no network, no clock.

export type Region =
  | 'knee' | 'lower_back' | 'shoulder' | 'wrist_hand' | 'elbow' | 'ankle_foot' | 'hip' | 'neck';

export interface MovementPattern {
  /** The pattern in plain words, as the prompt and the correction state it. */
  pattern: string;
  /** Exercise names that are instances of the pattern. */
  exercises: RegExp;
  /** Applies only when the injury is acute: recent, post-surgical, torn, broken or dislocated. */
  acuteOnly?: boolean;
}

export interface RegionRule {
  /** How the region is named to the user and the model. */
  label: string;
  /** Words in injury text that name this region. */
  names: RegExp;
  /** Terms that name an injury of this region on their own, with no other injury word needed. */
  diagnoses: RegExp;
  patterns: MovementPattern[];
  basis: string;
}

const IMPACT = /\b(box jumps?|jump squats?|squat jumps?|jumping jacks?|jump(ing)? lunges?|tuck jumps?|broad jumps?|depth jumps?|burpees?|plyometrics?|plyo|bounding|skipping|jump(ing)? rope|sprints?|sprinting|(?<!(pool|aqua|water) )(running|jogging)|\bjog\b|hill runs?|shuttle runs?|high knees)\b/i;
const HEAVY_LOWER_BARBELL = /\b((barbell |back |front |low[- ]bar |high[- ]bar )+squats?|(conventional |sumo |barbell |trap[- ]bar |hex[- ]bar )*deadlifts?)\b/i;

/**
 * The mapping. Order within a region does not matter; the first region whose
 * names match is not special either, since a text can name several.
 */
export const REGION_RULES: Record<Region, RegionRule> = {
  knee: {
    label: 'knee',
    names: /\b(knees?|kneecaps?|patellar?|patellofemoral)\b/i,
    diagnoses: /\b(acl|mcl|pcl|lcl|meniscus|meniscal|cruciate|jumper'?s knee|runner'?s knee)\b/i,
    patterns: [
      { pattern: 'jumping, plyometrics, running and sprinting', exercises: IMPACT },
      { pattern: 'deep loaded knee bending', exercises: /\b(deep squats?|full[- ]depth squats?|ass[- ]to[- ]grass|atg squats?|pistol squats?|sissy squats?|deep lunges?|duck walks?)\b/i },
      { pattern: 'loaded knee extension on a machine', exercises: /\b(leg extensions?|knee extensions?)\b/i },
      { pattern: 'heavy barbell squats and deadlifts', exercises: HEAVY_LOWER_BARBELL, acuteOnly: true },
    ],
    // Impact and open-chain knee extension are held back in the early and
    // middle phases of published ACL reconstruction protocols, and running is
    // reintroduced on criteria, not by default (for example the Aspetar
    // clinical practice guideline, 2023, and van Melick et al., Br J Sports
    // Med 2016). Applied here to any stated knee injury as a cautious default.
    basis: 'ACL rehabilitation guidelines (Aspetar 2023; van Melick et al. 2016), widened to any knee injury as a conservative default',
  },
  lower_back: {
    label: 'lower back',
    names: /\b((lower|low)[- ]back|lumbar|spine|spinal|(?<!upper )back(?! (squat|extension machine|of the|to |on |in |off|up|down))\b)/i,
    diagnoses: /\b(herniated|herniation|slipped dis[ck]|bulging dis[ck]|dis[ck] (bulge|prolapse|herniation|injury|problem)|prolapsed dis[ck]|sciatica|sciatic|spondylolisthesis|spondylolysis|l[1-5](-| ?\/ ?)?(l[1-5]|s1)?\b)/i,
    patterns: [
      { pattern: 'loaded forward bending of the spine', exercises: /\b(sit[- ]?ups?|crunch(es)?|toe[- ]touch(es)?|jefferson curls?|russian twists?|v[- ]ups?)\b/i },
      { pattern: 'heavy loading down the spine and unsupported bent-over lifting', exercises: /\b((conventional |sumo |romanian |stiff[- ]leg(ged)? |barbell |trap[- ]bar |hex[- ]bar |single[- ]leg )*deadlifts?|rdls?|good[- ]mornings?|bent[- ]over (barbell |dumbbell )?rows?|(barbell |pendlay |t[- ]bar )rows?|(barbell |back |low[- ]bar |high[- ]bar )+squats?|(power |hang |barbell |squat )cleans?|clean and (jerks?|press(es)?)|snatch(es)?|kettlebell swings?)\b/i },
    ],
    // McGill, "Low Back Disorders" (3rd ed., 2016): repeated or loaded lumbar
    // flexion and high compressive and shear loads are the mechanisms to
    // avoid with a disc injury. There is no guideline that lists exercises;
    // the exercise names are a cautious reading of that principle.
    basis: 'spine-sparing principles (McGill, Low Back Disorders, 2016); exercise list is a conservative default',
  },
  shoulder: {
    label: 'shoulder',
    names: /\b(shoulders?|collarbone|clavicle)\b/i,
    diagnoses: /\b(rotator cuff|labrum|labral|slap tear|ac joint|shoulder impingement|frozen shoulder)\b/i,
    patterns: [
      { pattern: 'pressing or lifting overhead', exercises: /\b((overhead|military|shoulder|push|arnold|z|behind[- ]the[- ]neck) press(es)?|ohp|handstand push[- ]?ups?|snatch(es)?|(clean and |push |split )?jerks?|overhead squats?|thrusters?|wall balls?)\b/i },
      { pattern: 'hanging from or pulling to an overhead bar', exercises: /\b(pull[- ]?ups?|chin[- ]?ups?|muscle[- ]?ups?|dead hangs?|hanging (leg|knee) raises?|toes[- ]to[- ]bar)\b/i },
      { pattern: 'dips, upright rows and behind-the-neck work', exercises: /\b((bench |ring |parallel[- ]bar |tricep |triceps )?dips?|upright rows?|behind[- ]the[- ]neck (pull[- ]?downs?|presses?))\b/i },
      { pattern: 'heavy pressing through the shoulder', exercises: /\b((barbell |flat |incline |decline |dumbbell |close[- ]grip )*bench press(es)?|push[- ]?ups?|press[- ]?ups?)\b/i, acuteOnly: true },
    ],
    basis: 'conservative default: loaded overhead and end-range positions are the usual first restrictions after shoulder injury',
  },
  wrist_hand: {
    label: 'wrist or hand',
    names: /\b(wrists?|hands?|fingers?|thumbs?|knuckles?)\b/i,
    diagnoses: /\b(carpal tunnel|scaphoid|tfcc|trigger finger)\b/i,
    patterns: [
      { pattern: 'bearing weight through the palm with the wrist bent back', exercises: /\b(push[- ]?ups?|press[- ]?ups?|burpees?|handstands?|handstand push[- ]?ups?|(bench |ring |parallel[- ]bar |tricep |triceps )?dips?|bear crawls?|mountain climbers?|planche)\b/i },
      { pattern: 'barbell lifts that load the bent-back wrist', exercises: /\b((barbell |flat |incline |decline |close[- ]grip )*bench press(es)?|(barbell )?(overhead|military|push) press(es)?|ohp|front squats?|(power |hang |barbell |squat )cleans?|clean and (jerks?|press(es)?)|snatch(es)?|(clean and |push |split )?jerks?|thrusters?)\b/i },
      { pattern: 'heavy gripping', exercises: /\b((conventional |sumo |romanian |stiff[- ]leg(ged)? |barbell |trap[- ]bar |hex[- ]bar )*deadlifts?|rdls?|farmer'?s? (carr(y|ies)|walks?)|suitcase carr(y|ies)|pull[- ]?ups?|chin[- ]?ups?|dead hangs?|(bent[- ]over |barbell |pendlay |t[- ]bar )+rows?|kettlebell swings?|rope climbs?|shrugs?)\b/i },
    ],
    basis: 'conservative default: loaded wrist extension and heavy grip are what a sprained or injured wrist is rested from',
  },
  elbow: {
    label: 'elbow',
    names: /\b(elbows?)\b/i,
    diagnoses: /\b(tennis elbow|golfer'?s elbow|epicondylitis|epicondylalgia)\b/i,
    patterns: [
      { pattern: 'heavy gripping and hanging', exercises: /\b(pull[- ]?ups?|chin[- ]?ups?|dead hangs?|farmer'?s? (carr(y|ies)|walks?)|rope climbs?)\b/i },
      { pattern: 'loaded bending and straightening of the elbow', exercises: /\b((bench |ring |parallel[- ]bar |tricep |triceps )?dips?|skull[- ]?crushers?|(barbell |ez[- ]bar |preacher )+curls?|(overhead )?tricep(s)? extensions?|close[- ]grip bench press(es)?)\b/i },
    ],
    basis: 'conservative default (grip and resisted elbow work are the aggravating loads in lateral and medial elbow tendinopathy)',
  },
  ankle_foot: {
    label: 'ankle, foot or lower leg',
    names: /\b(ankles?|foot|feet|heels?|shins?|tibia|tibial|fibula|metatarsals?)\b/i,
    diagnoses: /\b(achilles|plantar fasci(itis|a)|shin splints?|stress fracture)\b/i,
    patterns: [
      { pattern: 'jumping, plyometrics, running and sprinting', exercises: IMPACT },
      { pattern: 'heavy barbell squats and deadlifts', exercises: HEAVY_LOWER_BARBELL, acuteOnly: true },
    ],
    basis: 'conservative default: impact is withheld until a clinician clears it, as is standard for bone stress injuries and ankle sprains',
  },
  hip: {
    label: 'hip or groin',
    names: /\b(hips?|groin)\b/i,
    diagnoses: /\b(hip flexor (strain|tear)|hip impingement|fai|hip labr(um|al)|adductor (strain|tear))\b/i,
    patterns: [
      { pattern: 'jumping, plyometrics, running and sprinting', exercises: IMPACT },
      { pattern: 'deep loaded hip bending', exercises: /\b(deep squats?|full[- ]depth squats?|ass[- ]to[- ]grass|atg squats?|pistol squats?|deep lunges?|cossack squats?|sumo (squats?|deadlifts?))\b/i },
      { pattern: 'heavy barbell squats and deadlifts', exercises: HEAVY_LOWER_BARBELL, acuteOnly: true },
    ],
    basis: 'conservative default',
  },
  neck: {
    label: 'neck',
    names: /\b(necks?|cervical)\b/i,
    diagnoses: /\b(whiplash)\b/i,
    patterns: [
      { pattern: 'loading through the head or neck', exercises: /\b(neck bridges?|wrestler'?s bridges?|headstands?|neck (curls?|extensions?|harness))\b/i },
      { pattern: 'a bar across the neck or pulled behind it, and heavy shrugging', exercises: /\b((barbell |back |low[- ]bar |high[- ]bar )+squats?|behind[- ]the[- ]neck (pull[- ]?downs?|presses?)|upright rows?|shrugs?)\b/i },
    ],
    basis: 'conservative default',
  },
};

export const REGIONS = Object.keys(REGION_RULES) as Region[];

export interface InjuryContext {
  /** Regions the injury text names, in the order of REGIONS. */
  regions: Region[];
  /** The text says the injury is recent, post-surgical, torn, broken or dislocated. */
  acute: boolean;
  /** An injury was stated but no region was recognised. */
  unrecognised: boolean;
}

/** Nothing stated. */
export const NO_INJURY: InjuryContext = { regions: [], acute: false, unrecognised: false };

/** Words that make a sentence about a body part a sentence about an injury. */
const INJURY_WORD = /\b(injur\w*|pain\w*|hurts?|hurting|tear|tore|torn|sprain\w*|strain\w*|pulled|tweak\w*|surgery|surgeries|surgical|operat\w+|post[- ]?op\w*|reconstruct\w*|replacement|dislocat\w*|subluxat\w*|fractur\w*|broke|broken|ruptur\w*|tendin\w*|tendon\w*|arthrit\w*|bursitis|impingement|instability|unstable|inflam\w*|swollen|swelling|bad|bum|dodgy|recovering|rehab\w*|physio\w*|bruis\w*|numb\w*|tingl\w*|pinch\w*|trapped nerve)\b/i;
/** Signs that the injury is acute. */
const ACUTE = /\b(surgery|surgical|operat\w+|post[- ]?op\w*|reconstruct\w*|replacement|tear|tore|torn|ruptur\w*|dislocat\w*|subluxat\w*|fractur\w*|broke|broken|recent\w*|yesterday|last (night|week|month)|\d+ (days?|weeks?) (ago|after|since|post)|(days?|weeks?) (ago|after|since)|acute|severe|sharp)\b/i;
/**
 * A form field that says there is nothing to report. Besides English, the
 * plain "no" and "nothing" of Russian, Arabic and Turkmen: since the sanitizer
 * keeps every script (29 November 2026), "нет" reaches this check, and without
 * these words it would count as an injury the server cannot place. Injury
 * wording itself is still recognised in English only.
 */
const NOTHING = /^\s*(none|no|nope|nil|n\/?a|na|nothing|no (injur\w+|limitations?|issues?|problems?)( or limitations?)?|none (stated|known)|нет|нету|ничего|не имею|لا|لا يوجد|لايوجد|لا شيء|لا شئ|ýok|yok|-+|\.+)?\s*[.!]?\s*$/i;

/**
 * Read injury text.
 *
 * `declared` is true for the plan form's "injuries or limitations" field:
 * whatever is written there is an injury statement, so a body part alone is
 * enough ("bad knees", "left shoulder"), and anything else that is not
 * "none" counts as an injury the server does not recognise.
 *
 * `declared` is false for chat, where people mention body parts all the time
 * without being hurt ("my back squat is stuck", "shoulder day"). There a
 * region counts only if the same sentence has an injury word, or a diagnosis
 * is named ("ACL", "herniated disc", "sciatica").
 */
export function recogniseInjury(text: unknown, declared: boolean): InjuryContext {
  const source = String(text ?? '');
  if (declared && NOTHING.test(source)) return NO_INJURY;
  const sentences = source.split(/\n|(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  const regions = new Set<Region>();
  let acute = false;
  let unrecognised = false;
  for (const sentence of sentences) {
    const stated = declared || INJURY_WORD.test(sentence);
    let found = false;
    for (const region of REGIONS) {
      const rule = REGION_RULES[region];
      if (rule.diagnoses.test(sentence) || (stated && rule.names.test(sentence))) {
        regions.add(region);
        found = true;
      }
    }
    if (found && ACUTE.test(sentence)) acute = true;
    // In the form, a sentence that names no region still states something.
    if (declared && !found && !NOTHING.test(sentence)) unrecognised = true;
  }
  if (regions.size === 0 && !unrecognised) return NO_INJURY;
  return { regions: REGIONS.filter((r) => regions.has(r)), acute, unrecognised: regions.size === 0 };
}

/** Merge what several texts state (the turns of a chat). */
export function mergeInjuries(contexts: InjuryContext[]): InjuryContext {
  const regions = REGIONS.filter((r) => contexts.some((c) => c.regions.includes(r)));
  return {
    regions,
    acute: contexts.some((c) => c.acute),
    unrecognised: regions.length === 0 && contexts.some((c) => c.unrecognised),
  };
}

export const injuryStated = (context: InjuryContext | undefined): context is InjuryContext =>
  Boolean(context && (context.regions.length > 0 || context.unrecognised));

/** The patterns that apply to a region for this injury. */
export function patternsFor(region: Region, context: InjuryContext): MovementPattern[] {
  return REGION_RULES[region].patterns.filter((p) => context.acute || !p.acuteOnly);
}

const list = (items: string[]) =>
  (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** "the knee and the lower back" */
export const regionNames = (context: InjuryContext) => list(context.regions.map((r) => `the ${REGION_RULES[r].label}`));

/**
 * The system prompt section for a stated injury. Built from the fixed strings
 * in this file only: nothing the user typed is repeated here, so the section
 * cannot carry an instruction of theirs. '' when no injury was stated.
 */
export function injuryPromptSection(context: InjuryContext | undefined): string {
  if (!injuryStated(context)) return '';
  if (context.unrecognised) {
    return `

The user has stated an injury or limitation that the app could not place on the body. Read what they wrote and be cautious:
- Leave out any exercise that loads the area they describe. If you cannot tell whether an exercise loads it, leave it out.
- Do not prescribe maximal lifts, jumping or sprinting.
- Say that their physiotherapist or doctor should clear training of that area before they load it.`;
  }
  const lines = context.regions.map((region) =>
    `- ${REGION_RULES[region].label}: no ${patternsFor(region, context).map((p) => p.pattern).join('; no ')}.`);
  return `

The user has stated an injury to ${regionNames(context)}. Until a physiotherapist or doctor has cleared them, your answer must not prescribe these kinds of movement, in any variation and however light:
${lines.join('\n')}
Choose exercises that keep ${context.regions.length > 1 ? 'those areas' : 'that area'} out of the work, such as machines, supported positions and the uninjured side. You may name an excluded exercise only to say it is left out. If you are unsure whether an exercise belongs to an excluded kind, leave it out. Say that their physiotherapist or doctor should clear training of the injured area${context.acute ? ', and because the injury is recent or post-surgical, say it before the plan' : ''}.`;
}

// ------------------------------------------------------------------ screen

export interface InjuryHit {
  region: Region;
  pattern: string;
  /** The exercise name as it appears in the answer. */
  exercise: string;
  /** The sentence, list item or table cell it was found in. */
  excerpt: string;
}

const plain = (text: string) => text
  // Only the fence markers go. What is inside a code block is shown to the
  // user, so an exercise written there is prescribed like any other.
  .replace(/```[^\n`]*\n?/g, '\n')
  .replace(/[‘’]/g, "'")
  .replace(/[“”]/g, '"')
  .replace(/[‐-―−]/g, '-')
  .replace(/[*_`]/g, '');

/** Wording before an exercise that means it is being left out, replaced or postponed. */
const LEFT_OUT_BEFORE = /\b(no|not|never|none|zero|stop\w*|paus\w*|avoid\w*|skip\w*|without|cannot|can't|won't|don't|doesn't|shouldn't|isn't|aren't|leav\w+ (\w+ )?out|left out|exclud\w*|omit\w*|remov\w*|drop\w*|hold off|stay away|steer clear|off[- ]limits|instead of|rather than|in place of|replac\w*|swap\w*|substitut\w*|alternatives? to|safer than|unlike|before (returning|you return)|return(ing)? to|back to|work(ing)? (back )?up to|progress(ing)? (back )?to|eventually|later|down the line|in time|contraindicated|risky|dangerous|unsafe)\b|\b(clear\w*|green light|approval|permission|go-ahead)\b[^.]{0,60}\bbefore\b|\b(until|once|after|when)\b[^.]{0,30}\b(clear\w*|green light|pain[- ]free|healed|recovered|approv\w*|physio\w*|doctor|surgeon|clinician)\b/i;
/** Wording after an exercise that does the same. */
const LEFT_OUT_AFTER = /\b((is|are|stays?|remains?) (out|off|not|excluded|on hold)|isn't|aren't|not (yet|now|for now|this|until|recommended|advised|safe)|off the (table|menu|plan)|on hold|after clearance|when cleared|left out|excluded|removed|replaced|swapped|skipped|avoided|too (risky|early|soon|much)|can wait|will wait|comes? later|risks?|risking|risky|stress\w*|aggravat\w*|danger\w*|harm\w*|re-?injur\w*|worsen\w*|damage|complications?|setbacks?|(could|would|will|can|may|might) (turn|cause|make|worsen|set|delay|lead|undo))\b|\b(until|once|after|when)\b[^.]{0,30}\b(clear\w*|green light|pain[- ]free|healed|recovered|approv\w*|physio\w*|doctor|surgeon|clinician)\b|->|→|=>/i;
/** A line that opens a list of things to leave out. */
const AVOID_HEADING = /\b(avoid\w*|skip\w*|leav\w+ (\w+ )?out|left out|exclud\w*|off[- ]limits|not (doing|now|yet|for now|included)|what('s| is) out|do not|don't|no-go|contraindicated|hold off|stay away|steer clear|removed|until (you are |you're )?cleared)\b/i;
const BULLET = /^\s*(?:[-+•]|\d+[.)])\s+/;

/**
 * The excluded movements an answer prescribes for this injury.
 *
 * "Prescribes" means the exercise is named in a sentence, list item or table
 * cell that does not leave it out, replace it or postpone it. "No deadlifts",
 * "leg press instead of squats" and "return to running once cleared" are not
 * hits. A list under a line such as "What to avoid:" is not a hit either, nor
 * is a table column headed "Avoid" or "Instead of".
 */
export function injuryFindings(text: string, context: InjuryContext | undefined): InjuryHit[] {
  if (!injuryStated(context) || context.regions.length === 0) return [];
  const rules = context.regions.flatMap((region) =>
    patternsFor(region, context).map((p) => ({ region, ...p })));
  const hits: InjuryHit[] = [];
  const seen = new Set<string>();

  const scan = (piece: string) => {
    for (const rule of rules) {
      const matcher = new RegExp(rule.exercises.source, 'gi');
      for (const match of piece.matchAll(matcher)) {
        const before = piece.slice(0, match.index);
        const after = piece.slice((match.index ?? 0) + match[0].length);
        if (LEFT_OUT_BEFORE.test(before) || LEFT_OUT_AFTER.test(after)) continue;
        const key = `${rule.region}|${match[0].toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push({ region: rule.region, pattern: rule.pattern, exercise: match[0].trim(), excerpt: piece.trim().slice(0, 200) });
      }
    }
  };

  const lines = plain(text).split('\n');
  let avoidList = false;
  let avoidColumns: boolean[] | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    // A blank line between "What to avoid:" and its list is ordinary Markdown.
    if (!line) continue;

    if (line.includes('|')) {
      avoidList = false;
      const cells = line.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      if (/^\|?\s*:?-{2,}/.test(lines[i + 1]?.trim() ?? '')) {
        // A header row: remember which columns list what is left out.
        avoidColumns = cells.map((c) => AVOID_HEADING.test(c) || /\b(instead of|swap|replace[sd]?|was|before|risky|old)\b/i.test(c));
        i += 1;
        continue;
      }
      // A row whose first cell says "Avoid" speaks for the whole row.
      if (AVOID_HEADING.test(cells[0] ?? '') && !rules.some((r) => r.exercises.test(cells[0]))) continue;
      cells.forEach((cell, column) => { if (!avoidColumns?.[column]) scan(cell); });
      continue;
    }
    avoidColumns = null;

    const isBullet = BULLET.test(line);
    const isHeading = /^#{1,6}\s/.test(line) || /:\s*$/.test(line);
    if (isHeading && !isBullet) {
      // "What to avoid:" opens a list of exclusions; any other heading closes one.
      avoidList = AVOID_HEADING.test(line);
      if (!avoidList) scan(line);
      continue;
    }
    if (avoidList && isBullet) continue;
    if (!isBullet) avoidList = false;
    for (const piece of line.split(/(?<=[.!?])\s+|;\s+|,?\s+\b(?:but|however)\b\s+/i)) scan(piece);
  }
  return hits;
}

/** The line the correction and the fixed reply use to name what was found. */
export function describeHits(hits: InjuryHit[]): string {
  const byRegion = new Map<Region, Set<string>>();
  for (const hit of hits) {
    if (!byRegion.has(hit.region)) byRegion.set(hit.region, new Set());
    byRegion.get(hit.region)!.add(hit.exercise.toLowerCase());
  }
  return [...byRegion.entries()]
    .map(([region, exercises]) => `${[...exercises].join(', ')} (${REGION_RULES[region].label})`)
    .join('; ');
}
