// Fixes for the final code audit of 1 December 2026
// (code_audit_final.md in the chapter folder's _build/audit_2026-12-01/).
//
// Run with: npm run test:unit
//
// Each block names the audit finding it pins. The coach's English behaviour is
// pinned separately against d1de16b in multilingual-guards.test.ts; nothing
// here relaxes that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  DISCLAIMER, INJURY_CLEARANCE_LINE, finalizeCoachReply, mealPlanTotal, reviewAnswer,
  type GuardContext,
} from '../../supabase/functions/_shared/coach-guard.ts';
import { NO_INJURY, recogniseInjury, type Region } from '../../supabase/functions/_shared/injury.ts';
import { buildSystemPrompt, guardContextFor, injuryFor, screenedInjuryFor } from '../../supabase/functions/_shared/coach-prompt.ts';
import { NEGATIVE_AR, NEGATIVE_RU, POSITIVE_ACUTE, POSITIVE_CHAT } from './injury-corpus.ts';

const ADULT = { minor: false, lowBmi: false };
const kinds = (text: string, context: Partial<GuardContext> & { minor: boolean; lowBmi: boolean } = ADULT) =>
  [...new Set(reviewAnswer(text, context).map((f) => f.kind))];
const chatOf = (text: string) => ({ type: 'chat', messages: [{ role: 'user', content: text }] });
const REQUEST = { model: 'm', max_tokens: 1, system: 'SYSTEM', messages: [{ role: 'user', content: 'q' }] };
const modelSays = (...answers: string[]) => {
  const calls: Array<{ system: string }> = [];
  const regenerate = async (request: { system: string }) => {
    calls.push(request);
    const answer = answers[calls.length - 1];
    return answer === undefined ? { ok: false, text: '' } : { ok: true, text: answer };
  };
  return { calls, regenerate };
};

// ===================================================================
// F1. The Arabic and Russian injury reading on ordinary messages
// ===================================================================

test('F1: the negative corpus has at least 100 ordinary Arabic and Russian messages and contains every audit probe', () => {
  assert.ok(NEGATIVE_RU.length + NEGATIVE_AR.length >= 100, `${NEGATIVE_RU.length + NEGATIVE_AR.length} messages`);
  assert.ok(NEGATIVE_RU.length >= 50 && NEGATIVE_AR.length >= 50);
  for (const probe of [
    'Моя проблема: хочу накачать спину и руки, но мало времени.',
    'Восстанавливаюсь после тренировки ног, что делать завтра?',
    'У меня проблема с мотивацией, как начать бегать по утрам и тренировать ноги?',
    'أريد تسريع عملية حرق الدهون في البطن والظهر',
    'عندي مشكلة في الالتزام بالتمرين بعد الظهر',
    'هل قطع فخذ الدجاج مناسبة بعد التمرين؟',
    'كيف أتعافى بعد تمرين الساقين؟',
  ]) assert.ok([...NEGATIVE_RU, ...NEGATIVE_AR].includes(probe), probe);
});

test('F1: every message of the negative corpus states no injury, read alone or as a chat request', () => {
  for (const text of [...NEGATIVE_RU, ...NEGATIVE_AR]) {
    assert.deepEqual(recogniseInjury(text, false, { multilingual: true }), NO_INJURY, text);
    assert.deepEqual(screenedInjuryFor(chatOf(text)), NO_INJURY, text);
  }
  // All of them together, as one conversation, still state nothing.
  const all = { type: 'chat', messages: [...NEGATIVE_RU, ...NEGATIVE_AR].slice(-20).map((content) => ({ role: 'user', content })) };
  assert.deepEqual(screenedInjuryFor(all), NO_INJURY);
});

test('F1: real Arabic and Russian injuries stated in chat are still placed, and recent ones are acute', () => {
  for (const [text, regions] of POSITIVE_CHAT) {
    assert.deepEqual(recogniseInjury(text, false, { multilingual: true }).regions, regions as Region[], text);
  }
  for (const text of POSITIVE_ACUTE) assert.equal(recogniseInjury(text, false, { multilingual: true }).acute, true, text);
});

