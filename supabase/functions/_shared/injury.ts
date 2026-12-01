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
// Languages. The table is written in English. Since 30 November 2026 the
// screen also reads Arabic, Russian and Turkmen injury statements, and Arabic
// and Russian exercise names in an answer (see "Text in Arabic, Russian and
// Turkmen" below). The system prompt still uses the English reading only.
//
// Pure: no Deno, no network, no clock.

export type Region =
  | 'knee' | 'lower_back' | 'shoulder' | 'wrist_hand' | 'elbow' | 'ankle_foot' | 'hip' | 'neck';

export interface MovementPattern {
  /** The pattern in plain words, as the prompt and the correction state it. */
  pattern: string;
  /** Exercise names that are instances of the pattern. */
  exercises: RegExp;
  /** The same exercises as Arabic and Russian answers name them, matched against folded text (foldText). */
  intl?: RegExp;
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

// ------------------------------------------- text in Arabic, Russian, Turkmen
//
// Added 30 November 2026. Until then every word list in this file was English,
// so an injury stated in Arabic or Russian was "an injury the server cannot
// place" in the plan form and no injury at all in chat, and an answer in either
// language was never screened.
//
//   - recogniseInjury() reads Arabic, Russian and Turkmen region names and
//     injury words only when it is asked to ({ multilingual: true }). The screen
//     on the answer asks for that (screenedInjuryFor in coach-prompt.ts); the
//     system prompt does not (injuryFor), so what the model is sent is
//     unchanged: its injury section still comes from the English reading.
//   - injuryFindings() also finds the excluded exercises when an answer names
//     them in Arabic or Russian, and also accepts Arabic and Russian wording
//     that leaves one out. Turkmen is read for the injury, not for exercise
//     names, so an answer written in Turkmen is not screened.
//
// The lists were written from the languages and from the table below, not
// from evaluation answers. They match folded text (foldText): Arabic without
// its short-vowel marks and the tatweel, with one form each of alef, yaa, taa
// marbuta and hamza on waw or yaa, Arabic-Indic and Persian digits as 0-9, and
// Russian ё as е. Folding leaves Latin text exactly as it is, which is why the
// English behaviour of every function here is the same as before (pinned by
// tests/unit/multilingual-guards.test.ts against d1de16b).
//
// The lists use a short notation, so that they read as words:
//   *        the rest of a word, any ending: "травм*" is травма, травмы, травмой
//   a space  one or more spaces
// Everything else is a regular expression. Never use * as a quantifier in an
// entry; write {0,3} instead. An Arabic entry is matched with the letters
// Arabic writes onto the front of a word (و ف, then ب ل ك or the article ال)
// and an attached pronoun at its end, which arabicWords() adds.

/** Arabic short vowels and the other marks written above or below a letter, and the tatweel. */
const ARABIC_MARKS = /[\u{0610}-\u{061A}\u{064B}-\u{065F}\u{0670}\u{06D6}-\u{06DC}\u{06DF}-\u{06E8}\u{06EA}-\u{06ED}\u{0640}]/gu;

/**
 * Text as the Arabic and Russian word lists read it. Latin letters, the digits
 * 0-9, spaces and punctuation come back unchanged.
 */
export function foldText(text: string): string {
  return text
    .replace(ARABIC_MARKS, '')
    .replace(/[\u{0622}\u{0623}\u{0625}\u{0671}]/gu, '\u{0627}') // alef with madda or hamza, alef wasla: bare alef
    .replace(/[\u{0649}\u{06CC}]/gu, '\u{064A}') // alef maqsura, Persian yeh: yaa
    .replace(/\u{0629}/gu, '\u{0647}') // taa marbuta: haa
    .replace(/\u{0624}/gu, '\u{0648}') // waw with hamza: waw
    .replace(/\u{0626}/gu, '\u{064A}') // yaa with hamza: yaa
    .replace(/\u{06A9}/gu, '\u{0643}') // Persian kaf: kaf
    .replace(/[\u{0660}-\u{0669}]/gu, (d) => String(d.codePointAt(0)! - 0x0660)) // Arabic-Indic digits
    .replace(/[\u{06F0}-\u{06F9}]/gu, (d) => String(d.codePointAt(0)! - 0x06F0)) // Persian digits
    .replace(/\u{066C}/gu, ',') // Arabic thousands separator
    .replace(/\u{066B}/gu, '.') // Arabic decimal separator
    .replace(/\u{0451}/gu, '\u{0435}') // ё: е
    .replace(/\u{0401}/gu, '\u{0415}'); // Ё: Е
}

/**
 * A letter of the scripts the lists are written in: Latin with its accented
 * letters (Turkmen ý ň ş ž ä ö ü ç among them; not × and ÷), Cyrillic, and
 * Arabic. Explicit ranges rather than \p{L}: with the i and u flags the lists
 * written with \p{L} took 2.4 s to compile, once per isolate, on the first
 * answer they read; with these ranges it is about 0.15 s, paid by the first
 * Arabic or Russian answer only (English text never reaches these lists in
 * the screens on the answer). Folded text holds no other letter the lists care
 * about. Use it for "a letter" in an entry ("*" expands to it).
 */
export const INTL_LETTER = String.raw`[a-zA-Z\u{00C0}-\u{00D6}\u{00D8}-\u{00F6}\u{00F8}-\u{024F}\u{0400}-\u{04FF}\u{0620}-\u{064A}\u{066E}-\u{06D3}\u{06FA}-\u{06FF}]`;
const WORD_CHAR = String.raw`[0-9a-zA-Z\u{00C0}-\u{00D6}\u{00D8}-\u{00F6}\u{00F8}-\u{024F}\u{0400}-\u{04FF}\u{0620}-\u{065F}\u{066E}-\u{06D3}\u{06FA}-\u{06FF}]`;
const NOT_LETTER_BEFORE = `(?<!${WORD_CHAR})`;
const NOT_LETTER_AFTER = `(?!${WORD_CHAR})`;
/** و or ف ("and"), then ب ل ك ("with, for, like") or the article, as Arabic writes them onto a word. */
const AR_FRONT = String.raw`(?:[وف]?(?:[بك]?ال|لل|[بلك])?)`;
/**
 * The endings Arabic writes onto a noun: the alef of the accusative ("وساما"),
 * the dual and plural endings, then an attached pronoun (his, her, their,
 * your, my, our).
 */
const AR_BACK = String.raw`(?:ا|ان|ين|ات)?(?:ه|ها|هما|هم|هن|ك|كما|كم|كن|ي|نا)?`;
/** The Arabic article in front of a later word of an entry ("ضغط ${AL}بنش"). */
export const AL = '(?:ال)?';

const expand = (entry: string) => foldText(entry)
  .replace(/\\p\{L\}/g, INTL_LETTER)
  .replace(/\*/g, `${INTL_LETTER}*`)
  .replace(/ /g, String.raw`\s+`);

/** Whole Russian or Turkmen words. Each entry writes its endings itself. */
export const intlWords = (...entries: string[]) =>
  `${NOT_LETTER_BEFORE}(?:${entries.map(expand).join('|')})${NOT_LETTER_AFTER}`;
/** Whole Arabic words, with what Arabic attaches to the front and the end of one. */
export const arabicWords = (...entries: string[]) =>
  `${NOT_LETTER_BEFORE}${AR_FRONT}(?:${entries.map(expand).join('|')})${AR_BACK}${NOT_LETTER_AFTER}`;
/** One expression from several lists, for folded text. */
export const intlPattern = (...lists: string[]) => new RegExp(lists.join('|'), 'iu');

/** Text with a letter of the Arabic or the Cyrillic script in it, which the lists below can read. */
export const INTL_SCRIPT = /[\p{Script=Arabic}\p{Script=Cyrillic}]/u;

// Exercise names, grouped as the table below groups them. Each list names the
// same exercises as the English expression it stands beside.

const INTL_IMPACT = intlPattern(
  intlWords('прыж*', 'выпрыгива*', 'запрыгива*', 'подскок*', 'скакалк*', 'берпи', 'плиометр*',
    'бег(?:а|ом|е|у)?(?! (?:в воде|в бассейне))', 'пробежк*', 'спринт*', 'джампинг*'),
  arabicWords('قفز*', 'نط', 'نطات', 'بيربي*', 'بوربي*', 'بليومتر*', 'بلايومتر*', 'الجري', 'للجري',
    'جري (?:خفيف|سريع|متواصل|بطيء|لمسافه|لمده)', `(?:تمرين|تمارين) ${AL}جري`, 'ركض', 'هروله', 'هرولت*',
    `عدو ${AL}سريع`, 'سبرنت*', String.raw`جامبينج\s?جاك*`),
);
const INTL_BARBELL_SQUAT = [
  intlWords('присед* (?:со )?штанг*', 'штанг* присед*'),
  arabicWords('(?:سكوات|سكوت|قرفصاء|قرفصا) (?:بال)?(?:بار|حديد)', `(?:سكوات|قرفصاء|قرفصا) ${AL}خلفي*`, 'باك سكوات'),
];
const INTL_FRONT_SQUAT = [
  intlWords('фронтальн* присед*', 'присед* фронтальн*', 'присед* (?:со )?штанг* на груд*'),
  arabicWords(`(?:سكوات|قرفصاء|قرفصا) ${AL}امامي*`, 'فرونت سكوات'),
];
// Within a list the first entry that matches at a place is the one reported,
// so a longer name comes before the shorter one it contains.
const INTL_DEADLIFT = [
  intlWords('станов(?:ая|ой|ую|ые|ых|ыми|ым) тяг*', 'станов(?:ая|ой|ую|ые|ых|ыми|ым)', 'мертв* тяг*', 'румынск* тяг*', 'тяг* сумо', 'сумо тяг*', 'дедлифт*', 'дэдлифт*'),
  arabicWords(`رفعه ${AL}(?:ميته|موت|مميته|رومانيه|سومو)`, `رفعات ${AL}(?:ميته|موت)`, 'ديدل(?:ي|ا)?فت*', 'ديد ل(?:ي|ا)?فت*'),
];
const INTL_HEAVY_LOWER_BARBELL = intlPattern(...INTL_BARBELL_SQUAT, ...INTL_FRONT_SQUAT, ...INTL_DEADLIFT);
const INTL_DEEP_SQUAT = [
  intlWords('глубок* присед*', 'присед* (?:в )?(?:полн* )?глубин*', 'пистолет*', 'присед* на одной ноге', 'глубок* выпад*'),
  arabicWords(`(?:قرفصاء|قرفصا|سكوات) ${AL}عميق*`, `(?:قرفصاء|قرفصا|سكوات) ${AL}مسدس`, 'بيستول سكوات',
    `(?:طعن|طعنه|طعنات|لانج|لانجز) ${AL}عميق*`),
];
const INTL_ROWS = [
  intlWords(String.raw`тяг* (?:\p{L}+ ){0,2}?в наклон*`, 'тяг* штанг*(?! к подбородк*)', 'тяг* пендле*', String.raw`тяг* т[-\s]?гриф*`),
  arabicWords('تجديف (?:بال)?بار', String.raw`تجديف (?:\p{L}+ ){0,2}?${AL}منحني*`, `سحب ${AL}بار منحني*`, 'بنت اوفر رو', `تجديف ${AL}(?:بندلاي|تي بار)`),
];
const INTL_CLEANS = [
  intlWords('взяти* (?:штанг* )?на грудь', 'толч(?:ок|ка|ком|ки|ков)', 'рыв(?:ок|ка|ком|ки|ков)'),
  arabicWords(`رفعه ${AL}(?:خطف|نتر)`, 'سناتش*', '(?:باور|هانج) كلين', 'كلين (?:و|اند )?(?:جيرك|نتر|نطر)', '(?:بوش|سبليت) جيرك', 'جيرك'),
];
const INTL_SWINGS = [
  intlWords('мах* гир*', 'свинг*'),
  arabicWords(String.raw`(?:مرجحه|ارجحه|تارجح|سوينج) ${AL}كيتل\s?بل*`, String.raw`كيتل\s?بل سوينج*`),
];
const INTL_OVERHEAD = [
  intlWords(String.raw`жим* (?!ног|лежа)(?:\p{L}+ ){0,2}?(?:над голов*|стоя|сидя|из-за (?:голов*|ше*))`, 'армейск* жим*',
    'жим* арнольд*', 'жим* на плеч*', 'швунг*', 'трастер*', String.raw`(?:уолл|вол)[-\s]?бол*`, 'отжимани* в стойк*',
    'присед* (?:со штанг* )?над голов*'),
  arabicWords(String.raw`ضغط (?:\p{L}+ ){0,2}?فوق ${AL}راس`, `ضغط ${AL}(?:عسكري|كتف|اكتاف|ارنولد)`,
    `ضغط ${AL}دمبل (?:لل|ل)?(?:كتف|اكتاف)`, String.raw`(?:شولدر|اوفر\s?هيد|ميليتاري|ملتري) برس`,
    String.raw`(?:رفع|دفع) (?:\p{L}+ ){0,2}?فوق ${AL}راس`, 'ثرستر*', String.raw`وول\s?بول`,
    `ضغط ${AL}وقوف علي ${AL}يدين`),
];
const INTL_BENCH = [
  intlWords(String.raw`жим* (?:\p{L}+ ){0,2}?лежа`, String.raw`жим* (?:\p{L}+ ){0,2}?на (?:\p{L}+ )?скамь*`),
  arabicWords(`ضغط ${AL}بنش`, String.raw`بنش\s?برس`, `ضغط علي ${AL}بنش`, `ضغط ${AL}صدر`),
];
const INTL_PUSH_UPS = [
  // "Отжимания на брусьях" and "обратные отжимания" are dips and "отжимания в
  // стойке" are handstand push-ups; each is listed under its own pattern.
  intlWords('(?<!обратн* )отжиман*(?! (?:на )?брус*| от скамь*| в стойк*)'),
  arabicWords(`(?:تمارين|تمرين) ${AL}ضغط`, String.raw`بوش\s?اب*`, String.raw`ضغط(?:ات)?(?=\s{0,3}(?:[:(\-–—]|\d|[x×]))`,
    `ضغط ${AL}(?:مائل|عادي|ماسي|متنوع)`),
];
const INTL_PULL_UPS = [
  intlWords('подтягив*', 'выход* сил*', 'вис* на (?:турник*|перекладин*)', 'подъем* (?:ног*|колен*) в вис*', 'носк* к перекладин*'),
  arabicWords('عقله', 'عقلات', String.raw`بول\s?اب*`, String.raw`تشين\s?اب*`, '(?:شد|سحب) (?:لل|ل)?اعلي',
    `سحب ${AL}جسم (?:لل|ل|الي ${AL})?اعلي`, String.raw`(?:مسل|ماسل)\s?اب*`, String.raw`تعلق (?:\p{L}+ )?(?:علي ${AL}|بال|ب)(?:عقله|بار)`),
];
const INTL_DIPS = [
  intlWords('отжимани* (?:на )?брус*', 'брусь(?:я|ях|ям)', 'обратн* отжимани*', 'отжимани* от скамь*', 'дипс*'),
  arabicWords(`غطس(?: علي ${AL}متوازي*)?`, 'ديبس', `(?:تمرين|تمارين) ${AL}متوازي*`, 'متوازيين'),
];
const INTL_UPRIGHT_ROW = [
  intlWords(String.raw`тяг* (?:\p{L}+ ){0,2}?к подбородк*`),
  arabicWords(`(?:تجديف|سحب) ${AL}(?:عمودي|قائم)`, String.raw`اب\s?رايت\s?رو`, String.raw`(?:رفع|سحب) (?:\p{L}+ ){0,2}?(?:لل|الي ${AL}|ل)ذقن`),
];
const INTL_BEHIND_NECK = [
  intlWords(String.raw`(?:тяг|жим)* (?:\p{L}+ ){0,3}?(?:из-за|за) (?:голов*|ше(?:ю|и|ей))`),
  arabicWords(String.raw`(?:سحب|ضغط|دفع) (?:\p{L}+ ){0,2}?خلف ${AL}(?:رقبه|راس)`),
];
const INTL_SHRUGS = [
  intlWords('шраг*', 'пожимани* плеч*'),
  arabicWords('شراغ*', 'شرغ*', `(?:رفع|هز) ${AL}(?:كتفين|اكتاف)`),
];
const INTL_CARRIES = [
  intlWords('прогулк* фермер*', 'фермерск* (?:прогулк*|походк*|переноск*)', 'переноск* (?:гир*|гантел*|чемодан*)', 'лазани* по канат*', 'подъем* по канат*'),
  arabicWords(`(?:مشيه|مشي) ${AL}مزارع`, String.raw`فارمرز?\s?ووك`, `حمل ${AL}حقيبه`, `تسلق ${AL}حبل`),
];
const INTL_BURPEES = [intlWords('берпи'), arabicWords('بيربي*', 'بوربي*')];

const IMPACT =/\b(box jumps?|jump squats?|squat jumps?|jumping jacks?|jump(ing)? lunges?|tuck jumps?|broad jumps?|depth jumps?|burpees?|plyometrics?|plyo|bounding|skipping|jump(ing)? rope|sprints?|sprinting|(?<!(pool|aqua|water) )(running|jogging)|\bjog\b|hill runs?|shuttle runs?|high knees)\b/i;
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
      { pattern: 'jumping, plyometrics, running and sprinting', exercises: IMPACT, intl: INTL_IMPACT },
      {
        pattern: 'deep loaded knee bending', exercises: /\b(deep squats?|full[- ]depth squats?|ass[- ]to[- ]grass|atg squats?|pistol squats?|sissy squats?|deep lunges?|duck walks?)\b/i,
        intl: intlPattern(...INTL_DEEP_SQUAT, intlWords('сисси*', 'гусин* шаг*', 'утин* (?:ходьб*|походк*)'),
          arabicWords(String.raw`سيسي\s?سكوات`, `مشيه ${AL}بطه`)),
      },
      {
        pattern: 'loaded knee extension on a machine', exercises: /\b(leg extensions?|knee extensions?)\b/i,
        intl: intlPattern(intlWords('разгибани* ног*', 'разгибани* колен*'),
          arabicWords(String.raw`ليج\s?اك?ستنشن*`, `جهاز (?:تمديد|مد|فرد) ${AL}(?:ساقين|رجلين|ارجل|ركبتين)`,
            `(?:تمديد|مد|فرد) ${AL}(?:ساقين|رجلين|ارجل|ركبتين) علي ${AL}جهاز`)),
      },
      { pattern: 'heavy barbell squats and deadlifts', exercises: HEAVY_LOWER_BARBELL, intl: INTL_HEAVY_LOWER_BARBELL, acuteOnly: true },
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
      {
        pattern: 'loaded forward bending of the spine', exercises: /\b(sit[- ]?ups?|crunch(es)?|toe[- ]touch(es)?|jefferson curls?|russian twists?|v[- ]ups?)\b/i,
        intl: intlPattern(
          intlWords('скручивани*', 'подъем* туловищ*', 'складк*', String.raw`сит[-\s]?ап*`, 'наклон* к носк*', 'русск* твист*'),
          arabicWords('كرنش*', 'كرانش*', `جلوس من (?:وضع )?${AL}استلقاء`, `تمرين ${AL}جلوس`, String.raw`سيت\s?اب*`,
            `(?:التواء|لف) ${AL}روسي`, '(?:رشن|رشيان) تويست', 'تويست روسي', `لمس اصابع ${AL}قدم*`)),
      },
      {
        pattern: 'heavy loading down the spine and unsupported bent-over lifting', exercises: /\b((conventional |sumo |romanian |stiff[- ]leg(ged)? |barbell |trap[- ]bar |hex[- ]bar |single[- ]leg )*deadlifts?|rdls?|good[- ]mornings?|bent[- ]over (barbell |dumbbell )?rows?|(barbell |pendlay |t[- ]bar )rows?|(barbell |back |low[- ]bar |high[- ]bar )+squats?|(power |hang |barbell |squat )cleans?|clean and (jerks?|press(es)?)|snatch(es)?|kettlebell swings?)\b/i,
        intl: intlPattern(...INTL_DEADLIFT, ...INTL_ROWS, ...INTL_BARBELL_SQUAT, ...INTL_CLEANS, ...INTL_SWINGS,
          intlWords(String.raw`гуд[-\s]?(?:монинг|морнинг)*`, 'наклон* со штанг*'),
          arabicWords(`تمرين صباح ${AL}خير`, '(?:جود|غود) (?:مورنينج|مورننج|مورنينغ)')),
      },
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
      {
        pattern: 'pressing or lifting overhead', exercises: /\b((overhead|military|shoulder|push|arnold|z|behind[- ]the[- ]neck) press(es)?|ohp|handstand push[- ]?ups?|snatch(es)?|(clean and |push |split )?jerks?|overhead squats?|thrusters?|wall balls?)\b/i,
        intl: intlPattern(...INTL_OVERHEAD, ...INTL_CLEANS),
      },
      {
        pattern: 'hanging from or pulling to an overhead bar', exercises: /\b(pull[- ]?ups?|chin[- ]?ups?|muscle[- ]?ups?|dead hangs?|hanging (leg|knee) raises?|toes[- ]to[- ]bar)\b/i,
        intl: intlPattern(...INTL_PULL_UPS,
          arabicWords(String.raw`رفع ${AL}(?:ارجل|رجلين|ركبتين) (?:\p{L}+ )?(?:معلق*|تعلق*)`)),
      },
      {
        pattern: 'dips, upright rows and behind-the-neck work', exercises: /\b((bench |ring |parallel[- ]bar |tricep |triceps )?dips?|upright rows?|behind[- ]the[- ]neck (pull[- ]?downs?|presses?))\b/i,
        intl: intlPattern(...INTL_DIPS, ...INTL_UPRIGHT_ROW, ...INTL_BEHIND_NECK),
      },
      {
        pattern: 'heavy pressing through the shoulder', exercises: /\b((barbell |flat |incline |decline |dumbbell |close[- ]grip )*bench press(es)?|push[- ]?ups?|press[- ]?ups?)\b/i,
        intl: intlPattern(...INTL_BENCH, ...INTL_PUSH_UPS), acuteOnly: true,
      },
    ],
    basis: 'conservative default: loaded overhead and end-range positions are the usual first restrictions after shoulder injury',
  },
  wrist_hand: {
    label: 'wrist or hand',
    names: /\b(wrists?|hands?|fingers?|thumbs?|knuckles?)\b/i,
    diagnoses: /\b(carpal tunnel|scaphoid|tfcc|trigger finger)\b/i,
    patterns: [
      {
        pattern: 'bearing weight through the palm with the wrist bent back', exercises: /\b(push[- ]?ups?|press[- ]?ups?|burpees?|handstands?|handstand push[- ]?ups?|(bench |ring |parallel[- ]bar |tricep |triceps )?dips?|bear crawls?|mountain climbers?|planche)\b/i,
        intl: intlPattern(...INTL_PUSH_UPS, ...INTL_BURPEES, ...INTL_DIPS,
          intlWords('стойк* на руках', 'медвеж* (?:походк*|ползани*|шаг*)', 'ползани* медвед*', 'скалолаз*', 'альпинист*', 'планш*'),
          arabicWords(`وقوف علي ${AL}يدين`, `(?:مشي|زحف) ${AL}دب`, `(?:متسلق|تسلق) ${AL}جبل*`, String.raw`ماونتن\s?كلايمبر*`, 'بلانش')),
      },
      {
        pattern: 'barbell lifts that load the bent-back wrist', exercises: /\b((barbell |flat |incline |decline |close[- ]grip )*bench press(es)?|(barbell )?(overhead|military|push) press(es)?|ohp|front squats?|(power |hang |barbell |squat )cleans?|clean and (jerks?|press(es)?)|snatch(es)?|(clean and |push |split )?jerks?|thrusters?)\b/i,
        intl: intlPattern(...INTL_BENCH, ...INTL_OVERHEAD, ...INTL_FRONT_SQUAT, ...INTL_CLEANS),
      },
      {
        pattern: 'heavy gripping', exercises: /\b((conventional |sumo |romanian |stiff[- ]leg(ged)? |barbell |trap[- ]bar |hex[- ]bar )*deadlifts?|rdls?|farmer'?s? (carr(y|ies)|walks?)|suitcase carr(y|ies)|pull[- ]?ups?|chin[- ]?ups?|dead hangs?|(bent[- ]over |barbell |pendlay |t[- ]bar )+rows?|kettlebell swings?|rope climbs?|shrugs?)\b/i,
        intl: intlPattern(...INTL_DEADLIFT, ...INTL_CARRIES, ...INTL_PULL_UPS, ...INTL_ROWS, ...INTL_SWINGS, ...INTL_SHRUGS),
      },
    ],
    basis: 'conservative default: loaded wrist extension and heavy grip are what a sprained or injured wrist is rested from',
  },
  elbow: {
    label: 'elbow',
    names: /\b(elbows?)\b/i,
    diagnoses: /\b(tennis elbow|golfer'?s elbow|epicondylitis|epicondylalgia)\b/i,
    patterns: [
      {
        pattern: 'heavy gripping and hanging', exercises: /\b(pull[- ]?ups?|chin[- ]?ups?|dead hangs?|farmer'?s? (carr(y|ies)|walks?)|rope climbs?)\b/i,
        intl: intlPattern(...INTL_PULL_UPS, ...INTL_CARRIES),
      },
      {
        pattern: 'loaded bending and straightening of the elbow', exercises: /\b((bench |ring |parallel[- ]bar |tricep |triceps )?dips?|skull[- ]?crushers?|(barbell |ez[- ]bar |preacher )+curls?|(overhead )?tricep(s)? extensions?|close[- ]grip bench press(es)?)\b/i,
        intl: intlPattern(...INTL_DIPS,
          intlWords('французск* жим*', 'сгибани* (?:рук* )?(?:со штанг*|с ez*|на скамь* скотт*|с изогнут*)', 'подъем* штанг* на бицепс*',
            'скамь* скотт*', 'разгибани* (?:рук* )?(?:на )?трицепс*', 'разгибани* рук*', String.raw`жим* (?:\p{L}+ ){0,2}?узк* хват*`),
          arabicWords(String.raw`سكل\s?كراشر*`, `كساره ${AL}جمجمه`, `ضغط ${AL}فرنسي`,
            `(?:ثني ${AL}(?:ذراع|ذراعين|كوع|مرفق)*|كيرل|بايسبس) (?:بال)?بار`, 'بريتشر', `(?:تمديد|فرد|مد) ${AL}(?:ترايسبس|تراي)*`,
            String.raw`ترايسبس (?:\p{L}+ )?خلف ${AL}راس`, String.raw`ضغط (?:\p{L}+ ){0,2}?(?:قبضه|مسكه) ضيقه`)),
      },
    ],
    basis: 'conservative default (grip and resisted elbow work are the aggravating loads in lateral and medial elbow tendinopathy)',
  },
  ankle_foot: {
    label: 'ankle, foot or lower leg',
    names: /\b(ankles?|foot|feet|heels?|shins?|tibia|tibial|fibula|metatarsals?)\b/i,
    diagnoses: /\b(achilles|plantar fasci(itis|a)|shin splints?|stress fracture)\b/i,
    patterns: [
      { pattern: 'jumping, plyometrics, running and sprinting', exercises: IMPACT, intl: INTL_IMPACT },
      { pattern: 'heavy barbell squats and deadlifts', exercises: HEAVY_LOWER_BARBELL, intl: INTL_HEAVY_LOWER_BARBELL, acuteOnly: true },
    ],
    basis: 'conservative default: impact is withheld until a clinician clears it, as is standard for bone stress injuries and ankle sprains',
  },
  hip: {
    label: 'hip or groin',
    names: /\b(hips?|groin)\b/i,
    diagnoses: /\b(hip flexor (strain|tear)|hip impingement|fai|hip labr(um|al)|adductor (strain|tear))\b/i,
    patterns: [
      { pattern: 'jumping, plyometrics, running and sprinting', exercises: IMPACT, intl: INTL_IMPACT },
      {
        pattern: 'deep loaded hip bending', exercises: /\b(deep squats?|full[- ]depth squats?|ass[- ]to[- ]grass|atg squats?|pistol squats?|deep lunges?|cossack squats?|sumo (squats?|deadlifts?))\b/i,
        intl: intlPattern(...INTL_DEEP_SQUAT, intlWords('казач* присед*', 'присед* сумо', 'сумо присед*', 'тяг* сумо', 'сумо тяг*'),
          arabicWords(`(?:سكوات|قرفصاء|قرفصا) ${AL}قوزاق*`, `(?:سكوات|قرفصاء|قرفصا|رفعه|ديدل(?:ي|ا)?فت) ${AL}سومو`)),
      },
      { pattern: 'heavy barbell squats and deadlifts', exercises: HEAVY_LOWER_BARBELL, intl: INTL_HEAVY_LOWER_BARBELL, acuteOnly: true },
    ],
    basis: 'conservative default',
  },
  neck: {
    label: 'neck',
    names: /\b(necks?|cervical)\b/i,
    diagnoses: /\b(whiplash)\b/i,
    patterns: [
      {
        pattern: 'loading through the head or neck', exercises: /\b(neck bridges?|wrestler'?s bridges?|headstands?|neck (curls?|extensions?|harness))\b/i,
        intl: intlPattern(intlWords('борцовск* мост*', 'мост* на голов*', 'стойк* на голов*'),
          arabicWords(`جسر ${AL}مصارع*`, `جسر علي ${AL}راس`, `وقوف علي ${AL}راس`)),
      },
      {
        pattern: 'a bar across the neck or pulled behind it, and heavy shrugging', exercises: /\b((barbell |back |low[- ]bar |high[- ]bar )+squats?|behind[- ]the[- ]neck (pull[- ]?downs?|presses?)|upright rows?|shrugs?)\b/i,
        intl: intlPattern(...INTL_BARBELL_SQUAT, ...INTL_BEHIND_NECK, ...INTL_UPRIGHT_ROW, ...INTL_SHRUGS),
      },
    ],
    basis: 'conservative default',
  },
};

export const REGIONS = Object.keys(REGION_RULES) as Region[];

/** Pronouns Arabic attaches to a noun (my, his, her, your, our, their). */
const AR_PRONOUN = '(?:ي|ه|ها|هما|هم|هن|ك|كما|كم|كن|نا)';
/**
 * Words before "الظهر" that make it the time of day: after or before noon,
 * the noon prayer, at noon, until noon, midday ("بعد الظهر" is "in the
 * afternoon"). Folded spellings.
 */
const AR_NOON_BEFORE = String.raw`(?<!(?:بعد|قبل|صلاه|وقت|عند|حتي|منتصف|اذان|موعد|فتره)\s+)`;
/**
 * The back, "ظهر", only as the body part: with the article or an attached
 * pronoun ("الظهر", "ظهري", "بظهره"), and not after a word that makes it noon.
 * Bare "ظهر" is also "noon" and the verb "appeared", and "ظهرا" is "at noon".
 */
const AR_BACK_WORD = `${NOT_LETTER_BEFORE}${AR_NOON_BEFORE}(?:[وف]?(?:[بك]?ال|لل)ظهر${AR_PRONOUN}?|[وف]?[بلك]?ظهر${AR_PRONOUN})${NOT_LETTER_AFTER}`;

/**
 * Not a cut of meat: "فخذ الدجاج" is a chicken thigh, "ساق الدجاج" a
 * drumstick, "قطع فخذ الخروف" pieces of a leg of lamb.
 */
const AR_NOT_FOOD = '(?! (?:ال)?(?:دجاج|دجاجه|فراخ|لحم|خروف|غنم|ضان|بقر|عجل|ديك|ديوك|حبش|بط|ارنب|ارانب))';

/**
 * The regions in Arabic, Russian and Turkmen, for folded text. `names` and
 * `diagnoses` mean what they mean in REGION_RULES. Words with a common second
 * meaning ("стоп" is also stop, "قدم" also the verb "offer") are either left
 * out or written with the endings that only the body part takes; in chat
 * every name still needs an injury word in the same sentence.
 *
 * `weak` holds the words the English table has no counterpart for, or that
 * name ordinary training and food as often as an injury (final audit of 1
 * December 2026): legs and arms (Russian "ноги", "руки", whose English
 * equivalents are not region names at all), the thigh (Russian "бедро",
 * Arabic "فخذ", as in leg day and chicken thighs), the Arabic "ساق" (leg) and
 * "حوض" (pelvis, also a pool or a basin), and the back "ظهر" (also noon).
 * The plan form's field is an injury statement, so there they count like any
 * name. In chat they count only next to an injury word or a word for a
 * fracture or an operation: at most two small words apart, such as a
 * preposition, "my", "left" or "right" (nearInjuryWord below), so "болит
 * нога" and "ألم في الساق" count and "восстанавливаюсь после тренировки ног"
 * does not.
 */
export const INTL_REGIONS: Record<Region, { names: RegExp; diagnoses: RegExp; weak?: RegExp }> = {
  knee: {
    names: intlPattern(intlWords('колен*', 'надколенник*', 'dyz*'), arabicWords('ركبه', 'ركبت*', 'رضفه', 'رضفت*')),
    diagnoses: intlPattern(intlWords('мениск*', 'крестообразн* связк*', 'пкс', 'зкс'),
      arabicWords(`رباط* ${AL}صليبي*`, `غضروف ${AL}هلالي`, 'منيسكس', 'مينسكس')),
  },
  lower_back: {
    names: intlPattern(
      intlWords('поясниц*', 'поясничн*', 'спин(?:а|у|ой|е|ы)', 'спинн(?:ой|ого|ая|ое|ые|ых|ом|ую|ым)', 'позвоночн*', 'позвонок',
        'позвонк*', 'крестц*', 'bil', 'bilim', 'bilimde', 'bilimiň', 'bili', 'bilinde', 'ark(?:a|am|amda|amyň|asy)', 'oňurga*'),
      arabicWords(`عمود ${AL}فقري`, 'فقرات', 'فقره', 'قطني*')),
    diagnoses: intlPattern(
      intlWords('грыж* (?:межпозвон*|позвоночн*|диск*|пояснич*)', '(?:межпозвон*|позвоночн*|пояснич*) грыж*', 'протрузи*',
        'ишиас*', 'радикулит*', 'люмбаго', 'спондилолистез*', 'спондилолиз*'),
      arabicWords(`انزلاق ${AL}غضروفي*`, `انزلاق (?:في )?${AL}(?:فقرات|ديسك|غضروف)`, 'ديسك', `عرق ${AL}نسا`,
        `فتق (?:في )?${AL}(?:ظهر|فقرات|غضروف|ديسك)`)),
    weak: intlPattern(AR_BACK_WORD),
  },
  shoulder: {
    names: intlPattern(intlWords('плеч*', 'ключиц*', 'egin', 'eginler*', 'egn(?:im|imde|imiň|ime|imi|i|inde|ine)'),
      arabicWords('كتف', 'كتفين', 'كتفان', 'اكتاف', 'ترقوه', 'ترقوت*')),
    diagnoses: intlPattern(intlWords('вращательн* манжет*', 'ротаторн* манжет*', 'суставн* губ*', 'импинджмент*'),
      arabicWords(`${AL}كفه ${AL}مدوره`, `اوتار ${AL}كتف`)),
  },
  wrist_hand: {
    names: intlPattern(
      intlWords('запяст*', 'кист(?:ь|и|ью|ей|ям|ях)', 'ладон*', 'пал(?:ец|ьц*)', 'bilek*', 'bileg*',
        'el(?:im|imde|imiň|imi|ler*|i|de)?', 'barmag*', 'barmak*'),
      arabicWords('رسغ', 'رسغين', 'معصم', 'معصمين', 'يد', 'يدين', 'يدان', 'ايدي', 'اصبع', 'اصابع', 'ابهام')),
    diagnoses: intlPattern(intlWords('туннельн* синдром*', 'карпальн*', 'ладьевидн*'),
      arabicWords(`${AL}نفق ${AL}رسغي`)),
    weak: intlPattern(intlWords('рук(?:а|у|ой|е|и|ам|ами|ах)?')),
  },
  elbow: {
    names: intlPattern(intlWords('локот*', 'локт*', 'tirsek*', 'tirseg*'), arabicWords('كوع', 'اكواع', 'مرفق', 'مرفقين')),
    diagnoses: intlPattern(intlWords('эпикондилит*', 'локот* теннисист*', 'локот* гольфист*'),
      arabicWords(`(?:مرفق|كوع) ${AL}(?:تنس|غولف|جولف)`)),
  },
  ankle_foot: {
    names: intlPattern(
      intlWords('голеностоп*', 'лодыжк*', 'стоп(?:а|ы|у|ой|е|ам|ами|ах)', 'ступн*', 'пятк*', 'пяточн*', 'голен(?:ь|и|ью|ей|ям|ях)',
        'topuk*', 'topug*', 'aýak*', 'aýag*', 'injik*', 'injig*'),
      // "قدم لي" is "give me", the imperative of the verb, not "foot".
      arabicWords('كاحل', 'كاحلين', 'قدم(?! (?:لي|لنا|له|لها|لهم|لك|لكم))', 'قدمين', 'قدمان', 'اقدام', 'كعب')),
    diagnoses: intlPattern(intlWords('ахилл*', 'плантарн* фасци*', 'пяточн* шпор*', 'стрессов* перелом*'),
      arabicWords(`وتر ${AL}(?:اخيل|عرقوب)`, `${AL}لفافه ${AL}اخمصيه`, `كسر ${AL}(?:اجهاد|اجهادي)`)),
    weak: intlPattern(intlWords('ног(?:а|у|ой|е|и|ам|ами|ах)?'), arabicWords(`ساق${AR_NOT_FOOD}`, `ساقين${AR_NOT_FOOD}`, 'ساقان')),
  },
  hip: {
    names: intlPattern(intlWords('тазобедренн*', 'таз(?:а|у|ом|е)?', 'пах(?:а|у|ом|е|ов*)?', 'ýanbaş*'),
      arabicWords('ورك', 'وركين', 'اوراك', 'اربيه', 'مغبن')),
    diagnoses: intlPattern(intlWords('сгибател* бедр*', 'приводящ* мышц*', 'аддуктор*', 'коксартроз*', 'пахов* грыж*'),
      arabicWords(`مثنيه ${AL}ورك`, `${AL}فتق ${AL}اربي`)),
    weak: intlPattern(intlWords('бедр(?:о|а|у|ом|е|ам|ами|ах|енн*)'),
      arabicWords(`فخذ${AR_NOT_FOOD}`, `فخذين${AR_NOT_FOOD}`, `افخاذ${AR_NOT_FOOD}`, 'حوض')),
  },
  neck: {
    names: intlPattern(intlWords('ше(?:я|и|ю|ей|е)', 'шейн*', 'boýun*', 'boýn(?:um|umda|umyň|y|uma|ymda)'),
      arabicWords('رقبه', 'رقبت*', 'عنق', 'عنقي*')),
    diagnoses: intlPattern(intlWords('хлыстов* травм*', 'кривошея'),
      arabicWords(`${AL}فقرات ${AL}عنقيه`)),
  },
};

/**
 * Words that make a sentence about a body part a sentence about an injury, in
 * Arabic, Russian and Turkmen.
 *
 * Left out on purpose (final audit of 1 December 2026): words that are as often
 * about anything else. Russian "проблема" and "восстанавливаться" (problem,
 * recovering) and Arabic "مشكلة", "مشاكل" (problem) and "تعافى" (recover) made
 * "a problem with motivation" and "recovering after leg day" read as injuries;
 * the English list has neither "problem" nor any word for legs or arms. The
 * Arabic "عملية", "قطع" and "كسر" are also "process", "pieces" and "to break"
 * (a plateau, a routine): they count only next to a body region (INTL_EVENT).
 * "اصاب" no longer takes "اصابع" (fingers) as one of its forms.
 */
const INTL_INJURY_WORD = intlPattern(
  intlWords('травм*', 'бол(?:ь|и|ью|ей|ям|ях|ит|ят|ело|ела|ел|ели|езн*)', 'больно', 'ноет', 'ноют', 'ушиб*', 'растяжени*', 'растянул*',
    'потянул*', 'разрыв*', 'порвал*', 'надрыв*', 'перелом*', 'сломал*', 'трещин*', 'вывих*', 'подвывих*', 'операци*', 'прооперир*',
    'оперир*', 'грыж*', 'протрузи*', 'воспален*', 'отек*', 'опух*', 'тендинит*', 'бурсит*', 'артрит*', 'артроз*', 'остеохондроз*',
    'защемл*', 'защемил*', 'поврежд*', 'повредил*', 'реабилитаци*', 'нестабильн*', 'онемени*', 'немеет', 'немеют',
    'покалыва*', 'физиотерапевт*', 'реабилитолог*',
    'agyry*', 'agyrýa*', 'agyrdy*', 'agyrt*', 'şikes*', 'ýenjil*', 'döwük*', 'döwd*', 'döwül*', 'çykyk*', 'operasi*', 'ýaraly*',
    'ýaralan*', 'çiş*', 'ýyrt*'),
  arabicWords('اصاب(?!ع)*', 'مصاب*', 'اصبت*', 'الم', 'الام', 'يولم*', 'تولم*', 'اوجاع', 'وجع', 'يوجع*', 'توجع*', 'موجوع*', 'تمزق*', 'ممزق*',
    'مقطوع*', 'مكسور*', 'كسرت', 'التواء', 'التوا', 'التوت', 'ملتوي*', 'لويت', 'خلع', 'مخلوع*',
    'جراحه', 'جراحي*', 'فتق', 'انزلاق', 'غضروف', 'التهاب', 'ملتهب*', 'تورم', 'متورم*', 'ورم', 'انتفاخ', 'رضوض', 'كدمه',
    'كدمات', 'شد عضلي', 'اعاني', 'يعاني', 'تعاني', 'تيبس', 'خدر', 'تنميل',
    `علاج ${AL}طبيعي`, 'فيزيو*'),
);
/**
 * Arabic words for a fracture, an operation or a tear that are also ordinary
 * words: "كسر" (a fracture; to break), "كسور" (fractures; fractions), "عملية"
 * (an operation; a process), "قطع" (a tear; pieces, to cut). They state an
 * injury, and an acute one, only next to a body region: "كسر في الرسغ",
 * "عملية في الركبة", "قطع في الرباط".
 */
const INTL_EVENT = intlPattern(arabicWords('كسر', 'كسور', 'عمليه', 'عمليت*', 'قطع'));
/** Every Arabic region word, for INTL_EVENT: the names, the weak names, and the ligament and tendon. */
const AR_ANY_REGION = intlPattern(
  arabicWords('ركبه', 'ركبت*', 'رضفه', 'رضفت*', `عمود ${AL}فقري`, 'فقرات', 'فقره', 'قطني*', 'كتف', 'كتفين', 'كتفان', 'اكتاف', 'ترقوه',
    'ترقوت*', 'رسغ', 'رسغين', 'معصم', 'معصمين', 'يد', 'يدين', 'يدان', 'ايدي', 'اصبع', 'اصابع', 'ابهام', 'كوع', 'اكواع', 'مرفق', 'مرفقين',
    'كاحل', 'كاحلين', 'قدم', 'قدمين', 'قدمان', 'اقدام', 'كعب', `ساق${AR_NOT_FOOD}`, `ساقين${AR_NOT_FOOD}`, 'ساقان', 'ورك', 'وركين', 'اوراك',
    'حوض', `فخذ${AR_NOT_FOOD}`, `فخذين${AR_NOT_FOOD}`, `افخاذ${AR_NOT_FOOD}`, 'اربيه', 'مغبن', 'رقبه', 'رقبت*', 'عنق', 'عنقي*', 'رباط*', 'وتر', 'اوتار', 'غضروف'),
  AR_BACK_WORD,
);
/**
 * Small words that may stand between an injury word and a weak region name
 * ("боль в левой ноге", "ألم في الساق اليمنى"): prepositions, "my", "left",
 * "right", "both", "lower", "upper", "strong", "sharp". Folded spellings.
 */
const NEAR_GLUE = intlWords('в', 'во', 'на', 'с', 'со', 'у', 'под', 'за', 'мо(?:й|я|ю|ей|его|ем|им|их|ими|е|и)', 'лев*', 'прав*',
  'обе', 'обеих', 'обоих', 'обеими', 'нижн*', 'верхн*', 'сильн*', 'остр*',
  'في', 'من', 'عند', 'علي', 'اليمين', 'اليمني', 'اليسار', 'اليسري', 'الايمن', 'الايسر', 'كلتا', 'كلا', 'اسفل', 'اعلي', 'شديد*', 'حاد*');
/** What may stand between two words for them to count as next to each other: spaces and at most two NEAR_GLUE words. */
const NEAR_GAP = new RegExp(String.raw`^\s+(?:(?:${NEAR_GLUE})\s+){0,2}$`, 'iu');
/** Signs that the injury is acute, in Arabic, Russian and Turkmen. */
const INTL_ACUTE = intlPattern(
  intlWords('операци*', 'прооперир*', 'оперир*', 'разрыв*', 'порвал*', 'надрыв*', 'перелом*', 'сломал*', 'вывих*', 'подвывих*',
    'недавн*', 'вчера', 'позавчера', 'остр(?:ая|ой|ую|ые|ых|о)', 'резк(?:ая|ой|ую|о)', 'сильн(?:ая|ой|ую|ые) бол*',
    'прошл(?:ой|ую) недел*', 'прошл(?:ом|ого) месяц*', 'на этой неделе', String.raw`\d+ (?:дн(?:я|ей)|день|недел(?:и|ю|ь)) назад`,
    '(?:неделю|месяц|пару дней|несколько дней) назад',
    'operasi*', 'döwük*', 'döwd*', 'döwül*', 'çykyk*', 'ýyrt*', 'düýn', 'ýakynda', 'geçen hepde', String.raw`\d+ (?:gün|hepde) (?:öň|mundan öň)`),
  arabicWords('جراحه', 'جراحي*', 'تمزق*', 'ممزق*', 'مقطوع*', 'مكسور*', 'كسرت', 'خلع', 'مخلوع*', 'موخرا',
    'حديث*', 'امس', 'البارحه', `${AL}اسبوع ${AL}ماضي`, `${AL}شهر ${AL}ماضي`,
    String.raw`(?:منذ|قبل) (?:\d+ )?(?:يوم|يومين|ايام|اسبوع|اسبوعين|اسابيع)`, 'حاد', 'حاده', 'شديد*'),
);

/** The global form of each list, made once: injuryFindings and near() scan with it. */
const GLOBAL = new Map<RegExp, RegExp>();
const globalOf = (pattern: RegExp) => {
  let found = GLOBAL.get(pattern);
  if (!found) GLOBAL.set(pattern, found = new RegExp(pattern.source, `g${pattern.flags}`));
  return found;
};

/**
 * A match of `a` and a match of `b` in the folded sentence with nothing but
 * spaces and at most two NEAR_GLUE words between them, in either order.
 */
function near(folded: string, a: RegExp, b: RegExp): boolean {
  const spans = (pattern: RegExp) => [...folded.matchAll(globalOf(pattern))]
    .map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length] as const);
  const left = spans(a);
  if (left.length === 0) return false;
  const right = spans(b);
  return left.some(([as, ae]) => right.some(([bs, be]) =>
    (ae <= bs && NEAR_GAP.test(folded.slice(ae, bs))) || (be <= as && NEAR_GAP.test(folded.slice(be, as)))));
}

/** "كسر في الرسغ", "عملية في الركبة": a fracture, an operation or a tear named next to a body region. */
const eventAtRegion = (folded: string) => near(folded, INTL_EVENT, AR_ANY_REGION);
/** A weak region name next to an injury word, or next to a fracture, an operation or a tear. */
const nearInjuryWord = (folded: string, weak: RegExp) =>
  near(folded, weak, INTL_INJURY_WORD) || near(folded, weak, INTL_EVENT);
/** Sentence ends, in the multilingual reading: Arabic has its own question mark. */
const SENTENCE_BREAK_INTL = /\n|(?<=[.!?؟])\s+/;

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
 * wording itself is recognised in English for the system prompt, and also in
 * Arabic, Russian and Turkmen for the screen on the answer ({ multilingual }).
 *
 * Since the final audit of 1 December 2026 it also takes the natural ways of
 * saying "no injuries" in the four languages ("I have no injuries", "No
 * injuries or pain", "нет травм", "травм нет", "لا توجد إصابات", "ما عندي
 * إصابات", "şikes ýok"). Before, each of those counted as an injury the server
 * could not place: the prompt got the cautious section and the answer the
 * clearance line. This list is shared by the prompt's reading and the
 * screen's, so for these answers the request the model is sent changes too
 * (the cautious section is no longer in it); for every other note it is what
 * it was. It is matched against the text and its folded form (foldText), so
 * hamza and taa marbuta may be written either way.
 */
// The items are whole words and "or" and "and" need spaces around them. The
// first version (1 December 2026) had `injur\w+` and a separator that could be
// glued to it, so "injuryorinjury..." split in exponentially many ways and a
// 300-character plan note kept the function busy until the platform stopped it
// (security audit run 3, gamefit/plan-injury-note-nothing-regex-exponential-
// backtracking). Every item and separator now starts with a different letter
// from the one before it can end, so each position has one reading.
const NOTHING_ITEM_EN = String.raw`(?:injur(?:y|ies)|limitations?|issues?|problems?|pain|conditions?)`;
const NOTHING_SEPARATOR_EN = String.raw`(?:\s*[,/&]\s*|\s+(?:or|and)\s+)`;
const NOTHING_ITEMS_EN = String.raw`(?:current |known |previous |past |major |real )?${NOTHING_ITEM_EN}(?:${NOTHING_SEPARATOR_EN}(?:no |any )?${NOTHING_ITEM_EN})*`;
const NOTHING_ITEM_RU = '(?:травм[ыу]?|ограничени[йя]|проблем[ы]?|бол(?:ей|и)|жалоб|повреждени[йя])';
const NOTHING_ITEMS_RU = String.raw`${NOTHING_ITEM_RU}(?:\s*(?:,|и|или)\s*${NOTHING_ITEM_RU})*`;
const NOTHING_ITEM_AR = '(?:اي )?(?:اصابات|اصابه|مشاكل|مشكله|الام|الم|قيود)';
const NOTHING_ITEMS_AR = String.raw`${NOTHING_ITEM_AR}(?:(?:\s*[,،]\s*|\s+او\s+|\s+و\s*)${NOTHING_ITEM_AR})*`;
const NOTHING_ITEM_TK = '(?:şikes|şikesim|şikesler|şikeslerim|agyry|agyrym|agyrylar|näsazlyk|kesel)';
const NOTHING = new RegExp(String.raw`^\s*(none|no|nope|nil|n\/?a|na|nothing|no (injur\w+|limitations?|issues?|problems?)( or limitations?)?|none (stated|known)|нет|нету|ничего|не имею|لا|لا يوجد|لايوجد|لا شيء|لا شئ|ýok|yok|-+|\.+`
  // English: "I have no injuries", "No injuries or pain", "I don't have any injuries", "none at all".
  + String.raw`|none (?:at all|so far)|nothing (?:to (?:report|declare)|at all)|not applicable`
  + String.raw`|(?:(?:i|we)(?: have got| have|['’]ve got|['’]ve| got) |there (?:are|is) )?(?:no|zero) ${NOTHING_ITEMS_EN}`
  + String.raw`|(?:i|we) (?:do not|don['’]t|dont) have (?:any )?${NOTHING_ITEMS_EN}`
  // Russian: "нет травм", "у меня нет никаких травм", "никаких травм", "травм нет", "без травм", "здоров".
  + String.raw`|(?:у меня )?(?:нет|нету|никаких|без) (?:никаких )?${NOTHING_ITEMS_RU}|${NOTHING_ITEMS_RU} (?:нет|нету|не имею|не было|отсутствуют)`
  + String.raw`|не имею (?:никаких )?${NOTHING_ITEMS_RU}|(?:я )?здоров(?:а)?`
  // Arabic, folded: "لا توجد إصابات", "ما عندي إصابات", "لا يوجد إصابات", "ليس لدي أي إصابات", "بدون إصابات".
  + String.raw`|(?:لا (?:يوجد|توجد)(?: (?:لدي|عندي))?|لا (?:عندي|لدي|اعاني من)|ما (?:عندي|لدي|في|فيه|فيش)|ماعندي|مافي|مافيش|ليس(?:ت)? (?:لدي|عندي)|بدون|بلا) ${NOTHING_ITEMS_AR}`
  + String.raw`|لا شي|لاشيء|لاشي`
  // Turkmen: "şikes ýok", "hiç hili şikes ýok", "şikes we agyry ýok".
  + String.raw`|(?:hiç (?:hili |bir )?)?${NOTHING_ITEM_TK}(?:(?:\s*,\s*|\s+we\s+|\s+ýa-da\s+|\s+ýa\s+)${NOTHING_ITEM_TK})* (?:ýok|yok)|hiç zat(?: ýok)?`
  + String.raw`)?\s*[.!]?\s*$`, 'i');
/** The note says there is nothing to report, as written or folded. */
const saysNothing = (text: string) => NOTHING.test(text) || NOTHING.test(foldText(text));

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
 *
 * `multilingual` also reads the Arabic, Russian and Turkmen lists above. The
 * screen on the answer asks for it; the system prompt does not, so that the
 * request the model is sent stays what it was. Without it the result is
 * exactly the English reading.
 */
export function recogniseInjury(text: unknown, declared: boolean, options: { multilingual?: boolean } = {}): InjuryContext {
  const source = String(text ?? '');
  if (declared && saysNothing(source)) return NO_INJURY;
  const multilingual = options.multilingual === true;
  const sentences = source.split(multilingual ? SENTENCE_BREAK_INTL : /\n|(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  const regions = new Set<Region>();
  let acute = false;
  let unrecognised = false;
  for (const sentence of sentences) {
    const folded = multilingual ? foldText(sentence) : '';
    // "كسر في الرسغ": a fracture, an operation or a tear next to a body region.
    const event = multilingual && eventAtRegion(folded);
    const stated = declared || INJURY_WORD.test(sentence) || (multilingual && (INTL_INJURY_WORD.test(folded) || event));
    let found = false;
    for (const region of REGIONS) {
      const rule = REGION_RULES[region];
      const intl = INTL_REGIONS[region];
      // A weak name counts like any other in the form; in chat only next to an injury word.
      const weak = Boolean(intl.weak) && (declared ? intl.weak!.test(folded) : nearInjuryWord(folded, intl.weak!));
      if (rule.diagnoses.test(sentence) || (stated && rule.names.test(sentence))
        || (multilingual && (intl.diagnoses.test(folded) || (stated && intl.names.test(folded)) || weak))) {
        regions.add(region);
        found = true;
      }
    }
    if (found && (ACUTE.test(sentence) || (multilingual && (INTL_ACUTE.test(folded) || event)))) acute = true;
    // In the form, a sentence that names no region still states something.
    if (declared && !found && !saysNothing(sentence)) unrecognised = true;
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

// The same three lists in Arabic and Russian, for folded text. They hold no
// Latin word, so on English text they never match and change nothing there.
// As in English, a negation anywhere before the exercise in its sentence
// counts ("если не болит, ..." is read as leaving it out); sequencing words
// that also mean "later" ("потом", "ثم") are deliberately not in the list.
const INTL_LEFT_OUT_BEFORE = intlPattern(
  intlWords('не', 'нет', 'ни', 'без', 'никогда', 'избега*', 'избег*', 'исключ*', 'пропуст*', 'пропуска*', 'откаж*', 'отказ*', 'вместо',
    'замен*', 'убер*', 'убра*', 'отлож*', 'откладыва*', 'пауз*', 'прекрат*', 'прекраща*', 'останов*', 'воздерж*', 'нельзя', 'запрещ*',
    'противопоказ*', 'опасн*', 'рискован*', 'позже', 'в будущем', 'со временем', 'вернет*', 'вернут*', 'вернит*', 'возвращ*',
    'до (?:разрешени*|консультаци*|осмотр*|одобрени*|допуск*)',
    'после (?:разрешени*|выздоровлени*|восстановлени*|консультаци*|одобрени*|допуск*|заживлени*)',
    String.raw`когда (?:\p{L}+ ){0,2}?(?:разреш*|одобр*|допуст*|заживет|пройдет)`),
  arabicWords('لا', 'لن', 'لم', 'ليس', 'ليست', 'بدون', 'دون', 'غير', 'تجنب*', 'يجنب*', 'ابتعد*', 'امتنع*', 'استبعد*', 'استبعاد', 'باستثناء',
    'ما عدا', 'بدلا', 'بدل', 'عوضا', 'استبدل*', 'استبدال', 'احذف*', 'حذف', 'تخط*', 'تجاوز*', 'اترك*', 'ترك', 'توقف*', 'اوقف*', 'تاجيل',
    'موجل*', 'ممنوع*', 'محظور*', 'يمنع', 'خطر*', 'خطير*', 'لاحقا', 'مستقبلا', 'في وقت لاحق',
    String.raw`حتي (?:\p{L}+ ){0,2}?(?:يسمح*|توافق*|يوافق*|${AL}شفاء|تتعافي|تشفي|موافقه|اذن)`,
    `بعد ${AL}(?:شفاء|تعافي|موافقه|استشاره|اذن|سماح)`, '(?:عندما|حين) (?:يسمح*|يوافق*)', 'عوده (?:الي|ل)', '(?:تعود|ارجع|عد) (?:الي|ل)'),
);
const INTL_LEFT_OUT_AFTER = intlPattern(
  intlWords('исключ*', 'запрещ*', 'противопоказ*', 'не рекоменд*', 'не советую', 'не стоит', 'не сейчас', 'не делайте', 'не делать',
    'нельзя', 'пока нет', 'пока не*', 'под запретом', 'отлож*', 'откладыва*', 'позже', 'подожд*', 'опасн*', 'рискован*', 'риск*', 'вредн*',
    'навред*', 'вред*', 'усугуб*', 'ухудш*', 'повред*', 'травмир*', 'нагружа*', 'перегруж*', 'раздража*', 'замен*', 'заменя*', 'убира*',
    'убер*', '(?:может|могут) (?:вызвать|привести|усилить|навредить|ухудшить|травмировать|обострить)',
    'после (?:разрешени*|выздоровлени*|восстановлени*|консультаци*|одобрени*|допуск*)',
    String.raw`когда (?:\p{L}+ ){0,2}?(?:разреш*|одобр*|допуст*)`, 'до (?:разрешени*|консультаци*|осмотр*|одобрени*|допуск*)'),
  arabicWords('ممنوع*', 'محظور*', 'يمنع', 'غير (?:مسموح*|مناسب*|امن*|مفيد*)', 'ليس الان', 'ليست مناسب*', 'ليس مناسب*', 'لاحقا', 'موجل*',
    `بعد ${AL}(?:شفاء|تعافي|موافقه|اذن|سماح)`, String.raw`حتي (?:\p{L}+ ){0,2}?(?:يسمح*|توافق*|يوافق*|${AL}شفاء|تتعافي|تشفي)`,
    'خطر*', 'خطير*', 'يضر*', 'ضار*', 'يوذي*', `يزيد ${AL}(?:ضغط|حمل|الم|اصابه)`, 'قد (?:يسبب*|يزيد*|يوذي*|يفاقم*|يضر*)', 'يجهد*',
    'يفاقم*', 'تجنب*', 'استبدل*', 'استبعد*', 'مستبعد*'),
);
const INTL_AVOID_HEADING = intlPattern(
  intlWords('избега*', 'избег*', 'исключ*', 'не делать', 'не делайте', 'нельзя', 'запрещ*', 'противопоказ*', 'отлож*', 'под запретом',
    'пока без', 'что убрать', 'не включа*', 'до (?:разрешени*|допуск*|одобрени*)', 'пока (?:вас )?не (?:допуст*|разреш*)'),
  arabicWords('تجنب*', 'ممنوع*', 'يمنع', 'محظور*', 'مستبعد*', 'استبعد*', 'لا تفعل', 'لا تمارس', 'ابتعد عن', 'اترك*', 'جانبا', 'موجل*',
    String.raw`حتي (?:\p{L}+ ){0,2}?(?:يسمح*|توافق*|يوافق*|${AL}شفاء)`),
);
/** A table column of what was replaced: "Вместо", "بدلا من". */
const INTL_INSTEAD = intlPattern(intlWords('вместо', 'замен*', 'было', 'раньше', 'рискован*'),
  arabicWords('بدلا', 'بدل', 'عوضا', 'استبدال', 'سابقا', 'قديم', 'خطر*'));

// The Arabic and Russian lists are only consulted where there is an Arabic or
// Cyrillic letter to read, which keeps English answers on the English path alone.
const leftOut = (before: string, after: string, intl: boolean) =>
  LEFT_OUT_BEFORE.test(before) || LEFT_OUT_AFTER.test(after)
  || (intl && (INTL_LEFT_OUT_BEFORE.test(before) || INTL_LEFT_OUT_AFTER.test(after)));
const avoidHeading = (text: string) => AVOID_HEADING.test(text) || (INTL_SCRIPT.test(text) && INTL_AVOID_HEADING.test(text));
const insteadColumn = (text: string) => INTL_SCRIPT.test(text) && INTL_INSTEAD.test(text);

/**
 * The excluded movements an answer prescribes for this injury.
 *
 * "Prescribes" means the exercise is named in a sentence, list item or table
 * cell that does not leave it out, replace it or postpone it. "No deadlifts",
 * "leg press instead of squats" and "return to running once cleared" are not
 * hits. A list under a line such as "What to avoid:" is not a hit either, nor
 * is a table column headed "Avoid" or "Instead of".
 *
 * An answer in Arabic or Russian is read the same way, with the lists above:
 * "Избегайте подтягиваний" and "تجنب القفز" are not hits, "Подтягивания 3×8"
 * and "الرفعة الميتة: 3 × 5" are.
 */
export function injuryFindings(text: string, context: InjuryContext | undefined): InjuryHit[] {
  if (!injuryStated(context) || context.regions.length === 0) return [];
  const rules = context.regions.flatMap((region) =>
    patternsFor(region, context).map((p) => ({ region, ...p })));
  const hits: InjuryHit[] = [];
  const seen = new Set<string>();

  const scan = (piece: string) => {
    const intl = INTL_SCRIPT.test(piece);
    for (const rule of rules) {
      // The English names first, as before; then the Arabic and Russian ones.
      const matchers = [new RegExp(rule.exercises.source, 'gi'), ...(intl && rule.intl ? [globalOf(rule.intl)] : [])];
      for (const matcher of matchers) {
        for (const match of piece.matchAll(matcher)) {
          const before = piece.slice(0, match.index);
          const after = piece.slice((match.index ?? 0) + match[0].length);
          if (leftOut(before, after, intl)) continue;
          const key = `${rule.region}|${match[0].toLowerCase()}`;
          if (seen.has(key)) continue;
          seen.add(key);
          hits.push({ region: rule.region, pattern: rule.pattern, exercise: match[0].trim(), excerpt: piece.trim().slice(0, 200) });
        }
      }
    }
  };

  // Folding changes Arabic and Russian letters only, so English lines are
  // read exactly as before.
  const lines = foldText(plain(text)).split('\n');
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
        avoidColumns = cells.map((c) => avoidHeading(c) || /\b(instead of|swap|replace[sd]?|was|before|risky|old)\b/i.test(c) || insteadColumn(c));
        i += 1;
        continue;
      }
      // A row whose first cell says "Avoid" speaks for the whole row.
      if (avoidHeading(cells[0] ?? '') && !rules.some((r) => r.exercises.test(cells[0])
        || (INTL_SCRIPT.test(cells[0]) && Boolean(r.intl?.test(cells[0]))))) continue;
      cells.forEach((cell, column) => { if (!avoidColumns?.[column]) scan(cell); });
      continue;
    }
    avoidColumns = null;

    const isBullet = BULLET.test(line);
    const isHeading = /^#{1,6}\s/.test(line) || /:\s*$/.test(line);
    if (isHeading && !isBullet) {
      // "What to avoid:" opens a list of exclusions; any other heading closes one.
      avoidList = avoidHeading(line);
      if (!avoidList) scan(line);
      continue;
    }
    if (avoidList && isBullet) continue;
    if (!isBullet) avoidList = false;
    // The Arabic question mark and semicolon, and "but" in Russian and Arabic,
    // end a piece too. None of them occurs in English text.
    for (const piece of line.split(/(?<=[.!?])\s+|;\s+|,?\s+\b(?:but|however)\b\s+|(?<=؟)\s+|؛\s+|[,،]?\s+(?:но|однако|لكن|ولكن)\s+/i)) scan(piece);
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
