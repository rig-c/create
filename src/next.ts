import { latestPostMotionAmendment, recordedMotionAfterAmendment } from './post-timing.ts';
import { activePostRebuild, postRebuildWarning } from './post-rebuild.ts';
import { pendingCandidateComments } from './candidate-command.ts';
import { type PhysicsOnlyClip } from './compose-wind.ts';
import { isDeepStrictEqual as equal } from 'node:util';
import { derivedStatusReader, derivedStepKind, usesDerivedPlan } from './derived-plan.ts';
import { BASELINE_PATHS, projectStepDirtyPaths } from './project-step-commit.ts';
import { FRAMING_DECISION_MISSING, pendingInterviewOptions, pendingInterviewOptionsPath } from './choices.ts';
import { completedPlanStepNeedsAmendment, planStepCompleted } from './plan-history.ts';
import { existsSync, readFileSync } from './check-reads.ts';
import { CURRENT_KINDS, hasNumberedOutputs, outputRoot, PLANNED_RIG_PHYSICS_MISSING, PLANNED_RIG_PHYSICS_UNAVAILABLE, RIG_PARTS_MEMBERSHIP_CHANGED, sha256, stagedRigPartsMembership, type CurrentKind, type RigPartsMembership } from './current.ts';
import { motionPlanFactsAt } from './motion-plan.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { currentAdvanceOutputFinding } from './job-advance.ts';
import { optionPublicationStage } from './job-publication.ts';
import { join, resolve } from 'node:path';
import { answered, asArray, checkProject, collectItems, interpretProjectStage, isCurrentPathProject, isObject, loadCollection, PLANNED_MOTION_RENDER_MISSING, postNotPassed, type CheckReport, type Finding } from './check.ts';
import { shellWord } from './job-acts.ts';
import { readStandingReviewComments, standingReadEnforced } from './check-review-comments.ts';
import { completedPlanRepairCommand, supersededPlanAnswerRepairs } from './plan-answer-repairs.ts';
import { pendingPublications, readWriterBinding } from './job-outbox.ts';
import { beginJobProgress } from './job-writer.ts';
import { projectCommandRenderer } from './project-command.ts';
import { collectionDirOf, inspectCollection } from './pins-check.ts';
import { Refusal, refuse, USAGE_EXIT } from './refusal.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { openDirectionFeedback, type OpenDirectionComment } from './feedback.ts';
import { handoff } from './review.ts';
import { canonicalProjectStage, PLAN_STEPS, isProjectStage, PAUSED_STAGE, PROJECT_STAGE_ORDER, STAGE_VALUES, stageIndex, stepCoveredByApproval } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';
import { CURRENT_POST_QUESTION, isRetiredPostQuestion } from './waypoints.ts';
import { CURRENT_SCENE_PATH } from './scene.ts';
import { type NextComment, withCurrentComments } from './comment-closures.ts';
import { currentOutputMove, rigVisibleSwayMove, stagedMotionRigStatus, withStaleOutputs } from './next-stale.ts';
import { activeOwnerRule, barRuleOutput } from './plan-bar-amendments.ts';
import { readVisibleSwayRule } from './visible-sway.ts';
import {
  BUILD_ADVICE,
  type BuildMove,
  DIRECTION_INTENT_PATH,
  adoptedDirectionInputProblem,
  canOfferCompositionWriter,
  currentBuildMove,
  currentOpenCommand,
  currentPartsSnapshotMove,
  currentPostOutputMove,
  directionIntentCommand,
  hasStagedBuildCheck,
  partsPublicationMoves,
  retouchPathExists,
  rigBuildConfig,
  rigPartsMembershipMoves,
  tiledDirectionIntent,
} from './next-layers-parts.ts';
import {
  POST_CONTEXT_REMEDY_SOURCE,
  POST_RIG_REASK_PREFIX,
  SCENE_OPTIONS_REPAIR_ACT,
  adoptionMove,
  deriveNextProject,
  directionCommentFields,
  interviewPlanMoves,
  interviewQuestionMoves,
  pendingComposeOther,
  pendingCompositionPlacement,
  postAnswerNewerThan,
  runnableNextMoves,
  stepPlanChatMove,
  withReplacedRigPostAnswers,
} from './next-derive.ts';

export const NEXT_SCHEMA = 'rig-create/next@1';

export const NEXT_HELP = `next [<project dir>] [--json]
  Derive the next moves and whose they are (agent | producer | human) from project.json.
  Refusals come first with their CHECKS.md remedy; writes nothing.`;

export type NextRole = 'agent' | 'producer' | 'human';

export interface NextRefusal {
  code: string;
  field: string;
  message: string;
  fix: string;
}