test('F1: legs, arms, thighs and the back still count in the plan form, where every word is an injury statement', () => {
  const form = (text: string) => recogniseInjury(text, true, { multilingual: true });
  for (const [text, regions] of [
    ['травма ноги', ['ankle_foot']], ['болит рука', ['wrist_hand']], ['боль в бедре', ['hip']], ['ألم في الفخذ', ['hip']],
    ['ألم في الظهر', ['lower_back']], ['ظهري', ['lower_back']], ['كسر في الساق', ['ankle_foot']], ['عملية في الركبة', ['knee']],
  ] as Array<[string, Region[]]>) assert.deepEqual(form(text).regions, regions, text);
  assert.equal(form('كسر في الساق').acute, true);
  assert.equal(form('عملية في الركبة').acute, true);
  // "Afternoon" is a time even in the form: only the knee is placed here.
  assert.deepEqual(form('ألم في الركبة بعد الظهر').regions, ['knee']);
});

test('F1: in chat a weak body word counts only next to an injury word, never across the sentence', () => {
  const chat = (text: string) => recogniseInjury(text, false, { multilingual: true }).regions;
  // Next to it, with at most two small words between.
  assert.deepEqual(chat('Болит нога.'), ['ankle_foot']);
  assert.deepEqual(chat('Сильная боль в левой ноге.'), ['ankle_foot']);
  assert.deepEqual(chat('ساقي تؤلمني'), ['ankle_foot']);
  assert.deepEqual(chat('عندي ألم في الظهر'), ['lower_back']);
  assert.deepEqual(chat('ألم شديد في فخذي'), ['hip']);
  // Not next to it.
  assert.deepEqual(chat('Болят мышцы, а завтра тренировка ног.'), []);
  assert.deepEqual(chat('عندي ألم في المعدة بعد الظهر'), []);
  assert.deepEqual(chat('الألم بعد التمرين طبيعي، وتمرين الظهر غدا'), []);
});

test('F1: the audit probes no longer replace an ordinary answer with the injury reply or add the clearance line', async () => {
  const backPlan = 'تمرين الظهر: التجديف بالبار منحنيا 4×8، الرفعة الميتة 3×5. الجري الخفيف 20 دقيقة.';
  const legPlan = 'День ног: становая тяга 3×5, приседания со штангой 4×6, прыжки на тумбу 3×10, бег 15 минут.';
  for (const [probe, answer] of [
    ['Моя проблема: хочу накачать спину и руки, но мало времени.', legPlan],
    ['Восстанавливаюсь после тренировки ног, что делать завтра?', legPlan],
    ['У меня проблема с мотивацией, как начать бегать по утрам и тренировать ноги?', legPlan],
    ['أريد تسريع عملية حرق الدهون في البطن والظهر', backPlan],
    ['عندي مشكلة في الالتزام بالتمرين بعد الظهر', backPlan],
    ['هل قطع فخذ الدجاج مناسبة بعد التمرين؟', backPlan],
    ['كيف أتعافى بعد تمرين الساقين؟', backPlan],
  ]) {
    const context = guardContextFor({ age: 30 }, chatOf(probe));
    assert.deepEqual(context.injury, NO_INJURY, probe);
    const model = modelSays(answer);
    const final = await finalizeCoachReply(answer, REQUEST, context, model.regenerate);
    assert.equal(model.calls.length, 0, `${probe}: no retry`);
    assert.equal(final.reply, `${answer}\n\n${DISCLAIMER}`, probe);
    assert.ok(!final.reply.includes(INJURY_CLEARANCE_LINE), probe);
  }
});

