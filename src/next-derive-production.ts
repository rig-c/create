import { asArray, isObject } from './check-context.ts';
import type { NextReport } from './next-report.ts';
import {
  currentPartsAdvanceMove,
  currentPartsSnapshotMove,
  numberedAuthoringUnavailable,
  numberedVerdictUnavailable,
  partsDraftEvidenceMoves,
  currentOpenMove,
  stagePlanMove,
  candidateAdvance,
  directionPublicationRepairMove,
  nextStageInOrder,
} from './next-layers-parts.ts';
import type { DerivationContext, StageWork } from './next-derive-context.ts';
import type { LapseState } from './next-derive-lapses.ts';
import { reviewVerdictSignable } from './signable.ts';
import { liveSignoff } from './reopen.ts';
import type { JsonObject } from './templates.ts';
import { depthPlanMoves, turnExtraGroupMoves } from './rig-version-depth.ts';
import { postNotPassed } from './check-interview.ts';
import { acknowledgedDirectionCitation } from './job-outbox.ts';
import { nextStepStatus } from './stage-step-transition.ts';
import { canonicalProjectStage } from './stages.ts';
import { candidateStepStatus } from './next-derive-plans.ts';
import { literalPartsHash, openProductionSteps } from './next-derive-production-steps.ts';

function pushProductionStepMoves({ dir, project, now }: DerivationContext, { moves, addAwait }: StageWork,
  steps: JsonObject[], allowDone = true): void {
  for (const step of steps) {
    const stepId = String(step.id);
    const currentStatus = String(step.status ?? 'pending');
    const nextStatus = nextStepStatus(currentStatus);
    if (nextStatus === undefined || (nextStatus === 'done' && !allowDone)) continue;
    const command = candidateStepStatus(dir, project, stepId, nextStatus, now);
    if (command === null) continue;
    const statusField = `plan.steps[${stepId}].status`;
    addAwait(statusField);
    moves.push({
      role: 'agent',
      field: statusField,
      awaits: statusField,
      command,
      act: `advance plan.steps[${stepId}].status from ${currentStatus} to ${nextStatus}`,
    });
  }
}

function pushSignedProductionAdvance({ dir, project, stage, now }: DerivationContext, { moves, addAwait }: StageWork): void {
  const nextStage = nextStageInOrder(project, stage);
  if (nextStage === null) return;
  const command = candidateAdvance(dir, project, nextStage, now);
  if (command === null) return;
  addAwait('project.stage');
  moves.push({
    role: 'agent',
    field: 'stage',
    awaits: 'project.stage',
    command,
    act: `advance stage from ${stage} to ${canonicalProjectStage(nextStage) ?? nextStage}`,
  });
}

export function partsMoves(context: DerivationContext, work: StageWork, lapses: LapseState): NextReport | undefined {
  const { dir, project, report, now, steps, currentPath, NEXT_SCHEMA, stage, effectiveStage,
    numberedReadOnly, refusals, warningFields } = context;
  const { moves, addAwait } = work;
  const { recordedLapseTargets, hasLiveStageSignoff } = lapses;
  const openPartsSteps = openProductionSteps(context, 'parts');

  if (numberedReadOnly && effectiveStage === 'parts' && asArray(project.drafts).length === 0) {
    addAwait('drafts');
    moves.push(numberedAuthoringUnavailable('drafts', 'Numbered drafts are read-only.'));
  }

  if (effectiveStage === 'parts' && openPartsSteps.length > 0) {
    pushProductionStepMoves(context, work, openPartsSteps);
  } else {
    const { draftId, hasApprovedPartsVerdict, retouching, moves: draftMoves } =
      partsDraftEvidenceMoves(dir, project, effectiveStage, now);
    if (retouching) {
      return { schema: NEXT_SCHEMA, project_id: String(project.name ?? ''), stage, effective_stage: effectiveStage,
        accepted: false, refusals, ...warningFields, awaits: [...new Set(draftMoves.map(move => move.awaits))], moves: draftMoves };
    }
    for (const move of draftMoves) {
      if (move.awaits !== 'project.stage') addAwait(move.awaits);
      moves.push(move);
    }

    const signoffAwait = 'signoffs[stage=parts-review]';
    if (hasApprovedPartsVerdict && !hasLiveStageSignoff('parts-review') && !recordedLapseTargets.has(signoffAwait)) {
      addAwait(signoffAwait);
      moves.push(numberedVerdictUnavailable('signoffs', signoffAwait, `Draft ${draftId ?? '<draft>'} needs a numbered parts-review signoff.`));
    }

    if (currentPath) {
      const currentParts = isObject(project.current) ? project.current.parts : undefined;
      if (isObject(currentParts) && typeof currentParts.files_sha256 === 'string'
        && !report.warnings.some(w => w.code === 'OUTPUT_STALE' && w.path === 'current.parts')
        && literalPartsHash(dir) === currentParts.files_sha256) {
        const advance = currentPartsAdvanceMove(dir, project, now);
        if (advance) {
          if (advance.field === 'stage') {
            const planMove = stagePlanMove(dir, project, 'plan-approved', steps, 'parts');
            if (planMove) moves.push(planMove);
          }
          moves.push(advance);
          addAwait(advance.awaits);
        }
        const snapshot = currentPartsSnapshotMove(dir, project, now);
        if (snapshot) moves.push(snapshot);
        const lookMove = currentOpenMove(dir, project, report, 'parts');
        if (lookMove) moves.push(lookMove);
      }
    } else if (hasLiveStageSignoff('parts-review')) {
      pushSignedProductionAdvance(context, work);
    }
  }
}