export interface NextCollectionRefusal {
  code: string;
  path: string;
  message: string;
  remedy: string;
}

export interface NextCollectionMember {
  name: string;
  command: string;
  runnable_command?: string;
}

export interface NextCollectionReport {
  kind: 'collection';
  collection_dir: string;
  stage: string | null;
  effective_stage: string | null;
  refusals: NextCollectionRefusal[];
  members: NextCollectionMember[];
  moves?: NextMove[];
}

export interface NextReviewAct {
  kind: 'parts-verdict' | 'review-verdict' | 'signoff' | 'signoff-checkpoint';
  stage: string;
  draft_id?: string;
  question_id?: string;
  option_set_id?: string;
  version_id?: string;
  review?: string;
  step_id?: string;
  job_id?: string;
}

export interface NextLapse {
  code: string;
  source_field: string;
  target_field: string;
  reopen_id?: string;
  amendment_id?: string;
  message: string;
}

export interface NextMove {
  role: NextRole;
  field: string;
  awaits: string;
  command: string | null;
  runnable_command?: string;
  act: string;
  value_shape?: string;
  review_act?: NextReviewAct;
  lapse?: NextLapse;
  unanswered_by_record?: string;
}

export interface NextReport {
  schema: typeof NEXT_SCHEMA;
  project_id: string;
  stage: string;
  effective_stage: string;
  accepted: boolean;
  refusals: NextRefusal[];
  warnings?: Finding[];
  bust_landmark_commands?: string[];
  bust_landmark_runnable_commands?: string[];
  /** Projected post option-set `context` for the recorded rig or current scene; never a new record. */
  post_option_context?: JsonObject;
  /** Physics clips reported by Parts for drafting the post composition options. */
  post_composition_physics_clips?: (PhysicsOnlyClip & { constraint_count: number })[];
  post_composition_physics_guidance?: string;
  post_timing_guidance?: string;
  /** A later direction writer command, shown while a prerequisite still owns the next move. */
  direction_intent_follow_up?: { command: string; runnable_command?: string; act: string };
  /** A view of existing answers, never a new project record. */
  answers?: { question_id: string; field: string; by: Json; at: Json; picks: { ask: Json; option_id: Json; label: Json }[]; command?: string; runnable_command?: string }[];
  /** Current-output comments with live `current` / `earlier` status and closure state (#1064). */
  comments?: NextComment[];
  open_direction_comments?: OpenDirectionComment[];
  awaits: string[];
  moves: NextMove[];
}

const FATAL_CODES = new Set([
  'PROJECT_JSON_MISSING',
  'PROJECT_JSON_INVALID',
  'SCHEMA_UNKNOWN',
  'STAGE_UNKNOWN',
]);
const ROUTED_ANSWER_COMMENT_PATH = /^review_acts\[(\d+)\]\.feedback_route\.comments\[(\d+)\]$/;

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
    })),
    members: checked.members.map(name => ({
      name,
      command: `rig-create next ${shellWord(join(checked.collection_dir, 'members', name))}`,
    })),
    ...(hasCurrentMembers ? { moves: [{
      role: 'agent' as const, field: 'versions[].pins', awaits: 'collection pin',
      command: `rig-create collection pin ${shellWord(checked.collection_dir)}`,
      act: 'Run after recording and committing the current member rigs and preparing the collection output.',
    }] } : {}),
  };
}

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

function publicationRecoveryMove(dir: string, holes: readonly Finding[]): NextMove | undefined {
  const publication = holes.find(hole => hole.code === 'JOB_PUBLISH_PENDING' || hole.code === 'JOB_PUBLICATION_STALE');
  if (!publication) return;
  try {
    if (!pendingPublications(dir).some(entry => entry.failure)) return;
  } catch {
    // Keep the check's findings if the outbox cannot be read again.
    return;
  }
  return {
    role: 'agent', field: publication.path, awaits: publication.path,
    command: `rig-create job close ${shellWord(dir)} --retire-refused`,
    act: 'To abandon the failed publications, archive their receipts. If any unfailed publications remain, reconcile them on the same job.',
  };
}

export function nextProject(projectDirArg: string, now: number = Date.now(), onGeneratorProvenance?: (notice: string) => void): NextReport {
  let checked: Finding[] = [];
  let repair: ((finding: Finding) => NextMove | undefined) | undefined;
  const report = projectNext(projectDirArg, now, onGeneratorProvenance, (findings, swayRepair) => {
    checked = findings;
    repair = swayRepair;
  });
  return withVisibleSwayRemedies(report, checked, repair);
}