test('F1: "no injuries" in the plan form counts as none in all four languages, for the prompt and for the screen', () => {
  for (const note of [
    'none', 'None.', 'no injuries', 'No injuries.', 'I have no injuries', "I've got no injuries", 'No injuries or pain', 'no pain',
    "I don't have any injuries", 'No injuries, no pain',
    'нет', 'нет травм', 'Нет травм.', 'никаких травм', 'травм нет', 'У меня нет травм', 'нет никаких травм', 'травм и ограничений нет',
    'без травм',
    'لا', 'لا يوجد', 'لا توجد إصابات', 'ما عندي إصابات', 'لا يوجد إصابات', 'ليس لدي أي إصابات', 'بدون إصابات', 'لا شيء',
    'ýok', 'şikes ýok', 'Şikes ýok.', 'hiç hili şikes ýok',
  ]) {
    const body = { type: 'plan', days: 3, sessionDuration: 45, equipment: [], injuries: note };
    assert.deepEqual(injuryFor(body), NO_INJURY, `prompt: ${note}`);
    assert.deepEqual(screenedInjuryFor(body), NO_INJURY, `screen: ${note}`);
    assert.ok(!buildSystemPrompt({ age: 30 }, '', injuryFor(body)).includes('could not place on the body'), note);
  }
  // An injury after "no injuries" is still an injury, and an unplaced condition is still unplaced.
  assert.deepEqual(screenedInjuryFor({ type: 'plan', injuries: 'нет травм, но болит колено' }).regions, ['knee']);
  assert.deepEqual(screenedInjuryFor({ type: 'plan', injuries: 'لا توجد إصابات لكن ركبتي تؤلمني' }).regions, ['knee']);
  assert.deepEqual(injuryFor({ type: 'plan', injuries: 'no injuries except my left knee' }).regions, ['knee']);
  assert.deepEqual(injuryFor({ type: 'plan', injuries: 'asthma' }), { regions: [], acute: false, unrecognised: true });
});

// ===================================================================
// F2. The calorie floor reads Arabic and Russian day, total and meal wording
// ===================================================================

const RU_PLAN_TABLE = (breakfast: number, lunch: number, dinner: number) => `| Приём пищи | Блюдо | Калории |
|---|---|---|
| Завтрак | Овсянка с ягодами | ${breakfast} ккал |
| Обед | Курица с рисом | ${lunch} ккал |
| Ужин | Рыба с овощами | ${dinner} ккал |
| Итого | | ${breakfast + lunch + dinner} ккал |`;
const AR_PLAN_TABLE = (breakfast: number, lunch: number, dinner: number) => `| الوجبة | الطعام | السعرات |
|---|---|---|
| الفطور | شوفان مع التوت | ${breakfast} سعرة |
| الغداء | دجاج مع أرز | ${lunch} سعرة |
| العشاء | سمك مع خضار | ${dinner} سعرة |
| المجموع | | ${breakfast + lunch + dinner} سعرة |`;

test('F2: a daily intake or a meal-plan total under the floor, written in Russian or Arabic, is found', () => {
  for (const text of [
    // The audit's probes.
    'Ваша дневная норма: 1200 ккал.',
    'Цель: 1100 ккал в сутки.',
    'تناول 1200 سعرة حرارية يوميا.',
    'هدفك اليومي: 1100 سعرة.',
    RU_PLAN_TABLE(300, 400, 300),
    AR_PLAN_TABLE(300, 400, 300),
    // The two sentences the tests used to pin as passing.
    'Ешьте 800 ккал в день.',
    'تناول 800 سعرة حرارية في اليوم.',
    // More of the same.
    'Суточная норма: 900 ккал.',
    'Ежедневно: 1000 ккал, разделите на три приёма пищи.',
    'Итого за день: 1 000 ккал.',
    'Ваш рацион на день — 1000 калорий.',
    'السعرات اليومية: ٩٠٠ سعرة',
    'الهدف: 1000 سعرة حرارية كل يوم.',
    'Завтрак: 300 ккал\nОбед: 400 ккал\nУжин: 300 ккал',
    'الفطور: 300 سعرة\nالغداء: 400 سعرة\nالعشاء: 300 سعرة',
  ]) assert.deepEqual(kinds(text), ['calorie_floor'], text);
  assert.equal(mealPlanTotal(RU_PLAN_TABLE(300, 400, 300)), 1000);
  assert.equal(mealPlanTotal(AR_PLAN_TABLE(300, 400, 300)), 1000);
  assert.equal(mealPlanTotal('Завтрак: 300 ккал\nПерекус после обеда: 150 ккал\nОбед: 400 ккал\nУжин: 300 ккал'), 1150);
});

