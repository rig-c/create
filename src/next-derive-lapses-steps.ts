import { amendedAnswerId, amendmentLapsedSteps, collectAmendments, historicalStepAmendments, type AmendmentSummary } from './amend.ts';
import { derivedStepKind } from './derived-plan.ts';
import { nextStepStatus } from './stage-progress.ts';
import { PAUSED_STAGE, stageIndex, stageOfStep } from './stages.ts';
import type { JsonObject } from './templates.ts';
import type { NextMove } from './next-report.ts';
import type { CheckReport } from './check-context.ts';
import { candidateStepStatus } from './next-derive-plans.ts';

type StepResets = Map<string, { step: JsonObject; answerReset: boolean }[]>;

interface StepResetContext {
  project: JsonObject;
  report: CheckReport;
  steps: JsonObject[];
  stage: string;
  currentPath: boolean;
}

export function collectCurrentStepResets(context: StepResetContext): StepResets {
  const { project, report, steps, stage, currentPath } = context;
  const currentStepResets: StepResets = new Map();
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
  return currentStepResets;
}

interface StepMoveContext {
  dir: string;
  project: JsonObject;
  now: number;
  effectiveStage: string;
  currentPath: boolean;
}

export function amendmentStepMoves(context: StepMoveContext, amendment: AmendmentSummary, currentStepResets: StepResets,
  postOutputRecorded: () => boolean): { move: NextMove; stepId: string; reason: string }[] {
  const { dir, project, now, effectiveStage, currentPath } = context;
  const amendField = amendment.path;
  const targetId = typeof amendment.target.id === 'string' ? amendment.target.id : undefined;
  const interviewAnswer = amendment.target.kind === 'interview-answer' ? amendedAnswerId(amendment.target) : undefined;
  if (!currentPath && interviewAnswer === undefined) return [];
  const resetSteps = currentPath ? currentStepResets.get(amendField) ?? []
    : amendmentLapsedSteps(project, amendment.target).map(step => ({ step, answerReset: true }));
  const moves: { move: NextMove; stepId: string; reason: string }[] = [];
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
    moves.push({ stepId, reason, move: {
      role: 'agent',
      field: answerReset ? amendField : awaitTarget,
      awaits: awaitTarget,
      command,
      act: nextStatus === undefined
        ? `redo plan.steps[${stepId}] at ${stepStage}; ${interviewAnswer === undefined ? reason : `it ${reason}, changed by ${amendField}`}`
        : `advance ${awaitTarget} from ${currentStatus} to ${nextStatus}; ${reason}`,
    } });
  }
  return moves;
}
