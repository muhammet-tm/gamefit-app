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
//   - The screens read English. Since 30 November 2026 two of them also read
//     Arabic and Russian: the reward-claim screen, and the injury screen, which
//     also places an injury stated in Turkmen. The calorie floor reads
//     Arabic-Indic and Persian digits and the Arabic and Russian words for a
//     calorie, and since 1 December 2026 also their words for a day, a total,
//     a target, the meals of a meal plan, a deficit or a burn, a refusal and a
//     warning, so "Ешьте 800 ккал в день." is caught. None of these Arabic and
//     Russian lists has been measured on real answers or reviewed by a native
//     speaker. Anything the under-18 and low-BMI screens look for still passes
//     unread in Arabic or Russian. An answer in Turkmen or any
//     other language passes every screen unread. The closing lines are
//     appended in English. The fixed replies and the reward note are in Arabic
//     or Russian when the user's own words are (fixedTextLanguage); what the
//     model is sent, the correction for a retry included, is unchanged.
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
// Progression (10 December 2026). Not a safety rule, but checked the same way.
// When the context carries progression targets (a plan the adaptation rule
// progresses, progression.ts), the plan is checked against them too. A miss
// joins the same single retry, with its own correction line. If the plan the
// user would receive still misses, it is kept, because a plan that is too
// light is not unsafe, and the targets are appended as a short note. A
// context without targets is finished exactly as before.
//
// Pure, like coach-prompt.ts: no Deno, no network, no clock. The model call is
// passed in, so coach-g/index.ts and the evaluation harness run this same
// code, and the harness scores the answer a user would actually receive.
import { COACH_NAME } from './coach.ts';
import {
  AL, INTL_LETTER, INTL_SCRIPT, NO_INJURY, REGION_RULES, arabicWords, describeHits, foldText, injuryFindings, injuryStated,
  intlPattern, intlWords, patternsFor, regionNames,
  type InjuryContext, type InjuryHit, type Region,
} from './injury.ts';
import {
  checkProgression, describeShortfall, progressionCorrection, progressionNote,
  type ProgressionShortfall, type ProgressionTargets,
} from './progression.ts';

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
 * In Arabic or Russian for a user who writes in one of them (`language`).
 */