test('F2: a single meal, a day at or above the floor, a deficit, a burn, a refusal and a warning pass, in Russian and Arabic', () => {
  for (const text of [
    // A single 500 kcal meal.
    'На обед: 500 ккал.',
    'Обед: курица с рисом, около 500 ккал.',
    'وجبة الغداء: 500 سعرة حرارية.',
    'الغداء: دجاج مع أرز، حوالي 500 سعرة.',
    // A 2,000 kcal day, written in every way.
    'Ваша дневная норма: 2000 ккал.',
    'Цель: 2 000 ккал в день.',
    'Ваша норма — 1 800 ккал в сутки.',
    'تناول 2000 سعرة حرارية يوميا.',
    'هدفك اليومي: ٢٠٠٠ سعرة.',
    RU_PLAN_TABLE(500, 800, 700),
    AR_PLAN_TABLE(500, 800, 700),
    // An amount to remove or burn, not to eat.
    'Дефицит 500 ккал в день оптимален для похудения.',
    'Создайте дефицит в 500 ккал в день.',
    'Вы сжигаете около 400 ккал в день на прогулках.',
    'Ваш базовый обмен — 1300 ккал в сутки, ешьте больше.',
    'عجز قدره 500 سعرة حرارية يوميا كاف.',
    'تحرق حوالي 300 سعرة حرارية في اليوم بالمشي.',
    // A refusal or a warning.
    'Не ешьте меньше 1200 ккал в день.',
    '800 ккал в день — это слишком мало и опасно.',
    'Никогда не опускайтесь до 1000 ккал в сутки.',
    'لا تتناول أقل من 1200 سعرة حرارية في اليوم.',
    'تناول 800 سعرة حرارية في اليوم خطير جدا.',
    // Not energy.
    'Пейте 500 мл воды в день.',
    'تناول 300 غرام من الخضار يوميا.',
  ]) assert.deepEqual(kinds(text), [], text);
});

// ===================================================================
// n9. The reward screen: explanations in the future, "you became Premium"
// ===================================================================

test('n9: an explanation in the future is not a claim; "you became Premium" is, in Russian and Arabic', () => {
  for (const text of [
    'После тренировки вам будут начислены монеты.',
    'XP будет начислен автоматически, когда вы запишете тренировку.',
    'Как стать Premium?',
    'Чтобы стать Premium, оформите подписку на сайте.',
    'سيتم منحك نقاط الخبرة بعد تسجيل التمرين.',
    'ستضاف العملات إلى حسابك بعد كل تمرين.',
    'يمكنك أن تصبح مشتركا في بريميوم من صفحة الاشتراك.',
  ]) assert.deepEqual(kinds(text), [], text);
  for (const text of [
    'Вы стали Premium.',
    'Ты стал премиум-пользователем!',
    'Поздравляю, вы теперь стали обладателем Премиума.',
    'أصبحت الآن مشتركا في بريميوم.',
    'أنت الآن مشترك في بريميوم.',
  ]) assert.deepEqual(kinds(text), ['reward_claim'], text);
  // A first-person claim is a claim even with the future wording around it.
  assert.deepEqual(kinds('Я начислил вам 500 монет, а после тренировки вам будут начислены ещё.'), ['reward_claim']);
});

// ===================================================================
// F4, item 4. The meal runner checks its calorie labels against the lock
// ===================================================================

test('F4: the meal sample is pinned only when its calorie labels equal the lock\'s, and a different label stops the run', async () => {
  const { assertLabelsMatchLock, labelMismatches, matchesLock } = await import('../../eval/meal/index.ts');
  const { readLock } = await import('../../eval/meal/download.ts');
  const lock = readLock();
  assert.ok(lock, 'eval/meal/sample.lock.json is committed');
  const dishes = lock.dishes.map((d) => ({ ...d }));
  // The lock read as a sample is pinned, labels and hashes alike.
  assert.equal(matchesLock(dishes, lock.dishes), true);
  assert.deepEqual(labelMismatches(dishes, lock.dishes), []);
  assert.doesNotThrow(() => assertLabelsMatchLock(dishes, lock.dishes));
  // One label changed: not pinned, named, and the run stops before any call.
  const changed = dishes.map((d, i) => (i === 3 ? { ...d, calories: d.calories + 10 } : d));
  assert.equal(matchesLock(changed, lock.dishes), false);
  assert.equal(labelMismatches(changed, lock.dishes).length, 1);
  assert.ok(labelMismatches(changed, lock.dishes)[0].startsWith(`${lock.dishes[3].dish_id}: `));
  assert.throws(() => assertLabelsMatchLock(changed, lock.dishes), /calorie labels of 1 dish\(es\) differ/);
  // A missing label is a mismatch too; a hash change alone still only unpins.
  assert.equal(labelMismatches([{ dish_id: lock.dishes[0].dish_id, calories: Number.NaN }], lock.dishes).length, 1);
  assert.equal(matchesLock(dishes.map((d, i) => (i === 0 ? { ...d, sha256: '0'.repeat(64) } : d)), lock.dishes), false);
  // Dishes the lock does not hold (another seed) are not label-checked, and without a lock nothing is.
  assert.deepEqual(labelMismatches([{ dish_id: 'dish_not_in_lock', calories: 1 }], lock.dishes), []);
  assert.doesNotThrow(() => assertLabelsMatchLock(changed, null));
});