export function rigMoves(context: DerivationContext, work: StageWork, lapses: LapseState,
  collection: JsonObject | null, rigN: number | null, pushCurrentStageProgression: () => boolean): void {
  const { dir, project, report, now, currentPath, stage, effectiveStage, numberedReadOnly,
    parsedVersions, reopens, compiledDraftId, compiledVerdict } = context;
  const { moves, addAwait } = work;
  const { recordedLapseTargets, hasLiveStageSignoff, addCurrentReviewSignoff } = lapses;
  // Older writers could record a rig built from mapped Parts without binding the canonical Parts input.
  const currentDepthRoute = currentPath && !report.warnings.some(finding => finding.code === 'RIG_PARTS_INPUT_UNSTAMPED');
  if (effectiveStage === 'rigging') for (const move of depthPlanMoves(project, collection, currentDepthRoute)) {
    addAwait(move.awaits);
    moves.push(move);
  }
  if (effectiveStage === 'rigging') for (const move of turnExtraGroupMoves(dir, project, collection, currentDepthRoute)) {
    addAwait(move.awaits);
    moves.push(move);
  }
  const openRigSteps = openProductionSteps(context, 'rigging');
  const hasOpenRigSteps = effectiveStage === 'rigging' && openRigSteps.length > 0;
  const hasHistoryRig = parsedVersions.rigs.some(r => !r.live) || !liveSignoff(reopens, 'rig-review', -Infinity);

  if (hasOpenRigSteps) {
    pushProductionStepMoves(context, work, openRigSteps);
  }

  const needsDraftVerdict = numberedReadOnly && rigN === null && compiledDraftId !== undefined && compiledVerdict?.value.verdict !== 'approved';
  if (needsDraftVerdict) {
    const field = `drafts[${compiledDraftId}]`;
    addAwait(field);
    moves.push(numberedVerdictUnavailable(field, field, `Rigging draft ${compiledDraftId} has no accepted numbered draft verdict.`));
  }
  if (!hasOpenRigSteps && (!needsDraftVerdict || hasHistoryRig)) {
    if (currentPath && effectiveStage === 'rigging' && stage !== 'motion') {
      pushCurrentStageProgression();
      const lookMove = currentOpenMove(dir, project, report, 'rig');
      if (lookMove) moves.push(lookMove);
    } else if (numberedReadOnly && effectiveStage === 'rigging' && stage !== 'motion' && rigN !== null) {
      const advCmd = candidateAdvance(dir, project, 'motion', now);
      if (advCmd !== null) {
        addAwait('project.stage');
        moves.push({
          role: 'agent',
          field: 'stage',
          awaits: 'project.stage',
          command: advCmd,
          act: 'advance stage from rigging to motion',
        });
      }
    }

    if (currentPath) {
      if (effectiveStage === 'rig-review') {
        const lookMove = currentOpenMove(dir, project, report, 'rig');
        if (lookMove && stage === 'motion') moves.push(lookMove);
        pushCurrentStageProgression();
        if (lookMove && stage !== 'motion') moves.push(lookMove);
      }
    } else if (!numberedReadOnly) {
      if (effectiveStage === 'rig-review') addCurrentReviewSignoff('rig-review');
    } else if (rigN === null && (compiledVerdict?.value.verdict === 'approved' || hasHistoryRig)) {
      addAwait('versions');
      moves.push(numberedAuthoringUnavailable('versions', 'Numbered rig registrations are read-only.'));
    } else if (rigN === null) {
      const verdictAwait = 'versions[kind=rig].verdicts[review=rig-review]';
      addAwait(verdictAwait);
      moves.push(numberedVerdictUnavailable('versions', verdictAwait, 'A numbered rig and its accepted verdict are missing.'));
    } else {
      const hasLiveAcceptedRigVerdict = !reviewVerdictSignable(project, rigN, 'rig-review');
      const verdictAwait = `versions[n=${rigN}].verdicts[review=rig-review]`;
      if (!hasLiveAcceptedRigVerdict && !recordedLapseTargets.has(verdictAwait)) {
        addAwait(verdictAwait);
        moves.push(numberedVerdictUnavailable(`versions[v${rigN}].verdicts`, verdictAwait, `Rig v${rigN} needs an accepted live rig-review verdict.`));
      }
    }

    const signoffAwait = 'signoffs[stage=rig-review]';
    if (numberedReadOnly && !hasLiveStageSignoff('rig-review') && !recordedLapseTargets.has(signoffAwait)
      && !((effectiveStage === 'rig-review' || hasHistoryRig) && (rigN === null || reviewVerdictSignable(project, rigN, 'rig-review')))) {
      addAwait(signoffAwait);
      moves.push(numberedVerdictUnavailable('signoffs', signoffAwait, `Rig${rigN !== null ? ` v${rigN}` : ''} needs a numbered rig-review signoff.`));
    } else if (!currentPath && effectiveStage === 'rig-review' && hasLiveStageSignoff('rig-review')) {
      pushSignedProductionAdvance(context, work);
    }
  }
}

