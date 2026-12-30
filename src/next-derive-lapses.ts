import { derivedStepKind } from './derived-plan.ts';
import { pendingInterviewOptions } from './choices.ts';
import { checkpointEnabled, checkpointRequired } from './plan-history.ts';
import { isCurrentProject } from './current.ts';
import { currentAdvanceOutputFinding, isPublishAdvanceStage } from './job-advance.ts';
import { activeCurrentSignoffTargetPath, asArray, collectSignoffs, isObject } from './check.ts';
import { amendedAnswerId, amendmentLapsedSteps, collectAmendments, historicalStepAmendments, liveRecordedSignoff } from './amend.ts';
import { correctionApprovalFindings } from './corrections.ts';
import { shellWord } from './job-acts.ts';
import { Refusal } from './refusal.ts';
import { reopenLapseWarnings } from './reopen-lapses.ts';
import { liveSignoff } from './reopen.ts';
import { SIGNOFF_TARGET_KINDS } from './review-act.ts';
import { selectSignoffTarget } from './signoff-target.ts';
import { nextStepStatus } from './stage-progress.ts';
import { PAUSED_STAGE, stageIndex, stageOfStep } from './stages.ts';
import type { JsonObject } from './templates.ts';
import type { NextLapse, NextMove, NextReviewAct } from './next.ts';
import { OWNER_CHAT_COMMAND_FLAGS, numberedVerdictUnavailable } from './next-layers-parts.ts';
import { postAnswerNewerThan } from './next-derive-questions.ts';
import { candidateStepStatus } from './next-derive-plans.ts';
import type { DerivationContext, StageWork } from './next-derive-context.ts';

export function currentReviewKind(stage: 'rig-review' | 'direction-review'): 'rig' | 'direction' {
  return stage === 'rig-review' ? 'rig' : 'direction';
}

function currentReviewOutput(dir: string, project: JsonObject, stage: 'rig-review' | 'direction-review'): boolean {
  try { return selectSignoffTarget(dir, project, stage) !== undefined; }
  catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return false;
  }
}

export function ownerChatSignoffCommand(dir: string, project: JsonObject, act: NextReviewAct, writer: string): string | undefined {
  if (act.kind !== 'signoff') return;
  if (isCurrentProject(project) && isPublishAdvanceStage(act.stage)) {
    if (!currentReviewOutput(dir, project, act.stage) || correctionApprovalFindings(project, act.stage).length > 0) return;
    return `rig-create ${writer} ${shellWord(dir)} ${OWNER_CHAT_COMMAND_FLAGS}`;
  }
  if (['interview', 'plan-approved', 'rigging-interview', 'post-interview'].includes(act.stage)) {
    return `rig-create ${writer} ${shellWord(dir)} ${OWNER_CHAT_COMMAND_FLAGS}`;
  }
}

export function numberedStageSignoffMove(dir: string, stage: string, effectiveStage: string, move: NextMove): NextMove {
  if (stage !== effectiveStage || move.unanswered_by_record
    || !['interview', 'plan-approved', 'rigging-interview', 'post-interview'].includes(stage)) return move;
  return { ...move, command: `rig-create signoff ${stage} ${shellWord(dir)} ${OWNER_CHAT_COMMAND_FLAGS}`,
    act: 'Relay the owner chat signoff with exact words, owner date and relay identity.' };
}

