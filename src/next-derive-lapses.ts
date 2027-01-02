import { pendingInterviewOptions } from './choices.ts';
import { checkpointEnabled, checkpointRequired } from './plan-history.ts';
import { currentAdvanceOutputFinding, isPublishAdvanceStage } from './job-advance.ts';
import { asArray, isObject } from './check-context.ts';
import { collectSignoffs } from './check-signoffs.ts';
import { activeCurrentSignoffTargetPath } from './check-stage-plan.ts';
import { liveRecordedSignoff } from './amend.ts';
import { liveSignoff } from './reopen.ts';
import { PAUSED_STAGE, stageIndex } from './stages.ts';
import type { NextLapse } from './next-report.ts';
import { numberedVerdictUnavailable } from './next-layers-parts.ts';
import { postAnswerNewerThan } from './next-derive-questions.ts';
import type { DerivationContext, StageWork } from './next-derive-context.ts';

import { historicalApprovals, numberedReviewKind, signoffAt } from './next-derive-lapses-history.ts';
import { deriveReopenLapses, currentReviewKind, ownerChatSignoffCommand, numberedStageSignoffMove } from './next-derive-lapses-reopen.ts';
import { amendmentStepMoves, collectCurrentStepResets } from './next-derive-lapses-steps.ts';

export { currentReviewKind, ownerChatSignoffCommand, numberedStageSignoffMove };

