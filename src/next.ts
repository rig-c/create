import { postRebuildWarning } from './post-rebuild.ts';
import { FRAMING_DECISION_MISSING, pendingInterviewOptions, pendingInterviewOptionsPath } from './choices.ts';
import { existsSync, readFileSync } from './check-reads.ts';
import { CURRENT_KINDS, hasNumberedOutputs, outputRoot, PLANNED_RIG_PHYSICS_MISSING, PLANNED_RIG_PHYSICS_UNAVAILABLE, RIG_PARTS_MEMBERSHIP_CHANGED, sha256, stagedRigPartsMembership, type CurrentKind, type RigPartsMembership } from './current.ts';
import { motionPlanFactsAt } from './motion-plan.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { currentAdvanceOutputFinding } from './job-advance.ts';
import { optionPublicationStage } from './job-publication.ts';
import { join, resolve } from 'node:path';
import { answered, isObject, PLANNED_MOTION_RENDER_MISSING, type Finding } from './check.ts';
import { shellWord } from './job-acts.ts';
import { beginJobProgress } from './job-writer.ts';
import { projectCommandRenderer } from './project-command.ts';
import { collectionDirOf, inspectCollection } from './pins-check.ts';
import { Refusal, refuse, USAGE_EXIT } from './refusal.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { handoff } from './review.ts';
import { PLAN_STEPS, isProjectStage, PAUSED_STAGE, STAGE_VALUES, stageIndex } from './stages.ts';
import { CURRENT_POST_QUESTION, isRetiredPostQuestion } from './waypoints.ts';
import { CURRENT_SCENE_PATH } from './scene.ts';
import { currentOutputMove, stagedMotionRigStatus, withStaleOutputs } from './next-stale.ts';
import { BUILD_ADVICE, type BuildMove, DIRECTION_INTENT_PATH, adoptedDirectionInputProblem, canOfferCompositionWriter, currentBuildMove, currentOpenCommand, currentPartsSnapshotMove, currentPostOutputMove, directionIntentCommand, hasStagedBuildCheck, partsPublicationMoves, retouchPathExists, rigBuildConfig, rigPartsMembershipMoves, tiledDirectionIntent } from './next-layers-parts.ts';
import { adoptionMove, deriveNextProject, directionCommentFields, interviewPlanMoves, interviewQuestionMoves, pendingComposeOther, pendingCompositionPlacement, postAnswerNewerThan, runnableNextMoves, stepPlanChatMove, withReplacedRigPostAnswers } from './next-derive.ts';
import { NEXT_SCHEMA, type NextCollectionReport, type NextMove, type NextReport } from './next-report.ts';
import { ROUTED_ANSWER_COMMENT_PATH, formatNext, withRunnableNextCommands } from './next-format.ts';
import { withStandingReviewComments, visibleSwayRepair, withVisibleSwayRemedies, acceptedHasMove } from './next-review.ts';
import { memberCommands } from './next-collection.ts';
import { nextProjectState, readNextProject, type NextProjectState } from './next-project-state.ts';
import { directionFeedbackMoves, withDirectionRevision, withOpenDirectionFeedback } from './next-direction-feedback.ts';
import { withPlanRepairs } from './next-repairs.ts';
import { withProjectRecovery } from './next-recovery.ts';

export { NEXT_SCHEMA, NEXT_HELP, type NextRole, type NextRefusal, type NextCollectionRefusal, type NextCollectionMember, type NextCollectionReport, type NextReviewAct, type NextLapse, type NextMove, type NextReport } from './next-report.ts';
export { formatNext } from './next-format.ts';

let cachedRemedies: Map<string, string> | null = null;