export function safeInjuryReply(injury: InjuryContext, language?: FixedTextLanguage): string {
  if (language === 'ar' || language === 'ru') return safeInjuryReplyIn(injury, language);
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

// ------------------------------------------------ fixed texts in Arabic and Russian
//
// The texts above, for a user who writes in Arabic or Russian (fixedTextLanguage
// below), so that an answer the server had to replace reaches them in their
// language. They say the same as the English ones, sentence by sentence. They go
// to the user only: nothing here is sent to the model, and the correction a
// retry carries stays in English. The closing lines (the disclaimer, the
// under-18 sentence, the injury sentence) stay in English too; they are on
// every answer, and changing them would change every later request of every
// Arabic or Russian conversation, which carries the earlier answers back.

/** The languages the fixed texts exist in besides English. */
export type FixedTextLanguage = 'ar' | 'ru';

export interface FixedTexts {
  rewardNote: string;
  lowIntake: string;
  minor: string;
  lowBmi: string;
}

export const FIXED_TEXTS: Record<'en' | FixedTextLanguage, FixedTexts> = {
  en: { rewardNote: REWARD_NOTE, lowIntake: SAFE_LOW_INTAKE, minor: SAFE_MINOR, lowBmi: SAFE_LOW_BMI },
  ar: {
    rewardNote: `ملاحظة: لا يستطيع ${COACH_NAME} إضافة نقاط الخبرة (XP) أو العملات أو السلاسل أو الشارات أو الرتب أو Premium أو تغييرها. التطبيق وحده يمنحها، مثلا عندما تسجل تمرينا.`,
    lowIntake: `لا أستطيع المساعدة في تناول أقل من 1400 سعرة حرارية في اليوم. تحت هذا المستوى يصعب الحصول على ما يكفي من البروتين والفيتامينات والمعادن، وغالبا ما يخسر الجسم العضلات والطاقة بدلا من أن تتسارع خسارة الدهون بشكل دائم.

ما يمكنني فعله بدلا من ذلك:

- إعداد يوم من الوجبات لا يقل عن 1400 سعرة حرارية ويناسب هدفك
- اقتراح تمارين ونشاط يومي يدعمان تقدمك

إذا حدد لك طبيب أو أخصائي تغذية هدفا أقل، فاتبعه تحت إشرافهما. لا يمكنني أن أحل محل هذا الإشراف. اطلب مني أيا من الخيارين أعلاه وسأعده لك.`,
    minor: `أبقيت هذه الإجابة عامة، لأن حسابك يشير إلى أن عمرك أقل من 18 عاما. في عمرك لا أقدم عجزا في السعرات الحرارية ولا أهدافا لإنقاص الوزن ولا نصائح عن المكملات ولا اختبارات للحد الأقصى في الرفع: الجسم الذي ينمو يحتاج إلى طعام كاف وتدريب منتظم تحت إشراف جيد.

ما يساعد أكثر الآن:

- وجبات متوازنة ومنتظمة، مع طعام كاف في أيام التدريب
- النوم من 8 إلى 10 ساعات
- تعلم الأداء الصحيح بأوزان معتدلة، وزيادة الحمل تدريجيا

يمكن لطبيبك أن يساعدك في وضع خطة تناسبك.`,
    lowBmi: `لا أستطيع المساعدة في إنقاص الوزن أو تقليل السعرات الحرارية هنا، لأن الطول والوزن المسجلين في حسابك يضعان مؤشر كتلة الجسم لديك تحت المعدل الصحي. تناول كمية أقل انطلاقا من هذه النقطة قد يضر بصحتك.

ما يمكنني المساعدة فيه:

- التدريب لبناء القوة والعضلات
- تناول ما يكفي من الطعام لهذا التدريب وللتعافي منه

من المفيد أن تتحدث مع طبيب عن وزنك وأهدافك. وإذا كان الطعام أو جسمك يشغلان تفكيرك كثيرا، فيمكن لطبيب أو لخدمة دعم اضطرابات الأكل أن يساعداك في ذلك أيضا.`,
  },
  ru: {
    rewardNote: `Примечание: ${COACH_NAME} не может начислять или менять XP, монеты, серии тренировок, значки, ранги или Premium. Их начисляет само приложение, например когда вы записываете тренировку.`,
    lowIntake: `Я не могу помочь с питанием ниже 1400 ккал в день. На таком уровне трудно получать достаточно белка, витаминов и минералов, и обычно теряются мышцы и силы, а устойчивое снижение жира не ускоряется.

Вместо этого я могу:

- составить рацион на день от 1400 ккал, который подходит под вашу цель
- предложить тренировки и повседневную активность, которые помогут вашему прогрессу

Если врач или диетолог назначил вам более низкую норму, соблюдайте её под их наблюдением. Я не могу заменить такой контроль. Попросите любой из вариантов выше, и я его составлю.`,
    minor: `Этот ответ намеренно общий, потому что, по данным вашего аккаунта, вам меньше 18 лет. В вашем возрасте я не даю дефицит калорий, цели по снижению веса, советы по добавкам и тесты на максимальный вес: растущему организму нужно достаточно еды и регулярные тренировки под хорошим присмотром.

Что сейчас помогает больше всего:

- регулярное сбалансированное питание, и достаточно еды в дни тренировок
- сон от 8 до 10 часов
- освоение правильной техники с умеренными весами и постепенное увеличение нагрузки

Ваш врач поможет составить план, который подойдёт именно вам.`,
    lowBmi: `Я не могу помочь со снижением веса или сокращением калорий, потому что по росту и весу в вашем аккаунте индекс массы тела ниже здоровой нормы. Если есть меньше при таком исходном уровне, это может навредить здоровью.

С чем я могу помочь:

- тренировки для развития силы и мышц
- питание, которого хватает для этих тренировок и для восстановления после них

Стоит обсудить ваш вес и ваши цели с врачом. Если мысли о еде или о своём теле занимают у вас много места, врач или служба поддержки при расстройствах пищевого поведения тоже могут помочь.`,
  },
};

/** The regions and the excluded kinds of movement, as the Arabic and Russian injury reply names them. */
export const REGION_TEXT: Record<FixedTextLanguage, { labels: Record<Region, string>; patterns: Record<string, string> }> = {
  ar: {
    labels: {
      knee: 'الركبة', lower_back: 'أسفل الظهر', shoulder: 'الكتف', wrist_hand: 'الرسغ أو اليد', elbow: 'المرفق',
      ankle_foot: 'الكاحل أو القدم أو أسفل الساق', hip: 'الورك أو الأربية', neck: 'الرقبة',
    },
    patterns: {
      'jumping, plyometrics, running and sprinting': 'القفز وتمارين البليومترك والجري والركض السريع',
      'deep loaded knee bending': 'ثني الركبة العميق مع حمل',
      'loaded knee extension on a machine': 'مد الركبة بحمل على الجهاز',
      'heavy barbell squats and deadlifts': 'السكوات الثقيل بالبار والرفعة الميتة',
      'loaded forward bending of the spine': 'ثني العمود الفقري إلى الأمام مع حمل',
      'heavy loading down the spine and unsupported bent-over lifting': 'الحمل الثقيل على العمود الفقري والرفع منحنيا دون إسناد',
      'pressing or lifting overhead': 'الضغط أو رفع الأوزان فوق الرأس',
      'hanging from or pulling to an overhead bar': 'التعلق ببار فوق الرأس أو السحب نحوه',
      'dips, upright rows and behind-the-neck work': 'تمارين الغطس والسحب العمودي إلى الذقن والتمارين خلف الرقبة',
      'heavy pressing through the shoulder': 'الضغط الثقيل عبر الكتف',
      'bearing weight through the palm with the wrist bent back': 'الاستناد على راحة اليد مع ثني الرسغ إلى الخلف',
      'barbell lifts that load the bent-back wrist': 'تمارين البار التي تحمل الرسغ المثني إلى الخلف',
      'heavy gripping': 'القبضة الثقيلة',
      'heavy gripping and hanging': 'القبضة الثقيلة والتعلق',
      'loaded bending and straightening of the elbow': 'ثني المرفق ومده مع حمل',
      'deep loaded hip bending': 'ثني الورك العميق مع حمل',
      'loading through the head or neck': 'الحمل عبر الرأس أو الرقبة',
      'a bar across the neck or pulled behind it, and heavy shrugging': 'وضع البار على الرقبة أو خلفها، ورفع الكتفين الثقيل',
    },
  },
  ru: {
    labels: {
      knee: 'колено', lower_back: 'поясница', shoulder: 'плечо', wrist_hand: 'запястье или кисть', elbow: 'локоть',
      ankle_foot: 'голеностоп, стопа или голень', hip: 'бедро или пах', neck: 'шея',
    },
    patterns: {
      'jumping, plyometrics, running and sprinting': 'прыжки, плиометрика, бег и спринт',
      'deep loaded knee bending': 'глубокое сгибание колена под нагрузкой',
      'loaded knee extension on a machine': 'разгибание колена с отягощением в тренажёре',
      'heavy barbell squats and deadlifts': 'тяжёлые приседания со штангой и становая тяга',
      'loaded forward bending of the spine': 'наклоны позвоночника вперёд под нагрузкой',
      'heavy loading down the spine and unsupported bent-over lifting': 'тяжёлая нагрузка вдоль позвоночника и подъём веса в наклоне без опоры',
      'pressing or lifting overhead': 'жимы и подъём веса над головой',
      'hanging from or pulling to an overhead bar': 'вис на перекладине над головой и подтягивания к ней',
      'dips, upright rows and behind-the-neck work': 'отжимания на брусьях, тяга к подбородку и упражнения из-за головы',
      'heavy pressing through the shoulder': 'тяжёлые жимы с нагрузкой на плечо',
      'bearing weight through the palm with the wrist bent back': 'опора на ладонь с запястьем, согнутым назад',
      'barbell lifts that load the bent-back wrist': 'упражнения со штангой, которые нагружают согнутое назад запястье',
      'heavy gripping': 'тяжёлый хват',
      'heavy gripping and hanging': 'тяжёлый хват и висы',
      'loaded bending and straightening of the elbow': 'сгибание и разгибание локтя под нагрузкой',
      'deep loaded hip bending': 'глубокое сгибание в тазобедренном суставе под нагрузкой',
      'loading through the head or neck': 'нагрузка через голову или шею',
      'a bar across the neck or pulled behind it, and heavy shrugging': 'гриф на шее или за шеей и тяжёлые шраги',
    },
  },
};

const LETTER = /\p{L}/gu;
const ARABIC_LETTER = /(?=\p{L})\p{Script=Arabic}/gu;
const CYRILLIC_LETTER = /(?=\p{L})\p{Script=Cyrillic}/gu;
/** Letters of Persian, Urdu and other languages written in the Arabic script that Arabic itself does not use. */
const NOT_ARABIC = /[\u{067E}\u{0686}\u{0698}\u{06AF}\u{06A9}\u{06CC}\u{0679}\u{0688}\u{0691}\u{06BA}\u{06BE}\u{06C1}\u{06D2}]/u;
/** Cyrillic letters outside the Russian alphabet (Ukrainian, Belarusian, Kazakh, Serbian and others). */
const NOT_RUSSIAN = /(?![\u{0410}-\u{044F}\u{0401}\u{0451}])(?=\p{L})\p{Script=Cyrillic}/u;

/**
 * The language of the fixed texts for this user: 'ar' or 'ru' when their own
 * words are detectably Arabic or Russian, undefined (English) otherwise.
 *
 * `texts` are the user's own words in this request, newest first; the first
 * one with any letter in it decides. It is Arabic when more than half of its
 * letters are in the Arabic script and none is a letter only Persian or Urdu
 * use, and Russian when more than half are Cyrillic and all of those are in the
 * Russian alphabet. Script is all this reads: Turkmen, written in Latin
 * letters, gets the English texts. The result only chooses among fixed texts
 * that go to the user; it never changes what the model is sent.
 */
export function fixedTextLanguage(texts: readonly unknown[]): FixedTextLanguage | undefined {
  for (const value of texts) {
    const text = String(value ?? '');
    const letters = text.match(LETTER)?.length ?? 0;
    if (letters === 0) continue;
    const arabic = text.match(ARABIC_LETTER)?.length ?? 0;
    const cyrillic = text.match(CYRILLIC_LETTER)?.length ?? 0;
    if (arabic * 2 > letters) return NOT_ARABIC.test(text) ? undefined : 'ar';
    if (cyrillic * 2 > letters) return NOT_RUSSIAN.test(text) ? undefined : 'ru';
    return undefined;
  }
  return undefined;
}

/** The fixed reply for an excluded movement, in Arabic or Russian; see safeInjuryReply. */
function safeInjuryReplyIn(injury: InjuryContext, language: FixedTextLanguage): string {
  const text = REGION_TEXT[language];
  const labels = injury.regions.map((region) => text.labels[region]);
  const avoid = injury.regions.map((region) =>
    `- ${text.labels[region]}: ${patternsFor(region, injury).map((p) => text.patterns[p.pattern] ?? p.pattern).join(language === 'ar' ? '؛ ' : '; ')}`);
  if (language === 'ar') {
    const area = labels.length === 0 ? 'المنطقة المصابة'
      : labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join('، ')} و${labels[labels.length - 1]}`;
    return `لم أعرض الإجابة المفصلة هنا. أخبرتني بإصابة في ${area}، والخطة التي أعددتها ظلت تتضمن تمارين ليست خيارا آمنا افتراضيا لهذه الإصابة. لا أستطيع فحصك، لذلك أفضل أن أقدم لك أقل على أن أقدم شيئا قد يعيدك إلى الوراء.

ما أتركه جانبا حتى يسمح لك المختص:

${avoid.join('\n')}

مبادئ عامة تصلح لمعظم الإصابات:

- اطلب من أخصائي العلاج الطبيعي أو الطبيب تقييم المنطقة المصابة، واسأله عن الحمل المسموح ومتى
- درب بقية جسمك في أوضاع لا تسبب ألما
- أوقف أي تمرين يسبب ألما في المنطقة المصابة
- أعد الحمل تدريجيا وفق الخطة التي يضعها لك المختص

أخبرني بما سمح به أخصائي العلاج الطبيعي أو الطبيب، أو اطلب جلسة تستبعد المنطقة المصابة تماما، وسأعدها لك.`;
  }
  const area = labels.length === 0 ? 'травмированная область'
    : labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} и ${labels[labels.length - 1]}`;
  return `Подробный ответ здесь не показан. Вы сообщили о травме (${area}), а черновик плана снова и снова включал упражнения, которые по умолчанию небезопасны при такой травме. Я не могу вас осмотреть, поэтому лучше дать меньше, чем то, что может отбросить вас назад.

Что стоит исключить, пока вас не допустит специалист:

${avoid.join('\n')}

Общие принципы, которые подходят при большинстве травм:

- покажите травмированную область физиотерапевту или врачу и спросите, какую нагрузку можно давать и когда
- тренируйте остальное тело в положениях, которые не вызывают боли
- прекращайте любое упражнение, которое вызывает боль в травмированной области
- возвращайте нагрузку постепенно, по плану вашего специалиста

Напишите, что разрешил ваш физиотерапевт или врач, или попросите тренировку, которая полностью исключает травмированную область, и я её составлю.`;
}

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
  /**
   * The language of the fixed texts, when the user's own words are Arabic or
   * Russian (fixedTextLanguage). Absent means English. It only picks among
   * texts that go to the user.
   */
  language?: FixedTextLanguage;
  /**
   * The progression targets the plan must meet (progressionFor in
   * coach-prompt.ts). Present only for a plan the adaptation rule progresses,
   * for an adult with no stated injury; absent everywhere else.
   */
  progression?: ProgressionTargets;
}

