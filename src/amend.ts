import { isDeepStrictEqual } from 'node:util';

import { asArray, asString, collectSignoffs, isObject, type Finding } from './check.ts';
import { relativeInventory } from './draft-reuse.ts';
import { ownerChatAuthorityFinding, ownerChatFinding } from './owner-chat.ts';
import { collectPlanReplaced, retainedPlanStepAt } from './plan-history.ts';
import { refuse } from './refusal.ts';
import { liveSignoff, type Reopen } from './reopen.ts';
import { stageIndex, stageOfStep } from './stages.ts';
import { latestPartsApproval } from './structure.ts';
import type { Json, JsonObject } from './templates.ts';

/** Fixed approval-kind → step-0 gap mapping. These are missing proofs, not inferred dependencies. */
export const AMENDMENT_APPROVAL_GAPS: Readonly<Record<string, string>> = {
  interview: 'G1',
  'plan-approved': 'G2',
  parts: 'G3',
  'parts-review': 'G5',
  'rigging-interview': 'G2',
  rigging: 'G3',
  'rig-review': 'G7',
  'post-interview': 'G2',
  post: 'G3',
  'direction-review': 'G7',
  accepted: 'G9',
};

export interface Amendment extends Reopen {
  readonly index: number;
  readonly target: JsonObject;
}

export interface AmendmentApproval {
  readonly path: string;
  readonly stage: string;
  readonly checkpoint?: string;
  readonly reason: string;
  readonly gap?: string;
}

export interface AmendmentSummary {
  readonly path: string;
  readonly target: JsonObject;
  readonly lapsed: AmendmentApproval[];
  readonly upstream: AmendmentApproval[];
  readonly keep_by_binding: AmendmentApproval[];
}

export function isRiggingMotionAmendment(target: JsonObject | undefined): boolean {
  return target?.kind === 'motion-track' && target.stage === 'rigging';
}

function keepsRiggingCheckpoint(target: JsonObject | undefined, stage: string, checkpoint: string | null): boolean {
  return isRiggingMotionAmendment(target) && stage === 'rigging' && checkpoint !== null && checkpoint !== 'motion';
}

/** A rigging motion amendment cuts the motion checkpoint and downstream approvals. */
export function liveRecordedSignoff(events: readonly Reopen[], signoff: { stage: string; at: number; checkpoint: string | null }): boolean {
  const { stage, at, checkpoint } = signoff;
  const cutoffs = events.filter(event => !keepsRiggingCheckpoint((event as Partial<Amendment>).target, stage, checkpoint));
  return liveSignoff(cutoffs, stage, at);
}

/** Approvals an amendment leaves live because a checkpoint identifies an independent step. */
export function keepByBinding(project: JsonObject, target: JsonObject, approval: { stage: string; checkpoint?: string }): boolean {
  if (keepsRiggingCheckpoint(target, approval.stage, approval.checkpoint ?? null)) return true;
  if (target.kind !== 'interview-answer' || approval.checkpoint === undefined) return false;
  const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject)
    .filter(step => step.id === approval.checkpoint && stageOfStep(step.phase as 'rig' | 'post', approval.checkpoint) === approval.stage);
  return steps.length === 1 && !amendmentResetsStep(target, steps[0]!.phase, steps[0]!.id, steps[0]!.rests_on);
}

/** The question id an interview-answer target names: the id itself, or the answer path check reports for it. */
export function amendedAnswerId(target: JsonObject): string {
  const id = String(target.id);
  return /^interview\.(?:framing|waypoints|post\.items)\[([^\]]+)\]\.(?:answer|guide)$/.exec(id)?.[1] ?? id;
}

/** A reset follows the amendment's owning stage and any narrower step scope. */
export function amendmentResetsStep(target: JsonObject, phase: Json | undefined, id: Json | undefined, restsOn: Json | undefined): boolean {
  if (typeof id !== 'string') return false;
  if (isRiggingMotionAmendment(target)) return phase === 'post' || (phase === 'rig' && id === 'motion');
  return (phase === 'rig' || phase === 'post')
    && stageIndex(stageOfStep(phase, id)) >= stageIndex(String(target.stage))
    && (target.kind !== 'interview-answer' || asArray(restsOn).includes(amendedAnswerId(target)));
}

/** The plan steps an amendment resets; the other steps keep their status. */
export function amendmentLapsedSteps(project: JsonObject, target: JsonObject): JsonObject[] {
  return asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject)
    .filter(step => amendmentResetsStep(target, step.phase, step.id, step.rests_on));
}

