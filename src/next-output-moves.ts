import { pendingInterviewOptions } from './choices.ts';
import { CURRENT_KINDS, hasNumberedOutputs, outputRoot, PLANNED_RIG_PHYSICS_MISSING, PLANNED_RIG_PHYSICS_UNAVAILABLE, type CurrentKind } from './current.ts';
import { motionPlanFactsAt } from './motion-plan.ts';
import { currentAdvanceOutputFinding } from './job-advance.ts';
import { optionPublicationStage } from './job-publication.ts';
import { isObject, type Finding, type Item } from './check-context.ts';
import { answered } from './check-interview.ts';
import { PLANNED_MOTION_RENDER_MISSING } from './check-planned-outputs.ts';
import { shellWord } from './job-acts.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { PAUSED_STAGE, stageIndex } from './stages.ts';
import { isRetiredPostQuestion } from './waypoints.ts';
import type { PostRebuild } from './post-rebuild.ts';
import { tiledDirectionIntent, type TiledDirectionIntent } from './layers-parts-intent.ts';
import { retouchPathExists } from './next-parts-evidence-paths.ts';
import type { NextComment } from './comment-closures.ts';
import type { Json, JsonObject } from './templates.ts';
import { type NextMove, type NextReport } from './next-report.ts';
import { type NextProjectState } from './next-project-state.ts';
import { directionFeedbackMoves, withDirectionRevision } from './next-direction-feedback.ts';

type MissingOutput = { adoption?: NextMove; producer: NextMove; usesAdoptedInputs?: boolean };
type Quote = (word: string) => string;

interface OutputMoveReaders {
  currentOutputMove(dir: string, kind: CurrentKind, quote: Quote): NextMove;
  stagedMotionRigStatus(dir: string, project: JsonObject): 'matches' | 'stale' | undefined;
  withStaleOutputs(dir: string, current: JsonObject, warnings: Finding[], next: NextReport, quote: Quote,
    missing: ReadonlyMap<CurrentKind, MissingOutput>, project: JsonObject, deferAmendedMotion: boolean, now: number,
    repairs: { rigInputConfig?: string; rigRepair?: NextMove; motionMove?: NextMove | null }): NextReport;
  adoptedDirectionInputProblem(dir: string, project: JsonObject, rig?: JsonObject, motion?: JsonObject): string | undefined;
  currentBuildMove(dir: string, project: JsonObject, kind: 'parts' | 'rig', now: number,
    context: { flattenedPainting?: string; partsVersion?: string }): NextMove;
  currentPostOutputMove(dir: string, project: JsonObject, kind: 'motion' | 'direction', now: number,
    directionRecord?: NextMove, adoptedBuild?: boolean, intent?: TiledDirectionIntent, rebuild?: PostRebuild): NextMove | undefined;
  rigBuildConfig(dir: string, project: JsonObject): { path: string };
  adoptionMove(dir: string, project: JsonObject, kind: CurrentKind): NextMove | undefined;
  directionCommentFields(direction: Json | undefined, openComments: NextComment[]): string[];
  postAnswerNewerThan(items: Item[], at: number): boolean;
}

export function projectOutputMoves(state: NextProjectState, derived: NextReport,
  blocksOutputMoves: boolean | undefined, flattenedPainting: string | undefined, composition: Item | undefined, readers: OutputMoveReaders) {
  const { currentOutputMove, stagedMotionRigStatus, withStaleOutputs, adoptedDirectionInputProblem,
    currentBuildMove, currentPostOutputMove, rigBuildConfig, adoptionMove, directionCommentFields, postAnswerNewerThan } = readers;
  const { dir, project, report, now, currentPath, allItems, openDirectionVerdicts, openComments, canComposeRebuild,
    motionAmendment, rebuiltMotion, needsPost, steps, stale, rebuild, outputFindings, incompleteOutputs, progressWarnings } = state;
  const inPost = currentPath && derived.stage !== PAUSED_STAGE
    && (derived.effective_stage === 'post-interview' || derived.effective_stage === 'post');
  let tiledIntent = inPost && composition ? tiledDirectionIntent(dir, composition) : undefined;
  let next = derived;
  const current = project.current === undefined && currentPath ? {} : project.current;
  if (blocksOutputMoves || derived.stage === PAUSED_STAGE || !isObject(current)) return { next, tiledIntent };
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
  const directionAt = isObject(direction) ? Date.parse(String(direction.at)) : NaN;
  const supersededPostAnswer = currentPath && isObject(direction)
    && (!Number.isFinite(directionAt) || postAnswerNewerThan(allItems, directionAt));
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
  const missing = new Map(CURRENT_KINDS.flatMap<readonly [CurrentKind, MissingOutput]>(kind => {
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
  return { next, tiledIntent };
}