export function deriveLapses(context: DerivationContext, work: StageWork) {
  const { dir, project, report, now, steps, currentPath, allItems, stage, effectiveStage,
    numberedReadOnly, stageItems, needsQuestion, parsedVersions, reopens } = context;
  const { moves, addAwait, hasStaleApprovalStep } = work;
  const recordedLapseTargets = new Set<string>();
  const stageHasPendingOptions = stageItems.some(item => needsQuestion(item) && pendingInterviewOptions(item));
  const withdrawnCheckpoint = (id: string): boolean => steps.some(step => step.id === id
    && checkpointEnabled(step) && !checkpointRequired(project, step, now));

  const signoffs = collectSignoffs(project, []);
  const hasLiveStageSignoff = (targetStage: string): boolean => {
    if (!numberedReadOnly && isPublishAdvanceStage(targetStage)) {
      return activeCurrentSignoffTargetPath(project, currentReviewKind(targetStage)) !== undefined;
    }
    if (currentPath && targetStage === 'parts-review') {
      return activeCurrentSignoffTargetPath(project, 'parts') !== undefined;
    }
    return signoffs.some(s => s.stage === targetStage && s.checkpoint === null && liveSignoff(reopens, s.stage, s.at));
  };
  const addCurrentReviewSignoff = (targetStage: string, field = 'signoffs', lapse?: NextLapse): void => {
    if (stage === PAUSED_STAGE || stageIndex(effectiveStage) < stageIndex(targetStage)) return;
    const awaits = `signoffs[stage=${targetStage}]`;
    if (hasLiveStageSignoff(targetStage) || recordedLapseTargets.has(awaits)) return;
    const command = ownerChatSignoffCommand(dir, project, { kind: 'signoff', stage: targetStage }, `signoff ${targetStage}`);
    if (!command) return;
    addAwait(awaits);
    recordedLapseTargets.add(awaits);
    moves.push({ role: 'human', field, awaits, command,
      act: `relay the owner's ${targetStage} approval with exact words, owner date and relay identity`, ...(lapse ? { lapse } : {}) });
  };
  const hasLiveCheckpointSignoff = (targetStage: string, stepId: string): boolean =>
    signoffs.some(s => s.stage === targetStage && s.checkpoint === stepId && liveRecordedSignoff(reopens, s));
  const { isHistoryVersion, hasHistorySignoffTarget } = historicalApprovals(parsedVersions);
  deriveReopenLapses(context, work, {
    recordedLapseTargets, stageHasPendingOptions, withdrawnCheckpoint, addCurrentReviewSignoff,
    isHistoryVersion, hasHistorySignoffTarget,
  });

  const postOutputRecorded = (): boolean => {
    if (numberedReadOnly) return true;
    const direction = isObject(project.current) ? project.current.direction : undefined;
    if (!isObject(direction)) return false;
    const at = Date.parse(String(direction.at));
    return liveSignoff(reopens, 'post', at) && !(Number.isFinite(at) && postAnswerNewerThan(allItems, at))
      && currentAdvanceOutputFinding(dir, project, 'direction-review', report) === undefined;
  };
  const currentStepResets = collectCurrentStepResets(context);
  for (const amendment of report.amendments ?? []) {
    const amendField = amendment.path;
    const targetId = typeof amendment.target.id === 'string' ? amendment.target.id : undefined;
    for (const lapsedApproval of amendment.lapsed) {
      const targetStage = lapsedApproval.stage;
      const checkpoint = lapsedApproval.checkpoint ?? null;
      if (currentPath) continue;
      if (hasStaleApprovalStep(targetStage, checkpoint)) continue;
      if (checkpoint !== null && withdrawnCheckpoint(checkpoint)) continue;
      if (checkpoint !== null ? hasLiveCheckpointSignoff(targetStage, checkpoint) : hasLiveStageSignoff(targetStage)) continue;
      if (checkpoint === null && targetStage === effectiveStage && stageHasPendingOptions) continue;
      const vMatch = /^versions\[(\d+)\]\.verdicts\[\d+\]$/.exec(lapsedApproval.path);
      if (!numberedReadOnly && checkpoint === null && isPublishAdvanceStage(targetStage)) {
        if (!vMatch) addCurrentReviewSignoff(targetStage, amendField, { code: 'AMENDED_STEP', source_field: amendField,
          target_field: lapsedApproval.path, ...(targetId ? { amendment_id: targetId } : {}), message: lapsedApproval.reason });
        continue;
      }
      const signoffEntry = signoffAt(project, lapsedApproval.path);
      if (checkpoint === null && hasHistorySignoffTarget(targetStage, signoffEntry)) continue;
      if (vMatch) {
        const versionEntry = asArray(project.versions)[Number(vMatch[1])];
        if (isObject(versionEntry) && typeof versionEntry.n === 'number'
          && isHistoryVersion(versionEntry.n, numberedReviewKind(targetStage))) continue;
      }
      const awaitTarget = checkpoint
        ? `signoffs[checkpoint=${checkpoint}]`
        : `signoffs[stage=${targetStage}]`;
      if (recordedLapseTargets.has(awaitTarget)) continue;
      addAwait(awaitTarget);
      recordedLapseTargets.add(awaitTarget);
      const lapse = {
        code: 'AMENDED_STEP' as const,
        source_field: amendField,
        target_field: lapsedApproval.path,
        ...(targetId ? { amendment_id: targetId } : {}),
        message: lapsedApproval.reason,
      };
      if (checkpoint !== null) {
        moves.push({
          role: 'human',
          field: amendField,
          awaits: awaitTarget,
          command: null,
          act: `historical checkpoint ${checkpoint} at ${lapsedApproval.path} lapsed after ${amendField}; use Create 2.8.0 to continue its legacy signoff workflow`,
          lapse,
        });
      } else if (numberedReadOnly && (targetStage === 'parts-review' || numberedReviewKind(targetStage) !== undefined)) {
        moves.push({
          ...numberedVerdictUnavailable(amendField, awaitTarget, `The ${targetStage} approval at ${lapsedApproval.path} lapsed after ${amendField}${targetId ? ` (${targetId})` : ''}.`),
          lapse,
        });
      } else {
        moves.push(numberedStageSignoffMove(dir, targetStage, effectiveStage, {
          role: 'human',
          field: amendField,
          awaits: awaitTarget,
          command: null,
          act: `numbered stage ${targetStage} approval lapsed (${lapsedApproval.path}, lapsed by ${amendField}${targetId ? ` (${targetId})` : ''}); use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)`,
          lapse,
        }));
      }
    }
    for (const { move, stepId, reason } of amendmentStepMoves(context, amendment, currentStepResets, postOutputRecorded)) {
      addAwait(move.awaits);
      moves.push({ ...move, lapse: {
        code: 'AMENDED_STEP',
        source_field: amendField,
        target_field: `plan.steps[${stepId}]`,
        ...(targetId ? { amendment_id: targetId } : {}),
        message: reason,
      } });
    }
  }
  return { recordedLapseTargets, stageHasPendingOptions, hasLiveStageSignoff, addCurrentReviewSignoff, postOutputRecorded };
}

export type LapseState = ReturnType<typeof deriveLapses>;
