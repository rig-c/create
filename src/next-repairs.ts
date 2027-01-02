import { completedPlanStepNeedsAmendment, planStepCompleted } from './plan-history.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { asArray, isObject, type CheckReport } from './check-context.ts';
import { shellWord } from './job-acts.ts';
import { completedPlanRepairCommand } from './plan-answer-repairs.ts';
import { PAUSED_STAGE, stepCoveredByApproval } from './stages.ts';
import { CURRENT_SCENE_PATH } from './scene.ts';
import type { NextMove, NextReport } from './next-report.ts';
import type { NextProjectState } from './next-project-state.ts';

function moveNeedsJobHost(move: NextMove): boolean {
  return move.command?.startsWith('rig-create job ') === true || move.command?.includes(' --from-review') === true;
}

function ownerLanguageMove(dir: string, report: CheckReport): NextMove | undefined {
  const finding = report.warnings.find(
    warning => warning.code === 'OWNER_LANGUAGE_MISSING' || warning.code === 'OWNER_LANGUAGE_INVALID',
  );
  if (!finding) return undefined;
  const status = finding.code === 'OWNER_LANGUAGE_INVALID'
    ? 'owner.language is invalid'
    : 'owner.language is undeclared';
  return {
    role: 'agent',
    field: 'owner.language',
    awaits: 'owner.language',
    command: `rig-create owner-language set '<tag>' ${shellWord(dir)}`,
    act: `${status} (${finding.code}): ask the owner through the relayed chat for their language tag (such as ko or en-US), then declare it with owner-language set before opening Review`,
  };
}

export function withPlanRepairs(state: NextProjectState, next: NextReport,
  blocksOutputMoves: boolean | undefined, routedAnswerCommentPath: RegExp): NextReport {
  const { dir, report, project, now, currentPath, steps, staleSteps, answerRepairs } = state;
  const languageMove = next.stage !== PAUSED_STAGE && !next.accepted
    && (!blocksOutputMoves || next.moves.length > 0 || staleSteps.length > 0)
    ? ownerLanguageMove(dir, report)
    : undefined;
  if (languageMove) {
    const jobIndex = next.moves.findIndex(moveNeedsJobHost);
    const moves = jobIndex >= 0
      ? [...next.moves.slice(0, jobIndex), languageMove, ...next.moves.slice(jobIndex)]
      : [...next.moves, languageMove];
    const awaits = next.awaits.includes(languageMove.awaits)
      ? next.awaits
      : jobIndex >= 0
        ? [languageMove.awaits, ...next.awaits]
        : [...next.awaits, languageMove.awaits];
    next = { ...next, awaits, moves };
  }
  const supersededPaths = new Set(answerRepairs.map(repair => repair.path));
  if (answerRepairs.length > 0) {
    const blocked = new Set([CURRENT_SCENE_PATH, CURRENT_DIRECTION_PATH, 'current.direction',
      ...answerRepairs.map(repair => `${repair.path}.status`)]);
    if (steps.some(step => supersededPaths.has(`plan.steps[${String(step.id)}]`)
      && stepCoveredByApproval(project, step, next.effective_stage))) blocked.add('plan.steps');
    const moves = next.moves.filter(move => !blocked.has(move.field) && !blocked.has(move.awaits));
    const awaits = next.awaits.filter(target => !blocked.has(target) || moves.some(move => move.awaits === target));
    next = { ...next, moves, awaits };
  }
  const answerRepairMoves = answerRepairs.map(({ path, command, message }): NextMove => ({
    role: 'agent', field: path, awaits: path, command, act: message,
  }));
  // Every stage shows the repairs. Approval gating uses only the steps that approval covers.
  const revisionMoves = staleSteps.filter(({ finding }) => !supersededPaths.has(finding.path)).map(({ finding, step }): NextMove => {
    if (planStepCompleted(project, step)) {
      const needsAmendment = !currentPath && completedPlanStepNeedsAmendment(project, step, now);
      const command = needsAmendment ? null : completedPlanRepairCommand(step, dir, { placeholderText: currentPath });
      return { role: needsAmendment ? 'human' : 'agent', field: finding.path, awaits: finding.path, command,
        act: `${finding.message}. Retain the completed definition and its execution history in plan.replaced.`
          + (command === null ? '' : currentPath
            ? ' Before executing the shown plan replace command, replace the --does, --produces and --bar placeholders for the recorded answer.'
            : ' Before executing the shown plan replace command, review the replacement definition against the recorded answer and update any fields that need to change.') };
    }
    const id = String(step.id);
    return { role: 'agent', field: finding.path, awaits: finding.path,
      command: `rig-create plan revise ${shellWord(id)} ${shellWord(dir)} --by agent --reason '<why this step fits the recorded answer>'`,
      act: `Review ${finding.path} against the recorded answer and update any fields that need to change before requesting approval.` };
  });
  const receipts = asArray(project.review_acts);
  const commentMoves = report.warnings.flatMap((warning): NextMove[] => {
    if (warning.code !== 'REVIEW_ANSWER_COMMENT_ROUTED') return [];
    const match = routedAnswerCommentPath.exec(warning.path);
    if (match === null) return [];
    const receipt = receipts[Number(match[1])];
    if (!isObject(receipt) || receipt.kind !== 'interview-picks' || !isObject(receipt.feedback_route)
      || typeof receipt.jobId !== 'string' || typeof receipt.actId !== 'string'
      || typeof receipt.feedback_route.question !== 'string') return [];
    const { question } = receipt.feedback_route;
    const comment = asArray(receipt.feedback_route.comments)[Number(match[2])];
    if (!isObject(comment) || typeof comment.order !== 'number') return [];
    const source = `--job ${shellWord(receipt.jobId)} --act ${shellWord(receipt.actId)} --order ${comment.order}`;
    return [{
      role: 'agent', field: warning.path, awaits: warning.path,
      command: `rig-create interview-answer ${shellWord(question)} ${shellWord(dir)} --close-comment ${source} --by agent --reason-file '<file>'`,
      act: 'Replace <file> with your explanation. Add --resolved-by-answer <question> if a later completed answer or guide resolves the comment.',
    }];
  });
  const repairs = [...answerRepairMoves, ...revisionMoves];
  const awaits = [...new Set([...repairs.map(move => move.awaits), ...next.awaits, ...commentMoves.map(move => move.awaits)])];
  return repairs.length === 0 && commentMoves.length === 0 ? next : {
    ...next,
    awaits,
    moves: [...repairs, ...next.moves, ...commentMoves],
  };
}
