import { postRebuildWarning } from './post-rebuild.ts';
import { pendingInterviewOptions } from './choices.ts';
import { existsSync } from './check-reads.ts';
import { outputRoot, sha256, stagedRigPartsMembership } from './current.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { join } from 'node:path';
import { answered } from './check-interview.ts';
import { locateCheckSource } from './check-project-input.ts';
import { beginJobProgress } from './job-writer.ts';
import { projectCommandRenderer } from './project-command.ts';
import { collectionDirOf } from './pins-check.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { PAUSED_STAGE, stageIndex } from './stages.ts';
import {
  BUILD_ADVICE, type BuildMove, DIRECTION_INTENT_PATH, adoptedDirectionInputProblem, canOfferCompositionWriter,
  currentBuildMove, currentOpenCommand, currentPartsSnapshotMove, currentPostOutputMove, directionIntentCommand,
  hasStagedBuildCheck, partsPublicationMoves, rigBuildConfig, rigPartsMembershipMoves,
} from './next-layers-parts.ts';
import { currentOutputMove, stagedMotionRigStatus, withStaleOutputs } from './next-stale.ts';
import {
  adoptionMove, deriveNextProject, directionCommentFields, interviewPlanMoves, interviewQuestionMoves, pendingComposeOther,
  pendingCompositionPlacement, postAnswerNewerThan, runnableNextMoves, stepPlanChatMove, withReplacedRigPostAnswers,
} from './next-derive.ts';
import { NEXT_SCHEMA, type NextReport } from './next-report.ts';
import { ROUTED_ANSWER_COMMENT_PATH, formatNext, withRunnableNextCommands } from './next-format.ts';
import { withStandingReviewComments, visibleSwayRepair, withVisibleSwayRemedies, acceptedHasMove } from './next-review.ts';
import { nextProjectState } from './next-project-state.ts';
import { withOpenDirectionFeedback } from './next-direction-feedback.ts';
import { withPlanRepairs } from './next-repairs.ts';
import { withProjectRecovery } from './next-recovery.ts';
import { nextCollection } from './next-collection-report.ts';
import { readCheckedNextProject, resolveNextDirectory } from './next-project-input.ts';
import { projectOutputMoves } from './next-output-moves.ts';
import { withPartsMembership } from './next-membership-moves.ts';
import { finishProjectReport, withPendingQuestions } from './next-project-guidance.ts';
import { remedyForFinding } from './next-remedies.ts';

export { NEXT_SCHEMA, NEXT_HELP, type NextRole, type NextRefusal, type NextCollectionRefusal, type NextCollectionMember, type NextCollectionReport, type NextReviewAct, type NextLapse, type NextMove, type NextReport } from './next-report.ts';
export { formatNext } from './next-format.ts';
export { nextCollection } from './next-collection-report.ts';
export { remedyForFinding } from './next-remedies.ts';