function loadCheckRemedies(): Map<string, string> {
  if (cachedRemedies !== null) return cachedRemedies;
  const map = new Map<string, string>();
  try {
    const text = readFileSync(join(import.meta.dir, '../docs/CHECKS.md'), 'utf8');
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('| `')) continue;
      const cells = trimmed
        .split('|')
        .slice(1, -1)
        .map(cell => cell.trim());
      if (cells.length < 2) continue;
      const codeMatch = /^`([A-Z0-9_]+)`$/.exec(cells[0]!);
      if (!codeMatch) continue;
      const code = codeMatch[1]!;
      const remedy = cells[cells.length - 1]!;
      if (!map.has(code) && remedy.length > 0) map.set(code, remedy);
    }
  } catch {
    // Fallback to message remedy extraction if docs/CHECKS.md is unavailable.
  }
  cachedRemedies = map;
  return map;
}

export function remedyForFinding(code: string, message: string): string {
  const fromDoc = loadCheckRemedies().get(code);
  if (fromDoc !== undefined) return fromDoc;
  const semi = message.lastIndexOf('; ');
  return semi >= 0 ? message.slice(semi + 2).trim() : message;
}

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
  return { dir: resolve(positional[0] ?? process.cwd()), json };
}

export function nextCollection(collectionDirArg: string): NextCollectionReport {
  const { report: checked, hasCurrentMembers } = inspectCollection(collectionDirArg);
  const { members, refusals } = memberCommands(checked.collection_dir, checked.members);
  return {
    kind: 'collection',
    collection_dir: checked.collection_dir,
    stage: checked.stage,
    effective_stage: checked.effective_stage,
    refusals: checked.refusals.map(r => ({
      code: r.code,
      path: r.path,
      message: r.message,
      remedy: remedyForFinding(r.code, r.message),
    })).concat(refusals),
    members,
    ...(hasCurrentMembers ? { moves: [{
      role: 'agent' as const, field: 'versions[].pins', awaits: 'collection pin',
      command: `rig-create collection pin ${shellWord(checked.collection_dir)}`,
      act: 'Run after recording and committing the current member rigs and preparing the collection output.',
    }] } : {}),
  };
}

export function nextProject(projectDirArg: string, now: number = Date.now(), onGeneratorProvenance?: (notice: string) => void): NextReport {
  const input = readNextProject(projectDirArg, now, onGeneratorProvenance);
  const { dir, project, projectBytes, report } = input;
  const checked = report.warnings.filter(warning => warning.code.startsWith('VISIBLE_SWAY_'));
  return withVisibleSwayRemedies(projectNext(input, now), checked,
    finding => visibleSwayRepair(dir, project, sha256(projectBytes), finding, now));
}

function projectNext(input: ReturnType<typeof readNextProject>, now: number): NextReport {
  const { dir, project, report, flattenedPainting, layerInputPaths, partsDisplayNotice, partsMembership } = input;
  const stagedRig = `${outputRoot('rig')}.next`;
  const stagedMembership = hasStagedBuildCheck(dir, 'rig', stagedRig, now)
    ? stagedRigPartsMembership(dir, project, now) : undefined;
  const state = nextProjectState(dir, project, report, now);
  const { steps, staleSteps, collection, currentPath, allItems, compositionReady, openDirectionVerdicts, needsPost,
    rebuiltMotion, rebuild } = state;
  const { blocksOutputMoves, ...derived } = deriveNextProject(dir, project, report, now, steps, staleSteps, currentPath,
    collection, allItems, compositionReady, { flattenedPainting, layerInputPaths }, { NEXT_SCHEMA, remedyForFinding });
  const { next: outputs, tiledIntent, composition } = projectOutputMoves(state, derived, blocksOutputMoves, flattenedPainting);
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
  result = withPartsMembership(state, result, stagedRig, stagedMembership, partsMembership, flattenedPainting);
  result = withPendingQuestions(state, result, partsDisplayNotice);
  return finishProjectReport(state, result);
}

