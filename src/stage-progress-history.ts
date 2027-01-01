import { asArray, isObject } from './review-versions.ts';
import { isSignoffIdentity, resolveSignoff } from './stage-signoff-identity.ts';
import { RECORDED_STEP_STATUSES, type RecordedStepStatus, transitionIssue } from './stage-step-transition.ts';
import type { JsonObject } from './templates.ts';

export interface ProgressFinding { code: string; path: string; message: string }
export interface ProgressStep { id: string; path: string; record: JsonObject }

export function checkAdvanceHistory(
  project: JsonObject, refusals: ProgressFinding[], stagesInOrder: (entry: JsonObject) => boolean,
): void {
  const push = (path: string, why: string): void => {
    refusals.push({ code: 'ADVANCE_MALFORMED', path, message: `${path}: ${why}; preserve the original move` });
  };
  if (project.advances !== undefined && !Array.isArray(project.advances)) push('advances', 'must be a list');
  for (const [index, entry] of asArray(project.advances).entries()) {
    const path = `advances[${index}]`;
    // Entries written before the signoff identity carry the mover's by and verbatim, both or neither.
    if (!isObject(entry) || ['stage', 'from_stage', 'at'].some(k => typeof entry[k] !== 'string')
      || ('by' in entry || 'verbatim' in entry) && ['by', 'verbatim'].some(k => typeof entry[k] !== 'string')
      || !Number.isFinite(Date.parse(String(entry.at))) || (entry.source !== undefined && typeof entry.source !== 'string')
      || typeof entry.post_not_passed !== 'boolean'
      || !(entry.signoff === null || isSignoffIdentity(entry.signoff)) || !Array.isArray(entry.signoffs_before)
      || !Array.from(entry.signoffs_before).every(isSignoffIdentity)
      || !Array.isArray(entry.steps_before)) { push(path, 'needs reopen-shaped fields and stable signoff identities'); continue; }
    // Materialize sparse slots so the same snapshots are rejected before and after JSON serialization.
    if (Array.from(entry.steps_before).some(s => !isObject(s) || typeof s.id !== 'string'
      || (s.phase !== 'rig' && s.phase !== 'post')
      || (s.status !== undefined && !RECORDED_STEP_STATUSES.includes(s.status as RecordedStepStatus)))) {
      push(path, 'steps_before must retain step ids, phases and original statuses');
    }
    if (!stagesInOrder(entry)) push(path, 'needs a recorded order and stages of that order');
    // A recorded signoff identity must still name a recorded signoff (integrity, not authority).
    if (entry.signoff !== null && resolveSignoff(project, entry.signoff) === undefined) push(path, 'signoff names no recorded signoff');
  }
}

export function checkPauseHistory(
  paused: string,
  record: JsonObject,
  refusals: ProgressFinding[],
  inOrder: (stage: string, entry: JsonObject) => boolean,
  unsignedCurrentPause: (entry: JsonObject) => boolean,
): void {
  const push = (path: string, why: string): void => {
    refusals.push({ code: 'PAUSE_MALFORMED', path, message: `${path}: ${why}; preserve the history and record pauses through pause and resume` });
  };
  if (record.pauses === undefined) return;
  if (!Array.isArray(record.pauses)) { push('pauses', 'must be a list'); return; }
  let previous = -Infinity;
  for (const [index, entry] of record.pauses.entries()) {
    const path = `pauses[${index}]`;
    if (!isObject(entry) || ['stage', 'from_stage', 'by', 'at', 'verbatim'].some(k => typeof entry[k] !== 'string')
      || !Number.isFinite(Date.parse(String(entry.at))) || (entry.source !== undefined && typeof entry.source !== 'string')
      || (entry.by as string).trim() === '' || (entry.by as string).toLowerCase() === 'agent') {
      push(path, 'needs stage, from_stage, a human by, a readable at, verbatim and an optional text source'); continue;
    }
    const at = Date.parse(String(entry.at));
    if (at < previous) push(path, 'is dated before the entry before it');
    previous = Math.max(previous, at);
    const from = String(entry.from_stage);
    const signature = resolveSignoff(record, entry.signoff);
    if (entry.stage === paused) {
      if (!inOrder(from, entry) || from === 'accepted') push(path, `pauses from ${from}, which is not a stage in the order before accepted`);
      else if (unsignedCurrentPause(entry)) continue;
      else if (!isObject(signature) || signature.stage !== paused || signature.checkpoint !== null
        || typeof signature.by !== 'string' || signature.by.toLowerCase() === 'agent' || !(Date.parse(String(signature.at)) <= at)) {
        push(path, 'signoff must be the { stage, checkpoint, at } identity of a human paused sign-off dated at or before it');
      }
    } else if (from !== paused || !inOrder(String(entry.stage), entry)) push(path, 'must enter paused from a stage, or leave paused for a stage in the order');
  }
}

/** A retained checkpoint must authorize the step at the time of the transition. */
export function checkStepHistory(
  project: JsonObject, step: ProgressStep, refusals: ProgressFinding[], stagesAt: (at: number) => string[],
): void {
  if (step.record.status_history === undefined) return;
  const path = `${step.path}.status_history`;
  if (!Array.isArray(step.record.status_history)) {
    refusals.push({ code: 'STEP_STATUS_TRANSITION', path, message: `${path}: must be a list; retain step-status writer history` });
    return;
  }
  for (const [index, raw] of step.record.status_history.entries()) {
    const entryPath = `${path}[${index}]`;
    const finding = transitionIssue(isObject(raw) ? raw : {}, entryPath);
    if (finding !== null) { refusals.push(finding); continue; }
    const entry = raw as JsonObject;
    if (entry.signoff === null || entry.signoff === undefined) continue;
    const signature = resolveSignoff(project, entry.signoff);
    const allowed = stagesAt(Date.parse(String(entry.at)));
    if (!isObject(signature) || signature.checkpoint !== step.id || !allowed.includes(String(signature.stage))
      || typeof signature.by !== 'string' || signature.by.toLowerCase() === 'agent'
      || !(Date.parse(String(signature.at)) <= Date.parse(String(entry.at)))) {
      refusals.push({ code: 'STEP_STATUS_SIGNOFF', path: entryPath, message: `${entryPath}: checkpoint reference does not authorize this step at this time; retain the matching human checkpoint signature` });
    }
  }
}
