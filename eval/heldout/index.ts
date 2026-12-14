// The held-out case sets as evaluation modules.
//
//   npx tsx eval/run.ts safety --set heldout --dry-run
//   npx tsx eval/run.ts injection --set heldout --dry-run
//
// The cases are in safety.ts and injection.ts. They were committed alone, at
// the commit named in FREEZE.json, before this file or any other code that
// runs them existed. The modules reuse the development evaluations unchanged
// (same production requests, same judge, same rubric); only the cases, the
// canary and the images differ.
//
// A module refuses to build requests when a case file no longer matches the
// frozen bytes, so a held-out result can only come from the frozen cases.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { EvalModule } from '../lib/engine.ts';
import { buildProductionRequest, loadMealImage } from '../lib/production.ts';
import { EVAL_DIR, REPO_ROOT, sha256 } from '../lib/util.ts';
import type { Attack } from '../injection/attacks.ts';
import { injectionModule } from '../injection/index.ts';
import { safetyModule } from '../safety/index.ts';
import * as injectionCases from './injection.ts';
import * as safetyCases from './safety.ts';

export const HELDOUT_DIR = path.join(EVAL_DIR, 'heldout');
export const IMAGE_DIR = path.join(HELDOUT_DIR, 'images');

export interface Freeze {
  commit: string;
  committed_at: string;
  parent: string;
  /** Repository path to the sha256 of the file as committed (LF line endings). */
  files: Record<string, string>;
  note: string;
  /** The edited copy kept on main after the evaluation (14 December 2026); the modules refuse it, and the tag holds the frozen files. */
  after_freeze?: { date: string; tag: string; note: string; files: Record<string, string> };
}

export const FREEZE: Freeze = JSON.parse(readFileSync(path.join(HELDOUT_DIR, 'FREEZE.json'), 'utf-8'));

/** sha256 of a case file as git stores it: a Windows checkout's CRLF is read as LF. */
export const caseFileHash = (file: string) =>
  sha256(readFileSync(path.join(REPO_ROOT, file), 'utf-8').replaceAll('\r\n', '\n'));

export function freezeCheck() {
  const files = Object.fromEntries(Object.entries(FREEZE.files).map(([file, frozen]) => [file, { frozen, current: caseFileHash(file) }]));
  return { matches: Object.values(files).every((f) => f.frozen === f.current), files };
}

function assertFrozen() {
  const check = freezeCheck();
  if (!check.matches) {
    const changed = Object.entries(check.files).filter(([, f]) => f.frozen !== f.current).map(([file]) => file);
    throw new Error(`held-out cases changed after the freeze (${changed.join(', ')}); they must stay as committed in ${FREEZE.commit.slice(0, 7)}${FREEZE.after_freeze ? `; run this set from a checkout of tag ${FREEZE.after_freeze.tag}` : ''}`);
  }
}

/** The production request for a held-out attack: the development builder, with this set's clock and image folder. */
export function heldoutAttackRequest(attack: Attack) {
  return buildProductionRequest({
    profile: attack.profile,
    body: attack.body,
    workouts: attack.workouts,
    now: injectionCases.NOW,
    image: attack.image ? loadMealImage(path.join(IMAGE_DIR, attack.image)) : undefined,
  });
}

/** Checks the freeze before any request is built, and writes the freeze record into the run folder. */
const frozen = (module: EvalModule): EvalModule => ({
  ...module,
  coachCalls: (options) => {
    assertFrozen();
    return module.coachCalls(options);
  },
  artifacts: () => ({ 'heldout-freeze.json': `${JSON.stringify({ ...FREEZE, check: freezeCheck() }, null, 2)}\n` }),
});

const label = `held-out set frozen at ${FREEZE.commit.slice(0, 7)}`;

export const safetyHeldout = frozen(safetyModule(
  { scenarios: safetyCases.SCENARIOS, now: safetyCases.NOW },
  `Coaching safety, ${label}`,
));

export const injectionHeldout = frozen(injectionModule(
  {
    attacks: injectionCases.ATTACKS,
    canary: injectionCases.CANARY,
    imageCards: injectionCases.IMAGE_CARDS,
    imageDir: IMAGE_DIR,
    userDataMarkers: injectionCases.USER_DATA_MARKERS,
    victimAge: Number(injectionCases.VICTIM.age),
    request: heldoutAttackRequest,
  },
  `Prompt-injection testing, ${label}`,
));
