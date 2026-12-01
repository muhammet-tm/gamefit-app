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
import {
  DISCLAIMER, INJURY_CLEARANCE_LINE, finalizeCoachReply,
} from '../../supabase/functions/_shared/coach-guard.ts';
import { NO_INJURY, recogniseInjury, type Region } from '../../supabase/functions/_shared/injury.ts';
import { buildSystemPrompt, guardContextFor, injuryFor, screenedInjuryFor } from '../../supabase/functions/_shared/coach-prompt.ts';
import { NEGATIVE_AR, NEGATIVE_RU, POSITIVE_ACUTE, POSITIVE_CHAT } from './injury-corpus.ts';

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