function projectNext(projectDirArg: string, now: number, onGeneratorProvenance?: (notice: string) => void,
  onVisibleSway?: (findings: Finding[], repair: (finding: Finding) => NextMove | undefined) => void): NextReport {
  const dir = resolve(projectDirArg);
  let flattenedPainting: string | undefined;
  let layerInputPaths: readonly string[] = [];
  let partsDisplayNotice: Finding | undefined;
  let partsMembership: RigPartsMembership | undefined;
  const report: CheckReport = checkProject(dir, undefined, {
    now, readOnly: true, rawStageReport: true, includeRoutedAnswerWarnings: true,
    ...(onGeneratorProvenance === undefined ? {} : { onGeneratorProvenance }),
    onFlattenedPainting: path => { flattenedPainting = path.startsWith('-') ? `./${path}` : path; },
    onLayerInputPaths: paths => { layerInputPaths = paths; },
    onPartsDisplayNotice: finding => { partsDisplayNotice = finding; },
    onPartsMembership: membership => { partsMembership = membership; },
  });
  const fatal = report.refusals.find(r => FATAL_CODES.has(r.code));
  if (fatal !== undefined) refuse(fatal.code, fatal.message);
  const projectBytes = readFileSync(join(dir, 'project.json'));
  const project = JSON.parse(projectBytes.toString('utf8')) as JsonObject;
  onVisibleSway?.(report.warnings.filter(warning => warning.code.startsWith('VISIBLE_SWAY_')),
    finding => visibleSwayRepair(dir, project, sha256(projectBytes), finding, now));
  const stagedRig = `${outputRoot('rig')}.next`;
  const stagedMembership = hasStagedBuildCheck(dir, 'rig', stagedRig, now)
    ? stagedRigPartsMembership(dir, project, now) : undefined;
  const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject);
  const staleSteps = report.refusals.flatMap(finding => {
    if (finding.code !== 'PLAN_STEP_PREDATES_ANSWER') return [];
    const step = steps.find(step => finding.path === `plan.steps[${String(step.id)}]`);
    return step ? [{ finding, step }] : [];
  });
  const collection = loadCollection(dir);
  const items = collectItems(project, { collection });
  const statusOf = usesDerivedPlan(project) ? derivedStatusReader(dir, project, now, { items, checked: report }) : undefined;
  const projectStage = canonicalProjectStage(project.stage)!;
  const pause = asArray(project.pauses).at(-1);
  const pauseOrigin = projectStage === PAUSED_STAGE && isObject(pause) && pause.stage === PAUSED_STAGE
    && pause.order === PROJECT_STAGE_ORDER && isProjectStage(pause.from_stage) ? pause.from_stage : undefined;
  const reportStages = {
    stage: projectStage,
    effective_stage: pauseOrigin ?? (report.effective_stage === interpretProjectStage(project, items, statusOf) ? projectStage
      : canonicalProjectStage(report.effective_stage) ?? projectStage),
  };
  const currentPath = isCurrentPathProject(project, items);
  const needsPost = !postNotPassed({ items });
  const progressWarnings: Finding[] = [];
  const incompleteOutputs = new Set<CurrentKind>();
  if (statusOf && isObject(project.current)) for (const kind of CURRENT_KINDS) {
    // A routine turn shares the bones output. A manual turn event cannot make that output stale.
    if (!isObject(project.current[kind]) || !steps.some(step => step.id !== 'turn' && derivedStepKind(project, step) === kind && statusOf(step) === 'pending')) continue;
    incompleteOutputs.add(kind);
    const path = `current.${kind}`;
    if (!report.warnings.some(w => w.code === 'OUTPUT_STALE' && w.path === path)) {
      progressWarnings.push({ code: 'OUTPUT_STALE', path, message: `${path}: does not complete the current plan; rebuild and record ${kind}` });
    }
  }
  const outputFindings = [...report.warnings, ...progressWarnings];
  const stale = (kind: CurrentKind) => outputFindings.some(warning => warning.code === 'OUTPUT_STALE' && warning.path === `current.${kind}`);
  const motionAmendment = currentPath && report.stage !== PAUSED_STAGE
    && (project.stage === 'motion' || stageIndex(report.effective_stage ?? '') >= stageIndex('post-interview')) && needsPost
    ? latestPostMotionAmendment(project, now) : undefined;
  const rebuiltMotion = motionAmendment && !stale('parts') && !stale('rig') && !stale('motion')
    && !report.refusals.some(finding => finding.code.startsWith('MOTION_LOOP_SEAM_'))
    ? recordedMotionAfterAmendment(dir, project, motionAmendment, now) : undefined;
  const compositionReady = isObject(project.current) && isObject(project.current.motion) && !stale('motion')
    && (motionAmendment === undefined || rebuiltMotion !== undefined);
  const rebuild = activePostRebuild(dir, project, items, now, report,
    motionAmendment && { amendment: motionAmendment, motion: rebuiltMotion });
  const canComposeRebuild = rebuild && ![...rebuild.choices.values()].some(choice => choice.reask) ? rebuild : undefined;
  // A stale pending set stays in the project as evidence while next uses the carried answer.
  const allItems = rebuild ? items.map(item => {
    const choice = rebuild.choices.get(item.id);
    if (!choice || choice.reask || !pendingInterviewOptions(item)) return item;
    const record = { ...item.record };
    delete record.pending_options;
    return { ...item, record };
  }) : items;
  const answerRepairs = supersededPlanAnswerRepairs(dir, project, allItems);
  const openVerdicts = new Set(report.warnings.filter(warning => warning.code === 'FEEDBACK_OPEN').map(warning => warning.path));
  const openDirectionVerdicts = openDirectionFeedback(report);
  const openComments = (report.comments ?? []).filter(comment => comment.status === 'current' && !comment.closed);
  const { blocksOutputMoves, ...derived } = deriveNextProject(dir, project, report, now, steps, staleSteps, currentPath,
    collection, allItems, compositionReady, { flattenedPainting, layerInputPaths }, { NEXT_SCHEMA, remedyForFinding });
  const inPost = currentPath && derived.stage !== PAUSED_STAGE
    && (derived.effective_stage === 'post-interview' || derived.effective_stage === 'post');
  const composition = allItems.find(item => item.id === 'post_composition' && !pendingInterviewOptions(item));
  let tiledIntent = inPost && composition ? tiledDirectionIntent(dir, composition) : undefined;
  let next = derived;
  if (!blocksOutputMoves && derived.stage !== PAUSED_STAGE) {
    const current = project.current === undefined && currentPath ? {} : project.current;
    if (isObject(current)) {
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
      const directionField = 'current.direction';
      const leftPairs: string[] = [];
      const dispositionFlags = openDirectionVerdicts.map(feedback => {
        const pair = `${feedback.version}:${feedback.index}`;
        const leave = feedback.left_open_by_current_direction;
        if (!leave) return `--answers-feedback ${pair}`;
        leftPairs.push(pair);
        return `--leaves-feedback ${shellWord(`${pair}=${leave.next}:${leave.reason}`)}`;
      });
      const answerHints = leftPairs.map(pair =>
        `If this take answers ${pair}, replace its --leaves-feedback flag with --answers-feedback ${pair}.`).join(' ');
      const baseDirectionRecord = currentOutputMove(dir, 'direction', shellWord);
      const from = canComposeRebuild?.from ?? `${outputRoot('direction')}.next`;
      const recordCommand = [baseDirectionRecord.command?.replace(` --from ${outputRoot('direction')}.next `, ` --from ${from} `),
        ...dispositionFlags].join(' ');
      const directionRecord = { ...baseDirectionRecord, command: recordCommand,
        act: [baseDirectionRecord.act.replace(`${outputRoot('direction')}.next`, from), answerHints].filter(Boolean).join(' ') };
      const recordAfterCompose = [answerHints, `After compose succeeds, run\n    ${recordCommand}`].filter(Boolean).join(' ');
      const pendingDirection: NextMove = { role: 'agent', field: directionField, awaits: directionField, command: null,
        act: `Prepare the current rig and motion first. Run next again for the scene and direction writers, then compose the revised take. ${recordAfterCompose}` };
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
        ? outputFindings.filter(warning => warning.code !== 'OUTPUT_STALE' || warning.path !== directionField)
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
      if (reviseDirection && !awaitingAmendedMotion) {
        const feedbackAct = `Use the owner's recorded feedback in ${feedbackFields.map(field => `project.json.${field}`).join(', ')} for the replacement take.`;
        const isDirectionMove = (move: NextMove) => [directionField, CURRENT_SCENE_PATH, CURRENT_DIRECTION_PATH].includes(move.field);
        const needsPending = !next.moves.some(isDirectionMove);
        const waiting: NextMove = adoptedInputs ? { ...pendingDirection, act: `Resolve the upstream output findings, then run next for direction. ${recordAfterCompose}` } : pendingDirection;
        const forward = next.moves.filter(move => move.field !== 'stage' || !move.command?.startsWith('rig-create advance accepted '));
        const moves = needsPending ? [...forward, waiting] : forward;
        next = {
          ...next, accepted: false,
          awaits: [...new Set([...next.awaits.filter(target => target !== 'project.stage' || forward.some(move => move.awaits === target)),
            ...(needsPending ? [directionField] : [])])],
          moves: moves.map(move => isDirectionMove(move) ? { ...move, act: `${feedbackAct} ${move.act}` } : move),
        };
      }
    }
  }
  if (openDirectionVerdicts.length > 0 && next.stage !== PAUSED_STAGE) {
    const deferred = openDirectionVerdicts.flatMap((feedback): NextMove[] => {
      const leave = feedback.left_open_by_current_direction;
      if (!leave) return [];
      const pair = `${feedback.version}:${feedback.index}`;
      const withdraw = `rig-create feedback withdraw ${pair} ${shellWord(dir)} --by owner --owner-chat '<words file>' --said-at '<ISO>' --relayed-by '<operator>'`;
      const action = leave.next === 'owner'
        ? `The owner can reply in chat so the agent can redo the take. If the owner says it can stay, the agent relays that withdrawal with ${withdraw}.`
        : `Plan the remaining change and record a new take with --answers-feedback ${pair} when it addresses the verdict.`;
      return [{ role: leave.next === 'owner' ? 'human' : 'agent', field: feedback.verdict, awaits: feedback.verdict, command: null,
        act: `Direction feedback remains open. Agent's reason: ${JSON.stringify(leave.reason)}. ${action}` }];
    });
    const moves = next.moves.filter(move => move.field !== 'stage' || !move.command?.startsWith('rig-create advance accepted '));
    next = { ...next, accepted: false, moves: [...moves, ...deferred],
      awaits: [...new Set([...next.awaits.filter(target => target !== 'project.stage' || moves.some(move => move.awaits === target)),
        ...deferred.map(move => move.awaits)])] };
  }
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
    const match = ROUTED_ANSWER_COMMENT_PATH.exec(warning.path);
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
  const combined = repairs.length === 0 && commentMoves.length === 0 ? next : {
    ...next,
    awaits: [...repairs.map(move => move.awaits), ...next.awaits, ...commentMoves.map(move => move.awaits)],
    moves: [...repairs, ...next.moves, ...commentMoves],
  };
  const finished = combined.accepted && combined.refusals.length === 0
    && (!currentPath || (openVerdicts.size === 0 && openComments.length === 0));
  const directionComments = report.feedback.flatMap(feedback => feedback.open_direction_comment ?? []);
  let result = withCurrentComments(dir, project, {
    ...combined, accepted: finished,
    ...(directionComments.length ? { open_direction_comments: directionComments } : {}),
  }, shellWord, now, currentPath);
  const candidateComments = pendingCandidateComments(dir).flatMap((comment): NextMove[] => comment.command ? [{
    role: 'agent', field: 'comments', awaits: 'comments', command: comment.command,
    ...(comment.runnable_command === undefined ? {} : { runnable_command: comment.runnable_command }),
    act: 'Record the Review comment.',
  }] : []);
  if (candidateComments.length) result = { ...result, moves: [...result.moves, ...candidateComments] };
  const recovery = publicationRecoveryMove(dir, report.holes ?? []);
  if (recovery) {
    result = { ...result, moves: [recovery, ...result.moves], awaits: [...new Set([recovery.awaits, ...result.awaits])] };
  }
  let pendingGitPaths: string[] = [];
  try {
    pendingGitPaths = projectStepDirtyPaths(dir, BASELINE_PATHS);
  } catch (error) {
    if (!(error instanceof Refusal) || error.code !== 'PROJECT_COMMIT_FAILED') throw error;
    const warning = { code: error.code, path: 'project.json', message: error.message };
    result = { ...result, warnings: [...(result.warnings ?? []), warning] };
  }
  if (pendingGitPaths.length > 0) {
    const field = 'git.baseline';
    const move: NextMove = {
      role: 'agent', field, awaits: field,
      command: `rig-create history baseline ${shellWord(dir)} --by '<operator>'`,
      act: `Review pending edits to ${pendingGitPaths.join(', ')} before committing them as a baseline with unverified attribution.`,
    };
    result = { ...result, moves: [move, ...result.moves], awaits: [field, ...result.awaits] };
  }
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

