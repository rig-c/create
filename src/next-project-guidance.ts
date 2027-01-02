import { FRAMING_DECISION_MISSING, pendingInterviewOptionsPath } from './choices.ts';
import { isObject, type Finding, type Item } from './check-context.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { shellWord } from './job-acts.ts';
import { Refusal } from './refusal.ts';
import { handoff } from './review-handoff.ts';
import { PLAN_STEPS, PAUSED_STAGE, type PlanStep } from './stages.ts';
import { CURRENT_POST_QUESTION } from './waypoints.ts';
import { CURRENT_SCENE_PATH } from './scene.ts';
import type { JsonObject } from './templates.ts';
import { type NextMove, type NextReport } from './next-report.ts';
import { type NextProjectState } from './next-project-state.ts';
import { remedyForFinding } from './next-remedies.ts';

interface PendingQuestionReaders {
  interviewQuestionMoves(dir: string, items: Item[], stage: string): NextMove[];
  pendingComposeOther(dir: string, item: Item): boolean;
  pendingCompositionPlacement(dir: string, project: JsonObject, item: Item, now: number): NextMove | undefined;
  runnableNextMoves(dir: string, project: JsonObject, stage: string, moves: NextMove[]): NextMove[];
}

interface ReportMoveReaders {
  stepPlanChatMove(dir: string, project: JsonObject, step: PlanStep, report: NextProjectState['report']): NextMove | undefined;
  expandBuildAdvice(moves: NextMove[]): NextMove[];
}

export function withPendingQuestions(state: NextProjectState, result: NextReport, partsDisplayNotice: Finding | undefined,
  readers: PendingQuestionReaders): NextReport {
  const { interviewQuestionMoves, pendingComposeOther, pendingCompositionPlacement, runnableNextMoves } = readers;
  const { dir, project, report, now, currentPath, allItems } = state;
  const pinMismatch = report.warnings.find(warning => warning.code === 'CREATE_PIN_MISMATCH');
  if (pinMismatch) result = { ...result, warnings: [...(result.warnings ?? []), pinMismatch] };
  const framingDecisions = report.warnings.filter(finding => finding.code === FRAMING_DECISION_MISSING);
  if (framingDecisions.length > 0) {
    // A recorded Auto pick can be completed while another refusal blocks the interview moves.
    const itemsAwaitingDecision = allItems.filter(item => framingDecisions.some(finding => finding.path === `${item.path}.agent_decision`));
    const moves = result.stage === PAUSED_STAGE ? [] : interviewQuestionMoves(dir, itemsAwaitingDecision, 'interview')
      .filter(move => !result.moves.some(existing => existing.command === move.command));
    result = { ...result, warnings: [...(result.warnings ?? []), ...framingDecisions],
      moves: [...moves, ...result.moves], awaits: [...new Set([...moves.map(move => move.awaits), ...result.awaits])] };
  }
  if (partsDisplayNotice) result = { ...result, warnings: [...(result.warnings ?? []), partsDisplayNotice] };
  const composeOther = currentPath && result.stage !== PAUSED_STAGE
    ? allItems.find(item => pendingComposeOther(dir, item)) : undefined;
  if (composeOther) {
    const directionFields = new Set([CURRENT_SCENE_PATH, CURRENT_DIRECTION_PATH, 'current.direction']);
    const questions = runnableNextMoves(dir, project, result.effective_stage,
      interviewQuestionMoves(dir, [composeOther], result.effective_stage));
    const questionFields = new Set(questions.map(move => move.field));
    const remaining = result.moves.filter(move => !directionFields.has(move.field) && !questionFields.has(move.field));
    const { direction_intent_follow_up: _prematureIntent, ...rest } = result;
    result = { ...rest, moves: [...questions, ...remaining],
      awaits: [...new Set([...questions.map(move => move.awaits), ...result.awaits.filter(field => !directionFields.has(field))])] };
  }
  const pendingComposition = allItems.find(item => item.kind === 'post' && item.id === CURRENT_POST_QUESTION);
  if (pendingComposition) {
    const field = pendingInterviewOptionsPath(pendingComposition);
    const preview = result.moves.find(move => move.field === field && move.command?.startsWith('rig-create candidate open '));
    const redraft = preview && pendingCompositionPlacement(dir, project, pendingComposition, now);
    if (redraft) result = { ...result, moves: result.moves.flatMap(move =>
      move === preview ? [redraft] : move.field === field && move.awaits === pendingComposition.path ? [] : [move]) };
  }
  return result;
}

export function finishProjectReport(state: NextProjectState, result: NextReport, readers: ReportMoveReaders): NextReport {
  const { dir, project, report, now, currentPath, projectStage, reportStages } = state;
  result = { ...result, ...reportStages };
  if (currentPath && project.stage === 'parts' && project.painting === undefined
    && !(isObject(project.current) && project.current.parts !== undefined)) {
    const move: NextMove = {
      role: 'agent', field: 'painting', awaits: 'painting',
      command: `rig-create input add 'inputs/<painting-file>' ${shellWord(dir)} --origin '<origin>' --painting`,
      act: 'Copy the source painting into inputs/, replace <painting-file> with its filename, and replace <origin> with its actual source.',
    };
    result = { ...result, moves: [move, ...result.moves], awaits: [...new Set(['painting', ...result.awaits])] };
  }
  const hasForwardRoute = result.accepted || result.moves.length || result.awaits.length || result.refusals.length;
  const planStep = currentPath ? PLAN_STEPS.find(step => step === projectStage) : undefined;
  const planChat = planStep && readers.stepPlanChatMove(dir, project, planStep, report);
  if (planChat) result = { ...result, moves: [...result.moves, planChat] };
  result.moves = readers.expandBuildAdvice(result.moves);
  if (hasForwardRoute) {
    if (currentPath && result.accepted && result.refusals.length === 0
      && isObject(project.current) && isObject(project.current.rig)) {
      try {
        handoff(dir, null, now, { includeLiveReviewComments: false });
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        if (error.code === 'OUTPUT_STALE') return result;
        return { ...result, accepted: false,
          refusals: [{ code: error.code, field: 'current.rig', message: error.message, fix: remedyForFinding(error.code, error.message) }] };
      }
      return { ...result, moves: [...result.moves, {
        role: 'agent', field: 'current.rig', awaits: 'current.rig',
        command: `rig-create handoff ${shellWord(dir)} --json`,
        act: 'Cycle complete. Use this read-only handoff at any time to list the accepted rig files and their SHA-256 hashes.',
      }] };
    }
    return result;
  }
  const code = 'NEXT_NO_FORWARD_MOVE';
  const message = `project.json.stage: no move was derived at effective stage ${result.effective_stage}; inspect the checked record and report the missing workflow route`;
  return { ...result, refusals: [{ code, field: 'project.json.stage', message, fix: remedyForFinding(code, message) }] };
}
