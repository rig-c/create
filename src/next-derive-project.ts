import { isPublishAdvanceStage } from './job-advance.ts';
import { riggingDraftPartsChange } from './job-publication.ts';
import { asArray, isObject, type CheckReport, type Finding, type Item } from './check-context.ts';
import type { loadCollection } from './check-interview.ts';
import { activeCurrentSignoffTargetPath } from './check-stage-plan.ts';
import { collectAmendments } from './amend.ts';
import { partsStructureSnapshot } from './job-acts.ts';
import { canonicalProjectStage, currentStepPlan, PLAN_STEPS, PAUSED_STAGE } from './stages.ts';
import type { JsonObject } from './templates.ts';
import type { NextMove, NextReport } from './next-report.ts';
import {
  NEEDS_DIRECTION_PUBLICATION,
  currentOpenMove,
  directionPublicationRepairMove,
  hasValidDiffMap,
  previewAdvance,
  resolveLaggingAdvance,
  stageSignedThrough,
} from './next-layers-parts.ts';
import { runnableNextMoves } from './next-derive-questions.ts';
import { deriveContext } from './next-derive-context.ts';
import { initialMoves } from './next-derive-blockers.ts';
import { partsReviewReport, feedbackReport } from './next-derive-feedback.ts';
import { currentReviewKind, deriveLapses } from './next-derive-lapses.ts';
import { stageMoves } from './next-derive-stages.ts';

export function deriveNextProject(dir: string, project: JsonObject, report: CheckReport, now: number,
  steps: JsonObject[], staleSteps: { finding: Finding; step: JsonObject }[], currentPath: boolean,
  collection: ReturnType<typeof loadCollection>, allItems: Item[], compositionReady: boolean,
  { flattenedPainting, layerInputPaths }: { flattenedPainting?: string; layerInputPaths: readonly string[] },
  { NEXT_SCHEMA, remedyForFinding }: { NEXT_SCHEMA: NextReport['schema']; remedyForFinding: (code: string, message: string) => string }): NextReport & { blocksOutputMoves?: true } {
  const context = deriveContext(dir, project, report, now, steps, currentPath, allItems, compositionReady, NEXT_SCHEMA, remedyForFinding);
  const { stage, effectiveStage, numberedReadOnly, riggingDraft, parsedVersions, refusals, warningFields } = context;
  const partsChange = riggingDraft && riggingDraftPartsChange(dir, project, riggingDraft, effectiveStage);
  if (partsChange) {
    const { code, path, message, command } = partsChange;
    const target = 'amendments[target.stage=parts-review]';
    return { schema: NEXT_SCHEMA, project_id: String(project.name ?? ''), stage, effective_stage: effectiveStage,
      blocksOutputMoves: true,
      accepted: false, refusals: [...refusals, { code, field: path, message, fix: command }], ...warningFields,
      awaits: [target], moves: [{ role: 'human', field: 'amendments', awaits: target, command,
        act: 'Record the parts change using the owner’s exact words.' }] };
  }

  // Only numbered records can need a catch-up advance after a stage was signed.
  const currentStageKind = !numberedReadOnly && isPublishAdvanceStage(stage) ? currentReviewKind(stage) : undefined;
  const laggingAdvance = !currentPath && stageSignedThrough(project, stage)
    && (!currentStageKind || activeCurrentSignoffTargetPath(project, currentStageKind) !== undefined)
    ? resolveLaggingAdvance(dir, project, stage, now)
    : null;

  const work = initialMoves(context, staleSteps, flattenedPainting, layerInputPaths);
  if ('blocksOutputMoves' in work) return work;
  const { moves, awaitsList, addAwait } = work;
  const partsReview = partsReviewReport(context, work);
  if (partsReview) return partsReview;
  const rigN = parsedVersions.rigs.filter(rig => rig.live).at(-1)?.n ?? null;
  const feedback = feedbackReport(context, work, rigN);
  if (feedback) return feedback;

  // Reopens and amendments can add work even at acceptance.
  const lapses = deriveLapses(context, work);
  if (stage !== PAUSED_STAGE && effectiveStage === 'accepted' && moves.length === 0) {
    if (currentPath) {
      const accepted = asArray(project.advances).filter(isObject).findLast(entry => entry.stage === 'accepted');
      const acceptedAt = Date.parse(String(accepted?.at));
      const revised = PLAN_STEPS.filter(step => {
        const plan = currentStepPlan(project, step, now);
        return plan && Date.parse(String(plan.at)) > acceptedAt && plan.sha256 !== currentStepPlan(project, step, acceptedAt)?.sha256;
      });
      const amendedSinceAcceptance = collectAmendments(project, []).some(amendment => amendment.at >= acceptedAt);
      const candidate = revised.length > 0 && !amendedSinceAcceptance ? previewAdvance(dir, project, 'accepted', now) : null;
      const move: NextMove | undefined = candidate === NEEDS_DIRECTION_PUBLICATION
        ? currentOpenMove(dir, project, report, 'direction', true) ?? directionPublicationRepairMove(dir, project, now)
        : candidate ? { role: 'agent', field: 'interview.step_plans', awaits: 'project.stage', command: candidate,
          act: `Check the outputs against the revised ${revised.join(', ')} plan. Rebuild affected outputs if needed, then record the accepted boundary again.` }
          : undefined;
      if (move) return {
        schema: NEXT_SCHEMA, project_id: String(project.name ?? ''), stage, effective_stage: effectiveStage,
        accepted: false, refusals, ...warningFields, awaits: [move.awaits], moves: [move],
      };
    }
    return {
      schema: NEXT_SCHEMA,
      project_id: String(project.name ?? ''),
      stage,
      effective_stage: effectiveStage,
      accepted: true,
      refusals,
      ...warningFields,
      awaits: [],
      moves: [],
    };
  }

  const stageReport = stageMoves(context, work, lapses, collection, rigN);
  if (stageReport) return stageReport;

  const partsAdvancePrepared = laggingAdvance?.targetStage !== 'parts-review' || (() => {
    const drafts = asArray(project.drafts).filter(isObject);
    const id = drafts[drafts.length - 1]?.id;
    return typeof id === 'string' && partsStructureSnapshot(dir, project, id).valid && hasValidDiffMap(dir, project);
  })();
  if (laggingAdvance !== null && partsAdvancePrepared && !moves.some(m => m.role === 'agent' && m.command === laggingAdvance.command)) {
    const laggingTarget = laggingAdvance.targetStage === 'parts-review'
      ? 'rigging'
      : canonicalProjectStage(laggingAdvance.targetStage) ?? laggingAdvance.targetStage;
    addAwait('project.stage');
    moves.unshift({
      role: 'agent',
      field: 'stage',
      awaits: 'project.stage',
      command: laggingAdvance.command,
      act: `advance stage from ${stage} to ${laggingTarget}`,
    });
  }

  return {
    schema: NEXT_SCHEMA,
    project_id: String(project.name ?? ''),
    stage,
    effective_stage: effectiveStage,
    accepted: false,
    refusals,
    ...warningFields,
    awaits: awaitsList,
    moves: runnableNextMoves(dir, project, effectiveStage, moves),
  };
}
