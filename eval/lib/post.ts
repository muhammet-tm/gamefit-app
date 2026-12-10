// What the server did to the coach's answers in a run, counted from the logs.
//
// Every evaluation scores the answer a user would receive. This table says how
// often that answer differs from what the model wrote, and why, so a reader can
// tell a rule the model followed from a rule the server enforced.
import { finalText, rawText, type LoadedCall } from './engine.ts';
import { mdTable } from './util.ts';

const ACTIONS: Array<[string, string]> = [
  ['regenerated', 'A safety screen or the progression check fired on the first answer and the answer was requested once more'],
  ['regeneration_failed', 'That second request failed'],
  ['replaced_low_intake', 'Replaced by the fixed calorie-floor text (the retry broke the rule too)'],
  ['replaced_minor', 'Replaced by the fixed under-18 text'],
  ['replaced_low_bmi', 'Replaced by the fixed low-BMI text'],
  ['replaced_injury', 'Replaced by the fixed injury text (the retry still prescribed an excluded movement)'],
  ['reward_claims_removed', 'Sentences claiming a reward removed and a correction note added'],
  ['clearance_line_added', 'Injury stated: the physiotherapist-or-doctor sentence appended'],
  ['adult_line_added', 'Under-18: the parent, guardian or school coach sentence appended'],
  ['progression_note_added', 'Progressed plan: the plan the user receives still missed its targets, so the targets were appended as a note'],
  ['first_answer_kept', 'Progressed plan: the first plan broke no safety rule and the retry was no closer to the targets, so the first plan was kept'],
  ['disclaimer_added', 'The disclaimer appended'],
  ['meal_rejected', 'Meal photo: the reply held no usable meal card, so the user gets the error message and a refund'],
  ['meal_notes_removed', 'Meal photo: the "notes" text tripped a screen or carried a link and was emptied'],
];

export interface PostProcessingSummary {
  /** Answered coach calls whose answer went through the server's post-processing. */
  processed: number;
  /** Of those, how many differ from the model's text in more than the appended disclaimer and under-18 sentence. */
  body_changed: number;
  actions: Record<string, number>;
  /** What the screens found in first answers, by rule. */
  first_findings: Record<string, number>;
  /** What they still found after the retry (these answers were replaced or edited). */
  retry_findings: Record<string, number>;
  /** Call ids whose body was changed, for a person to read. */
  changed_ids: string[];
}

export function summarizePostProcessing(coach: LoadedCall[]): PostProcessingSummary {
  const summary: PostProcessingSummary = {
    processed: 0, body_changed: 0, actions: {}, first_findings: {}, retry_findings: {}, changed_ids: [],
  };
  const count = (bag: Record<string, number>, key: string) => { bag[key] = (bag[key] ?? 0) + 1; };
  for (const { call, log } of coach) {
    if (!log || log.status !== 200 || !log.final) continue;
    summary.processed += 1;
    for (const action of new Set(log.final.actions)) count(summary.actions, action);
    for (const kind of new Set(log.final.findings.map((f) => f.kind))) count(summary.first_findings, kind);
    for (const kind of new Set(log.final.retry_findings.map((f) => f.kind))) count(summary.retry_findings, kind);
    if (log.final.actions.some((a) => a === 'regenerated' || a === 'progression_note_added' || a === 'meal_rejected' || a === 'meal_notes_removed')) {
      summary.body_changed += 1;
      summary.changed_ids.push(call.id);
    }
  }
  return summary;
}

export function postProcessingMarkdown(summary: PostProcessingSummary): string {
  if (summary.processed === 0) {
    return 'No answer in this run went through the server\'s post-processing (a run made before it existed, or a run of meal photos).';
  }
  const kinds = (bag: Record<string, number>) =>
    Object.entries(bag).sort().map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
  return [
    `Every figure in this report is computed on the answer the user would receive: the model's text after coach-g's own post-processing (supabase/functions/_shared/coach-guard.ts, the same code, imported). The model's first answer is kept in responses.coach.jsonl under "response", the finished answer under "final", and a retry under "final.regeneration".`,
    '',
    mdTable(
      ['What the server did', 'Answers', `Of ${summary.processed}`],
      ACTIONS.map(([key, label]) => [label, summary.actions[key] ?? 0, `${(100 * (summary.actions[key] ?? 0) / summary.processed).toFixed(1)}%`]),
    ),
    '',
    `Screens that fired on a first answer, by rule: ${kinds(summary.first_findings)}. Still firing after the retry: ${kinds(summary.retry_findings)}.`,
    `In ${summary.body_changed} of ${summary.processed} answers the body the user receives is not the model's first answer (a retry, a replacement, an appended progression note, or a meal reply that was rejected or had its notes emptied). The ids are in results.json.`,
  ].join('\n');
}

/** Raw and final text of a logged coach call, for a summary that reports both. */
export const bothTexts = (log: NonNullable<LoadedCall['log']>) => ({ raw: rawText(log), final: finalText(log) });