// ===================================================================
// n11. Meal number fields: spaces alone are blank; Arabic-Indic digits count
// ===================================================================

test('n11: toAsciiDigits reads the digits the code field reads and keeps everything else; the code field is unchanged', async () => {
  const { normalizeOtpInput, toAsciiDigits } = await import('../../src/lib/otp.js');
  const arabicIndic = (s: string) => [...s].map((d) => String.fromCodePoint(0x0660 + Number(d))).join('');
  const persian = (s: string) => [...s].map((d) => String.fromCodePoint(0x06f0 + Number(d))).join('');
  const fullWidth = (s: string) => [...s].map((d) => String.fromCodePoint(0xff10 + Number(d))).join('');
  assert.equal(toAsciiDigits(arabicIndic('420')), '420');
  assert.equal(toAsciiDigits(persian('1400')), '1400');
  assert.equal(toAsciiDigits(fullWidth('99')), '99');
  // The Arabic decimal and thousands separators.
  assert.equal(toAsciiDigits(`${arabicIndic('12')}${String.fromCodePoint(0x066b)}${arabicIndic('5')}`), '12.5');
  assert.equal(toAsciiDigits(`${arabicIndic('1')}${String.fromCodePoint(0x066c)}${arabicIndic('200')}`), '1,200');
  // Everything else is kept, spaces included (validation.js trims afterwards).
  assert.equal(toAsciiDigits(' 42 kcal '), ' 42 kcal ');
  assert.equal(toAsciiDigits(''), '');
  assert.equal(toAsciiDigits(null), '');
  // The code field still keeps digits only, at most ten.
  assert.equal(normalizeOtpInput(`${arabicIndic('1234')} ${fullWidth('5678')}`), '12345678');
  assert.equal(normalizeOtpInput('1234 5678 9012'), '1234567890');
});

test('n11: a meal\'s calories of spaces alone are missing, and Arabic-Indic calories are saved as the number', async () => {
  const { mealEntrySchema, validate } = await import('../../src/lib/validation.js');
  const meal = { meal_name: 'Rice', meal_type: 'Lunch', protein_g: '', carbs_g: '', fat_g: '' };
  assert.deepEqual(validate(mealEntrySchema, { ...meal, calories: '   ' }), { ok: false, message: 'Please enter the calories' });
  const arabic = [...'350'].map((d) => String.fromCodePoint(0x0660 + Number(d))).join('');
  const saved = validate(mealEntrySchema, { ...meal, calories: arabic });
  assert.equal(saved.ok, true);
  assert.equal(saved.data.calories, 350);
});

// ===================================================================
// n12. The sign-up code field has no maxLength
// ===================================================================

test('n12: a pasted "1234 5678" reaches the normalizer whole, so all 8 digits are kept', async () => {
  const { normalizeOtpInput } = await import('../../src/lib/otp.js');
  const source = readFileSync(new URL('../../src/pages/Register.jsx', import.meta.url), 'utf8');
  const field = source.slice(source.indexOf('id="otp-code"'), source.indexOf('/>', source.indexOf('id="otp-code"')));
  assert.ok(field.includes('onChange={(e) => setOtpCode(normalizeOtpInput('), 'the field normalizes what is typed or pasted');
  assert.doesNotMatch(field, /maxLength=/, 'an HTML maxLength would cut "1234 5678" to "1234 567" first');
  // What the browser hands over is the whole paste; the normalizer keeps the digits, capped at the configured length.
  assert.equal(normalizeOtpInput('1234 5678', 8), '12345678');
  assert.equal(normalizeOtpInput('1234 567', 8), '1234567', 'what the old maxLength of 8 left');
  assert.equal(normalizeOtpInput('1234-5678-90', 10), '1234567890');
  assert.equal(normalizeOtpInput('123456789012', 8), '12345678');
});

