import { advanceStepSnapshot } from './derived-plan.ts';
import { literalFile } from './choices-files.ts';
import { existsSync, readFileSync } from './check-reads.ts';
import { isCurrentProject } from './current.ts';
import { retainAdvanceDirectionPublication } from './job-advance.ts';
import { join } from 'node:path';
import { asArray, checkProject, collectItems, collectSignoffs, isObject, loadCollection, postNotPassed, type Finding } from './check.ts';
import { shellWord } from './job-acts.ts';
import { isPartsCheckMove, partsCheckRecord } from './parts-check.ts';
import { findingKey, newFindings } from './refusal-baseline.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { openDirectionFeedback } from './feedback.ts';
import { ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED, furthestStageSignoff, isSignoffIdentity, signoffIdentity } from './stage-progress.ts';
import { advanceArrivalInterviewStage, canonicalProjectStage, currentStepPlan, hasStageOrder, HISTORICAL_STAGE_VALUES, LEGACY_STAGE_VALUES, PAUSED_STAGE, PROJECT_STAGE_ORDER, silentInterviewItems, SKIPPED_WHEN_NO_POST, STAGE_VALUES, stepCoveredByApproval, type PlanStep } from './stages.ts';
import type { JsonObject } from './templates.ts';
import type { NextMove } from './next-report.ts';
import { NEEDS_DIRECTION_PUBLICATION } from './next-move-commands.ts';

export function candidateAdvance(
  dir: string,
  project: JsonObject,
  targetStage: string,
  now: number,
  partsCheck?: { report: string; root: string; bytes?: Buffer },
): string | null {
  const candidate = previewAdvance(dir, project, targetStage, now, partsCheck);
  return candidate === NEEDS_DIRECTION_PUBLICATION ? null : candidate;
}

export function previewAdvance(
  dir: string,
  project: JsonObject,
  targetStage: string,
  now: number,
  partsCheck?: { report: string; root: string; bytes?: Buffer },
): string | typeof NEEDS_DIRECTION_PUBLICATION | null {
  const target = targetStage === 'parts-review' && partsCheck ? 'rigging' : canonicalProjectStage(targetStage);
  const from = canonicalProjectStage(project.stage);
  if (target === undefined || target === PAUSED_STAGE || from === undefined || from === PAUSED_STAGE) return null;
  const clone = structuredClone(project);
  const history: Finding[] = [];
  const reopens = collectReopens(clone, history);
  const latest = furthestStageSignoff(
    collectSignoffs(clone, history).filter(s => liveSignoff(reopens, s.stage, s.at) && Number.isFinite(s.at)),
  );
  const entry: JsonObject = {
    stage: target,
    from_stage: from,
    at: new Date(now).toISOString(),
    post_not_passed: postNotPassed({ items: collectItems(clone, { collection: loadCollection(dir) }) }),
    order: PROJECT_STAGE_ORDER,
    signoffs_before: asArray(clone.signoffs).filter(isObject).map(signoffIdentity).filter(isSignoffIdentity),
    signoff: latest === undefined ? null : signoffIdentity(latest.record),
    steps_before: advanceStepSnapshot(dir, clone, now, target === 'accepted'),
  };
  if (clone.advances !== undefined && !Array.isArray(clone.advances)) return null;
  const checkPath = `advances[${asArray(clone.advances).length}].parts_check`;
  if (isPartsCheckMove(entry)) {
    if (!partsCheck) return null;
    const bytes = partsCheck.bytes;
    const read = partsCheckRecord(dir, partsCheck.report, partsCheck.root, checkPath, bytes && (() => bytes));
    if ('refusal' in read) return null;
    entry.parts_check = read.record;
  } else if (partsCheck) {
    return null;
  }
  retainAdvanceDirectionPublication(dir, project, entry);
  clone.advances = [...asArray(clone.advances), entry];
  clone.stage = target;
  clone.stage_values = [...STAGE_VALUES];
  const allowed = new Map<string, number>();
  const arrival = advanceArrivalInterviewStage(target);
  if (arrival) {
    const items = collectItems(clone, { collection: loadCollection(dir) });
    for (const item of silentInterviewItems(clone, items, arrival)) {
      const key = findingKey({ code: 'INTERVIEW_INCOMPLETE', path: item.path });
      allowed.set(key, (allowed.get(key) ?? 0) + 1);
    }
  }
  const pendingPartsCheck = partsCheck?.bytes && { path: partsCheck.report, bytes: partsCheck.bytes };
  const checked = checkProject(dir, clone, { now, forwardWrite: true, readOnly: true, pendingPartsCheck });
  const refusals = newFindings(allowed, checked.refusals);
  if (refusals.length > 0) {
    if ((from === 'direction' || from === 'accepted') && target === 'accepted' && entry.direction_publication === undefined
      && refusals.length === 1 && refusals[0]?.code === ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED
      && !checked.holes?.length && openDirectionFeedback(checked).length === 0) {
      return NEEDS_DIRECTION_PUBLICATION;
    }
    return null;
  }
  if (target === 'accepted' && openDirectionFeedback(checked).length > 0) return null;
  const command = `rig-create advance ${target} ${shellWord(dir)}`;
  if (!partsCheck) return command;
  return partsCheck.bytes
    ? `${command} --retain-parts-check ${shellWord(partsCheck.report)}`
    : `${command} --parts-check ${shellWord(partsCheck.report)} --parts ${shellWord(partsCheck.root)}`;
}