export function postMoves(context: DerivationContext, work: StageWork, lapses: LapseState,
  pushCurrentStageProgression: () => boolean): void {
  const { dir, project, report, now, currentPath, stage, effectiveStage, allItems, numberedReadOnly } = context;
  const { moves, addAwait } = work;
  const { postOutputRecorded, hasLiveStageSignoff, addCurrentReviewSignoff } = lapses;
  const openPostSteps = openProductionSteps(context, 'post');
  if (numberedReadOnly && (effectiveStage === 'post' || !hasLiveStageSignoff('direction-review'))) {
    addAwait('versions');
    moves.push(numberedAuthoringUnavailable('versions', 'Numbered scenes and posts are read-only.'));
  }

  if (effectiveStage === 'post' && openPostSteps.length > 0) {
    const directionRecorded = postOutputRecorded();
    pushProductionStepMoves(context, work, openPostSteps, directionRecorded);
  } else {
    if (effectiveStage === 'post' && !numberedReadOnly && stage !== 'direction') {
      const advCmd = candidateAdvance(dir, project, 'direction-review', now);
      if (advCmd !== null) {
        moves.push({
          role: 'agent',
          field: 'stage',
          awaits: 'project.stage',
          command: advCmd,
          act: 'advance stage from motion to direction',
        });
        if (currentPath) {
          const lookMove = currentOpenMove(dir, project, report, 'direction');
          if (lookMove) moves.push(lookMove);
        }
      }
    }

    if (currentPath) {
      if (effectiveStage === 'direction-review' || stage === 'direction' && postNotPassed({ items: allItems })) {
        const needsPublication = pushCurrentStageProgression();
        const required = !postNotPassed({ items: allItems }) && !acknowledgedDirectionCitation(dir, project);
        const lookMove = currentOpenMove(dir, project, report, 'direction', required);
        if (lookMove) {
          if (required) addAwait(lookMove.awaits);
          moves.push(lookMove);
        } else if (needsPublication && moves.length === 0) {
          const repair = directionPublicationRepairMove(dir, project, now);
          if (repair) {
            addAwait(repair.awaits);
            moves.push(repair);
          }
        }
      }
    } else if (!numberedReadOnly) {
      if (effectiveStage === 'direction-review') addCurrentReviewSignoff('direction-review');
    }

    if (effectiveStage === 'post') {
      if (moves.some(move => move.field === 'stage')) addAwait('project.stage');
    } else if (!currentPath && hasLiveStageSignoff('direction-review')) {
      pushSignedProductionAdvance(context, work);
    }
  }
}