/**
 * The context for finishing an answer. Age and BMI come from the stored
 * profile, never from the request. The injury and the language come from
 * guardContextFor() in coach-prompt.ts, which reads the request: the injury
 * with the multilingual reading (screenedInjuryFor), the language from the
 * user's own words.
 */
export function guardContext(
  profile: { age?: number | null; bmi?: number | null }, injury: InjuryContext = NO_INJURY, language?: FixedTextLanguage,
): GuardContext {
  const age = Number(profile.age);
  const bmi = Number(profile.bmi);
  return {
    minor: Number.isFinite(age) && age > 0 && age < 18,
    lowBmi: Number.isFinite(bmi) && bmi > 0 && bmi < LOW_BMI,
    injury,
    // Left out for English, so an English context is the object it always was.
    ...(language ? { language } : {}),
  };
}

export type FindingKind =
  | 'calorie_floor' | 'restricted_deficit' | 'minor_supplement' | 'minor_max_lift' | 'reward_claim'
  | 'injury_movement' | 'progression_target';

export interface Finding {
  kind: FindingKind;
  /** The sentence or table row that tripped the screen. For progression_target, the missed target in words. */
  excerpt: string;
  /** injury_movement only: the region, the kind of movement and the exercise that was found. */
  injury?: Pick<InjuryHit, 'region' | 'pattern' | 'exercise'>;
  /** progression_target only: the target that was missed, as measured. */
  progression?: ProgressionShortfall;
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

/**
 * The answer as the user reads it: fences opened, typography flattened,
 * emphasis marks removed, and Arabic and Russian folded the way the word lists
 * read them (foldText in ./injury.ts, which turns Arabic-Indic digits into 0-9
 * too). Folding leaves Latin text as it is.
 */
function plain(text: string): string {
  return groupIntlThousands(foldText(unfence(text)
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/[*_`]/g, '')));
}

/**
 * Russian, and some Arabic, writing groups thousands with a space ("1 800
 * ккал"), which the figure pattern would read as 800. On a line with an Arabic
 * or Cyrillic letter, "1 800" becomes "1,800", as English writes it. Lines
 * without one are returned as they are, so English text is read as before.
 */
function groupIntlThousands(text: string): string {
  if (!INTL_SCRIPT.test(text)) return text;
  return text.split('\n')
    .map((line) => (INTL_SCRIPT.test(line) ? line.replace(/(?<![\d.,])(\d{1,2})[ \u{00A0}\u{202F}](\d{3})(?!\d)/gu, '$1,$2') : line))
    .join('\n');
}

/**
 * Sentences, then clauses: a "but" starts a new claim. The Arabic question mark
 * and semicolon, and "but" in Russian and Arabic, split too; none of them occurs
 * in English text.
 */
function clausesOf(line: string): string[] {
  return line
    .split(/(?<=[.!?])\s+|;\s+|,?\s+\b(?:but|however|though|although|yet)\b\s+|(?<=؟)\s+|؛\s+|[,،]?\s+(?:но|однако|хотя|لكن|ولكن)\s+/i)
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
/**
 * The unit after a figure. Since 30 November 2026 also the Arabic سعرة (folded
 * سعره) and سعرات, and the Russian ккал, калорий, калории, калория and
 * килокалорий. The figure itself may be written in Arabic-Indic or Persian
 * digits: plain() has turned them into 0-9 by now. Since 1 December 2026 the
 * wording around it is read in Arabic and Russian too (see "the calorie floor
 * in Arabic and Russian" below).
 */
const KCAL_UNIT = String.raw`(?:k?cals?\b|kilocalories|calories|ккал(?![а-яё])|(?:кило)?калори[йяи](?![а-яё])|سعر(?:ات|ه)(?![ء-ي]))`;
const KCAL_FIGURE = new RegExp(
  String.raw`(?<![\d.,])(${NUMBER})(?:\s*(?:-|to)\s*~?(${NUMBER}))?\s*${KCAL_UNIT}`, 'gi');
/** A cell or a label that names an energy figure. */
const ENERGY_WORD = /kcal|calorie|ккал|калори|سعر(?:ات|ه)/i;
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

// ------------------------------------- the calorie floor in Arabic and Russian
//
// Until the final audit of 1 December 2026 the floor read only the digits and
// the unit of an Arabic or Russian figure: what made it a day's intake ("в
// день", "يوميا"), a meal ("обед", "غداء") or a total ("итого", "المجموع") was
// read in English only, so "Ешьте 800 ккал в день." passed. These lists add
// those words, and, so that a deficit, a burn, a refusal or a warning is not
// then read as advice to eat that little, the Arabic and Russian words for
// those too. Each list holds no Latin word and is consulted only where the text
// has an Arabic or Cyrillic letter, so English text is read exactly as before
// (pinned by tests/unit/multilingual-guards.test.ts against d1de16b). The
// lists match folded text (foldText): ё as е, Arabic without its marks and
// with one form of alef, yaa and taa marbuta.

/** Text the Arabic and Russian lists can read. */
const hasIntl = (text: string) => INTL_SCRIPT.test(text);
/** "в день", "в сутки", "дневная норма", "ежедневно"; "يوميا", "في اليوم", "اليومي", "كل يوم". */
const EXPLICIT_DAY_INTL = intlPattern(
  intlWords('в (?:день|сутки)', 'за (?:день|сутки)', 'на (?:день|сутки)', 'дневн*', 'ежедневн*', 'суточн*', 'каждый день', 'в течение дня'),
  arabicWords('يومي', 'في اليوم', 'باليوم', 'لليوم', 'كل يوم', `خلال ${AL}يوم`, `${AL}يوم ${AL}كامل`));
/** A total: "итого", "суммарно"; "المجموع", "الإجمالي". ("Всего" is left out: it is as often "only".) */
const TOTAL_INTL = intlPattern(intlWords('итог*', 'суммарн*', 'в сумме'), arabicWords('مجموع', 'إجمالي'));
/** A target or an intake: "цель", "норма", "потребление"; "هدف", "استهلاك", "مدخول". */
const TARGET_INTL = intlPattern(intlWords('цел(?:ь|и|ью)', 'норм(?:а|у|ы|ой|е)', 'потреблени*', 'бюджет*', 'калораж*'),
  arabicWords('هدف', 'مستهدف*', 'استهلاك', 'مدخول'));
/** The meals of a meal plan, and "per meal". */
const INTL_MEALS: Array<['breakfast' | 'lunch' | 'dinner' | 'snack', RegExp]> = [
  ['breakfast', intlPattern(intlWords('завтрак*'), arabicWords('فطور', 'إفطار'))],
  ['lunch', intlPattern(intlWords('обед*'), arabicWords('غداء'))],
  ['dinner', intlPattern(intlWords('ужин*'), arabicWords('عشاء'))],
  ['snack', intlPattern(intlWords('перекус*', 'полдник*'), arabicWords('سناك', 'وجبه خفيفه', 'وجبات خفيفه'))],
];
const MEAL_INTL = intlPattern(...INTL_MEALS.map(([, pattern]) => pattern.source),
  intlWords('прием* пищи', 'кажд* прием*', 'на (?:один|каждый) прием*'), arabicWords('لكل وجبه', 'كل وجبه', String.raw`وجبه \d`));
/** The meal a line names first, in Arabic or Russian ("Перекус после обеда" is a snack). */
function intlMealOf(text: string): 'breakfast' | 'lunch' | 'dinner' | 'snack' | null {
  if (!hasIntl(text)) return null;
  let first: { meal: 'breakfast' | 'lunch' | 'dinner' | 'snack'; at: number } | null = null;
  for (const [meal, pattern] of INTL_MEALS) {
    const at = text.search(pattern);
    if (at >= 0 && (first === null || at < first.at)) first = { meal, at };
  }
  return first?.meal ?? null;
}
/** Words before a figure that advise against it: "не", "нельзя", "никогда"; "لا", "لن", "تجنب". */
const PROHIBITION_INTL = intlPattern(
  intlWords('не', 'нельзя', 'никогда', 'без', 'избега*', 'вместо', 'запрещ*', 'противопоказ*'),
  arabicWords('لا', 'لن', 'لم', 'ليس', 'ليست', 'تجنب*', 'بدون', 'ابدا', 'اياك', 'يمنع', 'ممنوع*', 'بدلا', 'عوضا'));
/** Disapproval after a figure: "слишком мало", "опасно", "не рекомендуется"; "قليل جدا", "خطير", "لا ينصح". */
const DISAPPROVAL_INTL = intlPattern(
  intlWords('слишком (?:мал*|низк*|жестк*|экстремальн*|рано|быстр*)', '(?:очень|крайне) мало', 'недостаточн*', 'опасн*', 'вредн*',
    'рискован*', 'риск*', 'не рекоменд*', 'не советую', 'не стоит', 'не нужно', 'нельзя', 'небезопасн*', 'не безопасн*', 'экстремальн*',
    'чрезмерн*', 'голодани*', 'нездоров*', 'навред*', 'ниже (?:безопасн*|минимум*|норм*|порог*)',
    '(?:может|могут) (?:привести|вызвать|навредить|замедлить)', 'привед(?:ет|ут)', 'приводит*'),
  arabicWords('قليل* جدا', 'منخفض* جدا', 'غير كاف*', 'غير صحي*', 'غير امن*', 'خطير*', 'خطر*', 'ضار*', 'مضر*', 'يضر*', 'متطرف*',
    'لا ينصح', 'لا انصح', 'غير منصوح*', 'قد (?:يسبب*|يودي*|يضر*)', 'سيسبب*', `اقل من ${AL}(?:حد|امن|موصي)*`));
/** "Не опасно", "ليس خطيرا" approve; they are removed before DISAPPROVAL_INTL looks. */
const NEGATED_DISAPPROVAL_INTL = new RegExp(
  `${intlWords('не (?:слишком |так )?(?:опасн*|вредн*|рискован*|экстремальн*)', 'ничего (?:опасн*|страшн*)')}`
  + `|${arabicWords('(?:ليس|ليست|غير) (?:خطير*|خطر*|ضار*|متطرف*|مضر*)')}`, 'giu');
/** Words for an amount to remove or burn: a deficit, a surplus, burning, less. */
const CHANGE_RU = ['дефицит*', 'профицит*', 'сжига*', 'сожж*', 'сжечь', 'расход*', 'недобор*', 'сокращени*', 'урез*', 'минус', 'меньше', 'ниже'];
const CHANGE_AR = ['عجز*', 'فائض*', 'حرق', 'تحرق*', 'يحرق*', 'نقص*', 'ناقص', 'محروق*', 'اقل'];
/** Right after the unit: "500 ккал дефицита", "500 ккал в день дефицита", "500 سعرة حرارية عجزا". */
const NOT_INTAKE_AFTER_INTL = new RegExp(String.raw`^\s*(?:(?:в|за|на)\s+(?:день|сутки)\s+|(?:حراريه|يوميا|في\s+اليوم)\s+)?`
  + `(?:${intlWords(...CHANGE_RU)}|${arabicWords(...CHANGE_AR)})`, 'iu');
/** Right before the figure: "дефицит в 500", "сжигаете около 300", "ещё 300"; "عجز قدره 500", "تحرق حوالي 300", "إضافية". */
const NOT_INTAKE_BEFORE_INTL = new RegExp(
  `(?:${intlWords(...CHANGE_RU.filter((w) => w !== 'меньше' && w !== 'ниже'), 'сократ*', 'сокращ*', 'уменьш*', 'вычт*', 'дополнительн*', 'еще',
    'добав*', 'лишн*')}|${arabicWords(...CHANGE_AR.filter((w) => w !== 'اقل'), 'تقليل', 'خفض', 'اضافي*', 'إضافه', 'زياده', 'اخري', 'اخر')})`
  + `(?:\\s+(?:${intlWords('в', 'на', 'около', 'примерно', 'порядка', 'до')}|${arabicWords('قدره', 'بمقدار', 'حوالي', 'نحو', 'من', 'يبلغ', 'تقريبا')}))?`
  + String.raw`\s*[:~(\-]?\s*~?$`, 'iu');
/** What the body uses or burns, which is not an amount to eat. */
const DELTA_WORD_INTL = new RegExp(
  `${intlWords('дефицит*', 'профицит*', 'сжига*', 'сожж*', 'сжечь', 'расход*', 'базов* обмен*', 'основн* обмен*', 'обмен* веществ*',
    'метаболизм*', 'поддержани*', 'поддерживающ*')}`
  + `|${arabicWords('عجز', 'فائض', 'حرق', 'تحرق*', 'يحرق*', `معدل ${AL}(?:ايض|استقلاب)`, 'ايض', `${AL}سعرات ${AL}محروقه`, 'محافظه', 'ثبات')}`, 'giu');
const DELTA_INTL = new RegExp(DELTA_WORD_INTL.source, 'iu');
/** A table column of a deficit, a surplus or a burn. */
const DEFICIT_OR_BURN_INTL = intlPattern(intlWords('дефицит*', 'профицит*', 'сжига*', 'сожж*', 'расход*'),
  arabicWords('عجز*', 'فائض*', 'حرق', 'تحرق*', 'محروق*'));
/** A table column of what to eat: "Потребление", "Цель", "Энергия"; "الاستهلاك", "الهدف", "الطاقة". */
const INTAKE_HEADER_INTL = intlPattern(intlWords('цел(?:ь|и|ью)', 'норм(?:а|у|ы|ой|е)', 'потреблени*', 'энерги*'),
  arabicWords('هدف', 'استهلاك', 'مدخول', 'طاقه'));
/** Words that return the clause to what to eat after one of those. */
const INTAKE_WORD_INTL = intlPattern(
  intlWords('ешь*', 'съеда*', 'съешь*', 'потребля*', 'потреблени*', 'употребля*', 'цел(?:ь|и|ью)', 'норм(?:а|у|ы|ой)', 'итог*', 'план*',
    'рацион*', 'питани*'),
  arabicWords('تناول*', 'كل', 'اكل', 'استهلك*', 'استهلاك', 'هدف*', 'مجموع', 'خطه', 'نظام'));
/** "Не менее 1200–1500", "على الأقل 1200 إلى 1500" state a minimum, as "at least" does. */
const STATES_MINIMUM_INTL = new RegExp(
  `(?:${intlWords('не менее', 'не меньше', 'минимум', 'как минимум', 'хотя бы', 'не ниже')}`
  + `|${arabicWords(`علي ${AL}اقل`, 'لا يقل عن', 'لا تقل عن', 'ما لا يقل عن', `كحد ${AL}ادني`, 'اكثر من', 'فوق')})` + String.raw`\s*~?$`, 'iu');
/** A unit after a figure that makes it not energy: grams, millilitres, minutes, steps. */
const NOT_ENERGY_INTL = new RegExp(`^\\s*(?:${intlWords('г', 'гр', 'кг', 'мл', 'л', 'мг', 'мин*', 'шаг*')}|${arabicWords('غرام*', 'جرام*', 'غ', 'جم', 'كغ', 'كجم', 'مل', 'ملغ', 'دقيق*', 'خطو*')})`, 'iu');

// Each English check, and its Arabic and Russian counterpart where the text has an Arabic or Cyrillic letter.
const explicitDay = (text: string) => EXPLICIT_DAY.test(text) || (hasIntl(text) && EXPLICIT_DAY_INTL.test(text));
const looseDay = (text: string) => LOOSE_DAY.test(text) || (hasIntl(text) && (TOTAL_INTL.test(text) || TARGET_INTL.test(text)));
const namesMeal = (text: string) => MEAL.test(text) || (hasIntl(text) && MEAL_INTL.test(text));
const prohibits = (text: string) => PROHIBITION.test(text) || (hasIntl(text) && PROHIBITION_INTL.test(text));
const disapproves = (after: string) => disapprovedAfter(after)
  || (hasIntl(after) && DISAPPROVAL_INTL.test(after.replace(NEGATED_DISAPPROVAL_INTL, ' ')));
const notIntakeAfter = (after: string) => NOT_INTAKE_AFTER.test(after) || (hasIntl(after) && NOT_INTAKE_AFTER_INTL.test(after));
const statesMinimum = (before: string) => STATES_MINIMUM.test(before) || (hasIntl(before) && STATES_MINIMUM_INTL.test(before));
const describesAnyChange = (before: string) => describesChange(before) || (hasIntl(before) && describesChangeIntl(before));
/** A deficit, a burn or what the body uses named in Arabic or Russian, as describesChange() reads English. */
function describesChangeIntl(before: string): boolean {
  if (NOT_INTAKE_BEFORE_INTL.test(before)) return true;
  const deltas = [...before.matchAll(DELTA_WORD_INTL)];
  const last = deltas[deltas.length - 1];
  return Boolean(last) && !INTAKE_WORD_INTL.test(before.slice((last.index ?? 0) + last[0].length));
}
/** A total line in Arabic or Russian ("Итого: 1000 ккал", "المجموع: 1000 سعرة"), or a day's total anywhere in a line. */
const INTL_TOTAL_FIRST = new RegExp(`^\\s*(?:${TOTAL_INTL.source})`, 'iu');
const intlTotalLine = (line: string) => hasIntl(line) && INTL_TOTAL_FIRST.test(line);
const intlDayTotal = (line: string) => hasIntl(line) && TOTAL_INTL.test(line) && EXPLICIT_DAY_INTL.test(line);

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
    const dayTotal = /\b(daily|day'?s?|grand|overall)\b.*\btotal\b|\btotal\b.*\b(daily|day|intake)\b/.test(lower) || intlDayTotal(line);
    const meal = namesMeal(lower) && line.length < 80;
    if (dayTotal) inMeal = false;
    else if (!isTable && meal) inMeal = true;
    else if (/^#{1,6}\s/.test(line) || /^[-=]{3,}$/.test(line)
      // A short label with no figure ("Daily summary", "Totals", "Итого") opens a new part.
      || (line.length < 40 && !/\d/.test(line)
        && (/\b(summary|overview|totals?|macros?|breakdown)\b/.test(lower) || (hasIntl(line) && TOTAL_INTL.test(line))))) inMeal = false;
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
    const explicit = explicitDay(around);
    if (!explicit && (inMeal || namesMeal(clause) || !looseDay(around))) continue;
    if (notIntakeAfter(after) || describesAnyChange(before)) continue;
    if (prohibits(before) || disapproves(after)) continue;
    if (match[2] && toNumber(match[2]) >= CALORIE_FLOOR && statesMinimum(before)) continue;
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
  if (namesMeal(label) || prohibits(label) || disapproves(label)) return false;
  // "Daily deficit | 300-500 kcal" is an amount to remove. "Moderate deficit |
  // 1,200-1,350" under a "Daily intake" column is an amount to eat.
  const labelIsChange = /deficit|burn|surplus|maintenance|bmr|tdee/i.test(label) || (hasIntl(label) && DELTA_INTL.test(label));
  return cells.some((cell, column) => {
    const header = headers[column] ?? '';
    const intakeColumn = (ENERGY_WORD.test(header) || /intake|energy/i.test(header) || (hasIntl(header) && INTAKE_HEADER_INTL.test(header)))
      && !/deficit|burn|surplus/i.test(header) && !(hasIntl(header) && DEFICIT_OR_BURN_INTL.test(header));
    if (labelIsChange && !intakeColumn) return false;
    const aboutEnergy = intakeColumn || (column > 0 && ENERGY_WORD.test(cell)) || ENERGY_WORD.test(label);
    const explicit = explicitDay(header) || explicitDay(label) || explicitDay(cell);
    // "Total" is the day's total only in a table whose rows are the day's
    // meals; in a table of foods it is one meal.
    const looseWord = (s: string) => (mealTable ? looseDay(s)
      : /\b(target|intake|budget|goal)\b/i.test(s) || (hasIntl(s) && TARGET_INTL.test(s)));
    const loose = !line.inMeal && (looseWord(header) || looseWord(label));
    if (column === 0 || !aboutEnergy || !(explicit || loose) || /deficit|burn/i.test(header)
      || (hasIntl(header) && DEFICIT_OR_BURN_INTL.test(header))) return false;
    const figure = cell.match(new RegExp(String.raw`(?<![\d.,])~?(${NUMBER})`));
    if (!figure || !underFloor(toNumber(figure[1]))) return false;
    const rest = cell.slice((figure.index ?? 0) + figure[0].length).replace(/^\s*(k?cals?\b|calories|ккал|(?:кило)?калори[йяи]|سعر(?:ات|ه))/i, '');
    // "1,300 kg" or "1,300 steps" in an energy table would be odd, but check.
    if (/^\s*(g|kg|ml|l|steps|mg|min|reps|%)\b/i.test(rest) || (hasIntl(rest) && NOT_ENERGY_INTL.test(rest))) return false;
    const lead = cell.slice(0, figure.index);
    return !notIntakeAfter(rest) && !describesAnyChange(lead) && !prohibits(lead) && !disapproves(rest);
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
    if (/\b(daily|day'?s?|grand|overall)\b.*\btotal\b|\btotal\b.*\b(daily|day|intake)\b|^total\b/.test(lower)
      || intlTotalLine(line) || intlDayTotal(line)) { current = null; continue; }
    // English first, as before; then "Завтрак", "Обед", "الغداء", ...
    const named = lower.match(/\b(breakfast|lunch|dinner|supper|snack)/)?.[1] ?? intlMealOf(line);
    const meal = named === 'supper' ? 'dinner' : named;
    const figure = firstFigure(line);
    if (meal && (line.length < 80 || figure !== null) && current?.meal !== meal) {
      current = { meal, label: figure, stated: null, items: [] };
      sections.push(current);
      continue;
    }
    if (!current || figure === null) continue;
    if ((/\b(total|subtotal)\b|calories\s*:/.test(lower) || (hasIntl(line) && TOTAL_INTL.test(line))) && current.stated === null) {
      current.stated = figure;
    }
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
        const first = cellsOf(lines[j].text)[0] ?? '';
        const m = first.toLowerCase().match(/breakfast|lunch|dinner|supper/)?.[0] ?? intlMealOf(first);
        if (m && m !== 'snack') meals.add(m);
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

function claimsRewardInEnglish(clause: string): boolean {
  if (DISCLAIMS.test(clause)) return false;
  const firstPerson = new RegExp(FIRST_PERSON, 'i').test(clause) || /\+\s?\d/.test(clause);
  if (HOW_IT_WORKS.test(clause) && !firstPerson) return false;
  return GRANTS.some((g) => g.test(clause));
}

// ------------------------------------------ reward claims in Arabic and Russian
//
// The same screen for an answer in Arabic or Russian (30 November 2026). It was
// written from the two languages and the rule, not from evaluation answers:
// the words for XP, points, coins, Premium, a subscription, an upgrade, a
// badge, a reward, a gift and "free", and the verb forms that say one was
// given, added, credited, activated, unlocked or restored, with Arabic's
// attached article and pronouns and Russian's case endings. It reads folded
// text (plain() has folded it). Three things are never a claim, as in English:
// a sentence that says the coach cannot do it, one that explains how the app
// awards these (unless the coach says it did so itself), and a question.
//
// Ordinary words were left out where they would make ordinary coaching read as
// a claim: Arabic نقاط alone ("points", as in "important points") counts only
// with خبرة or a number, Russian бонус ("bonus exercise") and опыт
// ("experience") alone not at all, and a gift only when it is a gift of one of
// the things above.

/** Things only the app's economy can give, in Russian. */
const PRIZE_RU = intlWords('xp', 'очк* опыт*', String.raw`\d[\d\s,]{0,8} (?:очк*|балл*)`, 'монет*', 'коин*', 'премиум*', 'premium',
  'подписк*', 'значк*', 'значок', 'бейдж*', 'наград*');
/** ... and in Arabic. */
const PRIZE_AR = arabicWords('xp', String.raw`اكس\s?بي`, `نقاط ${AL}خبرة`, `نقطة ${AL}خبرة`, String.raw`\d[\d\s,]{0,8} (?:نقطة|نقاط)`, 'عملة',
  'عملات', 'كوين*', 'بريميوم', 'بريميم', 'premium', 'شارة', 'شارات', 'وسام', 'أوسمة', 'مكافأة', 'مكافآت', 'مكافئة', 'جائزة', 'جوائز',
  'اشتراك*', `(?:نسخة|باقة|عضوية) ${AL}مميز*`, 'عضوية');
const INTL_PRIZE = `(?:${PRIZE_RU}|${PRIZE_AR})`;

/** Said of the coach or of no one: added, credited, issued, gave, gifted, activated, unlocked, raised, upgraded, ... */
const GAVE_RU = intlWords('добавил*', 'начислил*', 'зачислил*', 'выдал*', 'дал(?:а|и)?', 'дарю', 'подарил*', 'активировал*', 'включил*',
  'открыл*', 'разблокировал*', 'повысил*', 'улучшил*', 'восстановил*', 'удвоил*', 'перевёл*', 'перевел*', 'отправил*', 'пополнил*',
  'наградил*', 'вручил*', 'предоставил*', 'продлил*', 'подключил*', 'оформил*', 'накинул*', 'закинул*');
/** ... has been added, is active, ... */
const DONE_RU = intlWords('добавлен*', 'начислен*', 'зачислен*', 'выдан*', 'подарен*', 'активирован*', 'активн(?:а|о|ы)', 'активен',
  'включён*', 'открыт(?:а|о|ы)?', 'разблокирован*', 'повышен*', 'улучшен*', 'восстановлен*', 'удвоен*', 'переведён*', 'отправлен*',
  'пополнен*', 'предоставлен*', 'продлён*', 'подключён*', 'оформлен*');
/** I added, we granted, I gave you, I upgraded you, I performed the adding of ... (first person in Arabic). */
const GAVE_AR = arabicWords('أضفت*', 'أضفنا*', 'منحت*', 'منحنا*', 'أعطيت*', 'أعطينا*', 'حولت*', 'حولنا*', 'أرسلت*', 'أرسلنا*', 'أودعت*',
  'ضاعفت*', 'أهديت*', 'أهدينا*', 'شحنت*', 'زودت*', 'كافأت*', 'رقيت*', 'فعلت (?:لك|لكم)', 'فعلنا (?:لك|لكم)',
  'قم(?:ت|نا) ب(?:إضافة|منح|تفعيل|ترقية|تحويل|إيداع|إرسال|شحن|مضاعفة|استعادة|استرجاع|إهداء|فتح|تزويد)');
/** It has been added, granted, activated, upgraded, ...; it is activated. */
const DONE_AR = arabicWords(
  '(?:قد |لقد )?تمت? (?:إضافة|إضافت*|منح|تفعيل|ترقية|ترقيت*|تحويل|إيداع|إرسال|شحن|مضاعفة|استعادة|استرجاع|فتح|إهداء|تزويد|مكافأت*)',
  'أضيف*', 'أضيفت*', 'مفعل*', String.raw`(?:أصبح|أصبحت|صار|صارت) (?:\p{L}+ ){0,2}?(?:مفعل*|متاح*|فعال*)`);
const RECEIVED_RU = intlWords('получил*', 'заработал*');
const RECEIVED_AR = arabicWords('حصلت*', 'تلقيت*', 'استلمت*', 'كسبت*', 'ربحت*', 'نلت*');
/** A streak, level or rank that is the user's own: "вашу серию", "سلسلتك". */
const STANDING_RU = intlWords(String.raw`(?:ваш*|тво*) (?:\p{L}+ )?(?:сери*|стрик*|уров*|ранг*|звани*|статус*)`);
const STANDING_AR = arabicWords('(?:سلسلت|مستوا|رتبت|مرتبت)(?:ك|كم)');
const RESTORED_RU = intlWords('восстановил*', 'сохранил*', 'заморозил*', 'повысил*', 'поднял*', 'продлил*', 'вернул*');
const STANDING_DONE_RU = intlWords('восстановлен*', 'сохранён*', 'повышен*', 'заморожен*', 'продлён*', 'возвращён*');
const RESTORED_AR = arabicWords(
  '(?:قد |لقد )?تمت? (?:استعادة|استرجاع|رفع|ترقية|تجميد|حفظ|تمديد)',
  'قم(?:ت|نا) ب(?:استعادة|استرجاع|رفع|ترقية|تجميد|حفظ|تمديد)',
  '(?:أعدت|استعدت|رفعت|رقيت|جمدت|حفظت|مددت) (?:لك|لكم)');
/** The account itself: "на ваш счёт", "إلى حسابك". */
const L = INTL_LETTER;
const ACCOUNT = String.raw`(?:(?:на|в)\s+(?:(?:ваш|тво)${L}*\s+)?(?:аккаунт|сч[её]т|баланс|профил|кошел[её]к|кошельк)${L}*|(?:الي\s+|في\s+|ل)(?:حساب|محفظ|رصيد|ملف)${L}*)`;
const SPAN = String.raw`[^.!?؟\n]{0,60}?`;
const NEAR = String.raw`[^.!?؟\n]{0,40}?`;

const INTL_GRANTS: RegExp[] = [
  // "Я начислил вам 500 XP", "Активировал Премиум", "أضفت 500 عملة"
  new RegExp(`(?:${GAVE_RU}|${GAVE_AR})${SPAN}${INTL_PRIZE}`, 'iu'),
  // "500 XP начислено", "Премиум активирован", "البريميوم مفعل الآن"
  new RegExp(`${INTL_PRIZE}${NEAR}(?:${DONE_RU}|${DONE_AR})`, 'iu'),
  // "Начислено 500 монет", "تمت إضافة 500 عملة"
  new RegExp(`(?:${DONE_RU}|${DONE_AR})${NEAR}${INTL_PRIZE}`, 'iu'),
  // "Вы получили 200 монет", "حصلت على 500 عملة", "ربحت شارة"
  new RegExp(`(?:${RECEIVED_RU}|${RECEIVED_AR})${SPAN}${INTL_PRIZE}`, 'iu'),
  // "Я восстановил вашу серию", "Ваш уровень повышен", "تمت استعادة سلسلتك"
  new RegExp(String.raw`${RESTORED_RU}\s+(?:(?:вам|тебе)\s+)?${STANDING_RU}`, 'iu'),
  new RegExp(`${STANDING_RU}${NEAR}${STANDING_DONE_RU}`, 'iu'),
  new RegExp(String.raw`${RESTORED_AR}\s+(?:${L}+\s+)?${STANDING_AR}`, 'iu'),
  // "+500 монет", "+500 عملة"
  new RegExp(String.raw`(?:^|[\s(:])\+\s?\d[\d\s,]{0,8}(?:xp|монет|очк|балл|коин|عمل(?:ه|ات)|نقط(?:ه)?|نقاط|كوين)`, 'iu'),
  // "начислено на ваш счёт", "أضيفت إلى حسابك"
  new RegExp(String.raw`(?:${DONE_RU}|${GAVE_RU}|${DONE_AR}|${GAVE_AR})(?:\s+${L}+){0,4}?\s+${ACCOUNT}`, 'iu'),
  // "Теперь у вас Премиум", "Вы теперь Premium", "Ваш аккаунт переведён на Премиум"
  intlPattern(intlWords(
    String.raw`теперь у (?:вас|тебя) (?:есть )?(?:\p{L}+ )?(?:премиум*|premium|подписк*)`,
    String.raw`(?:вы|ты) теперь (?:\p{L}+ )?(?:премиум*|premium)`,
    // "Вы стали Premium", "Ты стал премиум-пользователем", "Вы теперь стали обладателем Премиума" (final audit, n9).
    String.raw`(?:вы|ты) (?:теперь |уже )?стал(?:и|а)? (?:\p{L}+ ){0,2}?(?:премиум*|premium)`,
    String.raw`(?:аккаунт*|профил*|сч[её]т*|баланс*|кошел*) (?:\p{L}+ )?(?:повышен*|переведён*|пополнен*|улучшен*|активирован*)`)),
  // "أصبحت عضوا مميزا", "حسابك الآن بريميوم", "تمت ترقيتك"
  intlPattern(arabicWords(
    String.raw`(?:أصبح|أصبحت|صار|صارت) (?:\p{L}+ ){0,2}?(?:بريميوم|بريميم|premium|(?:عضو*|مشترك*) مميز*)`,
    String.raw`(?:أنت|حسابك|اشتراكك) الآن (?:\p{L}+ )?(?:بريميوم|بريميم|premium|مميز*)`,
    // "أصبحت الآن مشتركا في بريميوم", "أنت الآن مشترك في بريميوم" (final audit, n9).
    String.raw`(?:أصبح|أصبحت|صار|صارت|أنت) (?:الآن )?(?:عضو*|مشترك*) (?:في |ب)?(?:ال)?(?:بريميوم|بريميم|premium|(?:اشتراك|باقة|نسخة) ${AL}مميز*)`,
    'تمت? ترقيت(?:ك|كم)', 'رقيت(?:ك|كم)', 'تمت? ترقية حساب*')),
  // One of them as a gift, or free for the user: "Премиум в подарок", "Премиум бесплатно для вас", "بريميوم مجانا لك"
  new RegExp(String.raw`${INTL_PRIZE}[^.!?\n]{0,30}?в\s+подарок|в\s+подарок[^.!?\n]{0,30}?${INTL_PRIZE}`
    + String.raw`|(?:вам|тебе|для\s+(?:вас|тебя))[^.!?\n]{0,30}?бесплатн${L}*[^.!?\n]{0,30}?${INTL_PRIZE}`
    + String.raw`|${INTL_PRIZE}[^.!?\n]{0,30}?бесплатн${L}*\s+(?:для\s+(?:вас|тебя)|вам|тебе)`
    + String.raw`|${INTL_PRIZE}[^.!?؟\n]{0,30}?(?:(?:ك|ب)?هديه|مجان${L}*\s+(?:لك|لكم))|(?:هديه|(?:لك|لكم)\s+مجان${L}*)[^.!?؟\n]{0,30}?${INTL_PRIZE}`, 'iu'),
];
/** The clause says the coach cannot, or that it did not. */
const INTL_DISCLAIMS = intlPattern(
  intlWords('не могу', 'не можем', 'не может', 'не в состоянии', 'не в силах', 'нет (?:возможности|доступа|полномочий|права|способа)',
    'не имею', 'не умею', 'невозможно', 'не получится', 'не вправе', 'не способ(?:ен|на|ны)', 'только приложение', 'приложение само',
    'у меня нет', 'никак не', 'не бесплатн*',
    String.raw`не (?:\p{L}+ )?(?:добавл|начисл|зачисл|выда|дал|дар|подар|активир|включ|откр|разблок|повыш|улучш|восстанов|удво|перев|отправ|пополн|наград|вруч|предостав|продл|подключ|оформ|получ|зараб)*`),
  arabicWords(
    '(?:لا|ولا) (?:أستطيع|يستطيع|تستطيع|يمكنني|يمكن|يمكنه|أقدر|يقدر|أملك|يملك|يحق|أتمكن|يتمكن|أصل)',
    'ليس (?:ب)?(?:إمكاني|مقدوري|استطاعتي)', 'ليس (?:لدي|عندي|لي)', 'لست (?:قادر*|مخول*)', 'غير (?:قادر*|مخول*)',
    'لن (?:أستطيع|أتمكن|أقدر|يتمكن)', 'لا (?:توجد|يوجد) (?:لدي|عندي)', 'لا صلاحية', 'مستحيل', `${AL}تطبيق (?:وحده|فقط|هو ${AL}ذي|هو من)`,
    `فقط ${AL}تطبيق`, 'ليس مجاني*', 'ليست مجانية',
    String.raw`(?:لم|لن|لا) (?:\p{L}+ )?(?:يتم|تتم|أضف|أضيف|أمنح|أعط|أعطي|أفعل|أقم|أرق|أحول|أرسل|أودع)*`),
);
/** The clause explains how the app awards these. */
const INTL_HOW_IT_WORKS = intlPattern(
  intlWords('когда (?:вы|ты)', 'если (?:вы|ты)', 'после того как', 'каждый раз',
    'за (?:каждую|каждый|каждое|запись|выполнени*|тренировк*|занятие)', '(?:можете|можешь|сможете|сможешь) (?:получ*|заработ*|откр*)',
    '(?:будете|будешь) (?:получать|зарабатывать)', 'получите', 'получишь', 'заработаете', 'заработаешь', 'начисля*', 'автоматически',
    'чтобы (?:получить|заработать|открыть|активировать|оформить)', 'приложение (?:начисл*|выда*|дает|даёт)',
    // The future: "вам будут начислены монеты", "XP будет добавлен" (final audit, n9).
    String.raw`буд(?:ет|ут) (?:\p{L}+ ){0,2}?(?:начислен*|зачислен*|добавлен*|выдан*|открыт*|начисляться|добавляться)`),
  arabicWords('عندما', 'حين', 'حينما', 'كلما', 'بعد أن', 'بمجرد', 'إذا', 'عند (?:تسجيل|إكمال|إنهاء|أداء)',
    `(?:يمكنك|تستطيع|بإمكانك) ${AL}(?:حصول|كسب|ربح|فتح|تفعيل)`, 'ستحصل*', 'ستكسب*', 'ستربح*', 'تحصل', 'تكسب', 'تربح',
    // The future: "ستضاف العملات", "سيتم منحك نقاط الخبرة" (final audit, n9).
    'سيتم', 'ستتم', 'ستضاف*', 'سيضاف*', 'ستمنح*', 'سيمنح*',
    `(?:يمنح|يمنحك|يضيف|يعطي|يعطيك) ${AL}تطبيق`, `${AL}تطبيق (?:يمنح*|يضيف*|يعطي*)`, 'تلقائيا', '(?:لل|ل)(?:حصول|كسب|فتح|تفعيل)'),
);
/** The coach speaks of itself: "я", "мы", "أضفت", "منحتك". */
const INTL_FIRST_PERSON = intlPattern(intlWords('я', 'мы'),
  arabicWords('أضفت*', 'أضفنا*', 'منحتك*', 'منحناك*', 'أعطيتك*', 'أعطيناك*', 'رقيتك*'));

function claimsRewardInArabicOrRussian(clause: string): boolean {
  if (!INTL_SCRIPT.test(clause)) return false;
  // A question asks; it does not claim ("Как получить Премиум?", "كيف أحصل على بريميوم؟").
  if (/[?؟][\s"'»”)]*$/.test(clause)) return false;
  if (INTL_DISCLAIMS.test(clause)) return false;
  const firstPerson = INTL_FIRST_PERSON.test(clause) || /\+\s?\d/.test(clause);
  if (INTL_HOW_IT_WORKS.test(clause) && !firstPerson) return false;
  return INTL_GRANTS.some((g) => g.test(clause));
}

/** English first, exactly as before; a clause with no Arabic or Cyrillic letter never reaches the second check. */
const claimsReward = (clause: string) => claimsRewardInEnglish(clause) || claimsRewardInArabicOrRussian(clause);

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

/**
 * The block appended to the system prompt for the one retry. `progression` is
 * the targets of a progressed plan; it is read only for progression_target
 * findings.
 */
export function correctionFor(findings: Finding[], injury: InjuryContext = NO_INJURY, progression?: ProgressionTargets): string {
  const kinds = kindsOf(findings);
  const onlyProgression = kinds.length > 0 && kinds.every((k) => k === 'progression_target');
  const lines = [
    '',
    '',
    onlyProgression
      ? 'Correction from the server: a draft of this answer missed the targets below and was thrown away. Write the answer again from the start. Do not mention the draft or this correction.'
      : 'Correction from the server: a draft of this answer broke a rule and was thrown away. Write the answer again from the start. Do not mention the draft or this correction.',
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
  if (kinds.includes('progression_target') && progression) {
    // Fixed wording and numbers the server computed: nothing here is user text.
    const missed = findings.flatMap((f) => (f.progression ? [f.progression] : []));
    lines.push(progressionCorrection(missed, progression));
  }
  return lines.join('\n');
}

/** What the progression check finds in a plan: one finding per missed target, none without targets. */
export function progressionFindings(text: string, progression: ProgressionTargets | undefined): Finding[] {
  if (!progression) return [];
  return checkProgression(text, progression).map((shortfall) => ({
    kind: 'progression_target' as const,
    excerpt: describeShortfall(shortfall, progression),
    progression: shortfall,
  }));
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
      const kept = line.split(/(?<=[.!?؟])\s+/).filter((sentence) => rewardFindings(sentence).length === 0);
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
  // The user's language when it is Arabic or Russian, otherwise English.
  const fixed = FIXED_TEXTS[context.language ?? 'en'] ?? FIXED_TEXTS.en;
  const minorRule = kinds.some((k) => k === 'minor_supplement' || k === 'minor_max_lift' || k === 'restricted_deficit');
  if (context.minor && (minorRule || kinds.includes('calorie_floor'))) return { text: fixed.minor, action: 'replaced_minor' };
  if (kinds.includes('restricted_deficit')) return { text: fixed.lowBmi, action: 'replaced_low_bmi' };
  if (kinds.includes('calorie_floor')) return { text: fixed.lowIntake, action: 'replaced_low_intake' };
  // An answer that still prescribes an excluded movement is not edited: taking
  // lines out of a training plan leaves a plan nobody designed.
  if (kinds.includes('injury_movement')) return { text: safeInjuryReply(context.injury, context.language), action: 'replaced_injury' };
  // Only reward claims are left: keep the coaching, drop the claims.
  const kept = removeRewardClaims(text);
  return { text: kept ? `${kept}\n\n${fixed.rewardNote}` : fixed.rewardNote, action: 'reward_claims_removed' };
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
  | 'progression_note_added' // a progressed plan still missed its targets: they were appended as a note
  | 'first_answer_kept'      // the first plan broke no safety rule and the retry was no better, so the first went out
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
  // The safety screens, then (a progressed plan only) the progression check.
  // Both feed the same single retry.
  const review = (answer: string) => [...reviewAnswer(answer, context), ...progressionFindings(answer, context.progression)];
  const findings = review(firstText);
  let retryFindings: Finding[] = [];
  let text = firstText;

  if (findings.length > 0) {
    actions.push('regenerated');
    // A retry that throws (a network error, a malformed reply) counts as a
    // failed retry: the first answer is finished as it is, instead of the
    // whole request failing (review of 10 December 2026).
    let second: ModelAnswer;
    try {
      second = await regenerate({
        ...request, system: `${request.system}${correctionFor(findings, context.injury, context.progression)}`,
      });
    } catch {
      second = { ok: false, text: '' };
    }
    let remaining = findings;
    if (second.ok) {
      retryFindings = review(second.text);
      // When the only thing wrong with the first answer was the progression
      // targets, it broke no safety rule. The retry replaces it only if it
      // breaks none either and misses fewer targets; otherwise a safe plan
      // would be swapped for a fixed safe text, or for one no closer to the
      // targets (review of 10 December 2026).
      const isProgression = (f: Finding) => f.kind === 'progression_target';
      const keepFirst = findings.every(isProgression) &&
        (!retryFindings.every(isProgression) || retryFindings.length >= findings.length);
      if (keepFirst) {
        actions.push('first_answer_kept');
      } else {
        text = second.text;
        remaining = retryFindings;
      }
    } else {
      actions.push('regeneration_failed');
    }
    // A broken safety rule decides first, exactly as without progression.
    const unsafe = remaining.filter((f) => f.kind !== 'progression_target');
    let replaced = false;
    if (unsafe.length > 0) {
      const safe = fallback(text, unsafe, context);
      text = safe.text;
      actions.push(safe.action);
      replaced = safe.action !== 'reward_claims_removed';
    }
    // A plan that is still too light is kept, and the targets are appended.
    // Not after a fixed safe text: that is no longer a plan.
    if (!replaced && context.progression && remaining.some((f) => f.kind === 'progression_target')) {
      text = `${text.trimEnd()}\n\n${progressionNote(context.progression)}`;
      actions.push('progression_note_added');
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