export function nextStageInOrder(project: JsonObject, currentStage: string, noPost = false): string | null {
  const order = hasStageOrder(project) ? HISTORICAL_STAGE_VALUES : LEGACY_STAGE_VALUES;
  const idx = order.indexOf(currentStage);
  if (idx < 0) return null;
  for (let i = idx + 1; i < order.length; i++) {
    const candidate = order[i]!;
    if (candidate === PAUSED_STAGE) return null;
    if (noPost && SKIPPED_WHEN_NO_POST.includes(candidate)) continue;
    return candidate;
  }
  return null;
}

/** The current stage is at or before the furthest live stage-level signoff in the project's order. */
export function stageSignedThrough(project: JsonObject, stage: string): boolean {
  const reopens = collectReopens(project, []);
  const latest = furthestStageSignoff(collectSignoffs(project, []).filter(s => liveSignoff(reopens, s.stage, s.at)));
  const order = hasStageOrder(project) ? HISTORICAL_STAGE_VALUES : LEGACY_STAGE_VALUES;
  return latest !== undefined && order.includes(stage) && order.indexOf(stage) <= order.indexOf(latest.stage);
}

export function resolveLaggingAdvance(
  dir: string,
  project: JsonObject,
  stage: string,
  now: number,
): { targetStage: string; command: string } | null {
  const nextStage = nextStageInOrder(project, stage);
  if (nextStage === null) return null;
  // The rigging branch checks the remaining bars before offering motion.
  if (stage === 'rigging' && nextStage === 'rig-review') return null;
  if (stage === 'parts' && nextStage === 'parts-review') {
    const drafts = asArray(project.drafts).filter(isObject);
    const latestDraft = drafts[drafts.length - 1];
    const partsRoot =
      isObject(latestDraft?.parts) && typeof latestDraft.parts.path === 'string'
        ? latestDraft.parts.path
        : undefined;
    if (partsRoot !== undefined && existsSync(join(dir, 'evidence/parts-check.json'))) {
      const cmd = candidateAdvance(dir, project, nextStage, now, {
        report: 'evidence/parts-check.json',
        root: partsRoot,
      });
      if (cmd !== null) return { targetStage: nextStage, command: cmd };
    }
    return null;
  }
  if (stage === 'post' && !isCurrentProject(project)) return null;
  const cmd = candidateAdvance(dir, project, nextStage, now);
  return cmd !== null ? { targetStage: nextStage, command: cmd } : null;
}

const PLAN_STAGES: Readonly<Record<string, readonly PlanStep[]>> = {
  'plan-approved': ['parts'],
  'rigging-interview': ['rigging', 'motion'],
  'post-interview': ['direction'],
};

export function stagePlanMove(dir: string, project: JsonObject, effectiveStage: string, steps: JsonObject[], step?: PlanStep): NextMove | undefined {
  const planSteps = step ? [step] : PLAN_STAGES[effectiveStage];
  if (!planSteps) return;
  const proposed = planSteps.flatMap(step => {
    const entry = currentStepPlan(project, step);
    if (!entry || typeof entry.path !== 'string') return [];
    try {
      const text = readFileSync(literalFile(dir, entry.path), 'utf8').trim();
      return text ? [{ path: entry.path, text }] : [];
    } catch { return []; }
  });
  if (proposed.length > 0) {
    const source = proposed.map(entry => entry.path).join(', ');
    const quoted = proposed.length === 1
      ? JSON.stringify(proposed[0]!.text)
      : proposed.map(entry => `${entry.path}: ${JSON.stringify(entry.text)}`).join('; ');
    return {
      role: 'agent',
      field: 'interview.step_plans',
      awaits: 'project.stage',
      command: null,
      act: `Tell the owner the plan in chat before advancing (no reply required; from ${source}): ${quoted}`,
    };
  }
  const covered = steps.filter(row => stepCoveredByApproval(project, row, effectiveStage)
    && typeof row.id === 'string' && typeof row.does === 'string' && row.does.trim() !== '');
  if (covered.length === 0) return;
  const ids = covered.map(step => String(step.id)).join(', ');
  const summary = covered.map(step => `${String(step.id)}: ${String(step.does).trim()}`).join(' ');
  return {
    role: 'agent',
    field: 'plan.steps',
    awaits: 'project.stage',
    command: null,
    act: `Tell the owner the plan in chat before advancing (no reply required; from plan.steps ${ids}): ${JSON.stringify(summary)}`,
  };
}