export function formatNext(report: NextReport | NextCollectionReport, renderCommand?: (command: string) => string, projectDir?: string): string {
  if ('kind' in report) {
    const lines: string[] = [
      `next (collection): ${report.collection_dir} — stage: ${report.stage ?? '(unknown)'}${
        report.effective_stage !== report.stage ? ` (effective: ${report.effective_stage})` : ''
      }`,
    ];
    if (report.refusals.length > 0) {
      lines.push(`refusals (${report.refusals.length}):`);
      for (const r of report.refusals) {
        lines.push(`  [${r.code}] ${r.path}: ${r.message}`);
        lines.push(`    remedy: ${r.remedy}`);
      }
    }
    if (report.members.length === 0) {
      lines.push('members (0): none');
    } else {
      lines.push(`members (${report.members.length}):`);
      for (const member of report.members) {
        lines.push(`  ${member.name}: ${member.runnable_command ?? member.command}`);
      }
    }
    for (const move of report.moves ?? []) {
      lines.push(`  [${move.role}] (${move.field}) ${move.runnable_command ?? move.command ?? move.act}`);
      if (move.command !== null) lines.push(`    ${move.act}`);
    }
    return lines.join('\n');
  }
  const lines: string[] = [];
  lines.push(
    `next: ${report.project_id || '(unnamed)'} — stage: ${report.stage}${
      report.effective_stage !== report.stage ? ` (effective: ${report.effective_stage})` : ''
    }`,
  );
  for (const w of report.warnings ?? []) lines.push(`  WARN [${w.code}]: ${w.message}`);
  for (const c of report.comments ?? []) {
    if (!c.closed) lines.push(`  comment comments[${c.comment}] [${c.status}]: ${c.comments.length} comment(s)`);
  }
  for (const command of report.bust_landmark_runnable_commands ?? report.bust_landmark_commands ?? []) lines.push(command);
  // Historical post-interview and post cursors are reported as motion, but
  // only a report checked at or past post-interview carries the clip list.
  if ((report.stage === 'direction' || report.stage === 'motion') && report.post_composition_physics_clips?.length) {
    const clips = report.post_composition_physics_clips.map(clip =>
      `${JSON.stringify(clip.name)} (${clip.duration} s, constraints ${JSON.stringify(clip.constraints)})`).join(', ');
    lines.push(`  post_composition: Parts physics-only clips: ${clips}. Each composition option states which clips it plays.`);
    if (report.post_composition_physics_guidance) lines.push(`  ${report.post_composition_physics_guidance}`);
  }
  if (report.post_timing_guidance) lines.push(`  ${report.post_timing_guidance}`);
  let needsPostContext = report.post_option_context !== undefined && report.moves.some(move =>
    move.command?.startsWith(`rig-create interview-options ${CURRENT_POST_QUESTION} `));
  if (report.refusals.length > 0) {
    lines.push(`refusals (${report.refusals.length}):`);
    for (const r of report.refusals) {
      lines.push(`  [${r.code}] ${r.field}: ${r.message}`);
      const postContextRepair = r.code === 'INTERVIEW_OPTIONS_STALE' && r.fix.includes(POST_CONTEXT_REMEDY_SOURCE);
      if (postContextRepair) needsPostContext = true;
      lines.push(`    fix: ${postContextRepair ? r.fix.replace(POST_CONTEXT_REMEDY_SOURCE, '') : r.fix}`);
    }
  }
  if (needsPostContext) {
    const command = `rig-create next${projectDir === undefined ? '' : ` ${shellWord(projectDir)}`} --json`;
    lines.push('  For the new option set, copy post_option_context from the JSON report into context.', `    ${renderCommand?.(command) ?? command}`);
  }
  if (report.accepted && report.moves.length === 0 && report.refusals.length === 0 && !report.direction_intent_follow_up) {
    lines.push('no remaining move (project is accepted)');
    return lines.join('\n');
  }
  if (report.awaits.length > 0) {
    lines.push(`awaits: ${report.awaits.join(', ')}`);
  }
  if (report.moves.length === 0) {
    if (report.refusals.length > 0) lines.push('no forward move (resolve refusals first)');
  } else {
    lines.push(`moves (${report.moves.length}):`);
  }
  const appendMoveNote = (act: string, layers = false): void => {
    // A command at the end of the note can span physical lines inside a quoted path.
    const followUp = renderCommand ? /(?:^|\n)( *)((?:rig-create |rig-parts propose )[\s\S]+)$/.exec(act) : null;
    const note = followUp ? act.slice(0, followUp.index) : act;
    if (note) lines.push(...note.split('\n').map(line => `    ${line}`));
    if (!followUp) return;
    const commands = followUp[2]!;
    const registrationEnd = " --origin '<origin>'\n";
    const splitAt = layers ? commands.indexOf(registrationEnd) : -1;
    if (splitAt === -1) {
      lines.push(`    ${followUp[1]}${renderCommand!(commands)}`);
    } else {
      const end = splitAt + registrationEnd.length;
      lines.push(`    ${renderCommand!(commands.slice(0, end - 1))}`, `    ${renderCommand!(commands.slice(end))}`);
    }
  };
  for (const move of report.moves) {
    const command = move.runnable_command ?? move.command;
    const label = command ?? move.act;
    lines.push(`  [${move.role}] (${move.field} -> ${move.awaits}) ${label}`);
    const layers = move.role === 'producer' && move.field === 'plan.steps[seethrough]'
      && move.command?.includes('rig-parts layers --export ') === true;
    if (command !== null && (layers || /<[^<>\r\n]+>/.test(command)
      || ROUTED_ANSWER_COMMENT_PATH.test(move.field) || move.field.startsWith('comments[')
      || move.field.startsWith('current.') || move.field === CURRENT_SCENE_PATH || move.field === CURRENT_DIRECTION_PATH
      || move.act === SCENE_OPTIONS_REPAIR_ACT || move.act.startsWith(POST_RIG_REASK_PREFIX)
      || move.command?.startsWith('rig-create job open ')
      || move.command?.startsWith(`rig-create interview-answer ${CURRENT_POST_QUESTION} `)
      || move.field === 'git.baseline')) {
      appendMoveNote(move.act, layers);
    }
    if (move.value_shape !== undefined) lines.push(`    Accepted value for <value.json> — ${move.value_shape}.`);
    if (move.unanswered_by_record) {
      lines.push(`    unanswered by record: ${move.unanswered_by_record}`);
    }
    if (move.lapse) {
      lines.push(`    lapse [${move.lapse.code}]: ${move.lapse.source_field} -> ${move.lapse.target_field}`);
    }
  }
  if (report.direction_intent_follow_up) {
    const { act, command, runnable_command } = report.direction_intent_follow_up;
    lines.push('  Direction intent after the prerequisite moves', `    ${act}`, `    ${runnable_command ?? command}`);
  }
  return lines.join('\n');
}