function parseArgs(args: string[]): { dir: string; json: boolean } {
  const positional: string[] = [];
  let json = false;
  for (const arg of args) {
    if (arg === '--json') json = true;
    else if (arg.startsWith('-')) {
      refuse('NEXT_USAGE', `next: unsupported ${arg}; usage: rig-create next [<project dir>] [--json]`, USAGE_EXIT);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length > 1) {
    refuse('NEXT_USAGE', 'next: expected at most one project directory; usage: rig-create next [<project dir>] [--json]', USAGE_EXIT);
  }
  return { dir: resolveNextDirectory(positional[0] ?? process.cwd()), json };
}

export function nextProject(projectDirArg: string, now: number = Date.now(), onGeneratorProvenance?: (notice: string) => void): NextReport {
  const input = readCheckedNextProject(projectDirArg, now, onGeneratorProvenance);
  const result = projectNextReport(input, now);
  input.assertUnchanged();
  return result;
}

function projectNextReport(input: ReturnType<typeof readCheckedNextProject>, now: number): NextReport {
  const { dir, project, projectBytes, report } = input;
  const checked = report.warnings.filter(warning => warning.code.startsWith('VISIBLE_SWAY_'));
  return withVisibleSwayRemedies(projectNext(input, now), checked,
    finding => visibleSwayRepair(dir, project, sha256(projectBytes), finding, now));
}

function projectNext(input: ReturnType<typeof readCheckedNextProject>, now: number): NextReport {
  const { dir, project, report, flattenedPainting, layerInputPaths, partsDisplayNotice, partsMembership } = input;
  const stagedRig = `${outputRoot('rig')}.next`;
  const stagedMembership = hasStagedBuildCheck(dir, 'rig', stagedRig, now)
    ? stagedRigPartsMembership(dir, project, now) : undefined;
  const state = nextProjectState(dir, project, report, now);
  const { steps, staleSteps, collection, currentPath, allItems, compositionReady, openDirectionVerdicts, needsPost,
    rebuiltMotion, rebuild } = state;
  const { blocksOutputMoves, ...derived } = deriveNextProject(dir, project, report, now, steps, staleSteps, currentPath,
    collection, allItems, compositionReady, { flattenedPainting, layerInputPaths }, { NEXT_SCHEMA, remedyForFinding });
  const composition = allItems.find(item => item.id === 'post_composition' && !pendingInterviewOptions(item));
  const { next: outputs, tiledIntent } = projectOutputMoves(state, derived, blocksOutputMoves, flattenedPainting, composition, {
    currentOutputMove, stagedMotionRigStatus, withStaleOutputs, adoptedDirectionInputProblem, currentBuildMove,
    currentPostOutputMove, rigBuildConfig, adoptionMove, directionCommentFields, postAnswerNewerThan,
  });
  let next = withOpenDirectionFeedback(dir, outputs, openDirectionVerdicts);
  if (currentPath && next.stage !== PAUSED_STAGE && !next.accepted
    && stageIndex(next.effective_stage) >= stageIndex('post') && needsPost) {
    const postItems = allItems.filter(item => item.kind === 'post' && answered(item.state));
    const plan = interviewPlanMoves(dir, project, postItems, next.effective_stage, steps, currentPath, true);
    if (plan.moves.length > 0) {
      const moves = next.moves.filter(move => !move.command?.startsWith('rig-create direction write '));
      const awaits = next.awaits.filter(target => target !== CURRENT_DIRECTION_PATH || moves.some(move => move.awaits === target));
      next = { ...next, awaits: [...new Set(['plan.steps', ...awaits])], moves: [...plan.moves, ...moves] };
    }
  }
  // Close amended motion work once its fresh output is recorded, before
  // proposing the direction work that consumes it.
  const motionStep = rebuiltMotion && next.moves.find(move => move.awaits === 'plan.steps[motion].status'
    && move.command?.startsWith('rig-create step-status '));
  if (motionStep) next = { ...next, moves: [motionStep, ...next.moves.filter(move => move !== motionStep)] };
  const combined = withPlanRepairs(state, next, blocksOutputMoves, ROUTED_ANSWER_COMMENT_PATH);
  let result = withProjectRecovery(state, combined);
  if (tiledIntent?.repair && (!canOfferCompositionWriter(project, composition, rebuild) || existsSync(join(dir, DIRECTION_INTENT_PATH)))) {
    const command = directionIntentCommand(dir);
    if (!result.moves.some(move => move.command === command)) {
      result = { ...result, direction_intent_follow_up: { command, act: tiledIntent.repair } };
    }
  }
  if (rebuild) {
    if (project.stage === 'motion') {
      const warning = postRebuildWarning(rebuild);
      if (warning) result = { ...result, warnings: [...(result.warnings ?? []), warning] };
    } else {
      rebuild.green &&= result.moves.some(move => move.command?.startsWith('rig-create record direction '));
      result = withReplacedRigPostAnswers(dir, project, allItems, result, now, rebuild, compositionReady);
    }
  }
  result = withPartsMembership(state, result, stagedRig, stagedMembership, partsMembership, flattenedPainting, {
    currentOpenCommand, currentPartsSnapshotMove, partsPublicationMoves, rigPartsMembershipMoves,
  });
  result = withPendingQuestions(state, result, partsDisplayNotice, {
    interviewQuestionMoves, pendingComposeOther, pendingCompositionPlacement, runnableNextMoves,
  });
  return finishProjectReport(state, result, {
    stepPlanChatMove,
    expandBuildAdvice: moves => moves.flatMap(({ [BUILD_ADVICE]: advice, ...move }: BuildMove) => advice ? [...advice, move] : [move]),
  });
}

function projectCommandReport(dir: string, now: number, onGeneratorProvenance: (notice: string) => void) {
  const input = readCheckedNextProject(dir, now, onGeneratorProvenance);
  const raw = acceptedHasMove(withStandingReviewComments(dir, projectNextReport(input, now)));
  return { raw, assertUnchanged: input.assertUnchanged };
}

export function nextCommand(args: string[], now: number = Date.now()): { stdout: string; stderr?: string; exit: number } {
  const { dir, json } = parseArgs(args);
  const collection = collectionDirOf(dir);
  // A dangling project.json is still a project entry and must reach check's refusal.
  const project = collection === dir ? locateCheckSource(dir) : undefined;
  const collectionDir = project && (!('failure' in project) || project.failure.code !== 'PROJECT_JSON_MISSING')
    ? null : collection;
  const progress = collectionDir === null ? beginJobProgress(dir, 'other', 'Resolving the next project actions') : undefined;
  const diagnostics: string[] = [];
  const { raw, assertUnchanged } = collectionDir === null
    ? projectCommandReport(dir, now, notice => diagnostics.push(notice))
    : { raw: nextCollection(collectionDir), assertUnchanged: undefined };
  const render = projectCommandRenderer(collectionDir ?? dir);
  const report = withRunnableNextCommands(raw, render);
  progress?.('Next project actions ready');
  const gitWarning = json && 'warnings' in report
    ? report.warnings?.find(warning => warning.code === 'PROJECT_COMMIT_FAILED') : undefined;
  if (gitWarning) diagnostics.push(`rig-create: WARN ${gitWarning.code}: ${gitWarning.message}`);
  const stdout = json ? JSON.stringify(report, null, 2) : formatNext(report, render, dir);
  assertUnchanged?.();
  return { stdout, ...(diagnostics.length ? { stderr: diagnostics.join('\n') } : {}), exit: 0 };
}