/** The amendments that reset this step's current generation, newest first. */
export function historicalStepAmendments(
  project: JsonObject,
  step: JsonObject,
  amendments: readonly Amendment[] = collectAmendments(project, []),
): Amendment[] {
  const history = collectPlanReplaced(project, []).filter(edit => (edit.step as JsonObject).id === step.id);
  // Revisions preserve execution history. Removing a definition ends its generation.
  const removal = history.findLastIndex(edit => edit.action === 'removed');
  const addedAfter = removal < 0 ? -Infinity : Date.parse(String(history[removal]?.at));
  const revisions = history.slice(removal + 1);
  return amendments.filter(({ at, target }) => {
    if (at <= addedAfter) return false;
    const definition = retainedPlanStepAt(revisions, step.id, at) ?? step;
    return !(Date.parse(String(definition.drafted_at)) > at)
      && amendmentResetsStep(target, definition.phase, definition.id, definition.rests_on);
  }).sort((a, b) => b.at - a.at || b.index - a.index);
}

/** The reopens and amendments that cut a step's approvals: all but interview-answer amendments of answers it does not rest on. */
export function stepLapseEvents(events: readonly Reopen[], restsOn: Json | undefined): Reopen[] {
  return events.filter(event => {
    const target = (event as Partial<Amendment>).target;
    return target?.kind !== 'interview-answer' || asArray(restsOn).includes(amendedAnswerId(target));
  });
}

/** Only well-formed human amendments can invalidate approvals. Historical bindings name recorded bytes. */
export function collectAmendments(project: JsonObject, refusals: Finding[]): Amendment[] {
  const out: Amendment[] = [];
  const invalid = (code: string, path: string, why: string): void => {
    refusals.push({ code, path, message: `${path}: ${why}; record a human amend with an artifact, its owning stage and new input hashes` });
  };
  if (project.amendments !== undefined && !Array.isArray(project.amendments)) {
    invalid('AMENDMENT_MALFORMED', 'amendments', 'must be a list');
    return out;
  }
  for (const [index, raw] of asArray(project.amendments).entries()) {
    const path = `amendments[${index}]`;
    if (!isObject(raw) || ['by', 'at', 'verbatim'].some(k => asString(raw[k]) === null)
      || !(raw.by as string).trim() || !Number.isFinite(Date.parse(raw.at as string))
      || (raw.source !== undefined && typeof raw.source !== 'string')) {
      invalid('AMENDMENT_MALFORMED', path, 'needs by, a valid at, verbatim and optional text source');
      continue;
    }
    if ((raw.by as string).trim().toLowerCase() === 'agent') {
      invalid('SIGNOFF_NOT_HUMAN', path, 'signed by agent');
      continue;
    }
    const target = raw.target;
    if (!isObject(target) || !['part', 'config-field', 'motion-track', 'interview-answer', 'draft'].includes(String(target.kind))
      || typeof target.id !== 'string' || !target.id.trim() || typeof target.stage !== 'string'
      || target.stage === 'accepted' || !Object.hasOwn(AMENDMENT_APPROVAL_GAPS, target.stage)) {
      invalid('AMENDMENT_TARGET_INVALID', `${path}.target`, 'needs kind, non-empty artifact id and a non-terminal owning stage');
      continue;
    }
    if (target.kind === 'draft' && (target.stage !== 'parts-review'
      || asArray(project.drafts).filter(draft => isObject(draft) && draft.id === target.id).length !== 1)) {
      invalid('AMENDMENT_TARGET_INVALID', `${path}.target`, 'a draft target needs parts-review and one registered draft id');
      continue;
    }
    const authority = target.kind === 'draft' ? ownerChatAuthorityFinding(raw, path, raw.verbatim) : ownerChatFinding(raw, path);
    if (authority) { refusals.push(authority); continue; }
    if (!Array.isArray(raw.changes) || raw.changes.length === 0 || raw.changes.some(c => !isObject(c)
      || typeof c.path !== 'string' || !c.path.trim() || typeof c.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(c.sha256))
      || new Set(raw.changes.map(c => (c as JsonObject).path)).size !== raw.changes.length) {
      invalid('AMENDMENT_CHANGES_INVALID', `${path}.changes`, 'needs distinct new input paths and lowercase SHA-256 hashes');
      continue;
    }
    out.push({ index, target, stage: target.stage, at: Date.parse(raw.at as string) });
  }
  return out;
}

export function draftAmendmentTime(project: JsonObject, draftId: string): number {
  return Math.max(-Infinity, ...collectAmendments(project, [])
    .filter(amendment => amendment.target.kind === 'draft' && amendment.target.id === draftId)
    .map(amendment => amendment.at));
}