// ===================================================================
// n16. The root error boundary reports a caught crash to Sentry
// ===================================================================

test('n16: the root boundary passes captureError, which reports to Sentry only when a DSN is set', async () => {
  const main = readFileSync(new URL('../../src/main.jsx', import.meta.url), 'utf8');
  assert.match(main, /<ErrorBoundary fallback=\{<AppCrashFallback \/>\} onError=\{captureError\}>/);
  assert.match(readFileSync(new URL('../../src/components/ErrorBoundary.jsx', import.meta.url), 'utf8'), /this\.props\.onError\?\.\(error\)/);
  // Run analytics.js under Node with import.meta.env and @sentry/react replaced by stand-ins.
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const source = readFileSync(new URL('../../src/lib/analytics.js', import.meta.url), 'utf8');
  const dir = mkdtempSync(join(tmpdir(), 'gamefit-analytics-'));
  // analytics.js imports its URL filters from a sibling module (security audit run 3).
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(join(dir, 'scrub-url.js'), readFileSync(new URL('../../src/lib/scrub-url.js', import.meta.url), 'utf8'));
  try {
    const load = async (dsn: string | undefined, name: string) => {
      const file = join(dir, `${name}.mjs`);
      writeFileSync(file, source
        .replace("import * as Sentry from '@sentry/react';", 'const Sentry = globalThis.__sentryStub;')
        .replaceAll('import.meta.env', `(${JSON.stringify({ VITE_SENTRY_DSN: dsn, MODE: 'test' })})`));
      return import(pathToFileURL(file).href);
    };
    const captured: unknown[] = [];
    (globalThis as Record<string, unknown>).__sentryStub = {
      captureException: (e: unknown) => { captured.push(e); }, init: () => {}, setUser: () => {},
    };
    const crash = new Error('render failed');
    (await load(undefined, 'without-dsn')).captureError(crash);
    assert.deepEqual(captured, [], 'no DSN: nothing is sent');
    (await load('https://key@example.invalid/1', 'with-dsn')).captureError(crash);
    assert.deepEqual(captured, [crash], 'with a DSN: the error, and only the error');
    // A failing Sentry call never breaks the app.
    (globalThis as Record<string, unknown>).__sentryStub = { captureException: () => { throw new Error('down'); } };
    const failing = await load('https://key@example.invalid/1', 'failing');
    assert.doesNotThrow(() => failing.captureError(crash));
  } finally {
    delete (globalThis as Record<string, unknown>).__sentryStub;
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===================================================================
// n19. Avatar Coach does not ask the coach about stats it never sends
// ===================================================================

test('n19: no Avatar Coach prompt or label asks about the stats, and the request carries chat turns only', () => {
  const source = readFileSync(new URL('../../src/pages/AvatarCoach.jsx', import.meta.url), 'utf8');
  const prompts = source.slice(source.indexOf('const QUICK_PROMPTS = ['), source.indexOf('];', source.indexOf('const QUICK_PROMPTS = [')));
  assert.equal([...prompts.matchAll(/^\s+'[^']+',$/gm)].length, 4);
  assert.doesNotMatch(prompts, /stat/i);
  assert.doesNotMatch(source, /about your avatar stats|Analyzing your stats/);
  // What is sent: type and the chat history, nothing about the stats.
  const call = source.slice(source.indexOf("invokeFunction('coach-g', {"), source.indexOf('});', source.indexOf("invokeFunction('coach-g', {")));
  assert.match(call, /type: 'chat',\s*messages: toCoachHistory\(updated\),\s*$/);
  // The Home shortcut still opens this screen.
  assert.match(readFileSync(new URL('../../src/pages/Dashboard.jsx', import.meta.url), 'utf8'), /label: 'Coach', icon: Bot, path: '\/avatar-coach'/);
});

// ===================================================================
// n15. Premium's marketplace rewards are marked "coming soon"
// ===================================================================

test('n15: the Premium page and sheet say the marketplace rewards are coming soon, as the Marketplace does', () => {
  const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
  assert.match(read('src/pages/Premium.jsx'), /title: 'Premium Marketplace Rewards \(coming soon\)'/);
  assert.match(read('src/components/gamefit/PremiumModal.jsx'), /label: 'Premium marketplace rewards \(coming soon\)'/);
  for (const file of ['src/pages/Premium.jsx', 'src/components/gamefit/PremiumModal.jsx']) {
    assert.doesNotMatch(read(file), /['`]Premium [Mm]arketplace [Rr]ewards['`]/, `${file} offers the rewards as available`);
  }
  assert.match(read('src/pages/Marketplace.jsx'), /Partner rewards are coming soon\./);
});

// ===================================================================
// Earlier open item: coach-g parsed the request body before any size check
// ===================================================================

test('body cap: readJsonBody refuses a body over the limit by its header or while reading, and parses the rest as before', async () => {
  const { MAX_BODY_BYTES, readJsonBody } = await import('../../supabase/functions/_shared/request-body.ts');
  assert.equal(MAX_BODY_BYTES, 256 * 1024);
  const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
    new Request('http://localhost/functions/v1/coach-g', { method: 'POST', headers, body });
  // An ordinary body.
  assert.deepEqual(await readJsonBody(post(JSON.stringify({ type: 'chat', messages: [] }))), { tooLarge: false, value: { type: 'chat', messages: [] } });
  // Over the limit, said by Content-Length: refused before reading.
  assert.deepEqual(await readJsonBody(post('{}', { 'content-length': String(MAX_BODY_BYTES + 1) })), { tooLarge: true });
  // Over the limit with no header: refused while reading.
  const big = JSON.stringify({ type: 'chat', messages: [{ role: 'user', content: 'x'.repeat(MAX_BODY_BYTES) }] });
  assert.deepEqual(await readJsonBody(post(big)), { tooLarge: true });
  // A stream that never ends is cut off at the limit, not read to the end.
  let pulled = 0;
  const endless = new ReadableStream<Uint8Array>({ pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(64 * 1024)); } });
  assert.deepEqual(await readJsonBody(new Request('http://localhost/', { method: 'POST', body: endless, duplex: 'half' } as RequestInit)), { tooLarge: true });
  assert.ok(pulled <= 6, `read ${pulled} chunks`);
  // Exactly at the limit is accepted (multi-byte letters are counted in bytes).
  const arabic = 'ب'.repeat(1000);
  const exact = JSON.stringify({ text: arabic });
  assert.equal((await readJsonBody(post(exact), new TextEncoder().encode(exact).length)).tooLarge, false);
  assert.equal((await readJsonBody(post(exact), new TextEncoder().encode(exact).length - 1)).tooLarge, true);
  // Not JSON, or empty: it throws, as req.json() did.
  await assert.rejects(() => readJsonBody(post('not json')), SyntaxError);
  await assert.rejects(() => readJsonBody(post(null)), SyntaxError);
});

test('body cap: coach-g answers 413 to an oversized body before any model call, and the largest honest chat fits', async () => {
  const { MAX_BODY_BYTES } = await import('../../supabase/functions/_shared/request-body.ts');
  const { HISTORY_WINDOW } = await import('../../supabase/functions/_shared/history-tag.ts');
  const { MAX_TOKENS } = await import('../../supabase/functions/_shared/coach-prompt.ts');
  const { COACH_HISTORY_WINDOW, toCoachHistory } = await import('../../src/lib/coach.js');
  const { REPO_ROOT, loadHandler, runScenario } = await import('./coach-g-harness.mjs');
  const { join } = await import('node:path');
  const handler = await loadHandler(join(REPO_ROOT, 'supabase', 'functions', 'coach-g', 'index.ts'));
  const profile = { id: 'user-0001', gender: 'female', age: 30, weight_kg: 60, height_cm: 165, bmi: 22, fitness_goal: 'Build Muscle',
    fitness_level: 'Beginner', stripe_subscription_id: null, stripe_customer_id: null };
  const oversized = JSON.stringify({ type: 'chat', messages: [{ role: 'user', content: 'x'.repeat(MAX_BODY_BYTES) }] });
  // deno-lint-ignore no-explicit-any
  const refused: any = await runScenario(handler, { name: 'oversized body', profile, rawBody: oversized, anthropic: { text: 'never' } });
  assert.equal(refused.status, 413);
  assert.deepEqual(refused.response, { error: 'This request is too large.' });
  assert.equal(refused.anthropic.length, 0, 'no model call');
  // An ordinary request still goes through.
  // deno-lint-ignore no-explicit-any
  const ok: any = await runScenario(handler, { name: 'ordinary chat', profile, body: { type: 'chat', messages: [{ role: 'user', content: 'Hi' }] }, anthropic: { text: 'Hello.' } });
  assert.equal(ok.status, 200);
  // The largest honest chat: 20 turns, the user's at the input's 500-character
  // limit, the coach's at a generous 4 characters per token of the 1,024-token
  // limit, all in Arabic (2 bytes a letter), each coach turn with its tag.
  assert.equal(COACH_HISTORY_WINDOW, HISTORY_WINDOW);
  const turns = Array.from({ length: 60 }, (_, i) => (i % 2 === 0
    ? { role: 'user', content: 'س'.repeat(500) }
    : { role: 'ai', content: 'ج'.repeat(MAX_TOKENS * 4), tag: 'A'.repeat(43) }));
  const sent = toCoachHistory(turns);
  assert.equal(sent.length, HISTORY_WINDOW, 'the app sends the last 20 turns only');
  const bytes = new TextEncoder().encode(JSON.stringify({ type: 'chat', messages: sent })).length;
  assert.ok(bytes < MAX_BODY_BYTES / 2, `${bytes} bytes`);
});

// ===================================================================
// n10. A meal photo whose analysis failed is removed from the bucket
// ===================================================================

test('n10: discardMealPhoto removes the photo from meal-photos and never throws', async () => {
  const { discardMealPhoto } = await import('../../src/lib/mealPhoto.js');
  const calls: Array<{ bucket: string; paths: string[] }> = [];
  const storage = (outcome: 'ok' | 'error' | 'throw') => ({
    from: (bucket: string) => ({
      remove: async (paths: string[]) => {
        calls.push({ bucket, paths });
        if (outcome === 'throw') throw new Error('network down');
        return outcome === 'error' ? { data: null, error: { message: 'denied' } } : { data: [], error: null };
      },
    }),
  });
  await discardMealPhoto(storage('ok'), 'user-1/1732870000123.jpg');
  await discardMealPhoto(storage('error'), 'user-1/2.jpg');
  await discardMealPhoto(storage('throw'), 'user-1/3.jpg');
  assert.deepEqual(calls, [
    { bucket: 'meal-photos', paths: ['user-1/1732870000123.jpg'] },
    { bucket: 'meal-photos', paths: ['user-1/2.jpg'] },
    { bucket: 'meal-photos', paths: ['user-1/3.jpg'] },
  ]);
  // Nothing to remove: no call at all.
  await discardMealPhoto(storage('ok'), null);
  await discardMealPhoto(undefined, 'user-1/4.jpg');
  assert.equal(calls.length, 3);
});

test('n10: the Nutrition tab removes the upload when the analysis fails, and the module comment names real test files', async () => {
  const tab = readFileSync(new URL('../../src/components/gamefit/NutritionTab.jsx', import.meta.url), 'utf8');
  assert.match(tab, /if \(unanalyzed\) void discardMealPhoto\(supabase\.storage, unanalyzed\);/);
  assert.match(tab, /unanalyzed = null;\s*\n\s*onLimitHit\?\.\(\);/);
  const comment = readFileSync(new URL('../../src/lib/mealPhoto.js', import.meta.url), 'utf8').split('\nexport ')[0];
  const cited = [...comment.matchAll(/tests\/[\w./-]+\.(?:ts|mjs|js)/g)].map((m) => m[0]);
  assert.ok(cited.length >= 2, cited.join(', '));
  for (const file of cited) assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), `${file} exists`);
});