function withPendingQuestions(state: NextProjectState, result: NextReport, partsDisplayNotice: Finding | undefined): NextReport {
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

function finishProjectReport(state: NextProjectState, result: NextReport): NextReport {
  const { dir, project, report, now, currentPath, projectStage, reportStages } = state;
  result = { ...result, ...reportStages };
  if (currentPath && project.stage === 'parts' && project.painting === undefined
    && !(isObject(project.current) && project.current.parts !== undefined)) {
    const move: NextMove = {
      role: 'agent', field: 'painting', awaits: 'painting',
      command: `rig-create input add 'inputs/<painting-file>' ${shellWord(dir)} --origin '<origin>' --painting`,
      act: 'Copy the source painting into inputs/, replace <painting-file> with its filename, and replace <origin> with its actual source.',
    };
    result = { ...result, moves: [move, ...result.moves], awaits: ['painting', ...result.awaits] };
  }
  const hasForwardRoute = result.accepted || result.moves.length || result.awaits.length || result.refusals.length;
  const planStep = currentPath ? PLAN_STEPS.find(step => step === projectStage) : undefined;
  const planChat = planStep && stepPlanChatMove(dir, project, planStep, report);
  if (planChat) result = { ...result, moves: [...result.moves, planChat] };
  result.moves = result.moves.flatMap(({ [BUILD_ADVICE]: advice, ...move }: BuildMove) => advice ? [...advice, move] : [move]);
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

function projectOutputMoves(state: NextProjectState, derived: NextReport,
  blocksOutputMoves: boolean | undefined, flattenedPainting: string | undefined) {
  const { dir, project, report, now, currentPath, allItems, openDirectionVerdicts, openComments, canComposeRebuild,
    motionAmendment, rebuiltMotion, needsPost, steps, stale, rebuild, outputFindings, incompleteOutputs, progressWarnings } = state;
  const inPost = currentPath && derived.stage !== PAUSED_STAGE
    && (derived.effective_stage === 'post-interview' || derived.effective_stage === 'post');
  const composition = allItems.find(item => item.id === 'post_composition' && !pendingInterviewOptions(item));
  let tiledIntent = inPost && composition ? tiledDirectionIntent(dir, composition) : undefined;
  let next = derived;
  const current = project.current === undefined && currentPath ? {} : project.current;
  if (blocksOutputMoves || derived.stage === PAUSED_STAGE || !isObject(current)) return { next, tiledIntent, composition };
  const postQuestionsPending = optionPublicationStage(project, derived.effective_stage, now) === 'post-interview'
    && allItems.some(item => item.kind === 'post' && (!currentPath || !isRetiredPostQuestion(item.id)) && pendingInterviewOptions(item));
  const atOrPastPost = stageIndex(derived.effective_stage) >= stageIndex('post');
  const canReviseDirection = atOrPastPost && !postQuestionsPending;
  const directionVerdicts = canReviseDirection ? openDirectionVerdicts.filter(feedback =>
    !feedback.left_open_by_current_direction) : [];
  const feedbackFields = [
    ...directionVerdicts.map(feedback => feedback.verdict),
    ...(canReviseDirection ? directionCommentFields(current.direction, openComments) : []),
  ];
  const reviseDirection = feedbackFields.length > 0;
  const feedback = directionFeedbackMoves(currentOutputMove(dir, 'direction', shellWord), openDirectionVerdicts, canComposeRebuild?.from);
  const { directionRecord, pendingDirection, recordAfterCompose } = feedback;
  const reopens = collectReopens(project, []);
  const direction = current.direction;
  const preCutoffDirection = currentPath && isObject(direction) && !liveSignoff(reopens, 'post', Date.parse(String(direction.at)));
  const rig = isObject(current.rig) ? current.rig : undefined;
  const motion = isObject(current.motion) ? current.motion : undefined;
  const adoptedRig = isObject(rig?.adopted);
  const adoptedInputs = adoptedRig || isObject(motion?.adopted);
  const awaitingAmendedMotion = motionAmendment !== undefined && rebuiltMotion === undefined
    && (project.stage === 'motion' || atOrPastPost || derived.effective_stage === 'post-interview');
  const canRenderAmendedMotion = awaitingAmendedMotion && !stale('parts') && !stale('rig')
    && currentAdvanceOutputFinding(dir, project, 'rig-review', report) === undefined;
  if (awaitingAmendedMotion) tiledIntent = undefined;
  // Any post answer newer than the recorded take supersedes it; the post done gate uses the same rule.
  const supersededPostAnswer = currentPath && isObject(direction)
    && postAnswerNewerThan(allItems, Date.parse(String(direction.at)));
  const needsDirection = direction === undefined || preCutoffDirection || supersededPostAnswer || stale('direction')
    || rebuild !== undefined;
  if (!inPost && composition && canReviseDirection && (needsDirection || reviseDirection)) tiledIntent = tiledDirectionIntent(dir, composition);
  const reviseTiledDirection = tiledIntent !== undefined && (stale('direction') || (inPost && tiledIntent.repair !== undefined));
  const replaceLapsedDirection = preCutoffDirection && needsPost;
  const prepareDirection = reviseDirection || (canReviseDirection
    && (replaceLapsedDirection || (adoptedInputs && needsDirection) || reviseTiledDirection
      || supersededPostAnswer || (rebuild && needsDirection)));
  const hasAdoptionSources = hasNumberedOutputs(project);
  const rigInputConfig = current.rig === undefined && derived.effective_stage === 'rigging'
    && !retouchPathExists(dir, `${outputRoot('rig')}.next`) ? rigBuildConfig(dir, project).path : undefined;
  const repairMotion = [...report.refusals, ...report.warnings].some(finding => finding.code === PLANNED_MOTION_RENDER_MISSING);
  const motionRepairCheck = { warnings: report.warnings,
    refusals: report.refusals.filter(finding => finding.path !== 'current.motion' && !finding.path.startsWith('current.motion.')) };
  const motionWork = currentPath && project.stage === 'motion' && steps.some(step => step.id === 'motion' && step.phase === 'rig');
  const motionAtBoundary = motionWork || (needsPost && (project.stage === 'motion' && derived.effective_stage === 'rig-review'
    || project.stage === 'post-interview' && allItems.every(item => item.kind !== 'post' || answered(item.state) && !pendingInterviewOptions(item))));
  const missing = new Map(CURRENT_KINDS.flatMap<readonly [CurrentKind, { adoption?: NextMove; producer: NextMove; usesAdoptedInputs?: boolean }]>(kind => {
    const node = current[kind];
    if (awaitingAmendedMotion && kind === 'direction') return [];
    if (canRenderAmendedMotion && kind === 'motion') {
      const producer = currentPostOutputMove(dir, project, kind, now);
      return producer ? [[kind, { producer }]] as const : [];
    }
    if (prepareDirection && kind === 'direction') {
      const blocked = stale('parts') || stale('rig') || stale('motion');
      const problem = adoptedInputs && !blocked ? adoptedDirectionInputProblem(dir, project, rig, motion) : undefined;
      const producer = blocked ? pendingDirection
        : problem ? { ...pendingDirection, act: `${problem} ${recordAfterCompose}` }
          : currentPostOutputMove(dir, project, kind, now, directionRecord, adoptedRig, tiledIntent, canComposeRebuild) ?? pendingDirection;
      const adoption = reviseDirection || rebuild || !adoptedInputs ? undefined : adoptionMove(dir, project, kind);
      return [[kind, { adoption, producer, usesAdoptedInputs: adoptedInputs }]] as const;
    }
    if (kind === 'motion' && repairMotion && !stale('rig')
      && currentAdvanceOutputFinding(dir, project, 'rig-review', motionRepairCheck) === undefined) {
      const producer = currentPostOutputMove(dir, project, kind, now);
      if (producer) return [[kind, { producer, usesAdoptedInputs: adoptedRig }]] as const;
    }
    if (node !== undefined && !(kind === 'direction' && preCutoffDirection)) return [];
    let producer: NextMove | undefined;
    if (kind === 'motion' && (reviseDirection || motionAtBoundary)
      && currentAdvanceOutputFinding(dir, project, 'rig-review', report) === undefined) {
      producer = currentPostOutputMove(dir, project, kind, now);
    } else if (kind === 'parts' || kind === 'rig') {
      if (derived.effective_stage === (kind === 'parts' ? 'parts' : 'rigging')
        && !(kind === 'parts' && derived.moves.some(move => move.field === 'plan.steps[seethrough]'))
        && !(kind === 'rig' && derived.moves.some(move => move.command?.endsWith(' --physics-required')))) {
        producer = currentBuildMove(dir, project, kind, now, { flattenedPainting, partsVersion: report.parts?.version });
      }
    } else if (kind === 'motion' && currentPath && needsPost && (derived.effective_stage === 'post-interview' || rebuild)) {
      producer = currentPostOutputMove(dir, project, kind, now);
    } else if (derived.effective_stage === 'post') {
      producer = currentPostOutputMove(dir, project, kind, now, directionRecord, false, tiledIntent, canComposeRebuild);
    }
    // Numbered inventory can fill an absent slot before its producer stage.
    // Replacing a cutoff direction goes through the compose route above.
    if (producer === undefined && hasAdoptionSources && node === undefined) {
      producer = kind === 'direction' ? directionRecord
        : kind === 'motion' && motionPlanFactsAt(project, now) ? currentPostOutputMove(dir, project, kind, now)
          : currentOutputMove(dir, kind, shellWord);
    }
    if (!producer) return [];
    const usesAdoptedInputs = kind === 'motion' && project.stage === 'motion' && motionAtBoundary && adoptedRig
      && currentAdvanceOutputFinding(dir, project, 'rig-review', report) === undefined;
    return [[kind, { adoption: adoptionMove(dir, project, kind), producer, usesAdoptedInputs }]] as const;
  }));
  const deferDirectionReplay = prepareDirection || awaitingAmendedMotion;
  const outputWarnings = deferDirectionReplay
    ? outputFindings.filter(warning => warning.code !== 'OUTPUT_STALE' || warning.path !== pendingDirection.field)
    : outputFindings;
  const physicsRepair = [...report.refusals, ...report.warnings].some(finding =>
    finding.code === PLANNED_RIG_PHYSICS_MISSING || finding.code === PLANNED_RIG_PHYSICS_UNAVAILABLE)
    ? derived.moves.find(move => move.field === 'current.rig') : undefined;
  const staleMotion = stale('motion');
  const rigReady = !stale('parts') && !stale('rig');
  const stampedMotion = staleMotion && rigReady && stagedMotionRigStatus(dir, project) !== undefined;
  const motionMove = staleMotion && (stampedMotion || motionPlanFactsAt(project, now))
    ? (rigReady ? currentPostOutputMove(dir, project, 'motion', now) ?? null : null)
    : undefined;
  next = withStaleOutputs(dir, current, outputWarnings, derived, shellWord, missing, project,
    currentPath && Boolean(report.amendments?.length), now, { rigInputConfig, rigRepair: physicsRepair, motionMove });
  if (incompleteOutputs.size > 0) next = { ...next, accepted: false,
    ...(progressWarnings.length ? { warnings: [...(next.warnings ?? []), ...progressWarnings] } : {}) };
  if (reviseDirection && !awaitingAmendedMotion) next = withDirectionRevision(next, feedbackFields, adoptedInputs, feedback);
  return { next, tiledIntent, composition };
}

function withPartsMembership(state: NextProjectState, result: NextReport, stagedRig: string,
  stagedMembership: RigPartsMembership | undefined, partsMembership: RigPartsMembership | undefined,
  flattenedPainting: string | undefined): NextReport {
  const { dir, project, report, now, currentPath, projectStage, stale } = state;
  const pendingMembership = stagedMembership ?? partsMembership;
  if (result.stage !== PAUSED_STAGE && pendingMembership) {
    const snapshot = currentPath && pendingMembership.publication !== undefined && !pendingMembership.agentOnly && !stale('parts')
      ? currentPartsSnapshotMove(dir, project, now) : undefined;
    // Without any Parts publication the two records disagree only with each other: no publish or relay move.
    const actions = pendingMembership.agentOnly ? [] : partsPublicationMoves(dir, pendingMembership, snapshot);
    const repairs = pendingMembership.canPublish && !pendingMembership.agentOnly ? []
      : rigPartsMembershipMoves(dir, project, report, now, flattenedPainting, pendingMembership.agentOnly);
    const commands = new Set([...actions, ...repairs].flatMap(move => move.command ?? []));
    // The publication action owns this command even when its evidence is pending.
    commands.add(currentOpenCommand(dir, 'parts'));
    const removed = new Set<string>();
    const ordinaryMoves = result.moves.filter(move => move.field !== snapshot?.field && !commands.has(move.command ?? ''));
    const moves = [...actions, ...repairs, ...ordinaryMoves].filter(move => {
      if (!move.command) return true;
      const stagedRecord = stagedMembership && move.command.startsWith('rig-create record rig ')
        && move.command.includes(` --from ${stagedRig} `);
      const target = partsMembership && /^rig-create advance (\S+) /.exec(move.command)?.[1];
      const forward = isProjectStage(target) && STAGE_VALUES.indexOf(target) > STAGE_VALUES.indexOf(projectStage);
      if (!stagedRecord && !forward) return true;
      removed.add(move.awaits);
      return false;
    });
    const awaits = result.awaits.filter(target => !removed.has(target) || moves.some(move => move.awaits === target));
    result = { ...result, moves, awaits };
    if (stagedMembership && ![...result.refusals, ...(result.warnings ?? [])].some(finding => finding.message === stagedMembership.finding.message)) {
      const finding = { ...stagedMembership.finding, path: stagedRig,
        message: stagedMembership.finding.message.replace(/^current\.rig:/, `${stagedRig}:`).replace('the recorded rig consumed', 'the staged rig consumed') };
      result = { ...result, warnings: [...(result.warnings ?? []), finding] };
    }
  } else if (result.stage !== PAUSED_STAGE && [...report.warnings, ...report.refusals].some(finding => finding.code === RIG_PARTS_MEMBERSHIP_CHANGED)) {
    const remedies = rigPartsMembershipMoves(dir, project, report, now, flattenedPainting);
    const commands = new Set(remedies.flatMap(move => move.command ?? []));
    result = { ...result, moves: [...remedies, ...result.moves.filter(move => !commands.has(move.command ?? ''))] };
  }
  return result;
}

export function nextCommand(args: string[], now: number = Date.now()): { stdout: string; stderr?: string; exit: number } {
  const { dir, json } = parseArgs(args);
  const collectionDir = collectionDirOf(dir);
  const progress = collectionDir === null ? beginJobProgress(dir, 'other', 'Resolving the next project actions') : undefined;
  const diagnostics: string[] = [];
  const raw = collectionDir !== null ? nextCollection(collectionDir)
    : acceptedHasMove(withStandingReviewComments(dir, nextProject(dir, now, notice => diagnostics.push(notice))));
  const render = projectCommandRenderer(collectionDir ?? dir);
  const report = withRunnableNextCommands(raw, render);
  progress?.('Next project actions ready');
  const gitWarning = json && 'warnings' in report
    ? report.warnings?.find(warning => warning.code === 'PROJECT_COMMIT_FAILED') : undefined;
  if (gitWarning) diagnostics.push(`rig-create: WARN ${gitWarning.code}: ${gitWarning.message}`);
  return {
    stdout: json ? JSON.stringify(report, null, 2) : formatNext(report, render, dir),
    ...(diagnostics.length ? { stderr: diagnostics.join('\n') } : {}),
    exit: 0,
  };
}