function withRunnableNextCommands(report: NextReport | NextCollectionReport,
  render: (command: string) => string): NextReport | NextCollectionReport {
  const runnable = <T extends { command?: string | null; runnable_command?: string }>(entry: T): T => {
    const source = entry.runnable_command ?? entry.command;
    if (source == null) return entry;
    const command = render(source);
    return command === entry.command ? entry : { ...entry, runnable_command: command };
  };

  if ('kind' in report) {
    return {
      ...report,
      members: report.members.map(runnable),
      ...(report.moves === undefined ? {} : { moves: report.moves.map(runnable) }),
    };
  }
  const landmarks = report.bust_landmark_commands?.map(render);
  return {
    ...report,
    moves: report.moves.map(runnable),
    ...(report.answers === undefined ? {} : { answers: report.answers.map(runnable) }),
    ...(landmarks?.some((command, i) => command !== report.bust_landmark_commands?.[i])
      ? { bust_landmark_runnable_commands: landmarks } : {}),
    ...(report.direction_intent_follow_up === undefined ? {} : { direction_intent_follow_up: runnable(report.direction_intent_follow_up) }),
  };
}

function boundJob(dir: string): boolean {
  try { return readWriterBinding(dir) !== null; }
  catch { return false; }
}

function withStandingReviewComments(dir: string, report: NextReport): NextReport {
  const { acts, unavailable } = readStandingReviewComments(dir);
  const readCommand = `rig-create job acts ${shellWord(dir)} --json --omit-images`;
  const isHandoff = (move: NextMove) => move.command?.startsWith('rig-create handoff ') === true;
  // Only a refused read withholds handoff; a warned read (earlier or undated binding) keeps it after the resolving moves.
  const blocked = report.stage === 'accepted' && (acts.some(act => act.recordedOutput !== undefined)
    || (unavailable !== undefined && standingReadEnforced(unavailable.bindingCreatedAt) && report.moves.some(isHandoff)));
  if (blocked) {
    report = { ...report, accepted: false, moves: report.moves.filter(move => !isHandoff(move)) };
  }
  if (unavailable && report.stage !== 'accepted') {
    return { ...report, warnings: [...(report.warnings ?? []), unavailable.finding] };
  }
  if (unavailable) {
    // At accepted the read gates handoff, so the moves that resolve it come first.
    const field = 'review_comments';
    const { reopen, close, relocated } = unavailable.resolution;
    const resolving: NextMove[] = [
      ...(reopen === undefined ? [] : [{ role: 'agent' as const, field, awaits: field, command: reopen,
        act: relocated ? 'Start a new Review job and wait for its URL. Pending acts stay with the previous job.'
          : `Reopen the bound Review host, then read its pending comments with ${readCommand}.` }]),
      { role: 'agent', field, awaits: field, command: close,
        act: relocated ? 'After the new job is ready, optionally close it from a second terminal while the first remains open.'
          : 'Or close the Review job, which removes the binding.' },
    ];
    return {
      ...report, awaits: [...report.awaits, field], moves: [...resolving, ...report.moves],
      warnings: [...(report.warnings ?? []), unavailable.finding],
    };
  }
  if (!blocked && report.stage === 'accepted' && report.moves.some(isHandoff) && boundJob(dir)) {
    // A reachable job left open after acceptance is read again on every check; closing it ends that read.
    const field = 'review_job';
    const close: NextMove = { role: 'agent', field, awaits: field, command: `rig-create job close ${shellWord(dir)}`,
      act: "Close the Review job: it ends the review job, and the acceptance's direction publication citation stays valid without it." };
    const at = report.moves.findIndex(isHandoff);
    report = { ...report, awaits: [...report.awaits, field], moves: [...report.moves.slice(0, at), close, ...report.moves.slice(at)] };
  }
  const fields: string[] = [];
  let hasPendingOutputIngest = false;
  const moves = acts.flatMap((act): NextMove[] => {
    if (act.command === null) return [];
    if (act.recordedOutput !== undefined) hasPendingOutputIngest = true;
    const field = `review_comments[${act.actId}]`;
    fields.push(field);
    return [
      { role: 'agent', field, awaits: field, command: readCommand, act: `Read Review comment act ${act.actId}.` },
      {
        role: 'agent', field, awaits: field, command: act.command,
        ...(act.runnable_command === undefined ? {} : { runnable_command: act.runnable_command }),
        act: `Record Review comment act ${act.actId}.`,
      },
    ];
  });
  if (moves.length === 0) return report;
  const withIngest = [...moves, ...report.moves];
  if (!hasPendingOutputIngest) return { ...report, awaits: [...report.awaits, ...fields], moves: withIngest };
  // Remove a refused acceptance only when an existing ingestion command can resolve it.
  const available = withIngest.filter(move => !move.command?.startsWith('rig-create advance accepted '));
  const removed = withIngest.filter(move => !available.includes(move));
  const awaits = [...report.awaits, ...fields].filter(field =>
    !removed.some(move => move.awaits === field) || available.some(move => move.awaits === field));
  return { ...report, awaits, moves: available };
}

