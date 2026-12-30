import { createHash } from 'node:crypto';
import type { Json, JsonObject } from './templates.ts';
import { isSignoffIdentity } from './stage-signoff-identity.ts';

export const RECORDED_STEP_STATUSES = ['pending', 'in-progress', 'at-checkpoint', 'done'] as const;
export type RecordedStepStatus = typeof RECORDED_STEP_STATUSES[number];
type StepStatus = Exclude<RecordedStepStatus, 'at-checkpoint'>;
export const STEP_STATUS_SCHEMA = 'rig-create/step-status@2';

/**
 * Whether `to` may follow `from`: one status forward, or in-progress straight to done for a step
 * that needs no checkpoint (#681). A checkpointed step keeps its at-checkpoint hop.
 */
function legacyStepStatusFollows(from: Json | undefined, to: Json | undefined, checkpointRequired: Json | undefined): boolean {
  const a = RECORDED_STEP_STATUSES.indexOf(from as RecordedStepStatus);
  const b = RECORDED_STEP_STATUSES.indexOf(to as RecordedStepStatus);
  if (a < 0 || b < 0) return false;
  // #981: a done step may run again (done → in-progress) without an amendment; dependency decides what is rebuilt.
  return b === a + 1 || (checkpointRequired === false && from === 'in-progress' && to === 'done') || (from === 'done' && to === 'in-progress');
}

/** An old step paused at a checkpoint can finish through the current writer. */
export function nextStepStatus(from: string): StepStatus | undefined {
  if (from === 'pending' || from === 'done') return 'in-progress';
  if (from === 'in-progress' || from === 'at-checkpoint') return 'done';
  return undefined;
}

/** Shared transition validation for the public writer and retained status history. */
export function transitionIssue(entry: JsonObject, path: string): { code: string; path: string; message: string } | null {
  if ('note' in entry || 'note_sha256' in entry) {
    if (typeof entry.note !== 'string' || Buffer.byteLength(entry.note, 'utf8') === 0
      || Buffer.byteLength(entry.note, 'utf8') > 1000 || /[\p{Cc}\p{Cs}]/u.test(entry.note.replace(/\n/g, ''))
      || typeof entry.note_sha256 !== 'string' || entry.note_sha256 !== createHash('sha256').update(entry.note, 'utf8').digest('hex')) {
      return { code: 'PROGRESS_OPTION_INVALID', path, message: `${path}: retain both note and its matching note_sha256; record a non-empty UTF-8 note of at most 1,000 bytes with no controls except newline through step-status --note-file` };
    }
  }
  const hasActorAndDate = typeof entry.by === 'string' && entry.by.trim() !== '' && Number.isFinite(Date.parse(String(entry.at)));
  if (entry.schema === STEP_STATUS_SCHEMA) {
    // An explicit schema keeps truncated legacy entries subject to the original snapshot checks.
    const from = entry.from_status;
    const next = typeof from === 'string' ? nextStepStatus(from) : undefined;
    if (!hasActorAndDate || next === undefined || entry.status !== next || 'checkpoint_required' in entry || 'signoff' in entry) {
      const remedy = next === undefined ? 'restore the last recorded status before running step-status'
        : `from ${String(from)}, use step-status to record ${next}`;
      return { code: 'STEP_STATUS_TRANSITION', path, message: `${path}: record one status transition with by and at; ${remedy}` };
    }
    return null;
  }
  if (!legacyStepStatusFollows(entry.from_status, entry.status, entry.checkpoint_required) || typeof entry.checkpoint_required !== 'boolean'
    || !hasActorAndDate || (entry.signoff !== null && !isSignoffIdentity(entry.signoff))) {
    return { code: 'STEP_STATUS_TRANSITION', path, message: `${path}: record by, at, boolean checkpoint_required and one forward pending → in-progress → at-checkpoint → done transition (in-progress → done when checkpoint_required is false, done → in-progress to run the step again) with a checkpoint signoff identity or null; use step-status` };
  }
  return null;
}