export function deriveLapses(context: DerivationContext, work: StageWork) {
  const { dir, project, report, now, steps, currentPath, allItems, stage, effectiveStage,
    numberedReadOnly, stageItems, needsQuestion, parsedVersions, reopens } = context;
  const { moves, addAwait, hasStaleApprovalStep } = work;
  const recordedLapseTargets = new Set<string>();
  const stageHasPendingOptions = stageItems.some(item => needsQuestion(item) && pendingInterviewOptions(item));
  const withdrawnCheckpoint = (id: string): boolean => steps.some(step => step.id === id
    && checkpointEnabled(step) && !checkpointRequired(project, step, now));

  const rawSignoffs = asArray(project.signoffs).filter(isObject);
  const rawReopens = asArray(project.reopens).filter(isObject);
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
  const isHistoryVersion = (n: number, kind?: 'rig' | 'post'): boolean => {
    const entry = kind === 'rig'
      ? parsedVersions.rigs.find(r => r.n === n)
      : kind === 'post'
        ? parsedVersions.posts.find(p => p.n === n)
        : parsedVersions.rigs.find(r => r.n === n) ?? parsedVersions.posts.find(p => p.n === n);
    return entry !== undefined && !entry.live;
  };
  const hasHistorySignoffTarget = (targetStage: string, signoffEntry: JsonObject | undefined): boolean => {
    const kind = SIGNOFF_TARGET_KINDS[targetStage];
    if (kind === undefined) return false;
    const targetVersion = isObject(signoffEntry?.target) && typeof signoffEntry.target.version === 'number'
      ? signoffEntry.target.version
      : undefined;
    if (targetVersion !== undefined) return isHistoryVersion(targetVersion, kind);
    const pool = kind === 'rig' ? parsedVersions.rigs : parsedVersions.posts;
    const signedAt = Date.parse(String(signoffEntry?.at ?? ''));
    const candidates = Number.isFinite(signedAt)
      ? pool.filter(v => Date.parse(String(v.at ?? '')) <= signedAt)
      : pool;
    return candidates.length > 0 && candidates.every(v => !v.live);
  };
  for (const warning of reopenLapseWarnings(project)) {
    const reopenMatch = /\(reopens\[(\d+)\]\)/.exec(warning.message);
    const reopenIdx = reopenMatch ? Number(reopenMatch[1]) : Math.max(0, rawReopens.length - 1);
    const reopenEntry = rawReopens[reopenIdx];
    const reopenId = typeof reopenEntry?.id === 'string' ? reopenEntry.id : undefined;
    const reopenField = `reopens[${reopenIdx}]`;

    if (warning.code === 'REOPEN_SIGNOFF_LAPSED') {
      const signoffMatch = /^signoffs\[(\d+)\]$/.exec(warning.path);
      const signoffEntry = signoffMatch ? rawSignoffs[Number(signoffMatch[1])] : undefined;
      const lapsedStage = typeof signoffEntry?.stage === 'string' ? signoffEntry.stage : effectiveStage;
      const checkpoint = typeof signoffEntry?.checkpoint === 'string' ? signoffEntry.checkpoint : null;
      if (currentPath) continue;
      if (hasStaleApprovalStep(lapsedStage, checkpoint)) continue;
      if (checkpoint !== null && withdrawnCheckpoint(checkpoint)) continue;
      if (checkpoint === null && lapsedStage === effectiveStage && stageHasPendingOptions) continue;
      if (!numberedReadOnly && checkpoint === null && isPublishAdvanceStage(lapsedStage)) {
        addCurrentReviewSignoff(lapsedStage, reopenField, { code: warning.code, source_field: reopenField,
          target_field: warning.path, ...(reopenId ? { reopen_id: reopenId } : {}), message: warning.message });
        continue;
      }
      if (checkpoint === null && hasHistorySignoffTarget(lapsedStage, signoffEntry)) continue;
      const awaitTarget = checkpoint
        ? `signoffs[checkpoint=${checkpoint}]`
        : `signoffs[stage=${lapsedStage}]`;
      addAwait(awaitTarget);
      recordedLapseTargets.add(awaitTarget);
      const lapse = {
        code: warning.code,
        source_field: reopenField,
        target_field: warning.path,
        ...(reopenId ? { reopen_id: reopenId } : {}),
        message: warning.message,
      };
      if (checkpoint !== null) {
        moves.push({
          role: 'human',
          field: reopenField,
          awaits: awaitTarget,
          command: null,
          act: `${warning.code}: ${warning.message}`,
          lapse,
        });
      } else if (numberedReadOnly && (lapsedStage === 'parts-review' || lapsedStage in SIGNOFF_TARGET_KINDS)) {
        const detail = `The ${lapsedStage} signoff at ${warning.path} lapsed after ${reopenField}${reopenId ? ` (${reopenId})` : ''} (${warning.code}).`;
        moves.push({
          ...numberedVerdictUnavailable(reopenField, awaitTarget, detail),
          lapse: { ...lapse, message: detail },
        });
      } else {
        moves.push(numberedStageSignoffMove(dir, lapsedStage, effectiveStage, {
          role: 'human',
          field: reopenField,
          awaits: awaitTarget,
          command: null,
          act: `numbered stage ${lapsedStage} approval lapsed (${warning.path}, lapsed by ${reopenField}${reopenId ? ` ${reopenId}` : ''}: ${warning.code}); use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)`,
          lapse,
        }));
      }
    } else if (numberedReadOnly && warning.code === 'REOPEN_VERDICT_LAPSED') {
      const vMatch = /^versions\[v(\d+)\]\.verdicts\[(\d+)\]$/.exec(warning.path);
      const n = vMatch ? Number(vMatch[1]) : 1;
      if (isHistoryVersion(n)) continue;
      const versionEntry = asArray(project.versions)
        .filter(isObject)
        .find(v => v.n === n);
      const verdictIdx = vMatch ? Number(vMatch[2]) : 0;
      const verdictEntry = isObject(versionEntry)
        ? asArray(versionEntry.verdicts).filter(isObject)[verdictIdx]
        : undefined;
      const reviewStage =
        typeof verdictEntry?.review === 'string'
          ? verdictEntry.review
          : versionEntry?.kind === 'post'
            ? 'direction-review'
            : 'rig-review';
      const awaitTarget = `versions[n=${n}].verdicts[review=${reviewStage}]`;
      addAwait(awaitTarget);
      recordedLapseTargets.add(awaitTarget);
      const detail = `The ${reviewStage} verdict at ${warning.path} lapsed after ${reopenField}${reopenId ? ` (${reopenId})` : ''} (${warning.code}).`;
      moves.push({
        ...numberedVerdictUnavailable(reopenField, awaitTarget, detail),
        lapse: {
          code: warning.code,
          source_field: reopenField,
          target_field: warning.path,
          ...(reopenId ? { reopen_id: reopenId } : {}),
          message: detail,
        },
      });
    }
  }

  const postOutputRecorded = (): boolean => {
    if (numberedReadOnly) return true;
    const direction = isObject(project.current) ? project.current.direction : undefined;
    if (!isObject(direction)) return false;
    const at = Date.parse(String(direction.at));
    return liveSignoff(reopens, 'post', at) && !(Number.isFinite(at) && postAnswerNewerThan(allItems, at))
      && currentAdvanceOutputFinding(dir, project, 'direction-review', report) === undefined;
  };
  const currentStepResets = new Map<string, { step: JsonObject; answerReset: boolean }[]>();
  if (currentPath && stage !== PAUSED_STAGE && report.amendments?.length) {
    const amendments = collectAmendments(project, []);
    for (const step of steps) {
      if (step.status === 'done' || derivedStepKind(project, step)) continue;
      const resets = historicalStepAmendments(project, step, amendments);
      const reset = resets[0];
      if (!reset) continue;
      const path = `amendments[${reset.index}]`;
      const rows = currentStepResets.get(path) ?? [];
      rows.push({ step, answerReset: resets.some(amendment => amendment.target.kind === 'interview-answer') });
      currentStepResets.set(path, rows);
    }
  }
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
      const signoffMatch = /^signoffs\[(\d+)\]$/.exec(lapsedApproval.path);
      const signoffEntry = signoffMatch ? rawSignoffs[Number(signoffMatch[1])] : undefined;
      if (checkpoint === null && hasHistorySignoffTarget(targetStage, signoffEntry)) continue;
      if (vMatch) {
        const versionEntry = asArray(project.versions).filter(isObject)[Number(vMatch[1])];
        const n = typeof versionEntry?.n === 'number' ? versionEntry.n : null;
        if (n !== null && isHistoryVersion(n)) continue;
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
      } else if (numberedReadOnly && (targetStage === 'parts-review' || targetStage in SIGNOFF_TARGET_KINDS)) {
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
    const interviewAnswer = amendment.target.kind === 'interview-answer' ? amendedAnswerId(amendment.target) : undefined;
    if (!currentPath && interviewAnswer === undefined) continue;
    const resetSteps = currentPath ? currentStepResets.get(amendField) ?? []
      : amendmentLapsedSteps(project, amendment.target).map(step => ({ step, answerReset: true }));
    for (const { step, answerReset } of resetSteps) {
      const stepId = String(step.id);
      const stepStage = stageOfStep(step.phase as 'rig' | 'post', stepId);
      if (step.status === 'done' || stepStage === effectiveStage) continue;
      // Step bars and the effective phase share the historical execution order.
      if (currentPath && stageIndex(stepStage) >= stageIndex(effectiveStage)) continue;
      const awaitTarget = `plan.steps[${stepId}].status`;
      const reason = interviewAnswer === undefined ? `reset by ${amendField}${targetId ? ` (${targetId})` : ''}` : `rests on ${interviewAnswer}`;
      const currentStatus = String(step.status ?? 'pending');
      const nextStatus = currentPath ? nextStepStatus(currentStatus) : undefined;
      if (currentPath && (nextStatus === undefined || (stepStage === 'post' && nextStatus === 'done' && !postOutputRecorded()))) continue;
      const command = nextStatus === undefined ? null : candidateStepStatus(dir, project, stepId, nextStatus, now);
      if (currentPath && command === null) continue;
      addAwait(awaitTarget);
      moves.push({
        role: 'agent',
        field: answerReset ? amendField : awaitTarget,
        awaits: awaitTarget,
        command,
        act: nextStatus === undefined
          ? `redo plan.steps[${stepId}] at ${stepStage}; ${interviewAnswer === undefined ? reason : `it ${reason}, changed by ${amendField}`}`
          : `advance ${awaitTarget} from ${currentStatus} to ${nextStatus}; ${reason}`,
        lapse: {
          code: 'AMENDED_STEP',
          source_field: amendField,
          target_field: `plan.steps[${stepId}]`,
          ...(targetId ? { amendment_id: targetId } : {}),
          message: reason,
        },
      });
    }
  }
  return { recordedLapseTargets, stageHasPendingOptions, hasLiveStageSignoff, addCurrentReviewSignoff, postOutputRecorded };
}

export type LapseState = ReturnType<typeof deriveLapses>;