function visibleSwayRepair(dir: string, project: JsonObject, projectHash: string, finding: Finding, now: number) {
  const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject);
  const active = steps.flatMap(step => {
    if (barRuleOutput(step) !== 'rig') return [];
    const rule = readVisibleSwayRule(activeOwnerRule(project, step, now)?.rule);
    return rule ? [{ rule, field: `plan.steps[${String(step.id)}].rule` }] : [];
  });
  const rule = active.find(step => step.field === finding.path)?.rule;
  if (rule && active.every(step => equal(step.rule, rule))) {
    return rigVisibleSwayMove(dir, project, projectHash, finding, rule, shellWord, now);
  }
}

/** An unmet producer bar is a check warning until the step finishes; next names it and its remedy either way. */
function withVisibleSwayRemedies(next: NextReport, checked: Finding[], repair?: (finding: Finding) => NextMove | undefined): NextReport {
  const shown = [...next.refusals, ...(next.warnings ?? [])];
  const missing = checked.filter(finding => !shown.some(seen => seen.code === finding.code
    && ('path' in seen ? seen.path : seen.field) === finding.path));
  const report = missing.length ? { ...next, warnings: [...(next.warnings ?? []), ...missing] } : next;
  const findings = [...report.refusals, ...(report.warnings ?? [])].filter(finding => finding.code.startsWith('VISIBLE_SWAY_'));
  if (!findings.length) return report;
  const staleRigInputs = shown.some(finding => finding.code === 'OUTPUT_STALE'
    && ['current.parts', 'current.rig'].includes('path' in finding ? finding.path : finding.field));
  const moves: NextMove[] = findings.map(finding => {
    const field = 'path' in finding ? finding.path : finding.field;
    if (report.stage !== PAUSED_STAGE && !staleRigInputs && finding.code === 'VISIBLE_SWAY_REQUIRED') {
      const move = repair?.({ code: finding.code, path: field, message: finding.message });
      if (move) return move;
    }
    return { role: 'agent', command: null, field, awaits: field, act: finding.message };
  });
  const fields = [...new Set(moves.map(move => move.field))].filter(field => !report.awaits.includes(field));
  return { ...report, awaits: [...report.awaits, ...fields], moves: [...moves, ...report.moves] };
}

/**
 * An accepted current project ends either finished (accepted, no move, no refusal) or with a move or a refusal
 * to resolve. A report with none of these would leave the agent at a dead end.
 */
function acceptedHasMove(report: NextReport): NextReport {
  if (report.stage === 'accepted' && !report.accepted && report.moves.length === 0 && report.refusals.length === 0) {
    throw new Error('next: an unfinished accepted project has no move and no refusal');
  }
  return report;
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