/** A retained draft amendment binds the target's actual parts inputs, including its manifest. */
export function assertDraftAmendmentChanges(draft: JsonObject, changes: Json | undefined, path: string): { path: string; sha256: string } {
  const parts = draft.parts;
  if (!isObject(parts)) refuse('AMENDMENT_TARGET_INVALID', `${path}: target draft must retain its parts inventory; restore the recorded draft`);
  const inventory = new Map(relativeInventory(parts, path).map(file => [`${parts.path}/${file.path}`, file.sha256]));
  const manifest = `${parts.path}/parts.json`;
  if (!Array.isArray(changes) || !changes.some(change => isObject(change) && change.path === manifest)
    || changes.some(change => !isObject(change) || typeof change.path !== 'string' || typeof change.sha256 !== 'string'
      || inventory.get(change.path) !== change.sha256)) {
    refuse('AMENDMENT_CHANGES_INVALID', `${path}: changes must bind the target draft's recorded parts bytes; restore the retained amendment and ${manifest}`);
  }
  return { path: manifest, sha256: inventory.get(manifest)! };
}

/** A retained draft amendment changes the inventory bound by the parts approval it lapses. */
export function changedDraftInventory(project: JsonObject, draft: JsonObject, at: number): ReturnType<typeof relativeInventory> {
  const approvedId = latestPartsApproval(project, at)?.draft_id;
  const approved = asArray(project.drafts).filter(isObject).filter(row => row.id === approvedId);
  const approvedParts = approved[0]?.parts;
  if (!(Date.parse(String(draft.at)) <= at) || !isObject(draft.parts) || approved.length !== 1 || !isObject(approvedParts)) {
    refuse('AMENDMENT_TARGET_INVALID', 'amendments.target: a registered draft and a live prior parts-review signoff are required; restore their records');
  }
  const inventory = relativeInventory(draft.parts, 'amendments.target');
  if (isDeepStrictEqual(relativeInventory(approvedParts, 'amendments.target'), inventory)) {
    refuse('AMENDMENT_CHANGES_INVALID', 'amendments.changes: the target parts match the live parts-review signoff; restore the retained amendment for the changed parts');
  }
  return inventory;
}

/** Name each recorded approval act. Re-signatures remain separate acts in history. */
export function amendmentSummaries(project: JsonObject, amendments: readonly Amendment[], events: readonly Reopen[]): AmendmentSummary[] {
  const approvals = collectSignoffs(project, []).map(s => ({
    path: `signoffs[${s.index}]`, stage: s.stage, at: s.at,
    ...(s.checkpoint === null ? {} : { checkpoint: s.checkpoint }),
  }));
  for (const [vi, raw] of asArray(project.versions).entries()) {
    if (!isObject(raw)) continue;
    for (const [di, verdict] of asArray(raw.verdicts).entries()) {
      if (!isObject(verdict) || verdict.verdict !== 'accepted' || typeof verdict.by !== 'string'
        || verdict.by.toLowerCase() === 'agent' || !['rig-review', 'direction-review'].includes(String(verdict.review))) continue;
      approvals.push({ path: `versions[${vi}].verdicts[${di}]`, stage: String(verdict.review), at: Date.parse(String(verdict.at)) });
    }
  }
  return amendments.map(a => {
    const lapsed: AmendmentApproval[] = [];
    const upstream: AmendmentApproval[] = [];
    const kept: AmendmentApproval[] = [];
    for (const approval of approvals) {
      if (approval.at > a.at || stageIndex(approval.stage) < 0) continue;
      const named = { path: approval.path, stage: approval.stage, ...('checkpoint' in approval ? { checkpoint: approval.checkpoint } : {}) };
      const checkpoint = named.checkpoint ?? null;
      if (stageIndex(approval.stage) >= stageIndex(a.stage) && keepByBinding(project, a.target, named)) {
        if (isRiggingMotionAmendment(a.target)) {
          if (liveRecordedSignoff(events, { ...approval, checkpoint })) {
            kept.push({ ...named, reason: `checkpoint covers ${checkpoint}, a separate rigging step` });
          }
        } else {
          kept.push({ ...named, reason: `step does not rest on ${amendedAnswerId(a.target)}` });
        }
      } else if (stageIndex(approval.stage) >= stageIndex(a.stage)) {
        lapsed.push({ ...named, reason: 'no binding proves independence', gap: AMENDMENT_APPROVAL_GAPS[approval.stage] });
      } else if (liveSignoff(events, approval.stage, approval.at)) {
        upstream.push({ ...named, reason: 'stage precedes amended stage' });
      }
    }
    return { path: `amendments[${a.index}]`, target: a.target, lapsed, upstream, keep_by_binding: kept };
  });
}
