import { latestPostMotionAmendment, recordedMotionAfterAmendment } from './post-timing.ts';
import { readPartsManifest, type PartsFile } from '@rig-c/parts/src/parts.ts';
import { readRequirements } from '@rig-c/parts/src/requirements.ts';
import { requirementsDeclarationMoves, type BuildRequirements } from './next-requirements.ts';
import { activePostRebuild, postRebuildWarning, POST_REBUILD_COMPOSE_REFUSAL_GUIDANCE, verifyPostRebuildCompose, type PostRebuild } from './post-rebuild.ts';
import { pendingCandidateComments } from './candidate-command.ts';
import { resolveCandidateSet } from './candidate.ts';
import { ASSEMBLE_VALUE_OPTIONS } from './assemble-answers.ts';
import { RIG_TYPES } from './cg-gates.ts';
import { answerValueCandidates } from './answer-value-candidates.ts';
import { BUST_DEFAULT, MESHES_KEY_HINT, MESHES_WAYPOINT } from './meshes-bust.ts';
import { composableOptions, ComposeValueError, readComposeValue, type ComposeValueSpec } from './compose-value.ts';
import { canWriteFromComposition, deriveFixedCompositionScene, isGeneratedCompositionScene, PARTS_SCENE_PATH } from './composition-writer.ts';
import { COMPOSE_WIND_GUIDANCE, composeTilesIdle, DIRECTION_PHYSICS_CLIP_UNDECLARED, readComposeWind, type PhysicsOnlyClip } from './compose-wind.ts';
import { isDeepStrictEqual as equal } from 'node:util';
import { advanceStepSnapshot, derivedPlanFields, derivedStatusReader, derivedStepKind, usesDerivedPlan } from './derived-plan.ts';
import { BASELINE_PATHS, projectStepDirtyPaths } from './project-step-commit.ts';
import { spawnGitSync } from './git-spawn.ts';
import { LAST_NUMBERED_CREATE_RELEASE } from './numbered-retirement.ts';
import { missingPickSignoffSteps, pickSignoffEvidence, requiredInterviewSteps } from './pick-signoff.ts';
import { ChoiceError, FRAMING_DECISION_MISSING, compositionOptionText, expectedRigContextKind, hasPendingOther, isUndecidedDelegation, literalFile, optionContext, optionFile, pendingInterviewOptions, pendingInterviewOptionsPath, recommendedValueOption, selection } from './choices.ts';
import { reviewVerdictSignable, rigVerdictIngestible } from './signable.ts';
import { checkpointEnabled, checkpointRequired, completedPlanStepNeedsAmendment, planStepCompleted } from './plan-history.ts';
import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, withExternalCheckRead } from './check-reads.ts';
import { CURRENT_KINDS, currentFileBinding, currentHash, currentPartsManifestHash, currentRigConfigBinding, currentRigFileBinding, currentRigPhysicsConstraintCount, hasNumberedOutputs, isCurrentInputCoverageWarning, isCurrentProject, matchesCurrentPartsAssembly, OUTPUT_CONFIG_UNAFFECTED, outputRoot, partsConfigPath, partsPublicationTime, partsReplacementChain, PHYSICS_PLAN_PATH, PHYSICS_PLAN_STEP, PLANNED_RIG_PHYSICS_MISSING, PLANNED_RIG_PHYSICS_UNAVAILABLE, PLANNED_RIG_PHYSICS_UNDECLARED, readBoundFileBytes, RIG_PARTS_MANIFEST_REBUILT, RIG_PARTS_MEMBERSHIP_CHANGED, RUN_RECORD_NAME, sha256, stagedRigPartsMembership, verifiedLegacyMotionProvenance, type CurrentKind, type RigPartsMembership } from './current.ts';
import { ADOPTED_COMPOSE_BUILD, adoptedComposeBuildMatches } from './adopted-compose.ts';
import { MOTION_LOOP_SEAM_POLICY_PATH, motionLoopSeamFindings, readMotionLoopSeamPolicy } from './motion-loop-seam.ts';
import { compareMotionPlanFacts, motionPlanFactsAt, stepPlanProposalHash, validMotionPlanFacts } from './motion-plan.ts';
import { boundComposeSeamFps, COMPOSE_CHECK_PATH, COMPOSE_RUN_PATH, composeValueMismatch, CURRENT_DIRECTION_PATH, currentDirectionSource, DIRECTION_MOTION_SEAMS_SINCE, missingComposeRunFinding, missingDirectionMotionSeamsError, readComposedMotionSeams, readComposeSceneInputs } from './current-direction.ts';
import { composeBuildDestinationProblem, currentComposeBuildMatches, recordedComposePlacement } from './scene-stage-compose.ts';
import { currentCompositionChoice, formatCompositionChoiceRef, readComposeRun, refuseComposeChoiceMismatch, validateComposeDuration, type CompositionChoiceRef } from './direction-compose.ts';
import { directionLoopSeamFindings } from './direction-loop-seam.ts';
import { MOTION_SEAMS_REQUEST_SPEC } from './direction-motion-seams.ts';
import { currentAdvanceOutputFinding, isPublishAdvanceStage, retainAdvanceDirectionPublication } from './job-advance.ts';
import { eligibleRigDraftModel, optionPublicationStage, riggingDraftPartsChange } from './job-publication.ts';
import { latestRigDraftVerdict } from './rig-draft-verdict.ts';
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import {
  answered,
  activeCurrentSignoffTargetPath,
  asArray,
  checkProject,
  collectItems,
  collectSignoffs,
  interpretProjectStage,
  isCurrentPathProject,
  isObject,
  loadCollection,
  PLANNED_MOTION_RENDER_MISSING,
  PLANNED_SEETHROUGH_LAYERS_MISSING,
  postNotPassed,
  type CheckReport,
  type Finding,
  type Item,
} from './check.ts';
import { amendedAnswerId, amendmentLapsedSteps, collectAmendments, historicalStepAmendments, liveRecordedSignoff } from './amend.ts';
import { correctionApprovalFindings } from './corrections.ts';
import {
  DIFF_MAP_AGENT_SINCE,
  DIFF_MAP_MAX_FLOOR_PX,
  DIFF_MAP_MAX_THRESHOLD,
  diffReportBytes,
  diffStackCandidates,
  reportShape,
  resolveDiffMapPartsFile,
  validateDiffMapRecord,
} from './diff-map.ts';
import { partsStructureSnapshot, shellWord } from './job-acts.ts';
import { readStandingReviewComments, standingReadEnforced } from './check-review-comments.ts';
import { INPUT_PAINTING_BORDER_TRANSPARENT } from './painting-opacity.ts';
import { completedPlanRepairCommand, supersededPlanAnswerRepairs } from './plan-answer-repairs.ts';
import { authoredLayersSource, DERIVED_LAYERS_SOURCE_MISMATCH, layersExportSource, registeredLayersPsdPath } from './prepared-inputs.ts';
import { isScratchBindingPath } from './scratch-bindings.ts';
import { acknowledgedDirectionCitation, pendingPublications, readWriterBinding, type CurrentPublicationOutput } from './job-outbox.ts';
import { beginJobProgress } from './job-writer.ts';
import { CURRENT_PARTS_CHECK_ROOT, isPartsCheckMove, newPartsCheckDestination, PARTS_CHECK_FILE, partsCheckFindings, partsCheckRecord, recordedPartsCheck } from './parts-check.ts';
import { isPartsReviewReceipt, latestPartsVerdictStatus, latestRiggingDraftFeedback, recordedPartsVerdict } from './parts-verdict-record.ts';
import { assertPartsActSource } from './parts-act.ts';
import { pausedFrom } from './pause.ts';
import { projectCommandRenderer } from './project-command.ts';
import { compareVersions, exactVersion } from './package-upgrades.ts';
import { collectionDirOf, inspectCollection } from './pins-check.ts';
import { carriedRefusals, findingKey, newFindings } from './refusal-baseline.ts';
import { Refusal, refuse, USAGE_EXIT } from './refusal.ts';
import { reopenLapseWarnings } from './reopen-lapses.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { openDirectionFeedback, type OpenDirectionComment } from './feedback.ts';
import { resolveAdoptSource } from './record-adopt.ts';
import { handoff, humanReviewVerdicts, latestAccepted, readVersions } from './review.ts';
import { commentChestAct, decodeReviewAct, SIGNOFF_TARGET_KINDS } from './review-act.ts';
import { selectSignoffTarget } from './signoff-target.ts';
import { currentPartsStructureBinding } from './signoff.ts';
import { bustLandmarkCommands, currentUsesBustVersion } from './review-bust.ts';
import {
  ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED,
  furthestStageSignoff,
  isSignoffIdentity,
  nextStepStatus,
  signoffIdentity,
  stepStatusEntry,
  statusTransitionFinding,
} from './stage-progress.ts';
import {
  coveredByStepPlan,
  advanceArrivalInterviewStage,
  canonicalProjectStage,
  currentStepPlan,
  hasStageOrder,
  HISTORICAL_STAGE_VALUES,
  interviewStageOfGuide,
  PLAN_STEPS,
  planStepOfGuide,
  isOpenInterviewStage,
  isProjectStage,
  LEGACY_STAGE_VALUES,
  matchesStageValues,
  PAUSED_STAGE,
  PROJECT_STAGE_ORDER,
  silentInterviewItems,
  SKIPPED_WHEN_NO_POST,
  STAGE_VALUES,
  stageIndex,
  stageOfStep,
  stepCoveredByApproval,
  stepPlanValue,
  isUnansweredCodeReadValue,
  unansweredCodeReadValues,
  type PlanStep,
} from './stages.ts';
import type { Json, JsonObject } from './templates.ts';
import { CURRENT_POST_QUESTION, isRetiredPostQuestion, SECTIONLESS_POST_ITEMS } from './waypoints.ts';
import { currentCameraChoice, hasKeyedCamera } from './camera-choice.ts';
import { CURRENT_SCENE_PATH, currentScene, currentSceneRig, partsSceneBuildPath, plateRegistration, sceneBinding, sceneBytes, SceneError, validateCurrentScene } from './scene.ts';
import { ACCEPTED_TURN_VALUES, depthPlanMoves, turnExtraGroupMoves } from './rig-version.ts';
import { checkRigReport, parseRigCheckReport, RIG_CHECK_REPORT_FILE } from './rig-check-report.ts';
import { validateRunRecord } from './run-record.ts';
import { matchesCitationSurface, postCompositionSetOffersScene, resolveAnswerValue } from './scene-authority.ts';
import { DirectionError, directionBytes, directionJson, directionPath, missingDirectionStepApprovals, missingPostPlanRows, POST_PLAN_ROWS } from './direction.ts';
import { isOpenOutputCommentFinding, type NextComment, withCurrentComments } from './comment-closures.ts';
import { adoptedRigInventoryMatches, amendedRigConfig, currentOutputMove, rigVisibleSwayMove, stagedMotionRigStatus, withStaleOutputs } from './next-stale.ts';
import { activeOwnerRule, barRuleOutput } from './plan-bar-amendments.ts';
import { readVisibleSwayRule } from './visible-sway.ts';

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

function isOpenInterviewTodo(finding: Finding, effectiveStage: string, openPaths?: ReadonlySet<string>): boolean {
  if (!isOpenInterviewStage(effectiveStage)) return false;
  if (finding.code === 'INTERVIEW_VALUE_UNANSWERED') return openPaths?.has(finding.path) === true;
  return finding.code === 'INTERVIEW_INCOMPLETE' || finding.code === 'INTERVIEW_CHOICE_REQUIRED';
}

const SCENE_OTHER_FOLLOW_UP = 'use the recorded Other words to draft concrete scene options with fragment.scene. Write the option text in the owner’s declared language. Register the new set for an owner pick, then cite that pick in scene write';
const COMPOSE_OTHER_FOLLOW_UP = 'use the recorded Other words to draft concrete composition options with fragment.compose. Start from the retained compose options and preserve the physics-only clip declarations in fragment.compose.character.with_idle when present. Write the prompts, labels, effects and recommendation reasons in the owner’s declared language. Register the new set, relay a concrete pick, then run next for the scene writer';

function pendingComposeOther(dir: string, item: Item): boolean {
  if (item.id !== CURRENT_POST_QUESTION || !hasPendingOther(item)) return false;
  const choice = isObject(item.raw) && isObject(item.raw.choice) ? item.raw.choice : undefined;
  try {
    return composableOptions(optionFile(dir, choice?.set).set).some(option => option.askId === item.id);
  } catch (error) {
    if (!(error instanceof ChoiceError)) throw error;
    return false;
  }
}

function postCompositionOtherFollowUp(dir: string, item: Item): string {
  return pendingComposeOther(dir, item) ? COMPOSE_OTHER_FOLLOW_UP : SCENE_OTHER_FOLLOW_UP;
}
const SCENE_OPTIONS_REPAIR_ACT = 'register a post_composition option set whose value options carry value.scene, then have the owner answer it before scene write';
const POST_RIG_REASK_PREFIX = 'The replaced rig was shown by';
const POST_CONTEXT_REMEDY_SOURCE = ' (from rig-create next)';

function delegatedAsks(dir: string, item: Item): string[] {
  const answer = item.state.state === 'user' || item.state.state === 'delegated' ? item.state.answer : null;
  if (answer) {
    const fromAsks = asArray(answer.asks)
      .filter((a): a is JsonObject => isObject(a) && a.state === 'delegated' && typeof a.id === 'string')
      .map(a => String(a.id));
    if (fromAsks.length > 0) return fromAsks;
    if (isObject(answer.agent_decision) && typeof answer.agent_decision.covers === 'string') {
      const covers = answer.agent_decision.covers.split(',').map(s => s.trim()).filter(Boolean);
      if (covers.length > 0) return covers;
    }
    if (isObject(answer.choice) && isObject(answer.choice.set)) {
      try {
        const { set } = optionFile(dir, answer.choice.set);
        const selected = selection(set, answer.choice);
        if (selected.autos.length > 0) return selected.autos;
      } catch { /* Fall back to question id. */ }
    }
  }
  return [item.id];
}

function decisionCommand(dir: string, item: Item): string {
  const fragments = delegatedAsks(dir, item)
    .map(ask => ` --fragment ${shellWord(`${ask}=<json>`)}`)
    .join('');
  return `rig-create interview-decision ${shellWord(item.id)} ${shellWord(dir)} --by agent --reasoning-file '<file>'${fragments}`;
}

function adoptionMove(dir: string, project: JsonObject, kind: CurrentKind): NextMove | undefined {
  const source = resolveAdoptSource(project, kind);
  if (!source.ok || !source.files.every(file => producerHashMatches(dir, file.path, file.sha256, file.bytes))) return;
  const field = `current.${kind}`;
  return { role: 'agent', field, awaits: field,
    command: `rig-create record ${kind} --adopt ${shellWord(dir)}`,
    act: `Adopt the bound ${kind} output of v${source.version} in place.` };
}

function producerHashMatches(dir: string, path: string, sha256: Json | undefined, size?: number): boolean {
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) return false;
  try {
    const bytes = readFileSync(literalFile(dir, path));
    return (size === undefined || bytes.length === size) && createHash('sha256').update(bytes).digest('hex') === sha256;
  }
  catch { return false; }
}

function optionCommand(id: string, dir: string): string {
  return `rig-create interview-options ${shellWord(id)} ${shellWord(dir)} --file '<option-set.json>'`;
}

function emptyPlacementMove(dir: string, item: Item, placement: NonNullable<ReturnType<typeof recordedComposePlacement>>,
  canvas?: { width: number; height: number }, choice?: CompositionChoiceRef, authoredCamera = false): NextMove {
  const size = canvas ? `${canvas.width}x${canvas.height} ` : '';
  const cameraRedraft = authoredCamera
    ? ' For the redraft, retain a fresh keyed Parts scene with the same offset and bind its path and SHA-256 in fragment.compose.camera_scene.'
    : '';
  return {
    role: 'agent', field: item.path, awaits: item.path,
    command: optionCommand(item.id, dir),
    act: `Parts reports an empty canvas placement${formatCompositionChoiceRef(choice)}: character ${JSON.stringify(placement.id)} bounds [${placement.bounds.join(', ')}] lie outside the ${size}canvas (clip: "empty"), so compose would fail. Draft a fresh ${item.id} option set with a fragment.compose.character.offset that keeps the bounds of the assembled part boxes in frame, register it, then run next to preview and relay the owner's pick in chat.${cameraRedraft}`,
  };
}

function authoredCandidatePlacement(dir: string, project: JsonObject, value: ComposeValueSpec, binding: JsonObject) {
  const source = { path: String(binding.path), sha256: String(binding.sha256) };
  const snapshots = new Map<string, Buffer>();
  const bytes = sceneBytes(dir, source.path, 'INTERVIEW_CAMERA_SCENE_INVALID', snapshots);
  if (sha256(bytes) !== source.sha256) return;
  const scene = directionJson(bytes, source.path);
  const { build, character, idle, registered } = readComposeSceneInputs(dir, project, source, scene, snapshots);
  if (composeValueMismatch(value, scene, character, idle, registered) || typeof idle.duration !== 'number') return;
  validateComposeDuration(source.path, { value, take: idle.duration, sceneIdle: idle.duration });
  const rig = isObject(project.current) ? project.current.rig : undefined;
  const buildMatches = isObject(rig) && isObject(rig.adopted)
    ? adoptedComposeBuildMatches(dir, project, build)
    : currentComposeBuildMatches(dir, project, build);
  // The scratch query reads recorded Parts bytes, so require the authored build to match them first.
  if (buildMatches) return recordedComposePlacement(dir, project, scene);
}

function pendingCompositionPlacement(dir: string, project: JsonObject, item: Item, now: number): NextMove | undefined {
  const binding = pendingInterviewOptions(item);
  if (!sceneBinding(binding)) return;
  try {
    const { set } = optionFile(dir, binding);
    const selection = resolveCandidateSet(dir, project, item.id, String(set.id), now);
    const { rig } = currentSceneRig(dir, project);
    if (!sceneBinding(rig.model)) return;
    for (const option of selection.options) {
      try {
        const value = readComposeValue(option.compose, `options[${option.optionId}].fragment.compose`);
        const camera = value.camera_scene;
        let placement: ReturnType<typeof recordedComposePlacement>;
        if (camera !== undefined) {
          if (!sceneBinding(camera)) continue;
          placement = authoredCandidatePlacement(dir, project, value, camera);
        } else {
          const { bytes } = deriveFixedCompositionScene(dir, project, value, String(rig.model.path), true);
          placement = recordedComposePlacement(dir, project, directionJson(bytes, PARTS_SCENE_PATH));
        }
        if (placement?.clip === 'empty') return emptyPlacementMove(dir, item, placement, value.canvas,
          { setPath: String(selection.binding.path), optionId: option.optionId }, camera !== undefined);
      } catch (error) {
        if (!(error instanceof ComposeValueError || error instanceof DirectionError || error instanceof SceneError)) throw error;
      }
    }
  } catch (error) {
    if (!(error instanceof ChoiceError || error instanceof Refusal || error instanceof SceneError)) throw error;
  }
}

const BACKGROUND_PLATE_MASK = ' The assembled figure mask needs the original painting on the same pixel grid. '
  + 'If the dimensions differ, run rig-parts comfy matte on the painting and use --mask-from matte:<matte-out>. '
  + 'To use the assembled figure mask,';
const ASSEMBLE_PLATE_MASK = ' run rig-parts assemble with config.scene in a separate output directory and use --mask-from figure-mask:<assemble-out>/rig. Assemble at the painting pixel dimensions for this mask.';

function backgroundPlateMaskGuidance(dir: string, project: JsonObject): string {
  const fallback = BACKGROUND_PLATE_MASK + ASSEMBLE_PLATE_MASK;
  const parts = isObject(project.current) && isObject(project.current.parts) ? project.current.parts : undefined;
  if (!parts) return fallback;
  const [source] = partsReplacementChain(parts);
  const root = 'outputs/parts';
  const runPath = `${root}/${RUN_RECORD_NAME}`;
  const maskPath = `${root}/rig/figure_rig.png`;
  if (!source || !isObject(source.run) || source.run.path !== runPath) return fallback;
  const mask = asArray(source.files).filter(isObject).find(file => file.path === maskPath);
  const manifestHash = currentPartsManifestHash(source);
  if (!mask || !manifestHash) return fallback;
  if (source === parts) {
    return BACKGROUND_PLATE_MASK + ' use --mask-from figure-mask:outputs/parts/rig.';
  }

  const log = spawnGitSync(['log', '--format=%H', '--diff-filter=AM', '--', runPath],
    { cwd: dir, encoding: 'utf8', replaceObjects: false, optionalLocks: false });
  const bindings = [
    { path: runPath, sha256: source.run.sha256 },
    { path: `${root}/rig/parts.json`, sha256: manifestHash },
    { path: maskPath, sha256: mask.sha256 },
  ];
  const commit = log.status === 0 && log.stdout.trim().split('\n').find(sha =>
    /^[a-f0-9]{40,64}$/.test(sha) && bindings.every(binding => {
      const file = spawnGitSync(['show', `${sha}:./${binding.path}`], { cwd: dir, replaceObjects: false });
      return file.status === 0 && sha256(file.stdout) === binding.sha256;
    }));
  if (!commit) return fallback;
  return BACKGROUND_PLATE_MASK + ' restore the original stamped assemble tree. Run this from the project root.'
    + `\n    scratch=$(mktemp -d) && git --no-replace-objects archive --prefix=outputs/parts/ ${commit}:./outputs/parts | tar -xf - -C "$scratch"`
    + '\n    Use --mask-from "figure-mask:$scratch/outputs/parts/rig".';
}

/** Registration precedes every consumer, including a scene blocked on its missing input row. */
function plateInputMoves(dir: string, project: JsonObject, items: Item[], now: number, guideBackground: boolean): NextMove[] {
  const paths = new Set<string>();
  const backgrounds = new Set<string>();
  const addPath = (path: Json | undefined, background: boolean): void => {
    if (typeof path !== 'string') return;
    paths.add(path);
    if (background) backgrounds.add(path);
  };
  const scenePaths = (scene: JsonObject): void => {
    for (const role of ['background', 'foreground']) if (isObject(scene[role])) addPath(scene[role].path, role === 'background');
    for (const plate of asArray(scene.plates).filter(isObject)) addPath(plate.path ?? plate.image, plate.role === 'background');
  };
  const valuePaths = (value: Json | undefined): void => {
    if (Array.isArray(value)) { value.forEach(valuePaths); return; }
    if (!isObject(value)) return;
    if (isObject(value.scene)) scenePaths(value.scene);
    if (isObject(value.compose)) scenePaths(value.compose);
  };
  for (const item of items) {
    const answer = item.state.state === 'user' || item.state.state === 'delegated' ? item.state.answer : null;
    const bindings = [item.record.pending_options, answer && isObject(answer.choice) ? answer.choice.set : undefined];
    for (const binding of bindings) {
      if (!isObject(binding)) continue;
      try {
        const { set } = optionFile(dir, binding);
        for (const ask of asArray(set.asks).filter(isObject)) {
          for (const option of asArray(ask.options).filter(isObject)) if (option.kind === 'value') valuePaths(option.fragment);
        }
      } catch (error) {
        if (!(error instanceof ChoiceError)) throw error;
        // Check already names the invalid option binding; do not use unbound bytes.
      }
    }
    if (answer) {
      valuePaths(answer.value);
      if (isObject(answer.agent_decision)) valuePaths(answer.agent_decision.value);
    }
  }
  try {
    const entry = currentScene(project, now);
    if (entry) {
      const bytes = sceneBytes(dir, String(entry.path), 'SCENE_FILE_CHANGED');
      if (createHash('sha256').update(bytes).digest('hex') === entry.sha256) {
        const scene: Json = JSON.parse(bytes.toString('utf8'));
        if (isObject(scene)) scenePaths(scene);
      }
    }
  } catch (error) {
    if (!(error instanceof SceneError) && !(error instanceof SyntaxError)) throw error;
    // The check owns malformed or changed scene refusals.
  }
  let guidance: string | undefined;
  return [...paths].flatMap(path => {
    // A changed registered input needs restoration, never a duplicate input add.
    if (asArray(project.inputs).some(input => isObject(input) && input.path === path)) return [];
    try {
      const bytes = sceneBytes(dir, path, 'SCENE_PLATE_CHANGED');
      if (plateRegistration(project, { path, sha256: createHash('sha256').update(bytes).digest('hex') })) return [];
    } catch (error) {
      if (!(error instanceof SceneError)) throw error;
      return []; // Only existing, readable, project-contained plate files can be registered.
    }
    const field = `inputs[path=${path}]`;
    const mask = guideBackground && backgrounds.has(path) ? guidance ??= backgroundPlateMaskGuidance(dir, project) : '';
    return [{ role: 'agent' as const, field, awaits: field,
      command: `rig-create input add ${shellWord(path.startsWith('-') ? `./${path}` : path)} ${shellWord(dir)} --origin '<origin>'`,
      act: `register ${path} with its source origin before using it in the option set or scene. Fill <origin> with the name of the plate's source asset or provider, or describe how you made it.${mask}` }];
  });
}

function hasUnregisteredInputFiles(dir: string, project: JsonObject, layerInputPaths: readonly string[]): boolean {
  const registeredPaths = new Set([...layerInputPaths, ...asArray(project.inputs).filter(isObject)
    .flatMap(entry => typeof entry.path === 'string' ? [entry.path] : [])]);
  let rootReal: string;
  try { rootReal = realpathSync(dir); } catch { return false; }
  const scan = (relDir: string): boolean => {
    let entries: Dirent[];
    try {
      const target = join(dir, relDir);
      if (lstatSync(target).isSymbolicLink() || realpathSync(target) !== join(rootReal, relDir)) return false;
      entries = readdirSync(target, { withFileTypes: true });
    } catch { return false; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const relPath = `${relDir}/${entry.name}`;
      if (relPath === 'inputs/references') continue;
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        if (scan(relPath)) return true;
        continue;
      }
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      if (registeredPaths.has(relPath)) continue;
      try {
        const bytes = readFileSync(literalFile(dir, relPath));
        if (plateRegistration(project, { path: relPath, sha256: sha256(bytes) })) continue;
      } catch { continue; }
      return true;
    }
    return false;
  };
  return scan('inputs');
}

function needsPostPlateRegistration(dir: string, project: JsonObject, layerInputPaths: readonly string[]): boolean {
  if (hasUnregisteredInputFiles(dir, project, layerInputPaths)) return true;
  const isPlatePath = (path: unknown): path is string =>
    typeof path === 'string' && path.trim().length > 0 && path !== project.painting && !path.startsWith('inputs/references/');
  if (asArray(project.inputs).some(entry => isObject(entry) && isPlatePath(entry.path))) return false;
  return !asArray(project.derived).some(entry => isObject(entry) && entry.kind === 'prepared-input'
    && isPlatePath(entry.path) && plateRegistration(project, { path: entry.path, sha256: String(entry.sha256 ?? '') }) !== null);
}

const OWNER_CHAT_COMMAND_FLAGS = "--by '<owner>' --owner-chat '<words file>' --said-at '<ISO date>' --relayed-by '<operator>'";

function currentReviewKind(stage: 'rig-review' | 'direction-review'): 'rig' | 'direction' {
  return stage === 'rig-review' ? 'rig' : 'direction';
}

function currentReviewOutput(dir: string, project: JsonObject, stage: 'rig-review' | 'direction-review'): boolean {
  try { return selectSignoffTarget(dir, project, stage) !== undefined; }
  catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return false;
  }
}

function ownerChatSignoffCommand(dir: string, project: JsonObject, act: NextReviewAct, writer: string): string | undefined {
  if (act.kind !== 'signoff') return;
  if (isCurrentProject(project) && isPublishAdvanceStage(act.stage)) {
    if (!currentReviewOutput(dir, project, act.stage) || correctionApprovalFindings(project, act.stage).length > 0) return;
    return `rig-create ${writer} ${shellWord(dir)} ${OWNER_CHAT_COMMAND_FLAGS}`;
  }
  if (['interview', 'plan-approved', 'rigging-interview', 'post-interview'].includes(act.stage)) {
    return `rig-create ${writer} ${shellWord(dir)} ${OWNER_CHAT_COMMAND_FLAGS}`;
  }
}

interface PendingQuestionMove {
  stage: string;
  questionId: string;
  optionSetId: string;
}

const pendingQuestionMoves = new WeakMap<NextMove, PendingQuestionMove>();

function ownerChatPickMoves(dir: string, project: JsonObject, move: NextMove, question: string): NextMove[] {
  const item = collectItems(project, { collection: loadCollection(dir) }).find(item => item.id === question);
  const binding = item?.record.pending_options;
  if (!isObject(binding) || typeof binding.path !== 'string' || typeof binding.sha256 !== 'string') return [move];
  try {
    const { set } = optionFile(dir, binding);
    const asks = asArray(set.asks).filter(isObject);
    const picks = asks.map(ask => ` --pick ${shellWord(`${String(ask.id)}=<option-id>`)}`).join('');
    const options = question === CURRENT_POST_QUESTION ? asks.flatMap(ask => asArray(ask.options).filter(isObject).filter(option => option.kind !== 'auto').map(option => {
      const { label, effect, reason } = compositionOptionText(dir, project, option);
      return [`  ${String(option.id)} — ${label}`, effect, reason].filter(Boolean).join(' ');
    })) : [];
    const compositionAsk = question === CURRENT_POST_QUESTION ? asks.find(ask => ask.id === question) : undefined;
    const compositionOptions = asArray(compositionAsk?.options).filter(isObject);
    const auto = compositionOptions.find(option => option.kind === 'auto');
    const delegation = typeof auto?.id === 'string' && recommendedValueOption(compositionOptions)
      ? `. If the owner hands the choice back, pass the set's auto option id with --pick ${shellWord(`${question}=${auto.id}`)} to select the recommended option.`
      : '';
    const other = compositionOptions.find(option => option.kind === 'other');
    const relay = `rig-create interview-answer ${shellWord(question)} ${shellWord(dir)} --set ${shellWord(binding.path)} --sha256 ${shellWord(binding.sha256)} ${OWNER_CHAT_COMMAND_FLAGS}`;
    const ask = options.length ? { ...move, act: [move.act, ...options].join('\n') } : move;
    return [ask, {
      ...move,
      command: `${relay}${picks}`,
      act: `relay the owner chat answer for ${question} and explicit option ids from the displayed set${delegation}`,
      review_act: undefined,
    }, ...(typeof other?.id === 'string' && composableOptions(set).length > 0 ? [{
      ...move,
      command: `${relay} --pick ${shellWord(`${question}=${other.id}`)} --other ${shellWord(`${question}=<words file>`)}`,
      act: 'If the owner chose Other, use the same file of their exact words for both placeholders, then run next for the redraft.',
      review_act: undefined,
    }] : [])];
  } catch { /* The check's named option-file refusal supplies the repair route. */ }
  return [move];
}

const OPEN_REVIEW_HOST = 'run the first open in the background and share its URL once; later opens publish into the running host and exit';

function candidatePreviewMove(dir: string, project: JsonObject, move: NextMove, meta: PendingQuestionMove): NextMove[] {
  if (!isObject(project.current)
    || !isObject(project.current.rig) || !isObject(project.current.motion)) return [];
  const item = collectItems(project, { collection: loadCollection(dir) }).find(item => item.kind === 'post' && item.id === meta.questionId);
  const binding = item && pendingInterviewOptions(item);
  if (!binding) return [];
  try {
    const { set } = optionFile(dir, binding);
    if (set.stage !== 'post-interview' || composableOptions(set).length === 0) return [];
  } catch { return []; }
  return [{
    role: 'agent',
    field: move.field,
    awaits: move.awaits,
    command: `rig-create candidate open ${shellWord(dir)} --question ${shellWord(meta.questionId)} --set ${shellWord(meta.optionSetId)} --reviewer '<reviewer>' --role owner`,
    act: 'Open the candidate previews for this option set so the owner can look before choosing in chat. Run the first open in the background and share the preview URLs once. It runs until answered.',
  }];
}

function chatQuestionMoves(dir: string, project: JsonObject, move: NextMove, meta: PendingQuestionMove): NextMove[] {
  return [
    ...candidatePreviewMove(dir, project, move, meta),
    ...ownerChatPickMoves(dir, project, move, meta.questionId),
  ];
}

function questionCommands(dir: string, project: JsonObject, move: NextMove, meta: PendingQuestionMove): NextMove[] {
  const root = shellWord(dir);
  return [
    ...chatQuestionMoves(dir, project, move, meta),
    {
      role: 'agent',
      field: move.field,
      awaits: move.awaits,
      command: `rig-create job open ${root} --question ${shellWord(meta.questionId)} --reviewer '<reviewer>' --role owner`,
      act: `optional: publish option set ${meta.optionSetId} to Review to show its images for looking and commenting; ${OPEN_REVIEW_HOST}`,
    },
  ];
}

function numberedStageSignoffMove(dir: string, stage: string, effectiveStage: string, move: NextMove): NextMove {
  if (stage !== effectiveStage || move.unanswered_by_record
    || !['interview', 'plan-approved', 'rigging-interview', 'post-interview'].includes(stage)) return move;
  return { ...move, command: `rig-create signoff ${stage} ${shellWord(dir)} ${OWNER_CHAT_COMMAND_FLAGS}`,
    act: 'Relay the owner chat signoff with exact words, owner date and relay identity.' };
}

function stageQuestionCommands(dir: string, project: JsonObject, questions: { move: NextMove; meta: PendingQuestionMove }[]): NextMove[] {
  const root = shellWord(dir);
  const names = questions.map(({ meta }) => meta.questionId).join(', ');
  const awaits = questions.map(({ move }) => move.awaits).join(', ');
  return [
    ...questions.flatMap(({ move, meta }) => chatQuestionMoves(dir, project, move, meta)),
    {
      role: 'agent',
      field: 'interview',
      awaits,
      command: `rig-create job open ${root} --questions --reviewer '<reviewer>' --role owner`,
      act: `optional: publish the pending sets for ${names} on one Review page to show their images for looking and commenting; ${OPEN_REVIEW_HOST}`,
    },
  ];
}

function interviewQuestionMoves(dir: string, stageItems: Item[], effectiveStage: string): NextMove[] {
  const moves: NextMove[] = [];
  for (const item of stageItems) {
    const answerField = item.path;
    const questionPath = item.path.replace(/\.(answer|guide)$/, '');
    const pendingOpts = pendingInterviewOptions(item);
    if (pendingOpts !== undefined || item.state.state === 'silent' || hasPendingOther(item)) {
      if (pendingOpts !== undefined) {
        let optSetId = typeof pendingOpts.id === 'string' ? pendingOpts.id : '';
        if (!optSetId && typeof pendingOpts.path === 'string') {
          try {
            const rawSet = JSON.parse(readFileSync(join(dir, pendingOpts.path), 'utf8')) as JsonObject;
            if (typeof rawSet.id === 'string') optSetId = rawSet.id;
          } catch {
            optSetId = pendingOpts.path;
          }
        }
        const move: NextMove = {
          role: 'human',
          field: pendingInterviewOptionsPath(item),
          awaits: answerField,
          command: null,
          act: `ask the owner in chat for ${questionPath} (option set ${optSetId}), then relay the answer with interview-answer --owner-chat`,
        };
        pendingQuestionMoves.set(move, { stage: effectiveStage, questionId: item.id, optionSetId: optSetId });
        moves.push(move);
      } else if (hasPendingOther(item)) {
        const followUp = item.id === 'post_composition'
          ? postCompositionOtherFollowUp(dir, item)
          : `redraft the option-set file for ${item.id} with a tailored value option and register it for an owner pick, or re-answer with --other-fragment`;
        moves.push({
          role: 'agent',
          field: answerField,
          awaits: answerField,
          command: optionCommand(item.id, dir),
          act: `${answerField} has a pending Other (INTERVIEW_CHOICE_REQUIRED): ${followUp}`,
          unanswered_by_record: answerField,
        });
      } else {
        const placement = item.id === CURRENT_POST_QUESTION
          ? '. Set fragment.compose.character.offset to [x, y] in pixels from the top-left of the output canvas sized by fragment.compose.canvas, placing the character rig stage’s top-left there (x right, y down).'
            + ' Keep the bounds of the assembled part boxes inside the canvas unless the owner requested otherwise.'
            + ' Keep fragment.compose.character.scale at 1 because compose may refuse other scales, and if the owner asks to resize the character in frame, explain that this release has no supported resize and offer an offset adjustment.'
          : '';
        moves.push({
          role: 'agent',
          field: answerField,
          awaits: answerField,
          command: optionCommand(item.id, dir),
          act: `draft an option-set file for ${item.id}, then register it for the owner's pick in chat${placement}`,
          unanswered_by_record: pendingInterviewOptionsPath(item),
        });
      }
    } else if (isUndecidedDelegation(item)) {
      const decisionField = `${answerField}.agent_decision`;
      // interview-decision refuses answers without an adopted choice (choice-writers.ts), so a
      // preserved sentence-format delegation keeps the authored-record move it had before.
      const adopted = isObject(item.raw) && isObject(item.raw.choice);
      if (adopted && SECTIONLESS_POST_ITEMS.includes(item.id)) {
        moves.push({
          role: 'agent', field: answerField, awaits: answerField,
          command: optionCommand(item.id, dir),
          act: `register a fresh option set for ${item.id}, ask the owner in chat for a concrete choice, then relay it with interview-answer --owner-chat`,
          unanswered_by_record: decisionField,
        });
        continue;
      }
      moves.push(adopted ? {
        role: 'agent',
        field: answerField,
        awaits: decisionField,
        command: decisionCommand(dir, item),
        act: `record agent decision and rationale for ${decisionField}. For each Auto ask, write the decision fragment to a JSON file. In --fragment ASK=<json>, replace <json> with the path to that file.`,
        unanswered_by_record: decisionField,
      } : {
        role: 'human',
        field: answerField,
        awaits: decisionField,
        command: null,
        act: `unanswered by record: ${decisionField} requires authored decision and rationale`,
        unanswered_by_record: decisionField,
      });
    }
  }
  return moves;
}

const DECISION_VALUE_SHAPES = new Map([
  ['rig_type', `a JSON string, one of ${RIG_TYPES.map(value => JSON.stringify(value)).join(', ')}`],
  ['assemble', `an object with "project" set to ${ASSEMBLE_VALUE_OPTIONS.project.map(value => JSON.stringify(value)).join(' or ')}. `
    + 'Core uses the part mask as its boundary. Visible follows the painting rim and can include backdrop pixels. '
    + `For visible projection, include "ground" set to ${ASSEMBLE_VALUE_OPTIONS.ground.map(value => JSON.stringify(value)).join(' or ')}`],
  ['turn', `one of ${ACCEPTED_TURN_VALUES.map(value => JSON.stringify(value)).join(', ')}`],
  ['meshes', MESHES_KEY_HINT],
]);

function codeReadValueMove(dir: string, item: Item): NextMove {
  const shape = DECISION_VALUE_SHAPES.get(item.id);
  return {
    role: 'agent', field: item.path, awaits: item.path,
    command: `rig-create interview-decision ${shellWord(item.id)} ${shellWord(dir)} --by agent --reasoning-file '<why.md>' --value-file '<value.json>' --plan-quote-file '<plan sentence>'`,
    act: `record the ${item.id} value the ${planStepOfGuide(item.id, item.kind === 'post')} plan states in plain words. Put that exact sentence in the quote file. Write your rationale for the plan-stated value in a UTF-8 text file and pass its path as --reasoning-file <why.md>.`,
    ...(shape === undefined ? {} : { value_shape: shape }),
    unanswered_by_record: item.path,
  };
}

/**
 * New work gets one plan per step (INTERVIEW.md § Step plans).
 * Composition keeps its owner route when a direction plan exists.
 * A numbered interview retains its earlier proposal and question sequence.
 */
function stepPlanQuestions(dir: string, project: JsonObject, stageItems: Item[], currentPath: boolean, compositionReady: boolean): { questionItems: Item[]; moves: NextMove[] } {
  const started = !currentPath && stageItems.some(item => pendingInterviewOptions(item) !== undefined
    || ((item.state.state === 'user' || item.state.state === 'delegated') && !stepPlanValue(project, item, item.state.answer)));
  const uncovered = stageItems.filter(item => !coveredByStepPlan(project, item));
  const ownerChoice = (item: Item) => item.kind === 'post'
    && (currentPath ? item.id === CURRENT_POST_QUESTION : SECTIONLESS_POST_ITEMS.includes(item.id));
  const questionItems = currentPath
    ? stageItems.filter(item => ownerChoice(item) ? compositionReady : !coveredByStepPlan(project, item))
    : [...uncovered.filter(item => started || item.state.state !== 'silent'),
      ...stageItems.filter(item => ownerChoice(item) && coveredByStepPlan(project, item))];
  if (started) return { questionItems, moves: [] };
  // Code reads these values, so a covered question still gets one, stated in the plan's prose.
  const values = stageItems.filter(item => isUnansweredCodeReadValue(project, item))
    .map(item => codeReadValueMove(dir, item));
  const steps = new Set(uncovered.filter(item => item.state.state === 'silent').map(item => planStepOfGuide(item.id, item.kind === 'post')));
  if (currentPath && project.stage === 'direction' && stageItems.some(item => item.kind === 'post')
    && !postNotPassed({ items: stageItems }) && !currentStepPlan(project, 'direction')) {
    steps.add('direction');
  }
  const moves = PLAN_STEPS.filter(step => steps.has(step)).map((step): NextMove => ({
    role: 'agent', field: 'interview.step_plans', awaits: `interview.step_plans[step=${step}]`,
    command: `rig-create plan propose ${step} ${shellWord(dir)} --file '<plans/${step}.md>' --by agent`,
    act: `write one ${step} plan for the whole figure: what you will do and why, in the owner's language. Propose it at once and talk the direction through in chat or Review comments; record what the person says with plan feedback. Feedback is discussion, not a gate`
      + (currentPath && step === 'motion'
        ? '. For a rig with a tagged torso, plan a visible chest breath in the idle (a translate track on the bone that moves the torso), since the rig check requires it and offers no waiver.'
        : ''),
    unanswered_by_record: `interview.step_plans[step=${step}]`,
  }));
  return { questionItems, moves: [...moves, ...values] };
}

function stepPlanChatMove(dir: string, project: JsonObject, step: PlanStep,
  { refusals, warnings }: Pick<CheckReport, 'refusals' | 'warnings'>): NextMove | undefined {
  const plan = currentStepPlan(project, step);
  if (typeof plan?.path !== 'string' || typeof plan.sha256 !== 'string') return;
  const plans = isObject(project.interview) ? asArray(project.interview.step_plans) : [];
  const index = plans.indexOf(plan);
  const planPath = `interview.step_plans[${index}]`;
  if ([...refusals, ...warnings].some(finding => finding.path === planPath)) return;
  const field = `${planPath}.feedback`;
  // The motion feedback chronology warning explicitly retains earlier-release feedback.
  const feedbackFindings = [...refusals, ...warnings.filter(finding =>
    step !== 'motion' || finding.code !== 'STEP_PLAN_FEEDBACK_PREDATES_PLAN')];
  // A rigging revision can answer feedback while the reply remains on the proposal the owner saw.
  const hasFeedback = plans.some((proposal, proposalIndex) => {
    if (!isObject(proposal) || proposal.step !== step || proposalIndex > index
      || (step !== 'rigging' && proposalIndex !== index)) return false;
    const proposalPath = `interview.step_plans[${proposalIndex}]`;
    if (feedbackFindings.some(finding => finding.path === proposalPath)) return false;
    return asArray(proposal.feedback).some((entry, feedbackIndex) => {
      const path = `${proposalPath}.feedback[${feedbackIndex}]`;
      return isObject(entry) && !feedbackFindings.some(finding => finding.path === path || finding.path.startsWith(`${path}.`));
    });
  });
  if (hasFeedback) return;
  const target = step === 'motion' && validMotionPlanFacts(plan.motion_facts)
    ? `--proposal ${index}:${stepPlanProposalHash(plan)}` : `--sha256 ${shellWord(plan.sha256)}`;
  return {
    role: 'agent', field, awaits: field,
    command: `rig-create plan feedback ${step} ${shellWord(dir)} ${target} --words-file '<words file>' --by '<owner>' --said-at '<ISO date>' --relayed-by '<operator>'`,
    act: `Read the proposed plan at ${JSON.stringify(plan.path)}. If it says to ask the owner about a question it covers, ask it in chat and record the owner's exact reply with this command. Skip questions already answered. Stage work can continue before a reply.`,
  };
}

function physicsChoiceMoves(move: NextMove, flags = [true, false]): NextMove[] {
  return flags.map(required => ({
    ...move,
    command: `${move.command} ${required ? '--physics-required' : '--no-physics-required'}`,
    act: `${required ? 'If the constraints plan calls for physics' : 'If the constraints plan calls for no physics'}, choose this command. ${move.act}`,
  }));
}

function interviewPlanMoves(dir: string, project: JsonObject, stageItems: Item[], stage: string, steps: JsonObject[],
  currentPath: boolean, postRecovery = false) {
  const phase = postRecovery || stage === 'post-interview' ? 'post' : 'rig';
  const exactPostRows = phase === 'post' && (currentPath || postRecovery);
  const postRows = currentPath ? missingPostPlanRows([], true) : POST_PLAN_ROWS;
  const planIds = phase === 'post' ? postRows.map(row => row.id) : requiredInterviewSteps(stage);
  const guideForStep = (id: string) => postRows.find(row => row.id === id)?.guide ?? id;
  const missingPlanIds = exactPostRows ? missingPostPlanRows(steps, currentPath).map(row => row.id)
    : planIds.filter(id => !steps.some(step => step.phase === phase && (step.id === id
      || phase === 'post' && asArray(step.rests_on).includes(guideForStep(id)))));
  const lastOrder = Math.max(0, ...steps.map(step => Number(step.order) || 0));
  const moves: NextMove[] = [];
  for (const [index, id] of missingPlanIds.entries()) {
    const guideId = guideForStep(id);
    const item = stageItems.find(item => item.id === guideId);
    if (!item || (item.state.state === 'silent' && !coveredByStepPlan(project, item)) || hasPendingOther(item) || isUndecidedDelegation(item)) continue;
    if (currentPath && phase === 'post' && (!answered(item.state) || pendingInterviewOptions(item))) continue;
    const order = lastOrder + index + 1;
    const command = `rig-create plan add ${id} ${shellWord(dir)} --by agent`;
    const derived = derivedPlanFields(project, id);
    const move: NextMove = { role: 'agent', field: 'plan.steps', awaits: 'plan.steps',
      command: derived ? command : `${command} --phase ${phase} --order ${order} --does '<work>' --produces '<result>' --rests-on ${guideId} --bar '<acceptance bar>'`,
      act: derived ? `Record the ${id} row from the ${guideId} basis.` : postRecovery
        ? `Record the ${id} plan step from the recorded ${guideId} answer; replace the work, result and acceptance bar placeholders.`
        : `author the ${id} plan step at ${stage}; replace the work, result and acceptance bar placeholders`,
      unanswered_by_record: 'plan.steps' };
    moves.push(...(currentPath && phase === 'rig' && id === PHYSICS_PLAN_STEP ? physicsChoiceMoves(move) : [move]));
  }
  return { planIds, missingPlanIds, moves };
}

function runnableNextMoves(dir: string, project: JsonObject, effectiveStage: string, moves: NextMove[]): NextMove[] {
  const stageQuestions = moves.flatMap(move => {
    const meta = pendingQuestionMoves.get(move);
    return meta && meta.stage === effectiveStage && !move.unanswered_by_record ? [{ move, meta }] : [];
  });
  const groupedQuestions = stageQuestions.length > 1 ? new Set(stageQuestions.map(entry => entry.move)) : null;
  return moves.flatMap(move => {
    if (groupedQuestions?.has(move)) {
      return move === stageQuestions[0]!.move ? stageQuestionCommands(dir, project, stageQuestions) : [];
    }
    const questionMeta = pendingQuestionMoves.get(move);
    if (questionMeta) {
      return questionMeta.stage === effectiveStage && !move.unanswered_by_record
        ? questionCommands(dir, project, move, questionMeta)
        : [move];
    }
    return [move];
  });
}

function withReplacedRigPostAnswers(dir: string, project: JsonObject, items: Item[], next: NextReport, now: number,
  rebuild: PostRebuild, compositionReady: boolean): NextReport {
  const warning = postRebuildWarning(rebuild);
  if (warning) next = { ...next, warnings: [...(next.warnings ?? []), warning] };
  const repairs = items.flatMap((item): NextMove[] => {
    if (item.kind !== 'post' || item.id !== CURRENT_POST_QUESTION) return [];
    const choice = rebuild.choices.get(item.id);
    if (!compositionReady || !choice?.reask) return [];
    if (choice.reask.code === 'INTERVIEW_REASK_PENDING') {
      const questions = interviewQuestionMoves(dir, [item], next.effective_stage);
      if (optionPublicationStage(project, next.effective_stage, now) === 'post-interview') {
        return runnableNextMoves(dir, project, next.effective_stage, questions);
      }
      return questions.flatMap(move => {
        const meta = pendingQuestionMoves.get(move);
        return meta ? chatQuestionMoves(dir, project, move, meta) : [move];
      });
    }
    return [{ role: 'agent', field: item.path, awaits: item.path, command: optionCommand(item.id, dir),
      act: `${POST_RIG_REASK_PREFIX} ${choice.setPath}. Draft post_composition options using post_option_context and register the new set. Use candidate open to render the previews, then relay the owner's pick in chat. Cite only the new composition in direction write. ${choice.reask.code}: ${choice.reask.message}` }];
  });
  if (repairs.length === 0) {
    // A rebuilt take still needs recording even when the old project is accepted.
    if (stageIndex(next.effective_stage) < stageIndex('post')) return next;
    const moves = next.moves.filter(move => move.field !== 'stage'
      || !/^rig-create advance (?:direction|accepted) /.test(move.command ?? ''));
    return { ...next, accepted: false, moves,
      awaits: next.awaits.filter(target => target !== 'project.stage' || moves.some(move => move.awaits === target)) };
  }

  const awaiting = new Set(repairs.map(move => move.awaits));
  const removed = new Set<string>();
  const moves = next.moves.filter(move => {
    const usesDirection = [CURRENT_SCENE_PATH, CURRENT_DIRECTION_PATH, 'current.direction', 'stage'].includes(move.field);
    if (!usesDirection && !move.awaits.split(', ').some(target => awaiting.has(target))) return true;
    removed.add(move.awaits);
    return false;
  });
  const { direction_intent_follow_up: _followUp, ...rest } = next;
  return { ...rest, accepted: false, awaits: [...new Set([...awaiting,
    ...next.awaits.filter(target => !removed.has(target) || moves.some(move => move.awaits === target))])], moves: [...repairs, ...moves] };
}

function postAnswerNewerThan(items: Item[], at: number): boolean {
  return items.some(item => item.kind === 'post' && !pendingInterviewOptions(item)
    && (item.state.state === 'user' || item.state.state === 'delegated')
    && Date.parse(String(item.state.answer.at)) > at);
}

function answeredPostCompositionSetLacksScene(dir: string, item: Item | undefined): boolean {
  if (!item || (item.state.state !== 'user' && item.state.state !== 'delegated')) return false;
  const answer = item.state.answer;
  const resolved = item.state.state === 'delegated' && isObject(answer.agent_decision)
    ? answer.agent_decision.value
    : answer.value;
  if (isObject(resolved) && isObject(resolved.scene)) return false;
  if (!isObject(answer.choice) || !isObject(answer.choice.set)) return false;
  try {
    const { set } = optionFile(dir, answer.choice.set);
    return !postCompositionSetOffersScene(set);
  } catch {
    return false;
  }
}

function postCompositionSceneRepairMoves(
  dir: string,
  project: JsonObject,
  item: Item | undefined,
  effectiveStage: string,
  now: number,
): NextMove[] {
  if (!item || !answeredPostCompositionSetLacksScene(dir, item)) return [];
  const pending = pendingInterviewOptions(item);
  if (pending !== undefined) {
    if (optionPublicationStage(project, effectiveStage, now) === 'post-interview') {
      return interviewQuestionMoves(dir, [item], effectiveStage);
    }
    let optSetId = typeof pending.id === 'string' ? pending.id : '';
    if (!optSetId && typeof pending.path === 'string') {
      try {
        const rawSet = JSON.parse(readFileSync(join(dir, pending.path), 'utf8')) as JsonObject;
        if (typeof rawSet.id === 'string') optSetId = rawSet.id;
      } catch {
        optSetId = pending.path;
      }
    }
    const questionPath = item.path.replace(/\.(answer|guide)$/, '');
    const humanMove: NextMove = {
      role: 'human',
      field: pendingInterviewOptionsPath(item),
      awaits: item.path,
      command: null,
      act: `ask the owner in chat for ${questionPath} (option set ${optSetId}), then relay the answer with interview-answer --owner-chat`,
    };
    return chatQuestionMoves(dir, project, humanMove, { stage: effectiveStage, questionId: item.id, optionSetId: optSetId });
  }
  return [{
    role: 'agent',
    field: item.path,
    awaits: item.path,
    command: optionCommand(item.id, dir),
    act: SCENE_OPTIONS_REPAIR_ACT,
  }];
}

const NEEDS_DIRECTION_PUBLICATION = Symbol('needs direction publication');

/** Whether the active acceptance carries the direction publication citation its writer stamps. */
function stampedAcceptance(project: JsonObject): boolean {
  const accepted = asArray(project.advances).filter(isObject).findLast(entry => entry.stage === 'accepted');
  return isObject(accepted?.direction_publication);
}

function candidateAdvance(
  dir: string,
  project: JsonObject,
  targetStage: string,
  now: number,
  partsCheck?: { report: string; root: string; bytes?: Buffer },
): string | null {
  const candidate = previewAdvance(dir, project, targetStage, now, partsCheck);
  return candidate === NEEDS_DIRECTION_PUBLICATION ? null : candidate;
}

function previewAdvance(
  dir: string,
  project: JsonObject,
  targetStage: string,
  now: number,
  partsCheck?: { report: string; root: string; bytes?: Buffer },
): string | typeof NEEDS_DIRECTION_PUBLICATION | null {
  const target = targetStage === 'parts-review' && partsCheck ? 'rigging' : canonicalProjectStage(targetStage);
  const from = canonicalProjectStage(project.stage);
  if (target === undefined || target === PAUSED_STAGE || from === undefined || from === PAUSED_STAGE) return null;
  const clone = structuredClone(project);
  const history: Finding[] = [];
  const reopens = collectReopens(clone, history);
  const latest = furthestStageSignoff(
    collectSignoffs(clone, history).filter(s => liveSignoff(reopens, s.stage, s.at) && Number.isFinite(s.at)),
  );
  const entry: JsonObject = {
    stage: target,
    from_stage: from,
    at: new Date(now).toISOString(),
    post_not_passed: postNotPassed({ items: collectItems(clone, { collection: loadCollection(dir) }) }),
    order: PROJECT_STAGE_ORDER,
    signoffs_before: asArray(clone.signoffs).filter(isObject).map(signoffIdentity).filter(isSignoffIdentity),
    signoff: latest === undefined ? null : signoffIdentity(latest.record),
    steps_before: advanceStepSnapshot(dir, clone, now, target === 'accepted'),
  };
  if (clone.advances !== undefined && !Array.isArray(clone.advances)) return null;
  const checkPath = `advances[${asArray(clone.advances).length}].parts_check`;
  if (isPartsCheckMove(entry)) {
    if (!partsCheck) return null;
    const bytes = partsCheck.bytes;
    const read = partsCheckRecord(dir, partsCheck.report, partsCheck.root, checkPath, bytes && (() => bytes));
    if ('refusal' in read) return null;
    entry.parts_check = read.record;
  } else if (partsCheck) {
    return null;
  }
  retainAdvanceDirectionPublication(dir, project, entry);
  clone.advances = [...asArray(clone.advances), entry];
  clone.stage = target;
  clone.stage_values = [...STAGE_VALUES];
  const allowed = new Map<string, number>();
  const arrival = advanceArrivalInterviewStage(target);
  if (arrival) {
    const items = collectItems(clone, { collection: loadCollection(dir) });
    for (const item of silentInterviewItems(clone, items, arrival)) {
      const key = findingKey({ code: 'INTERVIEW_INCOMPLETE', path: item.path });
      allowed.set(key, (allowed.get(key) ?? 0) + 1);
    }
  }
  const pendingPartsCheck = partsCheck?.bytes && { path: partsCheck.report, bytes: partsCheck.bytes };
  const checked = checkProject(dir, clone, { now, forwardWrite: true, readOnly: true, pendingPartsCheck });
  const refusals = newFindings(allowed, checked.refusals);
  if (refusals.length > 0) {
    if ((from === 'direction' || from === 'accepted') && target === 'accepted' && entry.direction_publication === undefined
      && refusals.length === 1 && refusals[0]?.code === ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED
      && !checked.holes?.length && openDirectionFeedback(checked).length === 0) {
      return NEEDS_DIRECTION_PUBLICATION;
    }
    return null;
  }
  if (target === 'accepted' && openDirectionFeedback(checked).length > 0) return null;
  const command = `rig-create advance ${target} ${shellWord(dir)}`;
  if (!partsCheck) return command;
  return partsCheck.bytes
    ? `${command} --retain-parts-check ${shellWord(partsCheck.report)}`
    : `${command} --parts-check ${shellWord(partsCheck.report)} --parts ${shellWord(partsCheck.root)}`;
}

function candidateStepStatus(
  dir: string,
  project: JsonObject,
  stepId: string,
  nextStatus: string,
  now: number,
): string | null {
  const before = structuredClone(project);
  const clone = structuredClone(project);
  const matches = asArray(isObject(clone.plan) ? clone.plan.steps : undefined).filter(
    (s): s is JsonObject => isObject(s) && s.id === stepId,
  );
  const step = matches[0];
  if (matches.length !== 1 || step === undefined || (step.phase !== 'rig' && step.phase !== 'post')) return null;
  if (derivedStepKind(project, step)) return null;
  const entry = stepStatusEntry(step, nextStatus, 'agent', now);
  if (statusTransitionFinding(entry, `project.json.plan.steps[${stepId}].status_history`)) return null;
  if (step.status_history !== undefined && !Array.isArray(step.status_history)) return null;
  step.status_history = [...asArray(step.status_history), entry];
  step.status = nextStatus;
  clone.stage = canonicalProjectStage(clone.stage) ?? clone.stage;
  clone.stage_values = [...STAGE_VALUES];
  const allowed = carriedRefusals(dir, before, { now, forwardWrite: false });
  const checked = checkProject(dir, clone, { now, forwardWrite: false, readOnly: true });
  if (newFindings(allowed, checked.refusals).length > 0) return null;
  return `rig-create step-status ${shellWord(stepId)} ${nextStatus} ${shellWord(dir)} --by agent`;
}

function layersBindingCommand(dir: string, folder: string, source: string): string {
  return `rig-create derived add ${shellWord(dir)} --source ${source} --file ${shellWord(folder)}`;
}

/** The presence of a PSD means the operator needs to confirm the source. */
function hasLayerPsdCandidate(dir: string, project: JsonObject): boolean {
  const paths = new Set(asArray(project.inputs).filter(isObject).flatMap(input =>
    typeof input.path === 'string' ? [input.path] : []));
  try {
    for (const input of readdirSync(join(dir, 'inputs'), { withFileTypes: true })) {
      if (input.isFile()) paths.add(`inputs/${input.name}`);
    }
  } catch { /* A project may have no inputs folder yet. */ }
  return [...paths].some(path => {
    if (!/\.psd$/i.test(path)) return false;
    try { literalFile(dir, path); return true; } catch { return false; }
  });
}

function paintingLayersBinding(dir: string, folder: string, original: string, flattenedPainting?: string): { command: string; act: string } {
  const source = flattenedPainting === undefined ? original : shellWord('<layer-source>');
  const act = flattenedPainting === undefined
    ? `Use this command only if ${original} was the PNG used to prepare these layers.`
    : `Replace ${source} with the PNG actually used to prepare the layers, either ${original} or ${shellWord(flattenedPainting)}.`;
  return { command: layersBindingCommand(dir, folder, source), act };
}

function layersBinding(dir: string, project: JsonObject, folder: string, original: string, flattenedPainting?: string): { command: string; act: string } {
  if (!hasLayerPsdCandidate(dir, project)) {
    const painting = paintingLayersBinding(dir, folder, original, flattenedPainting);
    return { ...painting, act: `${painting.act} For a PSD export, register the actual PSD with rig-create input add and use its path for --source.` };
  }
  const source = shellWord('<actual-layer-source>');
  return { command: layersBindingCommand(dir, folder, source),
    act: `The Layers export does not record its source. Replace ${source} with the PSD path from the actual export invocation or the PNG actually used by See-through. Register a PSD with rig-create input add before binding.` };
}

function readLayersExportSource(dir: string, folder: string): ReturnType<typeof layersExportSource> {
  try { return layersExportSource(readFileSync(literalFile(dir, `${folder}/layers.json`))); }
  catch { return undefined; }
}

function psdLayersBinding(dir: string, project: JsonObject, folder: string,
  source: Exclude<ReturnType<typeof layersExportSource>, { kind: 'wrapper' } | undefined>): Pick<NextMove, 'command' | 'act'> {
  const manifest = `${folder}/layers.json`;
  if (source.kind === 'invalid-psd') {
    return { command: null, act: `${DERIVED_LAYERS_SOURCE_MISMATCH}: ${manifest} has invalid PSD source metadata. Restore the producer manifest or export the PSD again.` };
  }
  // Parts preserves the invocation spelling. Resolve it for the project-relative writers.
  const path = relative(dir, resolve(dir, source.path)).split(sep).join('/');
  if (!/\.psd$/i.test(path) || isAbsolute(path) || path.startsWith('../') || isScratchBindingPath(path)
      || path.startsWith(`${folder}/`)) {
    return { command: null, act: `${manifest} names PSD ${shellWord(source.path)}. Retain the PSD inside the project outside scratch/ and export it again from the project root.` };
  }
  const input = asArray(project.inputs).find(entry => isObject(entry) && entry.path === path);
  const recordedHash = isObject(input) ? input.sha256 : undefined;
  if (input !== undefined && (typeof recordedHash !== 'string' || recordedHash.toLowerCase() !== source.sha256)) {
    return { command: null, act: `${DERIVED_LAYERS_SOURCE_MISMATCH}: registered PSD ${shellWord(path)} has sha256 ${String(recordedHash)}, but ${manifest} records ${source.sha256}. Export again from the registered PSD or retain the intended PSD under a new registered path and export from that path.` };
  }
  let actualHash: string;
  try { actualHash = sha256(readFileSync(literalFile(dir, path))); }
  catch {
    return { command: null, act: `${manifest} names PSD ${shellWord(path)}. Restore that project file with sha256 ${source.sha256}, then rerun next.` };
  }
  if (actualHash !== source.sha256) {
    return { command: null, act: `${DERIVED_LAYERS_SOURCE_MISMATCH}: PSD ${shellWord(path)} has sha256 ${actualHash}, but ${manifest} records ${source.sha256}. Restore the exported PSD bytes or export again from the intended registered PSD.` };
  }
  const word = shellWord(path.startsWith('-') ? `./${path}` : path);
  if (input === undefined) {
    return { command: `rig-create input add ${word} ${shellWord(dir)} --origin '<origin>'`,
      act: `Register the PSD named by ${manifest} with its source origin, then rerun next to bind the Layers export.` };
  }
  return { command: layersBindingCommand(dir, folder, word), act: `Bind ${folder} to the registered PSD and sha256 named by ${manifest}.` };
}

function wrapperLayersBinding(dir: string, folder: string, manifest: string, original: string, flattenedPainting?: string) {
  const painting = paintingLayersBinding(dir, folder, original, flattenedPainting);
  return { ...painting,
    act: `This export reads the Layers wrapper ${shellWord(manifest)}. Confirm that wrapper's painting lineage before binding. ${painting.act} For an authored PSD, use its direct export.` };
}

function layersOutputMove(dir: string, project: JsonObject, flattenedPainting?: string, partsVersion?: string): NextMove {
  const field = 'plan.steps[seethrough]';
  const retained = 'inputs/layers';
  const original = shellWord(typeof project.painting === 'string' ? project.painting : '<registered-painting>');
  const runs = new Set(asArray(project.derived).filter(isObject).flatMap(entry =>
    entry.kind === 'run' && typeof entry.path === 'string' && !isAbsolute(entry.path) ? [resolve(dir, entry.path)] : []));
  const folder = [retained, 'derived/layers'].find(path => existsSync(join(dir, path, 'layers.json')));
  if (folder && !runs.has(join(dir, folder))) {
    const source = readLayersExportSource(dir, folder);
    if (source && source.kind !== 'wrapper') {
      return { role: 'agent', field, awaits: field, ...psdLayersBinding(dir, project, folder, source) };
    }
    const binding = source ? wrapperLayersBinding(dir, folder, source.path, original, flattenedPainting)
      : layersBinding(dir, project, folder, original, flattenedPainting);
    return { role: 'agent', field, awaits: field, command: binding.command,
      act: `Bind the prepared layers before marking seethrough done. ${binding.act} If --source shows <registered-painting>, use the painting registration move and rerun next. Use the path of the registered PNG only if that PNG produced these layers. If the source is unknown or different, prepare a fresh run in a separate folder.` };
  }
  const target = existsSync(join(dir, retained)) || runs.has(join(dir, retained)) ? '<new-layer-folder>' : retained;
  const source = flattenedPainting === undefined ? original : shellWord(flattenedPainting);
  const binding = layersBinding(dir, project, target, original, flattenedPainting);
  const authored = authoredLayerConfigHint(partsVersion);
  const psd = shellWord('inputs/<authored-file.psd>');
  return { role: 'producer', field, awaits: field,
    command: `(cd ${shellWord(dir)} && rig-parts layers --export ${shellWord(target)} ${shellWord('<layered-input>')})`,
    act: [
      `Prepare the See-through output from ${source} or export an authored PSD. Restore any missing previously bound files first.`,
      'If <registered-painting> is shown, follow the painting registration move and rerun next before preparing PNG-sourced layers.',
      'If the export shows <new-layer-folder>, inputs/layers already exists or is already bound. Use derived/layers if it is unused. Use the same path for export and --file in the binding command. Assembly checks inputs/layers first, then derived/layers. If both paths already exist or are bound, this move has no unused destination that assembly can discover.',
      'For an authored PSD, copy it into the project under inputs/ and register that project-relative path with the command below. Use the same relative path for <layered-input> in the export command. For --origin, describe where the authored PSD actually came from, such as the owner handoff or source asset.',
      ...(authored ? [authored] : []),
      binding.act,
      'After export, bind the Layers run with the derived add command below.',
      `rig-create input add ${psd} ${shellWord(dir)} --origin '<origin>'`,
      binding.command,
    ].join('\n') };
}

function restoreRecordedLayersMove(dir: string, project: JsonObject, findings: readonly Finding[], flattenedPainting?: string): NextMove | undefined {
  const painting = project.painting;
  if (typeof painting !== 'string') return;
  const allowed = new Set([resolve(dir, painting)]);
  if (flattenedPainting !== undefined) allowed.add(resolve(dir, flattenedPainting));
  const entries = asArray(project.derived);
  const problems = findings.filter(finding => {
    if (finding.code !== 'DERIVED_FILE_CHANGED' && finding.code !== 'DERIVED_FILE_UNREADABLE' && finding.code !== 'DERIVED_RESULT_MISSING') return false;
    const match = /^derived\[(\d+)\]\./.exec(finding.path);
    const entry = match ? entries[Number(match[1])] : undefined;
    if (!isObject(entry) || entry.kind !== 'run') return false;
    const psd = authoredLayersSource(entry);
    if (finding.code === 'DERIVED_RESULT_MISSING') return psd !== undefined && registeredLayersPsdPath(dir, project, psd) !== undefined;
    if (psd !== undefined) return true;
    const sources = entry.sources === undefined ? [entry.source] : asArray(entry.sources);
    return sources.some(source => isObject(source) && typeof source.path === 'string' && allowed.has(resolve(dir, source.path)));
  });
  if (problems.length === 0) return;
  const field = 'plan.steps[seethrough]';
  return { role: 'agent', field, awaits: field, command: null,
    act: [...problems.map(finding => finding.message),
      'Restore the recorded bytes or regenerate the run to the recorded hashes, then rerun next. Keep any edits in a separate folder.'].join('\n') };
}

function nextStageInOrder(project: JsonObject, currentStage: string, noPost = false): string | null {
  const order = hasStageOrder(project) ? HISTORICAL_STAGE_VALUES : LEGACY_STAGE_VALUES;
  const idx = order.indexOf(currentStage);
  if (idx < 0) return null;
  for (let i = idx + 1; i < order.length; i++) {
    const candidate = order[i]!;
    if (candidate === PAUSED_STAGE) return null;
    if (noPost && SKIPPED_WHEN_NO_POST.includes(candidate)) continue;
    return candidate;
  }
  return null;
}

/** The current stage is at or before the furthest live stage-level signoff in the project's order. */
function stageSignedThrough(project: JsonObject, stage: string): boolean {
  const reopens = collectReopens(project, []);
  const latest = furthestStageSignoff(collectSignoffs(project, []).filter(s => liveSignoff(reopens, s.stage, s.at)));
  const order = hasStageOrder(project) ? HISTORICAL_STAGE_VALUES : LEGACY_STAGE_VALUES;
  return latest !== undefined && order.includes(stage) && order.indexOf(stage) <= order.indexOf(latest.stage);
}

function resolveLaggingAdvance(
  dir: string,
  project: JsonObject,
  stage: string,
  now: number,
): { targetStage: string; command: string } | null {
  const nextStage = nextStageInOrder(project, stage);
  if (nextStage === null) return null;
  // The rigging branch checks the remaining bars before offering motion.
  if (stage === 'rigging' && nextStage === 'rig-review') return null;
  if (stage === 'parts' && nextStage === 'parts-review') {
    const drafts = asArray(project.drafts).filter(isObject);
    const latestDraft = drafts[drafts.length - 1];
    const partsRoot =
      isObject(latestDraft?.parts) && typeof latestDraft.parts.path === 'string'
        ? latestDraft.parts.path
        : undefined;
    if (partsRoot !== undefined && existsSync(join(dir, 'evidence/parts-check.json'))) {
      const cmd = candidateAdvance(dir, project, nextStage, now, {
        report: 'evidence/parts-check.json',
        root: partsRoot,
      });
      if (cmd !== null) return { targetStage: nextStage, command: cmd };
    }
    return null;
  }
  if (stage === 'post' && !isCurrentProject(project)) return null;
  const cmd = candidateAdvance(dir, project, nextStage, now);
  return cmd !== null ? { targetStage: nextStage, command: cmd } : null;
}

function hasApprovedPartsVerdictReceipt(dir: string, project: JsonObject, draftId: string | undefined): boolean {
  if (draftId === undefined) return false;
  try {
    recordedPartsVerdict(dir, project, draftId);
    return true;
  } catch {
    return false;
  }
}

function resolveDraftStackPath(
  dir: string,
  partsRoot: string,
  draftReport: JsonObject | null,
): { stackPath: string; singleCandidate: boolean } {
  const candidates = diffStackCandidates(resolve(dir, partsRoot, 'parts.json'));
  const present = candidates.filter(file => existsSync(file));
  if (present.length === 1) {
    return {
      stackPath: relative(dir, present[0]!).split(sep).join('/'),
      singleCandidate: true,
    };
  }
  if (isObject(draftReport?.stack) && typeof draftReport.stack.path === 'string') {
    const recorded = draftReport.stack.path.trim();
    if (recorded.length > 0 && existsSync(join(dir, recorded))) {
      return { stackPath: recorded, singleCandidate: false };
    }
  }
  if (basename(partsRoot) === 'rig' && existsSync(resolve(dir, partsRoot, '..', 'render'))) {
    return {
      stackPath: relative(dir, resolve(dir, partsRoot, '..', 'render', 'recomposite_rig.png')).split(sep).join('/'),
      singleCandidate: false,
    };
  }
  return { stackPath: `${partsRoot}/recomposite_rig.png`, singleCandidate: false };
}

function resolveDraftFigureMaskPath(dir: string, partsRoot: string, stackPath: string): string | undefined {
  let maskName: string | undefined;
  try {
    const rawParts = JSON.parse(readFileSync(resolve(dir, partsRoot, 'parts.json'), 'utf8')) as Json;
    if (isObject(rawParts) && isObject(rawParts.scene) && typeof rawParts.scene.figure_mask === 'string') {
      const trimmed = rawParts.scene.figure_mask.trim();
      if (trimmed.length > 0) maskName = trimmed;
    }
  } catch {
    // Fallback to checking figure_rig.png presence if parts.json is unreadable.
  }
  const names = maskName ? [maskName] : ['figure_rig.png'];
  const searchDirs = [dirname(stackPath), partsRoot];
  for (const name of names) {
    for (const base of searchDirs) {
      const candidate = resolve(dir, base, name);
      if (existsSync(candidate)) {
        return relative(dir, candidate).split(sep).join('/');
      }
    }
  }
  if (maskName !== undefined) {
    return relative(dir, resolve(dir, dirname(stackPath), maskName)).split(sep).join('/');
  }
  return undefined;
}

function resolveDiffComponentsMove(
  dir: string,
  draftId: string,
  partsRoot: string,
  paintingPath: string,
  reportPath = 'evidence/diff-components.json',
): { command: string; act: string } {
  const draftReportPath = `derived/drafts/${draftId}/diff-components.json`;
  let draftReport: JsonObject | null = null;
  if (existsSync(join(dir, draftReportPath))) {
    try {
      const bytes = diffReportBytes(dir, draftReportPath);
      const parsed = JSON.parse(bytes.toString('utf8')) as Json;
      if (isObject(parsed) && reportShape(parsed)) {
        draftReport = parsed;
      }
    } catch {
      draftReport = null;
    }
  }

  const { stackPath, singleCandidate } = resolveDraftStackPath(dir, partsRoot, draftReport);
  const figureMaskPath = resolveDraftFigureMaskPath(dir, partsRoot, stackPath);

  if (draftReport !== null && singleCandidate) {
    try {
      const components = draftReport.components as { id: string }[];
      const uniqueIds = new Set(components.map(c => c.id)).size === components.length;
      const definition = draftReport.definition as {
        floor_px: number;
        threshold: number;
        inside_sha256: string | null;
      };
      const withinPolicy =
        definition.floor_px <= DIFF_MAP_MAX_FLOOR_PX && definition.threshold <= DIFF_MAP_MAX_THRESHOLD;
      const maskSatisfied = figureMaskPath === undefined || definition.inside_sha256 !== null;
      if (uniqueIds && withinPolicy && maskSatisfied) {
        const stackSha = createHash('sha256').update(diffReportBytes(dir, stackPath)).digest('hex');
        const paintingSha = createHash('sha256').update(diffReportBytes(dir, paintingPath)).digest('hex');
        const recordedStackSha = (draftReport.stack as { sha256: string }).sha256;
        const recordedPaintingSha = (draftReport.painting as { sha256: string }).sha256;
        if (stackSha === recordedStackSha && paintingSha === recordedPaintingSha) {
          return {
            command: `cp ${shellWord(resolve(dir, draftReportPath))} ${shellWord(resolve(dir, reportPath))}`,
            act: `copy ${draftReportPath} for drafts[${draftId}] to ${reportPath}`,
          };
        }
      }
    } catch {
      // Fall through to rig-parts diff-components command if verification fails.
    }
  }

  const figureFlag = figureMaskPath !== undefined ? ` --figure ${shellWord(resolve(dir, figureMaskPath))}` : '';
  return {
    command: `rig-parts diff-components --stack ${shellWord(resolve(dir, stackPath))} --painting ${shellWord(resolve(dir, paintingPath))} --parts ${shellWord(resolve(dir, partsRoot, 'parts.json'))}${figureFlag} --floor 2 --threshold 40 --out ${shellWord(resolve(dir, reportPath))}`,
    act: `run rig-parts diff-components for drafts[${draftId}]`,
  };
}

function hasValidDiffMap(dir: string, project: JsonObject, partsFile = resolveDiffMapPartsFile(dir, project)): boolean {
  if (isObject(project.diff_map)) {
    const errors: Finding[] = [];
    validateDiffMapRecord(dir, project.diff_map, 'diff_map', partsFile, errors, {
      requireAgent: true,
    });
    if (errors.length === 0) return true;
  }
  const reopens = collectReopens(project, []);
  const livePartsReview = collectSignoffs(project, []).filter(
    s => s.stage === 'parts-review' && s.checkpoint === null && liveSignoff(reopens, s.stage, s.at),
  );
  const latest = livePartsReview[livePartsReview.length - 1];
  if (
    latest !== undefined &&
    latest.at < Date.parse(DIFF_MAP_AGENT_SINCE) &&
    isObject(latest.record.diff_map)
  ) {
    const errors: Finding[] = [];
    validateDiffMapRecord(dir, latest.record.diff_map, `signoffs[${latest.index}].diff_map`, partsFile, errors, {
      requireAgent: false,
    });
    if (errors.length === 0) return true;
  }
  return false;
}

function resolveDiffClassesCommand(dir: string, reportPath = 'evidence/diff-components.json', triagePath = 'evidence/diff-triage.json'): string {
  if (!existsSync(join(dir, triagePath))) {
    try {
      const bytes = diffReportBytes(dir, reportPath);
      const parsed = JSON.parse(bytes.toString('utf8')) as Json;
      if (isObject(parsed) && reportShape(parsed) && (parsed.components as unknown[]).length === 0) {
        return `rig-create diff-classes ${shellWord(dir)} --diff-report ${shellWord(reportPath)} --by agent`;
      }
    } catch {
      // Fall through to default command with --triage-file.
    }
  }
  return `rig-create diff-classes ${shellWord(dir)} --diff-report ${shellWord(reportPath)} --triage-file ${shellWord(triagePath)} --by agent`;
}

function partsEvidencePaths(draftId: string, retouch: boolean): { directory: string; check: string; diff: string; triage: string } {
  const directory = retouch ? `evidence/parts-${encodeURIComponent(draftId)}` : 'evidence';
  return { directory, check: `${directory}/parts-check.json`, diff: `${directory}/diff-components.json`, triage: `${directory}/diff-triage.json` };
}

function hasCurrentPartsCheck(dir: string, report: string, partsRoot: string): boolean {
  try {
    const read = partsCheckRecord(dir, report, partsRoot, report);
    return !('refusal' in read) && partsCheckFindings(dir, read.record, report, true).length === 0;
  } catch { return false; }
}

function currentPartsAdvanceMove(dir: string, project: JsonObject, now: number): NextMove | undefined {
  const root = CURRENT_PARTS_CHECK_ROOT;
  const field = 'advances[].parts_check';
  const retained = new Set(asArray(project.advances).filter(isObject).flatMap(entry =>
    isObject(entry.parts_check) && typeof entry.parts_check.path === 'string' ? [entry.parts_check.path] : []));
  // A replaced parts tree needs a new report path. Keep earlier bound bytes intact.
  const reportPaths = [`evidence/${PARTS_CHECK_FILE}`];
  for (let suffix = 1; retained.has(reportPaths.at(-1)!) || retouchPathExists(dir, reportPaths.at(-1)!); suffix++) {
    reportPaths.push(`evidence/parts-check-${suffix}/${PARTS_CHECK_FILE}`);
  }
  for (const report of new Set([...retained, ...reportPaths])) {
    if (!hasCurrentPartsCheck(dir, report, root)) continue;
    const command = candidateAdvance(dir, project, 'rigging', now, { report, root });
    return command ? { role: 'agent', field: 'stage', awaits: 'project.stage', command,
      act: 'Advance to rigging with the retained check of the recorded parts.' } : undefined;
  }
  const report = reportPaths.at(-1)!;
  const bytes = recordedPartsCheck(dir, project);
  if (Buffer.isBuffer(bytes) && newPartsCheckDestination(dir, report)) {
    const command = candidateAdvance(dir, project, 'rigging', now, { report, root, bytes });
    if (command) return { role: 'agent', field: 'stage', awaits: 'project.stage', command,
      act: 'Advance to rigging and retain the check already bound to the recorded parts.' };
  }
  const out = posix.dirname(report);
  const guards = [...new Set(['evidence', out])].map(path => `test ! -L ${shellWord(path)}`).join(' && ');
  return { role: 'producer', field, awaits: field,
    command: `(cd ${shellWord(dir)} && ${guards} && rig-parts check-parts --parts ${root} --out ${shellWord(out)})`,
    act: 'Retain a passing check of the recorded parts in evidence, then run next for the advance to rigging.' };
}

function currentPartsSnapshotMove(dir: string, project: JsonObject, now: number): NextMove | undefined {
  let target: JsonObject | undefined;
  try {
    target = selectSignoffTarget(dir, project, 'parts-review');
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return;
  }
  if (!target) return;
  const awaits = 'current.parts.structure';
  try {
    currentPartsStructureBinding(dir, project, target, undefined, now);
    return;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    if (error.code !== 'STRUCTURE_DECISIONS_MISSING') {
      return { role: 'agent', field: 'current.parts.structure', awaits, command: null,
        act: `${error.code}: ${error.message}` };
    }
    return { role: 'agent', field: 'current.parts.structure', awaits, command: `rig-create structure-snapshot ${shellWord(dir)}`,
      act: 'Retain the structure snapshot of the recorded parts.' };
  }
}

const PLAN_STAGES: Readonly<Record<string, readonly PlanStep[]>> = {
  'plan-approved': ['parts'],
  'rigging-interview': ['rigging', 'motion'],
  'post-interview': ['direction'],
};

function stagePlanMove(dir: string, project: JsonObject, effectiveStage: string, steps: JsonObject[], step?: PlanStep): NextMove | undefined {
  const planSteps = step ? [step] : PLAN_STAGES[effectiveStage];
  if (!planSteps) return;
  const proposed = planSteps.flatMap(step => {
    const entry = currentStepPlan(project, step);
    if (!entry || typeof entry.path !== 'string') return [];
    try {
      const text = readFileSync(literalFile(dir, entry.path), 'utf8').trim();
      return text ? [{ path: entry.path, text }] : [];
    } catch { return []; }
  });
  if (proposed.length > 0) {
    const source = proposed.map(entry => entry.path).join(', ');
    const quoted = proposed.length === 1
      ? JSON.stringify(proposed[0]!.text)
      : proposed.map(entry => `${entry.path}: ${JSON.stringify(entry.text)}`).join('; ');
    return {
      role: 'agent',
      field: 'interview.step_plans',
      awaits: 'project.stage',
      command: null,
      act: `Tell the owner the plan in chat before advancing (no reply required; from ${source}): ${quoted}`,
    };
  }
  const covered = steps.filter(row => stepCoveredByApproval(project, row, effectiveStage)
    && typeof row.id === 'string' && typeof row.does === 'string' && row.does.trim() !== '');
  if (covered.length === 0) return;
  const ids = covered.map(step => String(step.id)).join(', ');
  const summary = covered.map(step => `${String(step.id)}: ${String(step.does).trim()}`).join(' ');
  return {
    role: 'agent',
    field: 'plan.steps',
    awaits: 'project.stage',
    command: null,
    act: `Tell the owner the plan in chat before advancing (no reply required; from plan.steps ${ids}): ${JSON.stringify(summary)}`,
  };
}

function currentOpenMove(
  dir: string,
  project: JsonObject,
  report: CheckReport,
  kind: CurrentPublicationOutput,
  required = false,
): NextMove | undefined {
  const path = `current.${kind}`;
  const node = isObject(project.current) ? project.current[kind] : undefined;
  if (!isObject(node)) return;
  if (kind === 'direction' && !asArray(node.built_from).filter(isObject).some(entry => entry.path === CURRENT_DIRECTION_PATH)) return;
  if (report.refusals.some(r => r.code !== ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED
    && (r.path === path || r.path.startsWith(`${path}.`)))) return;
  if (report.warnings.some(w => w.code === 'OUTPUT_STALE' && w.path === path)) return;
  const guidance = kind === 'rig'
    ? 'run the first open in the background; later opens publish into the running host and exit. Check the owner chat for this rig’s link and send it once if it has not already been shared. Continue without waiting for a reply.'
    : OPEN_REVIEW_HOST;
  const note = kind === 'rig' ? recordedRigBustNote(dir, project) : undefined;
  return {
    role: 'agent',
    field: path,
    awaits: path,
    command: currentOpenCommand(dir, kind),
    act: required ? `Publish the recorded direction to Review before advancing to accepted. ${guidance}.`
      : `optional: publish the recorded ${kind} output to Review to look together and comment; ${guidance}${note ? `\n${note}` : ''}`,
  };
}

function currentOpenCommand(dir: string, kind: CurrentPublicationOutput): string {
  return `rig-create job open ${shellWord(dir)} --current ${kind} --reviewer '<reviewer>' --role owner`;
}

function directionPublicationRepairMove(dir: string, project: JsonObject, now: number): NextMove | undefined {
  const current = isObject(project.current) ? project.current : undefined;
  const direction = current?.direction;
  if (!isObject(direction) || asArray(direction.built_from).filter(isObject).some(entry => entry.path === CURRENT_DIRECTION_PATH)) return;
  const field = 'current.direction';
  const reason = `${ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED}: ${field} does not bind ${CURRENT_DIRECTION_PATH}.`;
  let inputProblem = '';
  try { currentSceneRig(dir, project); }
  catch (error) {
    if (!(error instanceof SceneError)) throw error;
    inputProblem = `${error.code}: ${error.message}. `;
  }
  if (!inputProblem) {
    const adoptedRig = isObject(current?.rig) && isObject(current.rig.adopted);
    const repair = currentPostOutputMove(dir, project, 'direction', now, undefined, adoptedRig);
    if (repair) return { ...repair, act: `${reason} ${repair.act}` };
  }
  return { role: 'agent', field, awaits: field, command: null,
    act: `${reason} ${inputProblem}Restore valid recorded rig and motion inputs. Seal the Parts scene with rig-create scene write and the take with rig-create direction write. Run rig-parts compose into a fresh staging directory, then use rig-create record direction with the sealed spec and run next for publication.` };
}

function stagedBuild(dir: string, kind: 'parts' | 'rig', from: string): { config: string; packed: boolean } | undefined {
  const runPath = `${from}/${RUN_RECORD_NAME}`;
  const buildPath = `${from}/build-run.json`;
  const packed = kind === 'rig' && retouchPathExists(dir, buildPath);
  if (packed && retouchPathExists(dir, runPath)) return;
  const path = packed ? buildPath : runPath;
  try {
    const { spec, record } = validateRunRecord(readFileSync(literalFile(dir, path)), path, { allowAssembleInputs: kind === 'parts' });
    const command = kind === 'parts' ? 'assemble' : packed ? 'build' : 'rig';
    if (record.command !== command || (packed ? spec !== 'rig-run/2' && spec !== 'rig-run/3' : spec !== 'rig-run/1')
      || (kind === 'parts' && !Array.isArray(record.inputs))
      || !isObject(record.config) || typeof record.config.path !== 'string') return;
    const marker = kind === 'parts' ? 'rig/parts.json' : packed ? 'rig/rig.json' : 'rig.json';
    const product = asArray(record.outputs).filter(isObject).find(file => file.path === marker);
    if (!product || !producerHashMatches(dir, `${from}/${marker}`, product.sha256)) return;
    const { path: named, sha256 } = record.config;
    const config = [posix.join(from, named), named].find(candidate =>
      !candidate.startsWith('outputs/') && producerHashMatches(dir, candidate, sha256));
    if (config) return { config, packed };
  } catch { /* The record writer owns validation and refusal reporting. */ }
}

function hasStagedBuildCheck(dir: string, kind: 'parts' | 'rig', from: string, now: number): boolean {
  const path = `${from}/check/${kind === 'parts' ? PARTS_CHECK_FILE : RIG_CHECK_REPORT_FILE}`;
  try {
    const bytes = readFileSync(literalFile(dir, path));
    if (kind === 'parts') {
      const checked = partsCheckRecord(dir, path, `${from}/rig`, path, () => bytes);
      return !('refusal' in checked) && partsCheckFindings(dir, checked.record, path, true, () => bytes).length === 0;
    }
    const report = parseRigCheckReport(bytes);
    const modelPath = `${from}/check/build/skeleton.model.json`;
    return report.spec === 'rig-parts-check/1' && report.PASS === true && isObject(report.build)
      && producerHashMatches(dir, modelPath, report.build.model_sha256)
      && checkRigReport({ at: new Date(now).toISOString(), check_report: { path, spec: report.spec } },
        path, path, report.build.model_sha256, () => bytes, []).length === 0;
  } catch { return false; }
}

function projectConfig(dir: string, path: string): JsonObject | undefined {
  try {
    const value: Json = JSON.parse(readFileSync(literalFile(dir, path), 'utf8'));
    if (isObject(value)) return value;
  } catch { /* Ask the operator for a readable spec. */ }
}

const PARTS_AUTHORING = 'node_modules/@rig-c/parts/docs/AUTHORING.md';
const PARTS_AUTHORED_LAYERS = `${PARTS_AUTHORING}, “For artists: your own layered file (issue #359)”`;
const AUTHORED_LAYER_CONFIG_HINT = `For an authored layered file, use seethrough: { "resolution": N } in the assembly config. Set N to at least the longer side of the layered file in pixels and omit --head. See ${PARTS_AUTHORED_LAYERS}.`;

function authoredLayerConfigHint(partsVersion?: string): string | undefined {
  if (!exactVersion(partsVersion) || compareVersions(partsVersion, '2.73.0') < 0) return undefined;
  return AUTHORED_LAYER_CONFIG_HINT;
}

function assemblePreparation(project: JsonObject, fullMissing: boolean, head: boolean, spec?: JsonObject, partsVersion?: string): string[] {
  const assemble = isObject(spec?.assemble) ? spec.assemble : undefined;
  const seethrough = isObject(spec?.seethrough) ? spec.seethrough : undefined;
  const plan = Array.isArray(assemble?.plan) ? assemble.plan : undefined;
  const steps: string[] = [];
  if (typeof project.painting !== 'string') {
    steps.push('Register the source painting with rig-create input add --painting (rig-create input add --help).');
  }
  if (spec?.key === undefined) steps.push(`Set the assembly config key to identify this rig (${PARTS_AUTHORING}, §3).`);
  const authored = authoredLayerConfigHint(partsVersion);
  const twoPass = head || seethrough?.head_box !== undefined;
  const runSettings = ['resolution', 'steps', 'seed', 'offload'].filter(field => seethrough?.[field] === undefined);
  if (runSettings.length > 0 && (!authored || fullMissing || twoPass)) {
    const lead = authored ? 'For a See-through run, set' : 'Set';
    steps.push(`${lead} ${runSettings.map(field => `seethrough.${field}`).join(', ')} from the layer-run settings (${PARTS_AUTHORING}, §3).`);
  } else if (seethrough?.resolution === undefined) {
    steps.push(`Set seethrough.resolution for the prepared layers (${PARTS_AUTHORING}, §3).`);
  }
  if (assemble?.rig_scale === undefined) {
    steps.push(`Set assemble.rig_scale in rig pixels per source pixel before preparing the assembly plan (${PARTS_AUTHORING}, §3).`);
  }
  if (fullMissing) {
    steps.push(`Prepare full layers from the registered painting with rig-parts inputs and the full See-through pass (${PARTS_AUTHORING}, §4).`);
    if (!twoPass) steps.push(authored ?? `For an authored layered file, see ${PARTS_AUTHORED_LAYERS}.`);
  }
  if (twoPass || !plan) {
    const condition = twoPass ? '' : 'For a two-pass split, ';
    if (seethrough?.head_box === undefined) {
      steps.push(`${condition}set seethrough.head_box using rig-parts propose --head-box from the full layers (rig-parts propose --help).`);
    }
    steps.push(`${condition}supply the head layers as --head. If a head run is still needed, cut the crop with rig-parts inputs and run See-through on that crop (${PARTS_AUTHORING}, §4).`);
  }
  if (!plan?.length) {
    steps.push('Draft assemble.plan in draw order with rig-parts assemble --propose-plan and review the rows (rig-parts assemble --help).');
  }
  if (spec?.limbs !== undefined && spec.bones === undefined) {
    steps.push(`Author the bones and joint origins referenced by the limb cuts (${PARTS_AUTHORING}, §3, limbs).`);
  }
  return steps;
}

function bustExclusionReason(item: Item | undefined): string | undefined {
  if (item === undefined) return;
  const { state } = item;
  if (state.state !== 'user' && state.state !== 'delegated') return;
  const bust = answerValueCandidates(state.answer, item.path)
    .filter(candidate => state.state === 'user' || candidate.kind !== 'value')
    .map(({ value }) => isObject(value) ? value.bust : undefined)
    .findLast(value => value === BUST_DEFAULT || (isObject(value) && value.excluded === true
      && typeof value.reason === 'string' && value.reason.trim() !== ''));
  if (isObject(bust) && typeof bust.reason === 'string') return bust.reason;
}

function recordedRigBustNote(dir: string, project: JsonObject): string | undefined {
  const meshes = collectItems(project, { collection: loadCollection(dir, project) }).find(item => item.id === MESHES_WAYPOINT);
  const state = meshes?.state;
  if (!(state?.state === 'user' || (state?.state === 'delegated' && state.decided))
    || bustExclusionReason(meshes) !== undefined) return;
  const binding = currentRigConfigBinding(dir, project);
  const bytes = binding && readBoundFileBytes(dir, binding.path, binding.sha256);
  if (!binding || !bytes) return;
  let spec: Json;
  try { spec = JSON.parse(bytes.toString('utf8')); }
  catch { return; }
  if (!isObject(spec) || (spec.meshes !== undefined && !isObject(spec.meshes))) return;
  const configuredMeshes = spec.meshes ?? {};
  if (Object.values(configuredMeshes).some(mesh => isObject(mesh) && isObject(mesh.contour) && 'bust' in mesh.contour)) return;
  return `The recorded meshes decision keeps the bust, but the bound rig config ${shellWord(binding.path)} has no contour.bust. When rebuilding a kept bust, use the owner’s supplied rig-pixel landmarks with rig-parts propose --bust-landmarks <file>. Omitting the bust would change the meshes decision.`;
}

const DEFAULT_RIG_CONFIG = 'specs/rig/config.json';
const SEPARATE_RIG_CONFIG = 'specs/rig/rig-only.json';
type SeparateRigConfig = { partsBoundPath: string; seed: boolean };

function needsPhysicsDraft(project: JsonObject, spec: JsonObject | undefined): boolean {
  const constraintStep = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject)
    .find(step => step.id === PHYSICS_PLAN_STEP && step.phase === 'rig');
  return constraintStep?.physics_required === true
    && !asArray(spec?.constraints).some(value => isObject(value) && value.type === 'physics');
}

function rigPreparation(dir: string, project: JsonObject, spec: JsonObject | undefined,
  config: string, parts: string, source: string, separate?: SeparateRigConfig): string[] {
  const steps: string[] = [];
  const draftPhysics = needsPhysicsDraft(project, spec);
  if (separate) {
    const destination = draftPhysics ? 'the --cloth path shown below' : shellWord(config);
    const use = separate.seed ? `Start the separate rig config at ${destination} from the recorded Parts assembly config.`
      : `Use the separate rig config at ${destination}.`;
    steps.push(`${use} Keep the recorded bytes of the Parts-bound config ${shellWord(separate.partsBoundPath)}.`);
  }
  const assemble = isObject(spec?.assemble) ? spec.assemble : undefined;
  if (spec?.key === undefined || assemble?.rig_scale === undefined || assemble?.plan === undefined) {
    steps.push(`Use a copy of the recorded Parts assembly config as the base for the separate rig config, preserving all assembly settings and the files their relative paths resolve to (${PARTS_AUTHORING}, §3).`);
  }
  const sections = ['bones', 'meshes', 'regions', 'motion'].filter(field => spec?.[field] === undefined);
  if (sections.length > 0) {
    const destination = separate ? 'that rig config' : 'a separate rig config';
    steps.push(`Draft ${sections.join(', ')} with rig-parts propose from the recorded Parts and source painting. Run the proposal without --write-config. Review proposal.json against render/landmarks.png, then include all four sections (bones, meshes, regions and motion) in ${destination}, keeping at least one bone and both motion.duration and motion.tracks, and using {} for an unused meshes or regions map. Keep referenced bones and chains. Drop unused chains and unplanned motion or physics. Copy proposed_rig_scale and plan-required limbs, constraints or turn. Leave notes and proposed motion_seams in the proposal. Preserve recorded assembly settings.${separate ? '' : ' Use that file for rig --config.'}`);
  }
  if (sections.includes('motion')) {
    steps.push(`If you drop proposed motion tracks and intentionally hold a handwear or bottomwear part still, list its exact part name under not_swinging in the rig's requirements JSON (see ${PARTS_AUTHORING}#CHECK_CARRIER_NOT_EXCITED and #CHECK_TIP_OVER_ROOT). Before running rig-parts rig, set the rig config's requirements field to that JSON file's path relative to the config. If the field already names a file, add not_swinging to that file.`);
  }
  if (draftPhysics) {
    const cloth = separate ? '--cloth' : `--cloth ${shellWord(config)}`;
    steps.push(`Author the cloth block for the matching Parts tags in the separate rig config. Run the proposal with ${cloth} and copy its physics constraints and the chain’s bones, meshes, regions and tracks into the rig config (${PARTS_AUTHORING}, §3, “Recipe: cloth and hair that answer the world”).`);
  }
  if (draftPhysics || asArray(spec?.constraints).some(value => isObject(value) && value.type === 'physics')) {
    steps.push('For a physics-only wind clip in motion.animations_from, see node_modules/@rig-c/core/docs/AUTHORING.md#44-tracks--one-target-one-property.');
  }
  if (spec?.bones === undefined) {
    steps.push(`For pose-guided limb cuts, author the painted joint positions as a keypoints JSON file and pass it to rig-parts propose --keypoints. Keypoints are optional for an ordinary draft. Limb cuts need joint origins in the declared bones (rig-parts propose --help, ${PARTS_AUTHORING}, §3).`);
  }
  if (sections.length > 0 || draftPhysics) {
    const meshes = collectItems(project, { collection: loadCollection(dir, project) }).find(item => item.id === MESHES_WAYPOINT);
    const reason = bustExclusionReason(meshes);
    if (reason === undefined) {
      steps.push('For a kept bust, use the owner’s supplied landmarks, preferably given inline in chat. Put them in a JSON file: a top-level object with required apex_r and apex_l and optional cleavage, no other keys. Each point is a finite numeric [x, y] pair in rig pixels (crop origin at top left, y down). Each coordinate must be a multiple of 1/256 px within ±32768 px, inclusive. For points given in painting pixels, multiply each coordinate by assemble.rig_scale in the recorded Parts assembly config, then round to the nearest 1/256 rig px. Omitting the bust changes the meshes decision; it is not a way to get landmarks.');
      if (currentStepPlan(project, 'rigging')) {
        steps.push('If the owner supplied those points in words about the existing rigging plan, rig-create plan feedback rigging can optionally retain their exact words as plan discussion. It does not write or bind the landmarks file, or gate progress.');
      }
    } else {
      steps.push('Use --no-bust <reason> only for an explicit exclusion in the recorded meshes decision, with its recorded reason. This omits the bust; it is not a landmarks route.');
    }
    const bust = reason === undefined ? "--bust-landmarks '<file>'" : `--no-bust ${shellWord(reason)}`;
    const cloth = draftPhysics ? ` --cloth ${shellWord(config)}` : '';
    steps.push('Use an unused project-relative folder for <new-proposal-folder>.');
    steps.push(`rig-parts propose --parts ${parts} --source ${source} --out '<new-proposal-folder>' ${bust}${cloth}`);
  }
  return steps;
}

function rigBuildConfig(dir: string, project: JsonObject, splitOnly = false): { path: string; spec?: JsonObject; separate?: SeparateRigConfig } {
  const current = isObject(project.current) ? project.current : undefined;
  const rig = isObject(current?.rig) ? current.rig : undefined;
  const bound = splitOnly ? currentRigConfigBinding(dir, project)?.path : undefined;
  const candidate = amendedRigConfig(dir, project, rig) ?? bound ?? DEFAULT_RIG_CONFIG;
  const parts = isObject(current?.parts) ? current.parts : undefined;
  const readSpec = (path: string) => !splitOnly || (parts && matchesCurrentPartsAssembly(dir, parts, path))
    ? projectConfig(dir, path) : undefined;
  const spec = readSpec(candidate);
  if (!spec || !needsPhysicsDraft(project, spec) || !parts || partsConfigPath(dir, parts) !== candidate) {
    return { path: candidate, spec };
  }
  const path = candidate === SEPARATE_RIG_CONFIG ? DEFAULT_RIG_CONFIG : SEPARATE_RIG_CONFIG;
  // Before the new file exists, the eligible assembly config is its starting point.
  const seed = !retouchPathExists(dir, path);
  return { path, spec: seed ? spec : readSpec(path), separate: { partsBoundPath: candidate, seed } };
}

function buildRequirements(dir: string, config: string, spec: JsonObject): BuildRequirements | undefined {
  const name = spec.requirements;
  if (name === undefined) return {};
  if (typeof name !== 'string' || !name.trim() || posix.isAbsolute(name)) return;
  const path = posix.join(posix.dirname(config), name);
  if (path === '.' || path === '..' || path.startsWith('../')) return;
  if (!retouchPathExists(dir, path)) return { path };
  try {
    const file = literalFile(dir, path);
    readFileSync(file);
    return { path, value: withExternalCheckRead(() => readRequirements(file)) };
  } catch { /* A bound file that cannot be read does not establish a missing declaration. */ }
}

function rigRequirementsParts(dir: string, project: JsonObject): PartsFile | undefined {
  const path = `${outputRoot('parts')}/rig/parts.json`;
  const binding = currentFileBinding(project, 'parts', path);
  if (!binding || !producerHashMatches(dir, path, binding.sha256)) return;
  try {
    const file = literalFile(dir, path);
    const manifest = withExternalCheckRead(() => readPartsManifest(file));
    if (producerHashMatches(dir, path, binding.sha256)) return manifest;
  } catch { /* Only the recorded producer manifest can establish Parts subjects. */ }
}

// Keep advice with its producer move until upstream and staging selection is done.
const BUILD_ADVICE = Symbol('build requirements advice');
type BuildMove = NextMove & { [BUILD_ADVICE]?: NextMove[] };

function currentBuildMove(dir: string, project: JsonObject, kind: 'parts' | 'rig', now: number,
  { flattenedPainting, splitOnly = false, partsVersion }: { flattenedPainting?: string; splitOnly?: boolean; partsVersion?: string } = {}): BuildMove {
  const from = `${outputRoot(kind)}.next`;
  const field = `current.${kind}`;
  const producer = (command: string, act: string): NextMove => ({
    role: 'producer', field, awaits: field, command: `(cd ${shellWord(dir)} && ${command})`, act,
  });
  const staged = stagedBuild(dir, kind, from);
  if (splitOnly && staged?.packed) return {
    role: 'producer', field, awaits: field, command: null,
    act: `Preserve the combined build in ${from} at an unused path before staging a split rig from outputs/parts/rig.`,
  };
  const withAdvice = (move: NextMove, config: string, spec: JsonObject, requirements = buildRequirements(dir, config, spec)): BuildMove => {
    const painting = asArray(project.inputs).filter(isObject).find(input => input.path === project.painting);
    const recordedPainting = typeof project.painting === 'string' && producerHashMatches(dir, project.painting, painting?.sha256)
      ? project.painting : undefined;
    const parts = kind === 'rig' && isObject(project.current) && isObject(project.current.parts) ? project.current.parts : undefined;
    const manifest = parts && rigRequirementsParts(dir, project);
    const assembleConfig = manifest && parts && partsConfigPath(dir, parts);
    const advice = requirementsDeclarationMoves({ kind, config, assembleConfig, spec, requirements, manifest,
      painting: recordedPainting, staged: staged !== undefined });
    return advice.length === 0 ? move : { ...move, [BUILD_ADVICE]: advice };
  };
  if (staged && hasStagedBuildCheck(dir, kind, from, now)) {
    const move = { ...currentOutputMove(dir, kind, shellWord, staged.config),
      act: `Record the checked ${kind} in ${from} using its bound config.` };
    const spec = staged.packed ? undefined : projectConfig(dir, staged.config);
    return spec ? withAdvice(move, staged.config, spec) : move;
  }
  if ((!staged && retouchPathExists(dir, from)) || staged?.packed) return {
    role: 'producer', field, awaits: field, command: null,
    act: `Inspect and preserve the incomplete or changed output in ${from}. Restore its matching run, config and green check or set it aside before building a fresh staging tree.`,
  };
  const original = shellWord(typeof project.painting === 'string' ? project.painting : '<painting.png>');
  const source = flattenedPainting === undefined ? original : shellWord(flattenedPainting);
  if (kind === 'parts') {
    if (staged) return producer(`rig-parts check-parts --parts ${from}/rig --out ${from}/check`,
      'Check the staged assembly before recording it.');
    let spec: JsonObject | undefined;
    const config = ['specs/rig/assemble.json', 'specs/rig/config.json'].find(path => {
      const candidate = projectConfig(dir, path);
      if (!isObject(candidate?.assemble)) return false;
      spec = candidate;
      return true;
    });
    const retainedLayers = 'inputs/layers';
    const full = [retainedLayers, 'derived/layers'].find(path => existsSync(join(dir, path, 'layers.json')));
    const plan = spec?.assemble;
    const head = isObject(plan) && asArray(plan.plan).some(part => Array.isArray(part) && part[1] === 'head');
    const headArg = head ? ` --head ${shellWord('<head-layers>')}` : '';
    let act = assemblePreparation(project, full === undefined, head, spec, partsVersion).join('\n') || 'Assemble the prepared layers before checking and recording the parts.';
    if (full !== undefined && !asArray(project.derived).some(entry => isObject(entry) && entry.kind === 'run'
      && typeof entry.path === 'string' && !isAbsolute(entry.path) && resolve(dir, entry.path) === join(dir, full))) {
      const exportSource = readLayersExportSource(dir, full);
      if (exportSource && exportSource.kind !== 'wrapper') {
        return { role: 'agent', field, awaits: field, ...psdLayersBinding(dir, project, full, exportSource) };
      }
      const retain = full === retainedLayers ? '' : `store the contents of ${full} in ${retainedLayers} first, then `;
      const binding = exportSource ? wrapperLayersBinding(dir, retainedLayers, exportSource.path, original, flattenedPainting)
        : layersBinding(dir, project, retainedLayers, original, flattenedPainting);
      act += `\nIf these layers are already prepared and cannot be regenerated, ${retain}record them with the command below and rerun next for assembly.`;
      act += `\n${binding.act}\n${binding.command}`;
    }
    const requirements = spec && config ? buildRequirements(dir, config, spec) : undefined;
    const material = requirements?.value?.cut_material && requirements.path ? ` --requirements ${shellWord(requirements.path)}` : '';
    const move = producer(`rig-parts assemble --source ${source} --full ${shellWord(full ?? '<full-layers>')}${headArg} --config ${shellWord(config ?? '<assemble-config.json>')}${material} --out ${from}`, act);
    return spec && config ? withAdvice(move, config, spec, requirements) : move;
  }
  const parts = `${outputRoot('parts')}/rig`;
  if (!staged) {
    const { path, spec, separate } = rigBuildConfig(dir, project, splitOnly);
    if (separate && !spec && !splitOnly) {
      return { role: 'producer', field, awaits: field, command: null,
        act: `Inspect the occupied separate rig config at ${shellWord(path)} and restore a readable config. Keep the recorded bytes of the Parts-bound config ${shellWord(separate.partsBoundPath)}.` };
    }
    const config = spec ? path : '<rig-config.json>';
    const move = producer(`rig-parts rig --config ${shellWord(config)} --parts ${parts} --out ${from}`,
      splitOnly && config !== path
        ? 'Supply a rig config whose assembly settings and part mappings fit the recorded Parts. Check the staged rig against the same Parts, then record the green rig.'
        : rigPreparation(dir, project, spec, config, parts, source, separate).join('\n') || 'Build the staged rig from the recorded parts and authored rig spec.');
    return spec ? withAdvice(move, path, spec) : move;
  }
  const spec = projectConfig(dir, staged.config);
  const requirements = spec?.requirements;
  const requirementsPath = typeof requirements === 'string' && !posix.isAbsolute(requirements)
    ? posix.join(posix.dirname(staged.config), requirements) : '<requirements-file>';
  const flag = requirements === undefined ? '' : ` --requirements ${shellWord(requirementsPath.startsWith('../') ? '<requirements-file>' : requirementsPath)}`;
  const checkReport = `${from}/check/${RIG_CHECK_REPORT_FILE}`;
  const failureHint = existsSync(join(dir, checkReport))
    ? ` If the check failed, read ${checkReport} for the failed bar and that check's console output for its remedy.` : '';
  const move = producer(`rig-parts check --rig ${from} --parts ${parts} --source ${source}${flag} --out ${from}/check`,
    `Check the staged rig against ${flattenedPainting === undefined ? 'the recorded painting' : 'the opaque working copy of the recorded painting'} and the requirements named by its spec. Supply any requested check options that the spec leaves open.${failureHint}`);
  return spec ? withAdvice(move, staged.config, spec) : move;
}

function rigPartsMembershipMoves(dir: string, project: JsonObject, report: CheckReport, now: number, flattenedPainting?: string, agentOnly = false): NextMove[] {
  const partsField = 'current.parts';
  const partsStaging = `${outputRoot('parts')}.next`;
  const staged = retouchPathExists(dir, partsStaging)
    ? currentBuildMove(dir, project, 'parts', now, { flattenedPainting, partsVersion: report.parts?.version }) : undefined;
  const publish = currentOpenCommand(dir, 'parts');
  const source = flattenedPainting === undefined ? '' : ` with --source ${shellWord(flattenedPainting)}`;
  const prepare = staged?.act ?? `Assemble the intended set into ${partsStaging}${source} and check it with rig-parts check-parts.`;
  const record = staged?.command?.startsWith('rig-create record parts ') ? ''
    : ' After a passing check, record it with rig-create record parts using the assemble config.';
  const partsMove: NextMove = {
    role: staged?.role ?? 'agent', field: partsField, awaits: partsField, command: staged?.command ?? null,
    act: agentOnly
      ? `No Parts publication exists, so no owner words are needed. To keep the rig's Parts, record the set the rig was built from: ${prepare}${record}`
      : `Use this route if the new membership is intended. ${prepare}${record} Build and check a split rig from outputs/parts/rig. Verify its Parts bindings, publish the matching set with ${publish}, then relay the owner's exact words against that publication before recording the rig.`,
  };
  const rigField = 'current.rig';
  const partsStale = report.warnings.some(finding => finding.code === 'OUTPUT_STALE' && finding.path === partsField);
  const rigMove: NextMove = partsStale
    ? { role: 'agent', field: rigField, awaits: rigField, command: null,
        act: 'To keep the recorded Parts membership, resolve the stale Parts inputs first, then build and check a split rig from outputs/parts/rig and record the green rig.' }
    : currentBuildMove(dir, project, 'rig', now, { flattenedPainting, splitOnly: true });
  return [rigMove, partsMove];
}

function partsPublicationMoves(dir: string, membership: RigPartsMembership, snapshot?: NextMove): NextMove[] {
  const publication = membership.publication;
  const field = 'current.parts';
  const relayField = 'signoffs.parts-review.parts_publication';
  const relay = publication
    ? `rig-create signoff parts-review ${shellWord(dir)} --parts-publication ${shellWord(publication.publicationId)} ${OWNER_CHAT_COMMAND_FLAGS}`
    : null;
  return [{ role: 'agent', field, awaits: field,
    command: publication || !membership.canPublish ? null : currentOpenCommand(dir, 'parts'),
    act: publication ? `Review acknowledged current Parts publication ${publication.publicationId}.`
      : membership.canPublish ? 'Publish the changed Parts in Review, then run next for the acknowledged publication id.'
        : membership.imageEvidenceUnavailable
          ? 'Verify the rig input image hashes against a matching recorded Parts set before publishing it in Review.'
          : 'Record Parts whose manifest and image hashes match the rig input before publishing the changed Parts in Review.',
  }, ...(publication && snapshot ? [snapshot] : []), { role: 'agent', field: relayField, awaits: relayField,
    command: snapshot ? null : relay,
    act: publication
      ? [snapshot && 'Retain the Parts snapshot first.', `Relay the owner's exact words about this publication, spoken at or after ${partsPublicationTime(publication)} (${publication.partsDisplay.publishedAt ? 'Review publication time' : 'first verified observation of Review acknowledgment'}).`].filter(Boolean).join(' ')
      : 'After the matching publication is acknowledged, relay the owner\'s exact words with the publication id and the actual time they spoke.',
  }];
}

/** Snapshot only the seam evidence. The record writer inventories the full producer tree. */
function stagedSeamInventory(dir: string, root: string, from: string, kind: 'motion' | 'direction'): Map<string, string> {
  const inventory = new Map<string, string>();
  function include(path: string): Buffer | undefined {
    try {
      const bytes = readFileSync(literalFile(dir, `${from}/${path}`));
      inventory.set(`${root}/${path}`, sha256(bytes));
      return bytes;
    } catch { /* The seam reader reports missing or unreadable evidence. */ }
  }
  const framesRoot = kind === 'direction' ? 'check/idle_frames/' : '';
  if (kind === 'direction') include(COMPOSE_CHECK_PATH);
  const bytes = include(`${framesRoot}frames.json`);
  if (!bytes) return inventory;
  let frames: Json;
  try { frames = JSON.parse(bytes.toString('utf8')); }
  catch { return inventory; }
  if (!isObject(frames)) return inventory;
  for (const set of asArray(frames.sets)) {
    if (!isObject(set) || typeof set.dir !== 'string' || !/^[^/\\:]+$/.test(set.dir) || set.dir === '.' || set.dir === '..') continue;
    const path = `${framesRoot}${set.dir}`;
    if (kind === 'motion' && !include(`${path}/loop-seam.json`)) continue;
    include(`${path}/f0000.png`);
    include(`${path}/loop-wrap.png`);
  }
  return inventory;
}

const DIRECTION_INTENT_PATH = 'specs/direction/intent.json';
const directionIntentCommand = (dir: string) => `rig-create direction write ${shellWord(dir)} --file ${DIRECTION_INTENT_PATH}`;
const COMPOSITION_ONLY_DIRECTION = 'Cite only citations.composition from the current post_composition pick. Use its selected duration for the looping take and seal the direction spec.';

function canOfferCompositionWriter(project: JsonObject, item: Item | undefined, rebuild?: PostRebuild): boolean {
  const current = isObject(project.current) ? project.current : undefined;
  const adoptedInputs = [current?.rig, current?.motion].some(output => isObject(output) && isObject(output.adopted));
  return !adoptedInputs && (!rebuild || rebuild.compositionOnly) && canWriteFromComposition(item);
}

function compositionSceneVariant(dir: string, project: JsonObject, choice: ComposeValueSpec, sealed: JsonObject | undefined,
  resealingRebuiltRig = false) {
  // An active seal identifies the source in use. Other retained inputs can coexist with it.
  const path = sealed ? String(sealed.path) : PARTS_SCENE_PATH;
  if (!sealed && !retouchPathExists(dir, path)) return 'absent';
  try {
    const bytes = sceneBytes(dir, path, 'SCENE_FILE_CHANGED');
    const hash = sha256(bytes);
    if (sealed && sealed.sha256 !== hash) return 'diverged';
    if (sceneBinding(choice.camera_scene)) {
      return choice.camera_scene.path === path && choice.camera_scene.sha256 === hash ? 'keyed' : 'diverged';
    }
    const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
    if (!model) return 'diverged';
    if (resealingRebuiltRig && sealed && path === `specs/direction/composition-${hash}.scene.json`) {
      // The retained generated scene binds the previous build. Keep its clipping choice when resealing.
      const prior = directionJson(bytes, path);
      const [character] = asArray(prior.characters);
      return isObject(character) && character.canvas_clip === true ? 'clip' : 'fixed';
    }
    if (bytes.equals(deriveFixedCompositionScene(dir, project, choice, model.path, false).bytes)) return 'fixed';
    return bytes.equals(deriveFixedCompositionScene(dir, project, choice, model.path, true).bytes) ? 'clip' : 'diverged';
  } catch (error) {
    if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
    return 'diverged';
  }
}

function stagedGeneratedCompositionRun(dir: string, from: string, snapshots: Map<string, Buffer>): boolean {
  const path = `${from}/${COMPOSE_RUN_PATH}`;
  if (!retouchPathExists(dir, path)) return false;
  const run = readComposeRun(sceneBytes(dir, path, 'DIRECTION_COMPOSE_RUN', snapshots), path);
  return isGeneratedCompositionScene(relative(dir, resolve(dir, run.scene.path)).split(sep).join('/'));
}

type TiledDirectionIntent = { duration: number; repair?: string };

function tiledDirectionIntent(dir: string, item: Item): TiledDirectionIntent | undefined {
  if (item.state.state !== 'user' && item.state.state !== 'delegated') return;
  const answer = item.state.answer;
  const citation: JsonObject = answer.delegated === true ? { delegated: true } : { quote: String(answer.verbatim ?? '') };
  let value: Json | undefined;
  try { ({ value } = resolveAnswerValue(dir, item.path, answer, citation)); }
  catch (error) { if (error instanceof SceneError) return; throw error; }
  if (!isObject(value) || !isObject(value.compose) || !isObject(value.compose.idle) || !composeTilesIdle(value.compose)) return;
  const duration = value.compose.idle.duration;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return;

  const read = (path: string) => {
    let doc: JsonObject;
    try { doc = directionJson(directionBytes(dir, path), path); }
    catch (error) { if (error instanceof DirectionError) return; throw error; }
    if (!isObject(doc.take) || typeof doc.take.duration !== 'number') return;
    const prior = isObject(doc.citations) && isObject(doc.citations.composition) ? doc.citations.composition : undefined;
    return { path, duration: doc.take.duration, prior, citesChoice: prior !== undefined && matchesCitationSurface(answer, prior) };
  };
  const sealed = read(CURRENT_DIRECTION_PATH);
  if (sealed?.duration === duration && sealed.citesChoice) return { duration };
  const intent = read(DIRECTION_INTENT_PATH);
  const mismatch = intent && intent.duration !== duration ? intent : sealed?.duration !== duration ? sealed : undefined;
  if (!mismatch) return { duration };
  const comparison = `${mismatch.path} has take.duration ${mismatch.duration} s. The current post_composition choice has tiled idle.duration ${duration} s.`;
  if (intent?.duration === duration && intent.citesChoice) {
    return { duration, repair: `${comparison} ${DIRECTION_INTENT_PATH} already matches the chosen duration and composition citation. Reseal the direction spec from that intent.` };
  }
  const draft = intent ?? mismatch;
  const quote = draft.citesChoice ? '' : citation.delegated === true
    ? ' Update citations.composition to cite the resolved delegation with delegated: true.'
    : ` Update citations.composition.quote${typeof draft.prior?.quote === 'string' ? ` from ${JSON.stringify(draft.prior.quote)}` : ''} to ${JSON.stringify(citation.quote)}.`;
  const edit = intent?.duration === duration ? '' : ` Set take.duration to ${duration} s in ${DIRECTION_INTENT_PATH}.`;
  return { duration, repair: `${comparison}${edit}${quote} Then write the direction spec again.` };
}

function adoptedDirectionInputProblem(dir: string, project: JsonObject, rig: JsonObject | undefined, motion: JsonObject | undefined): string | undefined {
  if (!motion) {
    return 'SCENE_CURRENT_MOTION_REQUIRED: current.motion: restore the motion record or adopt the accepted numbered rig’s bound idle sidecar and frame tree before composing direction.';
  }
  const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
  const adoptedRig = isObject(rig?.adopted) ? rig.adopted : undefined;
  if (!model || (rig && adoptedRig && !adoptedRigInventoryMatches(dir, project, rig))) {
    const source = adoptedRig ? ` under outputs/v${String(adoptedRig.version)}/out` : '';
    return `SCENE_CURRENT_RIG_REQUIRED: current.rig.files: restore the exact recorded rig inventory${source} before reusing the model for direction.`;
  }
  if (isObject(motion?.adopted)) {
    const provenance = verifiedLegacyMotionProvenance(dir, project);
    if (!provenance || provenance.model_sha256 !== model.sha256) {
      return 'SCENE_CURRENT_MOTION_REQUIRED: current.motion: verify the accepted numbered rig registration and restore its bound idle sidecar and frame tree before reusing motion for direction.';
    }
  }
  try { currentSceneRig(dir, project); }
  catch (error) {
    if (!(error instanceof SceneError)) throw error;
    return `${error.code}: ${error.message}.`;
  }
}

const COMPOSE_MOTION_SEAMS_REQUIREMENTS = 'specs/direction/requirements.json';
const MOTION_LOOP_SEAM_STARTING_BUDGET = 'For a starting budget, use {"channel_delta":8,"pixels_above":0,"warmup_cap":12}.';

function currentPostOutputMove(dir: string, project: JsonObject, kind: 'motion' | 'direction', now: number, directionRecord?: NextMove,
  adoptedBuild = false, tiledIntent?: TiledDirectionIntent, rebuild?: PostRebuild): NextMove | undefined {
  const inProject = (command: string) => `(cd ${shellWord(dir)} && ${command})`;
  const root = outputRoot(kind);
  const from = kind === 'direction' && rebuild ? rebuild.from : `${root}.next`;
  const field = `current.${kind}`;
  const { policy: seam, finding: seamProblem } = readMotionLoopSeamPolicy(dir);
  const flags = seam ? ` --loop-seam-bar ${seam.channel_delta},${seam.pixels_above} --loop-seam-cap ${seam.warmup_cap}` : '';
  const preserveStaging = (reason: string, followUp = ''): NextMove => ({
    role: 'producer', field, awaits: field, command: null,
    act: `${reason} Preserve ${from} by moving the whole tree to an unused path, then run next again for the fresh producer command.${followUp}`,
  });
  if (kind === 'motion') {
    const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
    if (!model) return;
    const facts = motionPlanFactsAt(project, now);
    const stagedRig = stagedMotionRigStatus(dir, project);
    const staleRig = stagedRig === 'stale';
    const hasFrames = existsSync(join(dir, from, 'frames.json'));
    const occupied = (seam || facts || stagedRig !== undefined) && retouchPathExists(dir, from);
    if (!staleRig && (hasFrames || (occupied && facts?.idle_fps !== undefined))) {
      const inventory = seam || facts?.idle_fps !== undefined ? stagedSeamInventory(dir, root, from, kind) : new Map<string, string>();
      if (facts) {
        const frameIndex = { path: `${from}/frames.json`, sha256: inventory.get(`${root}/frames.json`) };
        const [problem] = compareMotionPlanFacts(dir, project, facts, frameIndex).findings;
        if (problem) return preserveStaging(`${problem.code}: ${problem.message}.`);
      }
      if (seam) {
        const [problem] = motionLoopSeamFindings(dir, seam, inventory, root, from);
        if (problem) return preserveStaging(`${problem.code}: ${problem.message}.`);
      }
      const record = currentOutputMove(dir, kind, shellWord);
      return stagedRig === 'matches' ? { ...record, act: 'Record the staged motion.' } : record;
    }
    if (occupied && !staleRig) return preserveStaging(`Inspect the incomplete render in ${from}.`);
    const periodProblem = facts && compareMotionPlanFacts(dir, project, facts).findings[0];
    if (periodProblem) return { role: 'agent', field, awaits: field, command: null,
      act: `${periodProblem.code}: ${periodProblem.message}. Run next again after repairing the rig or proposing the intended period.` };
    const motionSeamNote = seam
      ? ` with --loop-seam-bar and --loop-seam-cap from ${MOTION_LOOP_SEAM_POLICY_PATH}`
      : ` (if declaring a loop-seam budget in ${MOTION_LOOP_SEAM_POLICY_PATH}, write it first so next adds --loop-seam-bar and --loop-seam-cap)`;
    const fps = facts?.idle_fps;
    const planPath = fps === undefined ? currentStepPlan(project, 'motion', now)?.path : undefined;
    const planSource = typeof planPath === 'string' && planPath.trim() ? `the motion plan file ${shellWord(planPath)} or ` : '';
    const fpsSource = fps === undefined
      ? ` Fill <frames-per-second> with the fps from ${planSource}the notes in proposal.json in the rig-parts propose --out folder (look for “once per ... idle at ... fps”).`
      : '';
    const reserve = staleRig ? `mkdir -- ${from} && ` : '';
    const preserve = staleRig
      ? `${from}/render-run.json binds different rig inputs. Preserve ${from} by moving the whole tree to an unused path, then run this render command. Run next again after rendering for the record command. `
      : '';
    return { role: 'producer', field: 'current.motion', awaits: 'current.motion',
      command: inProject(`${reserve}rigc render --candidate ${shellWord(posix.dirname(model.path))} --out ${from} --animation idle --fps ${fps ?? "'<frames-per-second>'"}${flags}`),
      act: `${preserve}Render the recorded rig at the requested sample rate${motionSeamNote}, then record the staged motion. ${MOTION_LOOP_SEAM_STARTING_BUDGET} --max defaults to 256 pixels on the long side.${fpsSource}` };
  }
  if (!isObject(project.current) || !isObject(project.current.motion)) return;
  const compChoice = currentCompositionChoice(dir, project);
  const choiceNote = formatCompositionChoiceRef(compChoice?.picked);
  const postItem = collectItems(project, { collection: loadCollection(dir, project) })
    .find(item => item.kind === 'post' && item.id === 'post_composition');
  const compositionWriter = `rig-create scene write ${shellWord(dir)} --from-composition`;
  const derivableChoice = canOfferCompositionWriter(project, postItem, rebuild) ? compChoice?.compose : undefined;
  const manualIntent = existsSync(join(dir, DIRECTION_INTENT_PATH));
  let pickedScene: JsonObject | undefined;
  let sealedCompose: JsonObject | undefined;
  let sealedComposePath: string | undefined;
  const sceneVariant = (resealingRebuiltRig = false) => derivableChoice
    && compositionSceneVariant(dir, project, derivableChoice, sealedCompose, resealingRebuiltRig);
  const pickedPlacement = () => {
    if (!derivableChoice || derivableChoice.camera_scene) return undefined;
    const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
    if (!model) return undefined;
    try {
      const { bytes } = deriveFixedCompositionScene(dir, project, derivableChoice, model.path, false);
      return recordedComposePlacement(dir, project, directionJson(bytes, PARTS_SCENE_PATH));
    } catch (error) {
      if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
      return undefined;
    }
  };
  const fromComposition = (
    variant: ReturnType<typeof sceneVariant>,
    knownPlacement?: ReturnType<typeof recordedComposePlacement>,
  ): NextMove | undefined => {
    if (!variant || variant === 'diverged' || (manualIntent && !(sealedComposePath && isGeneratedCompositionScene(sealedComposePath)))) return;
    const placement = knownPlacement ?? (variant === 'keyed' ? undefined : pickedPlacement());
    if (placement?.clip === 'empty') return postItem
      ? emptyPlacementMove(dir, postItem, placement, derivableChoice?.canvas, compChoice?.picked) : undefined;
    const clip = variant === 'clip' || ((variant === 'absent' || variant === 'fixed') && placement?.clip === 'ok');
    return {
      role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
      command: clip ? `${compositionWriter} --canvas-clip` : compositionWriter,
      act: `Seal the Parts scene and direction from the recorded owner pick${choiceNote}. Then run next for the Parts compose command.`,
    };
  };
  try {
    const binding = currentCameraChoice(dir, project)?.binding;
    if (sceneBinding(binding)) pickedScene = binding;
    const scene = directionJson(sceneBytes(dir, CURRENT_SCENE_PATH, 'SCENE_FILE_CHANGED'), CURRENT_SCENE_PATH);
    if (sceneBinding(scene.compose)) {
      sealedCompose = scene.compose;
      sealedComposePath = String(sealedCompose.path);
    }
    validateCurrentScene(dir, project, scene);
    if (!sealedCompose || !sealedComposePath) throw new SceneError('SCENE_MALFORMED', CURRENT_SCENE_PATH, 'expected a Parts compose scene');
    const path = sealedComposePath;
    const source = directionJson(sceneBytes(dir, path, 'SCENE_FILE_CHANGED'), path);
    if (pickedScene && !equal(sealedCompose, pickedScene)) {
      throw new SceneError('SCENE_CAMERA_CHOICE_MISMATCH', path, 'scene write must bind the current camera choice');
    }
    if (tiledIntent) {
      const idle = isObject(source.animations) ? source.animations.idle : undefined;
      if (!isObject(idle) || idle.duration !== tiledIntent.duration) {
        throw new SceneError('SCENE_MALFORMED', path, 'seal a Parts scene with the cited tiled idle duration');
      }
    }
    if (adoptedBuild) {
      if (partsSceneBuildPath(path, source) === ADOPTED_COMPOSE_BUILD && !adoptedComposeBuildMatches(dir, project)) {
        throw new SceneError('SCENE_MALFORMED', path, 'the Parts scene needs a verified adopted character build');
      }
    }
    if (compChoice?.compose) {
      const inputs = readComposeSceneInputs(dir, project, { path, sha256: String(sealedCompose.sha256) }, source, new Map());
      const mismatch = composeValueMismatch(compChoice.compose, source, inputs.character, inputs.idle, inputs.registered);
      if (mismatch) refuseComposeChoiceMismatch(path, mismatch, compChoice.picked);
    }
  } catch (error) {
    if (!(error instanceof SceneError || error instanceof DirectionError)) throw error;
    const resealingRebuiltRig = rebuild?.choices.has('post_composition') === true && !manualIntent
      && !retouchPathExists(dir, PARTS_SCENE_PATH) && error instanceof SceneError
      && (error.path === 'scene.rig.model' || error.path === 'scene.rig.animation');
    const variant = sceneVariant(resealingRebuiltRig);
    const automatic = fromComposition(variant);
    if (automatic) return automatic;
    if (adoptedBuild && !adoptedComposeBuildMatches(dir, project)) {
      return { role: 'agent', field, awaits: field, command: `rig-create scene stage-adopted ${shellWord(dir)}`,
        act: `Reuse the verified adopted rig and motion. Stage the retained Parts build at ${ADOPTED_COMPOSE_BUILD}, then run next for scene write.` };
    }
    if ((error instanceof DirectionError && error.code === 'DIRECTION_COMPOSE_CHOICE_MISMATCH')
      || (variant === 'diverged' && sealedComposePath && !pickedScene)) {
      const retained = variant === 'diverged' && sealedComposePath && isGeneratedCompositionScene(sealedComposePath) ? sealedComposePath : undefined;
      const targetPath = pickedScene ? String(pickedScene.path) : retained ? PARTS_SCENE_PATH : sealedComposePath ?? PARTS_SCENE_PATH;
      const repair = retained && !pickedScene
        ? `Retain ${retained}. Prepare ${targetPath} with the current pick, then reseal it against the recorded rig and motion. Use ${DIRECTION_INTENT_PATH} to write the direction spec.`
        : 'Reseal the edited Parts scene against the recorded rig and motion.';
      return { role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
        command: `rig-create scene write ${shellWord(dir)} --compose-scene ${shellWord(targetPath)}`,
        act: `${error.code}: ${error.message}. ${repair}` };
    }
    if (pickedScene) return { role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
      command: `rig-create scene write ${shellWord(dir)} --compose-scene ${shellWord(String(pickedScene.path))}`,
      act: `Seal the retained Parts scene shown with the selected camera${choiceNote}.` };
    const buildHint = adoptedBuild
      ? ` Set characters[0].build to ${posix.relative(posix.dirname(PARTS_SCENE_PATH), ADOPTED_COMPOSE_BUILD)} to use the staged adopted build.`
      : ' Point characters[0].build at a separate in-project folder (such as ../../derived/compose-character) containing the recorded Parts tree from outputs/parts/rig/ without run records (parts.json, any declared painting_in_rig.png and parts/*), rig/rig.json, rig/motion.json, rig/images/* and check/check.json (or let rig-create scene stage-compose stage it).';
    return { role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
      command: `rig-create scene write ${shellWord(dir)} --compose-scene ${PARTS_SCENE_PATH}`,
      act: variant === 'diverged'
        ? `Keep the staged Parts scene at ${PARTS_SCENE_PATH}. Align its scene fields with the recorded pick${choiceNote}, then reseal it against the recorded rig and motion. Use ${DIRECTION_INTENT_PATH} to write the direction spec.`
        : `Author the Parts scene from the owner's composition choice${choiceNote}. Resolve build and plate image paths relative to the Parts scene file.${buildHint} Then seal it against the recorded rig and motion.` };
  }

  let input: ReturnType<typeof currentDirectionSource>;
  let exactChat = false;
  const snapshots = new Map<string, Buffer>();
  try {
    const document = directionJson(sceneBytes(dir, CURRENT_DIRECTION_PATH, 'DIRECTION_SOURCE_CHANGED', snapshots), CURRENT_DIRECTION_PATH);
    if (rebuild?.compositionOnly && isObject(document.citations)
      && ('camera' in document.citations || 'timing' in document.citations)) {
      throw new DirectionError('DIRECTION_CITATION', 'direction.citations', COMPOSITION_ONLY_DIRECTION);
    }
    input = currentDirectionSource(dir, project, document, snapshots, now);
    const citation = isObject(document.citations) ? document.citations.composition : undefined;
    // A registered relay stores the owner's words as its verbatim, so a hand-written
    // direction quotes them too. Writer output is a scene derived from the pick without
    // a hand-written intent beside it, as for fromComposition.
    exactChat = derivableChoice !== undefined && isObject(citation) && citation.quote === compChoice?.answer.owner_words
      && sceneVariant() !== 'diverged'
      && (!manualIntent || (sealedComposePath !== undefined && isGeneratedCompositionScene(sealedComposePath)));
  } catch (error) {
    if (!(error instanceof SceneError || error instanceof DirectionError)) throw error;
    const variant = sceneVariant();
    const automatic = fromComposition(variant);
    if (automatic) return automatic;
    if (variant !== 'diverged' && error instanceof DirectionError && error.code === 'DIRECTION_COMPOSE_CHOICE_MISMATCH') {
      const targetPath = pickedScene ? String(pickedScene.path) : sealedComposePath ?? PARTS_SCENE_PATH;
      return { role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
        command: `rig-create scene write ${shellWord(dir)} --compose-scene ${shellWord(targetPath)}`,
        act: `${error.code}: ${error.message}. Reseal the edited Parts scene against the recorded rig and motion.` };
    }
    const citationGuidance = rebuild && !rebuild.compositionOnly
      ? 'Reuse the validated camera, timing and composition citations for the looping take, then seal the direction spec.'
      : COMPOSITION_ONLY_DIRECTION;
    const manualRepair = variant === 'diverged'
      ? `${error.code}: ${error.message}. Keep the authored Parts scene. If you edit the scene, reseal it with rig-create scene write ${shellWord(dir)} --compose-scene ${shellWord(sealedComposePath ?? PARTS_SCENE_PATH)}. Prepare ${DIRECTION_INTENT_PATH} and write the direction spec. After compose succeeds, run ${directionRecord?.command ?? currentOutputMove(dir, kind, shellWord).command}.`
      : '';
    return { role: 'agent', field: CURRENT_DIRECTION_PATH, awaits: CURRENT_DIRECTION_PATH,
      command: directionIntentCommand(dir),
      act: [manualRepair, tiledIntent?.repair, citationGuidance].filter(Boolean).join(' ') };
  }

  const stage = `rig-create scene stage-compose ${shellWord(dir)} --compose-scene ${shellWord(input.source.path)}`;
  let compose = `rig-parts compose --scene ${shellWord(input.source.path)} --out ${shellWord(from)}${flags}`;
  const frames = (input.authoredScene.rig as { animation: { frames: { path: string; sha256: string } } }).animation.frames;
  const requireMotionSeams = now >= Date.parse(DIRECTION_MOTION_SEAMS_SINCE);
  const composed = [COMPOSE_RUN_PATH, COMPOSE_CHECK_PATH].every(path => existsSync(join(dir, from, path)));
  const generatedScene = isGeneratedCompositionScene(input.source.path);
  const clip = generatedScene && input.character.canvas_clip !== true && sceneVariant() === 'fixed'
    ? ` If Parts reports SCENE_CHARACTER_INSIDE_CANVAS for a candidate shown with clipping, run ${compositionWriter} --canvas-clip and then next.` : '';
  let stagedGeneratedRun: boolean;
  try { stagedGeneratedRun = stagedGeneratedCompositionRun(dir, from, snapshots); }
  catch (error) {
    if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
    return preserveStaging(`${error.code}: ${error.message}.`, clip);
  }
  const verifyStaging = rebuild || exactChat || generatedScene || stagedGeneratedRun;
  if (rebuild && !composed && retouchPathExists(dir, from)) {
    return preserveStaging(`DIRECTION_COMPOSE_RUN: ${from} has no complete compose receipt. ${POST_REBUILD_COMPOSE_REFUSAL_GUIDANCE}`, clip);
  }
  if (composed) {
    if (verifyStaging) {
      try { verifyPostRebuildCompose(dir, project, from, input, snapshots); }
      catch (error) {
        if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
        return preserveStaging(`${error.code}: ${error.message}.`, clip);
      }
    }
    if (seam) {
      const inventory = stagedSeamInventory(dir, root, from, kind);
      const path = `${root}/${COMPOSE_CHECK_PATH}`;
      const [problem] = directionLoopSeamFindings(dir, seam, inventory, from, { path, sha256: inventory.get(path) ?? null }, input.takeDuration);
      if (problem) return preserveStaging(`${problem.code}: ${problem.message}.`, clip);
    }
    try {
      const motionSeams = readComposedMotionSeams(dir, from, root, frames, input.takeDuration, undefined, snapshots);
      if (requireMotionSeams && !motionSeams) throw missingDirectionMotionSeamsError();
    } catch (error) {
      if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
      return preserveStaging(`${error.code}: ${error.message}.`, clip);
    }
  } else {
    const composeFailure = missingComposeRunFinding(dir, from);
    if (composeFailure) return {
      role: 'producer', field, awaits: field, command: null,
      act: `${composeFailure.code}: ${composeFailure.message}. Preserve ${from} by moving the whole tree to an unused path before composing again.${clip}`,
    };
    if (retouchPathExists(dir, from) && (seam || verifyStaging)) {
      return preserveStaging(`Inspect the incomplete compose output and the Parts diagnostics for ${from}.`, clip);
    }
  }
  let cachedPlacement: ReturnType<typeof recordedComposePlacement>;
  let placementRead = false;
  const scenePlacement = () => {
    if (!placementRead) {
      placementRead = true;
      cachedPlacement = !input.chosen.camera_scene && !hasKeyedCamera(input.scene)
        ? recordedComposePlacement(dir, project, input.scene)
        : undefined;
    }
    return cachedPlacement;
  };
  const buildReady = currentComposeBuildMatches(dir, project, input.build);
  if (!buildReady) {
    const problem = input.build === outputRoot('rig')
      ? `The character build at ${input.build} lacks the verified Parts compose layout`
      : composeBuildDestinationProblem(project, input.build);
    if (problem) {
      return { role: 'agent', field, awaits: field, command: null,
        act: `${problem}. Set characters[0].build in ${input.source.path} to a separate in-project staging folder, reseal the scene and direction specs, then run ${stage}.${clip}` };
    }
    if (!composed && postItem && scenePlacement()?.clip === 'empty') {
      return emptyPlacementMove(dir, postItem, scenePlacement()!, input.chosen.canvas, input.pickedChoice ?? compChoice?.picked);
    }
    if (!exactChat || composed) {
      return { role: 'agent', field, awaits: field, command: stage,
        act: `Verify and stage the recorded Parts and rig files at ${input.build}. If the build holds different bytes, preserve it at an unused path, then stage again.${clip}` };
    }
  }
  if (composed) {
    if (rebuild) rebuild.green = true;
    return directionRecord ?? currentOutputMove(dir, kind, shellWord);
  }
  const placement = scenePlacement();
  if (placement?.clip === 'empty' && postItem) {
    return emptyPlacementMove(dir, postItem, placement, input.chosen.canvas, input.pickedChoice ?? compChoice?.picked);
  }
  if (clip && exactChat && input.timing === undefined && placement?.clip === 'ok') {
    return fromComposition('clip', placement);
  }
  // currentDirectionSource has already validated that the take loops.
  const seamGuidance = !rebuild && !seam && !seamProblem && (currentRigPhysicsConstraintCount(dir, project) ?? 0) > 0
    ? ' For standalone rig loop images, use rig-parts build --loop --lead-in <periods> to warm up physics. Fill <periods> with a positive whole number of idle cycles, such as 3. See rig-parts build --help.'
      + ` To judge the physics-on seam of this composed take, optionally declare channel_delta, pixels_above and warmup_cap in ${MOTION_LOOP_SEAM_POLICY_PATH}.`
      + ` ${MOTION_LOOP_SEAM_STARTING_BUDGET}`
      + ' A positive warmup_cap lets compose try lead-in periods.'
      + ' If you declare a budget, run next again and follow its moves for the compose command with --loop-seam-bar and --loop-seam-cap.'
      + ' Without measured seam evidence, the physics-on seam is unmeasured. If the plan promises seamless looping, declare the budget and verify the measured result meets it before claiming the take loops seamlessly.'
    : '';
  let motionSeamsNote = '';
  if (requireMotionSeams) {
    try {
      const fps = boundComposeSeamFps(dir, frames, snapshots);
      const requirements = retouchPathExists(dir, COMPOSE_MOTION_SEAMS_REQUIREMENTS) ? COMPOSE_MOTION_SEAMS_REQUIREMENTS : undefined;
      if (requirements) sceneBytes(dir, requirements, 'DIRECTION_MOTION_SEAMS_BINDING');
      const request = shellWord(`${from}.motion-seams-request.json`);
      const json = JSON.stringify({ spec: MOTION_SEAMS_REQUEST_SPEC, animation: 'idle', fps });
      const requirementFlag = requirements ? ` --requirements ${shellWord(requirements)}` : '';
      const verify = `rig-parts compose --verify-motion-seams ${shellWord(from)} --motion-seams ${request}`;
      const verifiedSkip = '^bound motion seams: SKIP — (NO_DECLARED_PAIRS|INCOMPLETE), [0-9]+ verified frame[(]s[)]; binding SHA-256 [a-f0-9]{64}$';
      // Leave stderr live. The sentinel keeps command substitution from stripping stdout's trailing newlines.
      // Catch verifier failures inside the substitution so sh -e cannot skip the sentinel.
      // Leave the assignment unquoted so the project command renderer can qualify the nested Parts tool.
      const verifyCommand = `(status=0; receipt=$(${verify} || { status=$?; printf .; exit "$status"; }; printf .) || status=$?; `
        + 'receipt=${receipt%.}; printf \'%s\' "$receipt"; '
        + `if [ "$status" -eq 1 ] && [ -n "$receipt" ] && [ "$receipt." = "$(printf '%s' "$receipt" | LC_ALL=C grep -E '${verifiedSkip}'; printf .)" ]; then exit 0; fi; exit "$status")`;
      compose = `printf '%s\\n' ${shellWord(json)} > ${request} && ${compose}${requirementFlag} --motion-seams ${request} && ${verifyCommand}`;
      motionSeamsNote = ` Verify the composed idle at ${fps} fps. After a bound PASS or verified SKIP, run next to get the record command. A verified SKIP records the reason as unmeasured. If the command fails, inspect the Parts diagnostics before recording.`;
    } catch (error) {
      if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
      return { role: 'producer', field, awaits: field, command: null, act: `${error.code}: ${error.message}.` };
    }
  }
  return { role: 'producer', field: 'current.direction', awaits: 'current.direction',
    command: inProject(!buildReady ? `${stage} && ${compose}` : compose),
    act: rebuild
      ? `Compose the scene bound by the direction spec. After Parts succeeds, run next to verify the receipt and get the record command. ${POST_REBUILD_COMPOSE_REFUSAL_GUIDANCE}${clip}${motionSeamsNote}`
      : `Compose the scene bound by the direction spec${requireMotionSeams ? '.' : ', then record the staged direction.'} To restage the character build, run ${stage}.${clip}${seamGuidance}${motionSeamsNote}` };
}

/** An occupied path is never a fresh producer destination, including dangling links. */
function retouchPathExists(dir: string, path: string): boolean {
  try { lstatSync(resolve(dir, path)); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}

function numberedAuthoringUnavailable(field: string, detail: string): NextMove {
  return {
    role: 'agent', field, awaits: field, command: null,
    act: `NUMBERED_ACT_RETIRED: ${detail} To continue on the current path, follow the adoption or rebuild instructions in docs/PROJECT.md#adopting-existing-numbered-outputs. To complete the numbered flow, use Create ${LAST_NUMBERED_CREATE_RELEASE}.`,
  };
}

function numberedVerdictUnavailable(field: string, awaits: string, detail: string): NextMove {
  return {
    role: 'human', field, awaits, command: null,
    act: `NUMBERED_ACT_RETIRED: ${detail} To continue on the current path, follow the adoption or rebuild instructions in docs/PROJECT.md#adopting-existing-numbered-outputs. To complete the numbered verdict gate, use Create ${LAST_NUMBERED_CREATE_RELEASE}.`,
  };
}

function partsDraftEvidenceMoves(
  dir: string,
  project: JsonObject,
  effectiveStage: string,
  now: number,
): {
  draftId: string | undefined;
  hasApprovedPartsVerdict: boolean;
  retouching: boolean;
  moves: NextMove[];
} {
  const drafts = asArray(project.drafts).filter(isObject);
  const latestDraft = drafts[drafts.length - 1];
  const draftId = typeof latestDraft?.id === 'string' ? latestDraft.id : undefined;
  const partsRoot =
    isObject(latestDraft?.parts) && typeof latestDraft.parts.path === 'string'
      ? latestDraft.parts.path
      : undefined;
  const hasApprovedPartsVerdict = hasApprovedPartsVerdictReceipt(dir, project, draftId);
  const structure = draftId === undefined ? undefined : partsStructureSnapshot(dir, project, draftId);
  if (effectiveStage === 'parts-review' && draftId !== undefined && latestPartsVerdictStatus(project, draftId) === 'changes-requested') {
    const field = `drafts[${draftId}]`;
    return {
      draftId,
      hasApprovedPartsVerdict,
      retouching: true,
      moves: [{
        role: 'agent', field, awaits: field, command: null,
        act: `Draft ${draftId} requests changes. Read the owner's comments in Review and preserve the draft and its evidence while preparing replacement parts.`,
      }],
    };
  }
  const arrival = asArray(project.advances).filter(isObject).filter(isPartsCheckMove).at(-1);
  const retouch = effectiveStage === 'parts-review' && isObject(arrival?.parts_check)
    && arrival.parts_check.parts !== partsRoot;
  const evidence = partsEvidencePaths(draftId ?? '', retouch);
  const previousPartsActAt = Math.max(
    -Infinity,
    ...asArray(project.review_acts)
      .filter((entry): entry is JsonObject => isObject(entry) && entry.draft_id !== draftId && isPartsReviewReceipt(entry))
      .map(entry => {
        if (typeof entry.at === 'string') return Date.parse(entry.at);
        if (typeof entry.bytes === 'string') {
          try {
            const parsed: Json = JSON.parse(entry.bytes);
            if (isObject(parsed) && typeof parsed.at === 'string') return Date.parse(parsed.at);
          } catch { /* Handled by reviewActFindings. */ }
        }
        return -Infinity;
      })
      .filter(Number.isFinite),
  );
  const diffAt = isObject(project.diff_map) ? Date.parse(String(project.diff_map.at)) : NaN;
  const draftAt = Date.parse(String(latestDraft?.at));
  const diffForCurrentDraft = !retouch
    || (isObject(project.diff_map) && (
      (isObject(project.diff_map.report) && project.diff_map.report.path === evidence.diff)
      || (Number.isFinite(diffAt) && Number.isFinite(draftAt) && diffAt >= draftAt && diffAt > previousPartsActAt)
    ));
  const currentDiff = diffForCurrentDraft
    && hasValidDiffMap(dir, project, partsRoot === undefined ? undefined : resolve(dir, partsRoot, 'parts.json'));
  const arrivalCheckValid = isObject(arrival?.parts_check)
    && partsCheckFindings(dir, arrival.parts_check, 'advances.parts_check', true).length === 0;
  const currentCheck = partsRoot !== undefined && (
    hasCurrentPartsCheck(dir, evidence.check, partsRoot)
    || (effectiveStage === 'parts-review' && Boolean(structure?.valid) && currentDiff && arrivalCheckValid)
  );

  const moves: NextMove[] = [];
  if (partsRoot !== undefined && !currentCheck) {
    moves.push({
      role: 'producer',
      field: 'drafts',
      awaits: evidence.check,
      command: `rig-parts check-parts --parts ${shellWord(resolve(dir, partsRoot))} --out ${shellWord(resolve(dir, evidence.directory))}`,
      act: `produce and retain ${evidence.check} for the current draft before asking for its verdict`,
    });
  }
  if (draftId !== undefined && structure !== undefined && !structure.valid) {
    moves.push({
      role: 'agent',
      field: `drafts[${draftId}]`,
      awaits: structure.path,
      command: `rig-create structure-snapshot ${shellWord(dir)} --draft ${shellWord(draftId)}`,
      act: `write structure-snapshot for drafts[${draftId}] to ${structure.path}`,
    });
  }
  const inputsList = asArray(project.inputs).filter(isObject);
  const paintingPath =
    typeof inputsList[0]?.path === 'string'
      ? inputsList[0].path
      : existsSync(join(dir, 'inputs/painting.png'))
        ? 'inputs/painting.png'
        : undefined;
  const reusedDraftNeedsStack = isObject(latestDraft?.reuse) && partsRoot !== undefined &&
    !diffStackCandidates(resolve(dir, partsRoot, 'parts.json')).some(file => existsSync(file));
  if (reusedDraftNeedsStack && !currentDiff) {
    moves.push({
      role: 'agent',
      field: `drafts[${draftId}].parts`,
      awaits: `${partsRoot}/recomposite_rig.png`,
      command: null,
      act: 'restore the retained recomposite_rig.png for the reused parts before checking their diff map',
    });
  } else if (
    draftId !== undefined &&
    partsRoot !== undefined &&
    paintingPath !== undefined &&
    !currentDiff &&
    !existsSync(join(dir, evidence.diff))
  ) {
    const diffMove = resolveDiffComponentsMove(dir, draftId, partsRoot, paintingPath, evidence.diff);
    moves.push({
      role: 'producer',
      field: `drafts[${draftId}].parts`,
      awaits: evidence.diff,
      command: diffMove.command,
      act: diffMove.act,
    });
  } else if (
    existsSync(join(dir, evidence.diff)) &&
    !currentDiff
  ) {
    moves.push({
      role: 'agent',
      field: 'diff_map',
      awaits: 'diff_map',
      command: resolveDiffClassesCommand(dir, evidence.diff, evidence.triage),
      act: `record agent component classification for ${evidence.diff} in diff_map`,
    });
  }
  if (effectiveStage === 'parts' && partsRoot !== undefined && structure?.valid && currentDiff && currentCheck) {
    const advCmd = candidateAdvance(dir, project, 'parts-review', now, {
      report: evidence.check,
      root: partsRoot,
    });
    if (advCmd !== null) {
      moves.push({
        role: 'agent',
        field: 'stage',
        awaits: 'project.stage',
        command: advCmd,
        act: 'advance stage from parts to rigging',
      });
    }
  }
  if (draftId !== undefined && !hasApprovedPartsVerdict && effectiveStage === 'parts-review' && currentCheck && structure?.valid && currentDiff) {
    const verdictAwait = `review_acts[kind=parts-verdict,draft_id=${draftId}]`;
    moves.push(numberedVerdictUnavailable('review_acts', verdictAwait, `Draft ${draftId} needs an accepted live parts-review verdict.`));
  }
  return {
    draftId,
    hasApprovedPartsVerdict,
    retouching: false,
    moves,
  };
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
    collection, allItems, compositionReady, { flattenedPainting, layerInputPaths });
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

function directionCommentFields(direction: Json | undefined, openComments: NextComment[]): string[] {
  if (!isObject(direction)) return [];
  const version = isObject(direction.adopted) ? direction.adopted.version : undefined;
  const specPath = typeof version === 'number' ? directionPath(version) : CURRENT_DIRECTION_PATH;
  const bindings = [
    ...asArray(direction.files).filter(isObject),
    ...asArray(direction.built_from).filter(isObject).filter(binding => binding.path === specPath),
  ];
  return openComments.filter(comment => comment.saw.some(seen =>
    bindings.some(binding => binding.path === seen.path && binding.sha256 === seen.sha256)))
    .map(comment => `comments[${comment.comment}]`);
}

function deriveNextProject(dir: string, project: JsonObject, report: CheckReport, now: number,
  steps: JsonObject[], staleSteps: { finding: Finding; step: JsonObject }[], currentPath: boolean,
  collection: ReturnType<typeof loadCollection>, allItems: Item[], compositionReady: boolean,
  { flattenedPainting, layerInputPaths }: { flattenedPainting?: string; layerInputPaths: readonly string[] }): NextReport & { blocksOutputMoves?: true } {
  const stage = String(project.stage ?? '');
  const rawEffectiveStage = String(report.effective_stage ?? stage);
  // Numbered records still supply review history and adoption inputs.
  const numberedReadOnly = !currentPath;
  const warnings = report.warnings.filter(w => w.code === 'REVIEW_ANSWER_COMMENT_ROUTED'
    || w.code === INPUT_PAINTING_BORDER_TRANSPARENT
    || w.code === 'INTERVIEW_VALUE_UNANSWERED'
    || w.code === 'OUTPUT_STALE' || w.code === 'DIRECTION_FEEDBACK_OPEN_AT_ACCEPTED'
    || w.code === OUTPUT_CONFIG_UNAFFECTED
    || w.code === DIRECTION_PHYSICS_CLIP_UNDECLARED
    || w.code === PLANNED_RIG_PHYSICS_MISSING
    || w.code === PLANNED_RIG_PHYSICS_UNAVAILABLE
    || w.code === PLANNED_RIG_PHYSICS_UNDECLARED
    || w.code === PLANNED_MOTION_RENDER_MISSING
    || w.code === PLANNED_SEETHROUGH_LAYERS_MISSING
    || w.code === RIG_PARTS_MANIFEST_REBUILT
    || w.code === RIG_PARTS_MEMBERSHIP_CHANGED
    || isCurrentInputCoverageWarning(w)
    || (!numberedReadOnly && ['FEEDBACK_OPEN', 'REOPEN_SIGNOFF_LAPSED', 'REOPEN_VERDICT_LAPSED'].includes(w.code)));
  const splitOrder = hasStageOrder(project);
  const partsItems = allItems.filter(item => interviewStageOfGuide(item.id, item.kind === 'post', splitOrder) === 'interview');
  const riggingItems = allItems.filter(item => interviewStageOfGuide(item.id, item.kind === 'post', splitOrder) === 'rigging-interview');
  const interviewWorkRemains = (items: Item[], phase: 'interview' | 'rigging-interview'): boolean =>
    stepPlanQuestions(dir, project, items, currentPath, compositionReady).moves.length > 0
    || items.some(item => pendingInterviewOptions(item) !== undefined || hasPendingOther(item) || isUndecidedDelegation(item))
    || interviewPlanMoves(dir, project, items, phase, steps, currentPath).missingPlanIds.length > 0;
  const needsPartsInterview = currentPath && stage === 'parts' && rawEffectiveStage === 'parts'
    && matchesStageValues(project.stage_values, STAGE_VALUES)
    && interviewWorkRemains(partsItems, 'interview');
  const needsRiggingInterview = currentPath && stage === 'rigging' && rawEffectiveStage === 'rigging'
    && matchesStageValues(project.stage_values, STAGE_VALUES) && splitOrder
    && interviewWorkRemains(riggingItems, 'rigging-interview');
  const effectiveStage = needsPartsInterview ? 'interview' : needsRiggingInterview ? 'rigging-interview' : rawEffectiveStage;
  const liveQuestion = (item: Item) => !currentPath || item.kind !== 'post' || !isRetiredPostQuestion(item.id);
  const stageItems = allItems.filter(item => liveQuestion(item)
    && interviewStageOfGuide(item.id, item.kind === 'post', splitOrder) === effectiveStage);
  const needsQuestion = (item: Item) => !currentPath || !coveredByStepPlan(project, item)
    || (item.kind === 'post' && item.id === CURRENT_POST_QUESTION);
  const answers = allItems.flatMap(item => {
    const answer = item.state.state === 'user' || item.state.state === 'delegated' || item.state.state === 'not_applicable'
      ? item.state.answer : isObject(item.raw) ? item.raw : null;
    if (!answer) return [];
    return [{ question_id: item.id, field: item.path, by: answer.by ?? null, at: answer.at ?? null,
      picks: asArray(isObject(answer.choice) ? answer.choice.picks : undefined).filter(isObject).map(pick => ({
        ask: pick.ask ?? null, option_id: pick.option_id ?? null, label: isObject(pick.shown) ? pick.shown.label ?? null : null,
      })),
      ...(liveQuestion(item) && needsQuestion(item)
        && (!currentPath || item.id !== CURRENT_POST_QUESTION || compositionReady)
        && interviewStageOfGuide(item.id, item.kind === 'post', splitOrder) === effectiveStage
        ? { command: optionCommand(item.id, dir) } : {}) }];
  });
  const versions = asArray(project.versions).filter(isObject);
  const parsedVersions = readVersions(project);
  const reopens = collectReopens(project, []);
  const latestRig = parsedVersions.rigs.at(-1);
  let bustCommands: string[] | undefined;
  const bustRefusals: Finding[] = [];
  if (stage !== PAUSED_STAGE && rigVerdictIngestible(effectiveStage) && latestRig?.live) {
    const version = versions.find(v => v.kind === 'rig' && v.n === latestRig.n)!;
    const verdict = humanReviewVerdicts(version.verdicts, 'rig-review').at(-1);
    const receipts = asArray(project.review_acts);
    let index = -1;
    if (verdict?.record.verdict === 'bounced' && liveSignoff(reopens, 'rig-review', Date.parse(String(verdict.record.at)))) {
      // Resolve the active verdict's receipt before touching any working files.
      index = receipts.findLastIndex((receipt, i) => isObject(receipt)
        && receipt.schema === 'rig-create/review-act@1' && receipt.kind === undefined
        && receipt.version === latestRig.n && receipt.verdict === verdict.index && isObject(receipt.bust_config)
        && !report.refusals.some(finding => finding.path === `review_acts[${i}]`));
    }
    let newest = verdict ? Date.parse(String(verdict.record.at)) : -Infinity;
    receipts.forEach((receipt, i) => {
      if (!isObject(receipt) || receipt.kind !== 'comments' || !isObject(receipt.bust_config)
        || typeof receipt.bytes !== 'string' || report.refusals.some(finding => finding.path === `review_acts[${i}]`)) return;
      const chest = commentChestAct(decodeReviewAct(receipt.bytes, 'comments'));
      if (chest?.source.selector.kind !== 'rig' || chest.source.selector.version !== latestRig.n || !currentUsesBustVersion(project, latestRig.n)) return;
      const at = Date.parse(chest.at);
      if (at < newest || !liveSignoff(reopens, 'rig-review', at)) return;
      newest = at;
      index = i;
    });
    const receipt = receipts[index];
    if (isObject(receipt) && isObject(receipt.bust_config)
      && typeof receipt.bust_config.path === 'string' && typeof receipt.sha256 === 'string') {
      try {
        bustCommands = bustLandmarkCommands(dir, project, version, receipt.bust_config.path, receipt.sha256, true);
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        bustRefusals.push({ code: error.code, path: `review_acts[${index}]`, message: error.message });
      }
    }
  }
  let postOptionContext: JsonObject | undefined;
  const hasCurrentRig = isObject(project.current) && isObject(project.current.rig);
  if (hasCurrentRig) {
    try { postOptionContext = optionContext(project, 'post-interview', now, dir); }
    catch (error) { if (!(error instanceof ChoiceError)) throw error; }
  }
  const clips = stageIndex(effectiveStage) >= stageIndex('post-interview')
    ? readComposeWind(dir, project, undefined, hasCurrentRig ? undefined : latestAccepted(parsedVersions)?.n)
    : undefined;
  const physicsClips = clips?.map(clip => ({ ...clip, constraint_count: clip.constraints.length }));
  const warningFields = { ...(warnings.length ? { warnings } : {}), answers,
    ...(bustCommands ? { bust_landmark_commands: bustCommands } : {}),
    ...(postOptionContext ? { post_option_context: postOptionContext } : {}),
    ...(physicsClips?.length ? { post_composition_physics_clips: physicsClips, post_composition_physics_guidance: COMPOSE_WIND_GUIDANCE } : {}) };
  const holes = report.holes ?? [];
  const partsEditHoles = holes.filter(hole => hole.code === 'PART_EDIT_UNCOVERED');
  const canRepairPartsEdit = stage !== PAUSED_STAGE && (effectiveStage === 'parts' || effectiveStage === 'parts-review');
  const blockingHoles = canRepairPartsEdit ? holes.filter(hole => hole.code !== 'PART_EDIT_UNCOVERED') : holes;

  const pendingOtherFindings: Finding[] = allItems
    .filter(item => hasPendingOther(item) && !report.refusals.some(r => r.code === 'INTERVIEW_CHOICE_REQUIRED' && r.path === item.path))
    .map(item => {
      const composition = item.id === CURRENT_POST_QUESTION;
      const followUp = composition ? postCompositionOtherFollowUp(dir, item)
        : 'redraft with a tailored value option and have the person explicitly pick it before approval';
      return {
        code: 'INTERVIEW_CHOICE_REQUIRED',
        path: item.path,
        message: `${item.path}: Other is pending; ${followUp}`,
        ...(composition ? { remedy: followUp } : {}),
      };
    });
  const allRefusalFindings: Finding[] = [...report.refusals, ...bustRefusals, ...pendingOtherFindings, ...holes];
  const postContextKind = postOptionContext && typeof postOptionContext.kind === 'string'
    ? postOptionContext.kind
    : expectedRigContextKind(project);
  const refusals: NextRefusal[] = allRefusalFindings.map(r => ({
    code: r.code,
    field: r.path,
    message: r.message,
    fix: r.remedy ?? (r.code === 'INTERVIEW_OPTIONS_STALE' && r.path.startsWith('interview.post.') && isObject(project.current)
      ? `restore the named bindings and redraft against the live ${postContextKind} context${POST_CONTEXT_REMEDY_SOURCE} with interview-options`
      : remedyForFinding(r.code, r.message)),
  }));

  const riggingDraft = effectiveStage === 'rigging' ? asArray(project.drafts).filter(isObject).at(-1) : undefined;
  const compiledDraftId = riggingDraft && typeof riggingDraft.id === 'string' && eligibleRigDraftModel(riggingDraft)
    ? riggingDraft.id : undefined;
  const compiledVerdict = compiledDraftId === undefined ? undefined : latestRigDraftVerdict(project, compiledDraftId, now);
  const partsChange = riggingDraft && riggingDraftPartsChange(dir, project, riggingDraft, effectiveStage);
  if (partsChange) {
    const { code, path, message, command } = partsChange;
    const target = 'amendments[target.stage=parts-review]';
    return { schema: NEXT_SCHEMA, project_id: String(project.name ?? ''), stage, effective_stage: effectiveStage,
      blocksOutputMoves: true,
      accepted: false, refusals: [...refusals, { code, field: path, message, fix: command }], ...warningFields,
      awaits: [target], moves: [{ role: 'human', field: 'amendments', awaits: target, command,
        act: 'Record the parts change using the owner’s exact words.' }] };
  }

  // A signed current stage is not refused (#981); next still offers the move to the stage after it.
  const currentStageKind = !numberedReadOnly && isPublishAdvanceStage(stage) ? currentReviewKind(stage) : undefined;
  const laggingAdvance = !currentPath && stageSignedThrough(project, stage)
    && (!currentStageKind || activeCurrentSignoffTargetPath(project, currentStageKind) !== undefined)
    ? resolveLaggingAdvance(dir, project, stage, now)
    : null;

  const depthFinding = effectiveStage === 'rigging-interview'
    ? [...report.refusals, ...report.warnings].find(finding => finding.code === 'RIG_DEPTH_PLAN_MISSING') : undefined;
  const depthMoves: NextMove[] = depthFinding ? [{ role: 'agent', field: 'plan.steps[turn]', awaits: 'plan.steps[turn]', command: null,
    act: `${depthFinding.code}: ${depthFinding.message}. Record the chosen depth route and reason in its text, with a bar that reads the producer depth reports.` }] : [];
  const phaseApproval = effectiveStage === 'rigging-interview' || effectiveStage === 'post-interview';
  const hasStaleApprovalStep = (stage: string, checkpoint: string | null = null): boolean => staleSteps.some(({ step }) =>
    checkpoint === null ? stepCoveredByApproval(project, step, stage) : step.id === checkpoint);
  const scopedStale = new Set(staleSteps.filter(({ step }) => !phaseApproval || stepCoveredByApproval(project, step, effectiveStage))
    .map(({ finding }) => finding));
  const openInterviewPaths = isOpenInterviewStage(effectiveStage) ? new Set(stageItems.map(item => item.path)) : undefined;
  const allUnansweredValueMoves = stage === PAUSED_STAGE ? []
    : unansweredCodeReadValues(project, allItems, effectiveStage).map(item => codeReadValueMove(dir, item));
  const carryOverValueMoves = allUnansweredValueMoves.filter(move => !openInterviewPaths?.has(move.field));
  const openPartsFields = needsPartsInterview ? new Set(partsItems.map(item => item.path)) : undefined;
  const outputRefusals = new Set<string>([PLANNED_MOTION_RENDER_MISSING, PLANNED_SEETHROUGH_LAYERS_MISSING,
    PLANNED_RIG_PHYSICS_MISSING, PLANNED_RIG_PHYSICS_UNAVAILABLE, PLANNED_RIG_PHYSICS_UNDECLARED]);
  const repairMotion = [...report.refusals, ...warnings].some(finding => finding.code === PLANNED_MOTION_RENDER_MISSING);
  const blockingRefusals = report.refusals.filter(r => r.code === 'PLAN_STEP_PREDATES_ANSWER' ? scopedStale.has(r)
    : !outputRefusals.has(r.code) && !isOpenInterviewTodo(r, effectiveStage, openInterviewPaths)
      && !isOpenOutputCommentFinding(r)
      && !(repairMotion && r.code === 'CURRENT_MALFORMED' && (r.path === 'current.motion' || r.path.startsWith('current.motion.')))
      && !((r.code === 'FRAMING_SILENT' || r.code === 'WAYPOINT_SILENT') && openPartsFields?.has(r.path)));
  const physicsMoves: NextMove[] = [];
  if (currentPath && stage !== PAUSED_STAGE) {
    const workingOnRig = stage === 'rigging' || stage === 'motion';
    const constraints = steps.find(step => step.id === PHYSICS_PLAN_STEP && step.phase === 'rig');
    const derivedConstraints = constraints !== undefined && derivedStepKind(project, constraints) === 'rig';
    const transition = asArray(constraints?.status_history).at(-1);
    const reopened = !derivedConstraints && constraints?.status === 'in-progress' && isObject(transition) && transition.from_status === 'done';
    const physicsFindings = workingOnRig || reopened || derivedConstraints ? [...report.refusals, ...warnings] : report.refusals;
    const missing = physicsFindings.some(finding => finding.code === PLANNED_RIG_PHYSICS_MISSING);
    const unavailable = physicsFindings.some(finding => finding.code === PLANNED_RIG_PHYSICS_UNAVAILABLE);
    const undeclared = report.refusals.some(finding => finding.code === PLANNED_RIG_PHYSICS_UNDECLARED)
      || ((workingOnRig || reopened || derivedConstraints) && constraints !== undefined
        && (derivedConstraints || constraints.status !== 'done') && typeof constraints.physics_required !== 'boolean');
    const revise: NextMove = { role: 'agent', field: PHYSICS_PLAN_PATH, awaits: PHYSICS_PLAN_PATH,
      command: `rig-create plan revise ${PHYSICS_PLAN_STEP} ${shellWord(dir)} --by agent`,
      act: 'Record the plan’s physics requirement before building the rig or advancing to direction.' };
    if (undeclared && !derivedConstraints && constraints?.status === 'done') {
      const command = candidateStepStatus(dir, project, PHYSICS_PLAN_STEP, 'in-progress', now);
      if (command) physicsMoves.push({ ...revise, command,
        act: 'If the plan calls for physics, reopen the completed constraints step. Run next to declare physics, build and record the rig, then mark the step done.' });
      physicsMoves.push(...physicsChoiceMoves(revise, [false]));
    } else if (undeclared) physicsMoves.push(...physicsChoiceMoves(revise));
    if (missing || unavailable) {
      const build = currentBuildMove(dir, project, 'rig', now, { flattenedPainting });
      physicsMoves.push({ ...build, act: `If the plan requires physics, build and check a rig with physics constraints and record its packed report. ${build.act}` },
        ...physicsChoiceMoves({ ...revise, act: 'Use this only if the plan changes.' }, [false]));
    }
    if (reopened && !workingOnRig && !undeclared && !missing && !unavailable) {
      const command = candidateStepStatus(dir, project, PHYSICS_PLAN_STEP, 'done', now);
      if (command) physicsMoves.push({ ...revise, command, act: 'Mark the constraints step done after checking its recorded evidence.' });
    }
  }
  const layersStep = currentPath && stage === 'parts' && steps.some(step => step.id === 'seethrough' && step.phase === 'rig'
    && (derivedStepKind(project, step) === 'parts' || ['in-progress', 'at-checkpoint'].includes(String(step.status))));
  const derivedLayers = steps.some(step => step.id === 'seethrough' && derivedStepKind(project, step) === 'parts');
  const needsLayerOutput = stage !== PAUSED_STAGE && (report.refusals.some(finding => finding.code === PLANNED_SEETHROUGH_LAYERS_MISSING)
    || (derivedLayers && warnings.some(finding => finding.code === PLANNED_SEETHROUGH_LAYERS_MISSING))
    || (layersStep && !report.bound_layers));
  const missingLayerRuns = needsLayerOutput ? report.warnings.filter(finding => finding.code === 'DERIVED_RESULT_MISSING') : [];
  const restoreLayers = currentPath && stage !== PAUSED_STAGE
    ? restoreRecordedLayersMove(dir, project, [...report.refusals, ...missingLayerRuns], flattenedPainting) : undefined;
  const layersMoves = restoreLayers ? [restoreLayers]
    : needsLayerOutput ? [layersOutputMove(dir, project, flattenedPainting, report.parts?.version)] : [];
  const beforeDirection = currentPath && (stage === 'motion'
    || (matchesStageValues(project.stage_values, STAGE_VALUES) && (stage === 'parts' || stage === 'rigging')));
  const guideBackground = currentPath && stage === 'direction';
  const registrations = beforeDirection ? [] : plateInputMoves(dir, project, allItems, now, guideBackground);
  const allowPostOptions = !beforeDirection && currentPath && effectiveStage === 'post-interview';
  if (allowPostOptions && registrations.length === 0 && needsPostPlateRegistration(dir, project, layerInputPaths) && stageItems.some(item =>
    item.id === 'post_composition' && item.state.state === 'silent' && !pendingInterviewOptions(item))) {
    registrations.push({ role: 'agent', field: 'inputs', awaits: 'inputs',
      command: `rig-create input add '<background-image>' ${shellWord(dir)} --origin '<origin>'`,
      act: "If the owner's intended background is unregistered, put it inside the project and register it with its source origin."
        + (guideBackground ? backgroundPlateMaskGuidance(dir, project) : '') });
  }
  if (blockingHoles.length > 0 || blockingRefusals.length > 0) {
    const signoffs = asArray(project.signoffs);
    const readyToResign = new Map<string, boolean>();
    for (const finding of report.refusals) {
      if (currentPath || finding.code !== 'SIGNOFF_ANSWERS_STALE') continue;
      const match = /^signoffs\[(\d+)\]\.answer_hashes\[(.+)\]$/.exec(finding.path);
      if (!match) continue;
      const signoff = signoffs[Number(match[1])];
      if (!isObject(signoff) || typeof signoff.stage !== 'string') continue;
      const item = allItems.find(item => item.id === match[2]);
      // A missing or unfinished answer needs repair before the owner can re-sign.
      const ready = item !== undefined && answered(item.state) && !hasPendingOther(item) && !isUndecidedDelegation(item);
      readyToResign.set(signoff.stage, readyToResign.get(signoff.stage) !== false && ready);
    }
    const interviewCanContinue = holes.length === 0
      && blockingRefusals.every(r => r.code === 'PLAN_STEP_PREDATES_ANSWER' || r.code === 'INTERVIEW_VALUE_UNANSWERED')
      && stage !== PAUSED_STAGE && isOpenInterviewStage(effectiveStage);
    const moves = [...layersMoves, ...physicsMoves, ...(interviewCanContinue ? carryOverValueMoves : allUnansweredValueMoves), ...depthMoves, ...registrations];
    if (stage === 'accepted' && currentPath && blockingHoles.length === 0
      && blockingRefusals.every(finding => finding.code === ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED)) {
      const command = candidateAdvance(dir, project, 'accepted', now);
      if (command) moves.push({ role: 'agent', field: 'stage', awaits: 'project.stage', command,
        act: 'Record the accepted boundary again with the verified direction publication.' });
      else if (!acknowledgedDirectionCitation(dir, project)) {
        const publish = currentOpenMove(dir, project, report, 'direction', true) ?? directionPublicationRepairMove(dir, project, now);
        if (publish) {
          moves.push(publish, { role: 'agent', field: 'stage', awaits: 'project.stage',
            command: `rig-create advance accepted ${shellWord(dir)}`,
            act: 'After the recorded direction is published, record the accepted boundary again. No owner words are needed.' });
        }
      }
    }
    if (currentPath && stage !== PAUSED_STAGE && (stage === 'motion' || stageIndex(effectiveStage) >= stageIndex('post'))
      && blockingHoles.length === 0 && blockingRefusals.length > 0) {
      const repairKinds = blockingRefusals.map(finding => (['motion', 'direction'] as const).find(kind => {
        if (kind === 'motion' && finding.code.startsWith('MOTION_PLAN_')) return true;
        if (stageIndex(effectiveStage) < stageIndex('post')) return false;
        if (kind === 'direction' && finding.code === 'DIRECTION_MOTION_SEAMS_MISSING' && finding.path === 'current.direction.motion_seams') return true;
        const code = `${kind.toUpperCase()}_LOOP_SEAM_`;
        return (finding.code === `${code}MISSING` || finding.code === `${code}UNJUDGED`) && finding.path.startsWith(`${outputRoot(kind)}/`);
      }));
      const kind = repairKinds.includes('motion') ? 'motion' : 'direction';
      if (!repairKinds.includes(undefined) && !report.warnings.some(finding => finding.code === 'OUTPUT_STALE'
        && (finding.path === 'current.rig' || (kind === 'direction' && finding.path === 'current.motion')))) {
        const repair = currentPostOutputMove(dir, project, kind, now);
        // A stamped acceptance covers only the direction it cites; a repaired direction is accepted again.
        const reaccept = stage === 'accepted' && kind === 'direction' && stampedAcceptance(project)
          ? ' The project then needs the new direction published with rig-create job open --current direction and rig-create advance accepted again.' : '';
        if (repair) moves.push(repair.command?.startsWith(`rig-create record ${kind} `) ? {
          ...repair,
          command: null,
          act: `Copy the existing ${outputRoot(kind)} tree to an unused backup path before replacing it. Then run ${repair.command}.${reaccept}`,
        } : { ...repair, act: `${repair.act}${reaccept}` });
      }
    }
    for (const [stage, ready] of readyToResign) {
      if (!ready) continue;
      if (hasStaleApprovalStep(stage)) continue;
      if (!numberedReadOnly && isPublishAdvanceStage(stage)) {
        const path = `current.${currentReviewKind(stage)}`;
        if (report.warnings.some(w => w.code === 'OUTPUT_STALE' && w.path === path)) continue;
      }
      const command = ownerChatSignoffCommand(dir, project, { kind: 'signoff', stage }, `signoff ${shellWord(stage)}`);
      if (command) moves.push({
        role: 'human', field: 'signoffs', awaits: `signoffs[stage=${stage}]`, command,
        act: `re-sign ${stage} after confirming the intended answers and relay the owner's exact words`,
      });
    }
    // Keep the interview and plan drafting available while a stale step blocks approval.
    const postComp = allItems.find(item => item.id === 'post_composition');
    const sceneChoiceMoves = !beforeDirection && (!currentPath || compositionReady) && report.refusals.some(r => r.code === 'SCENE_CHOICE_MISSING')
      ? postCompositionSceneRepairMoves(dir, project, postComp, effectiveStage, now)
      : [];
    const stepPlans = stepPlanQuestions(dir, project, stageItems, currentPath, compositionReady);
    const questions = [...sceneChoiceMoves, ...(interviewCanContinue ? [...stepPlans.moves, ...interviewQuestionMoves(dir, stepPlans.questionItems, effectiveStage)] : [])];
    const plan = interviewCanContinue ? interviewPlanMoves(dir, project, stageItems, effectiveStage, steps, currentPath) : undefined;
    const awaits = [...moves, ...questions].map(move => move.awaits);
    if (plan?.missingPlanIds.length) awaits.push('plan.steps');
    return {
      schema: NEXT_SCHEMA,
      project_id: String(project.name ?? ''),
      stage,
      effective_stage: effectiveStage,
      blocksOutputMoves: true,
      accepted: false,
      refusals,
      ...warningFields,
      awaits,
      moves: [...moves, ...runnableNextMoves(dir, project, effectiveStage, questions), ...(plan?.moves ?? [])],
    };
  }

  const awaitsList: string[] = [];
  const addAwait = (target: string): void => {
    if (!awaitsList.includes(target)) awaitsList.push(target);
  };
  const moves: NextMove[] = [...layersMoves, ...physicsMoves, ...carryOverValueMoves, ...depthMoves, ...registrations];
  moves.forEach(move => addAwait(move.awaits));
  if (effectiveStage === 'parts-review') {
    const draftState = partsDraftEvidenceMoves(dir, project, effectiveStage, now);
    if (partsEditHoles.length > 0 || (!draftState.hasApprovedPartsVerdict && draftState.moves.length > 0)) {
      if (draftState.retouching) {
        return {
          schema: NEXT_SCHEMA,
          project_id: String(project.name ?? ''),
          stage,
          effective_stage: effectiveStage,
          accepted: false,
          refusals,
          ...warningFields,
          awaits: [...new Set(draftState.moves.map(move => move.awaits))],
          moves: draftState.moves,
        };
      }
      const runnableDraftMoves = [...draftState.moves];
      if (partsEditHoles.length > 0 && (draftState.hasApprovedPartsVerdict || runnableDraftMoves.length === 0)) {
        for (const hole of partsEditHoles) runnableDraftMoves.push({
          role: 'agent', field: hole.path, awaits: hole.path, command: null,
          act: `${hole.message}. For a current Parts record, use the checked Parts assemble output (normally outputs/parts.next) for --from and the assembly config named by its run.json for --config, not a later rig-only config. See rig-create record parts --help. If the stage is already signed, record the owner's amendment before continuing with a replacement.`,
        });
      }
      for (const move of runnableDraftMoves) addAwait(move.awaits);
      return {
        schema: NEXT_SCHEMA,
        project_id: String(project.name ?? ''),
        stage,
        effective_stage: effectiveStage,
        accepted: false,
        refusals,
        ...warningFields,
        awaits: awaitsList,
        moves: [...moves, ...runnableDraftMoves],
      };
    }
  }
  const rigN = parsedVersions.rigs.filter(rig => rig.live).at(-1)?.n ?? null;
  if (effectiveStage === 'rigging') {
    const feedback = compiledDraftId === undefined && typeof riggingDraft?.id === 'string'
      ? latestRiggingDraftFeedback(project, riggingDraft.id) : undefined;
    const currentRig = isObject(project.current) ? project.current.rig : undefined;
    if (compiledVerdict?.value.verdict === 'changes-requested' && (numberedReadOnly ? rigN === null
      : !isObject(currentRig) || Date.parse(String(currentRig.at)) <= Date.parse(compiledVerdict.at))) {
      const field = `drafts[${compiledVerdict.source.selector.id}]`;
      const source = `review act ${compiledVerdict.jobId}/${compiledVerdict.actId}`;
      const revision = asArray(project.corrections).filter(isObject)
        .findLast(row => row.source === source && isObject(row.outcome) && row.outcome.kind === 'mesh-delta')?.outcome;
      addAwait(field);
      moves.push({ role: 'agent', field, awaits: field,
        command: null,
        act: `Read the retained comments in ${source} and prepare the replacement rig output${isObject(revision) ? ` using the retained Parts revision ${String(revision.revision)}` : ''}. Preserve ${field} and its verdict.` });
      return { schema: NEXT_SCHEMA, project_id: String(project.name ?? ''), stage, effective_stage: effectiveStage,
        accepted: false, refusals, ...warningFields, awaits: awaitsList, moves };
    }
    if (feedback?.act.value.verdict === 'changes-requested' && liveSignoff(reopens, 'rigging', Date.parse(feedback.act.at))) {
      const id = feedback.act.source.selector.id;
      const field = `drafts[${id}]`;
      addAwait(field);
      try {
        assertPartsActSource(dir, project, feedback.act, { comparePlan: false });
        moves.push({
          role: 'agent', field, awaits: field,
          command: null,
          act: `Rigging draft ${id} requests changes. Read the owner's exact comments in ${String(feedback.evidence.path)} (sha256 ${String(feedback.evidence.sha256)}), and apply them to the replacement rig output. Preserve the reviewed draft and evidence.`,
        });
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        moves.push({ role: 'agent', field, awaits: field, command: null, act: `${error.code} ${error.message}. For a current Parts record, use the checked Parts assemble output (normally outputs/parts.next) for --from and the assembly config named by its run.json for --config, not a later rig-only config. See rig-create record parts --help.` });
      }
      return { schema: NEXT_SCHEMA, project_id: String(project.name ?? ''), stage, effective_stage: effectiveStage,
        accepted: false, refusals, ...warningFields, awaits: awaitsList, moves };
    }
  }
  // The check owns bounce/withdrawal/answer logic; consume its open findings.
  const openPostFeedback = !numberedReadOnly && report.warnings.some(finding => finding.code === 'FEEDBACK_OPEN'
    && report.feedback.some(summary => summary.verdict === finding.path
      && versions.find(version => version.n === summary.version)?.kind === 'post'));
  if (openPostFeedback) {
    const previousMoves = moves.length;
    if (compositionReady && effectiveStage === 'direction-review' && optionPublicationStage(project, effectiveStage, now) === 'post-interview') {
      const pendingPostItems = allItems.filter(item => item.kind === 'post' && liveQuestion(item) && pendingInterviewOptions(item));
      const questions = interviewQuestionMoves(dir, pendingPostItems, effectiveStage);
      for (const question of questions) addAwait(question.awaits);
      moves.push(...questions);
    }
    if (moves.length === previousMoves && !currentPath) {
      const missingApprovals = missingDirectionStepApprovals(project, allItems);
      if (missingApprovals.length > 0) {
        const target = 'signoffs[stage=post-interview]';
        const ids = missingApprovals.join(',');
        addAwait(target);
        moves.push({ role: 'human', field: 'signoffs', awaits: target,
          command: `rig-create signoff post-interview ${shellWord(dir)} --steps ${ids} ${OWNER_CHAT_COMMAND_FLAGS}`,
          act: `Re-approve the post-interview steps ${missingApprovals.join(', ')} before writing the replacement post.` });
      }
    }
    if (moves.length > previousMoves) return { schema: NEXT_SCHEMA, project_id: String(project.name ?? ''), stage, effective_stage: effectiveStage, accepted: false, refusals, ...warningFields, awaits: awaitsList, moves: runnableNextMoves(dir, project, effectiveStage, moves) };
  }
  const recordedLapseTargets = new Set<string>();
  const stageHasPendingOptions = stageItems.some(item => needsQuestion(item) && pendingInterviewOptions(item));
  const withdrawnCheckpoint = (id: string): boolean => steps.some(step => step.id === id
    && checkpointEnabled(step) && !checkpointRequired(project, step, now));

  // 1. Derive lapsed approvals from reopens[] and amendments[].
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
  const pushCurrentStageProgression = (): boolean => {
    const reviewReady = !isPublishAdvanceStage(effectiveStage)
      || currentAdvanceOutputFinding(dir, project, effectiveStage, report) === undefined;
    if (!reviewReady) return false;
    const noPost = postNotPassed({ items: allItems });
    const nextStage = stage === 'motion' ? (noPost ? 'accepted' : 'direction')
      : stage === 'direction' ? 'accepted'
        : effectiveStage === 'rigging-interview' || effectiveStage === 'rigging' ? 'motion'
          : effectiveStage === 'post-interview' ? (noPost ? 'accepted' : 'direction')
            : nextStageInOrder(project, effectiveStage, noPost);
    const candidate = nextStage !== null ? previewAdvance(dir, project, nextStage, now) : null;
    if (candidate === NEEDS_DIRECTION_PUBLICATION) return true;
    if (candidate !== null && nextStage !== null) {
      const planStep = stage === 'motion' || stage === 'direction' || stage === 'rigging'
        ? stage : undefined;
      const planMove = stagePlanMove(dir, project, effectiveStage, steps, planStep);
      if (planMove) moves.push(planMove);
      addAwait('project.stage');
      moves.push({
        role: 'agent',
        field: 'stage',
        awaits: 'project.stage',
        command: candidate,
        act: `advance stage from ${canonicalProjectStage(stage)} to ${canonicalProjectStage(nextStage)}`,
      });
    }
    return false;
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

  // 2. At acceptance, a revised plan can leave the boundary to be checked again.
  if (stage !== PAUSED_STAGE && effectiveStage === 'accepted' && moves.length === 0) {
    if (currentPath) {
      const accepted = asArray(project.advances).filter(isObject).findLast(entry => entry.stage === 'accepted');
      const acceptedAt = Date.parse(String(accepted?.at));
      const revised = PLAN_STEPS.filter(step => {
        const plan = currentStepPlan(project, step, now);
        return plan && Date.parse(String(plan.at)) > acceptedAt && plan.sha256 !== currentStepPlan(project, step, acceptedAt)?.sha256;
      });
      const amendedSinceAcceptance = collectAmendments(project, []).some(amendment => amendment.at >= acceptedAt);
      const candidate = revised.length > 0 && !amendedSinceAcceptance ? previewAdvance(dir, project, 'accepted', now) : null;
      const move: NextMove | undefined = candidate === NEEDS_DIRECTION_PUBLICATION
        ? currentOpenMove(dir, project, report, 'direction', true) ?? directionPublicationRepairMove(dir, project, now)
        : candidate ? { role: 'agent', field: 'interview.step_plans', awaits: 'project.stage', command: candidate,
          act: `Check the outputs against the revised ${revised.join(', ')} plan. Rebuild affected outputs if needed, then record the accepted boundary again.` }
          : undefined;
      if (move) return {
        schema: NEXT_SCHEMA, project_id: String(project.name ?? ''), stage, effective_stage: effectiveStage,
        accepted: false, refusals, ...warningFields, awaits: [move.awaits], moves: [move],
      };
    }
    return {
      schema: NEXT_SCHEMA,
      project_id: String(project.name ?? ''),
      stage,
      effective_stage: effectiveStage,
      accepted: true,
      refusals,
      ...warningFields,
      awaits: [],
      moves: [],
    };
  }

  // 3. Stage-specific derivation from project.json.
  if (stage === PAUSED_STAGE) {
    const resumeTarget = canonicalProjectStage(pausedFrom(project))!;
    addAwait('project.stage');
    moves.push({
      role: 'human',
      field: 'pauses',
      awaits: 'project.stage',
      command: `rig-create resume ${shellWord(resumeTarget)} --by '<who>' --verbatim-file '<file>' ${shellWord(dir)}`,
      act: `resume paused project to ${resumeTarget}. For --verbatim-file <file>, save the exact words from the person asking to resume in a UTF-8 file and pass its path (relative to where you run the command, or absolute).`,
    });
  } else if (isOpenInterviewStage(effectiveStage)) {
    const stepPlans = stepPlanQuestions(dir, project, stageItems, currentPath, compositionReady);
    const questionMoves = [...stepPlans.moves, ...interviewQuestionMoves(dir, stepPlans.questionItems, effectiveStage)];
    for (const move of questionMoves) {
      addAwait(move.awaits);
      moves.push(move);
    }

    const { planIds, missingPlanIds, moves: planMoves } = interviewPlanMoves(dir, project, stageItems, effectiveStage, steps, currentPath);
    const needsPlanSteps = missingPlanIds.length > 0;
    if (needsPlanSteps) {
      addAwait('plan.steps');
      moves.push(...planMoves);
    }

    const missingStepNames = missingPlanIds.length === planIds.length ? '' : `${missingPlanIds.join(', ')} `;
    const missingStepKind = effectiveStage === 'post-interview' ? 'post' : 'rig';
    const missingPlanReason = `plan.steps has no ${missingStepNames}${missingStepKind} step${missingPlanIds.length === 1 ? '' : 's'}`;
    const pendingOtherFields = stageItems.filter(item => needsQuestion(item) && hasPendingOther(item)).map(item => item.path);
    const undecidedFields = stageItems.filter(item => needsQuestion(item) && isUndecidedDelegation(item)).map(item => `${item.path}.agent_decision`);

    if (currentPath) {
      if (questionMoves.length === 0 && !needsPlanSteps && !stageHasPendingOptions
        && pendingOtherFields.length === 0 && undecidedFields.length === 0 && stage !== 'parts'
        && (postNotPassed({ items: allItems }) || (stage !== 'direction' && (!allowPostOptions || compositionReady)))) {
        pushCurrentStageProgression();
      }
    } else {
      const signoffAwait = `signoffs[stage=${effectiveStage}]`;
      if (!stageHasPendingOptions && !hasLiveStageSignoff(effectiveStage) && !recordedLapseTargets.has(signoffAwait)) {
        addAwait(signoffAwait);
        const unansweredSignoff = needsPlanSteps
          ? 'plan.steps'
          : pendingOtherFields.length > 0
            ? pendingOtherFields.join(', ')
            : undecidedFields.length > 0
              ? undecidedFields.join(', ')
              : undefined;
        const fromPicks = pickSignoffEvidence(dir, project, effectiveStage, now);
        if (fromPicks && !unansweredSignoff) moves.push({
          role: 'agent', field: 'signoffs', awaits: signoffAwait,
          command: `rig-create signoff ${effectiveStage} ${shellWord(dir)} --from-picks`,
          act: `record ${effectiveStage} approval from the ingested owner picks`,
        });
        else moves.push(numberedStageSignoffMove(dir, effectiveStage, effectiveStage, {
          role: 'human',
          field: 'signoffs',
          awaits: signoffAwait,
          command: null,
          act: needsPlanSteps
            ? effectiveStage === 'rigging-interview'
              ? `numbered stage rigging-interview signs only on Create 1.27.x (unanswered by record: ${missingPlanReason} approved at rigging-interview); use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)`
              : `numbered stage ${effectiveStage} signs only on Create 1.27.x (unanswered by record: ${effectiveStage === 'post-interview' ? missingPlanReason : steps.length === 0 ? 'plan.steps is empty' : 'plan.steps has uncovered parts guides'} in project.json); use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)`
            : pendingOtherFields.length > 0
              ? `numbered stage ${effectiveStage} signs only on Create 1.27.x (unanswered by record: ${pendingOtherFields.join(', ')} has pending Other; resolve INTERVIEW_CHOICE_REQUIRED before approval); use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)`
              : undecidedFields.length > 0
                ? `numbered stage ${effectiveStage} signs only on Create 1.27.x (unanswered by record: ${undecidedFields.join(', ')} requires agent decision before approval); use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)`
                : `numbered stage ${effectiveStage} signs only on Create 1.27.x; use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)`,
          ...(unansweredSignoff !== undefined ? { unanswered_by_record: unansweredSignoff } : {}),
        }));
      } else if (hasLiveStageSignoff(effectiveStage)) {
        const nextStage = nextStageInOrder(project, stage);
        if (nextStage !== null) {
          const cmd = candidateAdvance(dir, project, nextStage, now);
          if (cmd !== null) {
            addAwait('project.stage');
            moves.push({
              role: 'agent',
              field: 'stage',
              awaits: 'project.stage',
              command: cmd,
              act: `advance stage from ${stage} to ${canonicalProjectStage(nextStage) ?? nextStage}`,
            });
          }
        }
      }
    }
  } else if (effectiveStage === 'plan-approved') {
    if (currentPath) {
      pushCurrentStageProgression();
    } else {
      const signoffAwait = 'signoffs[stage=plan-approved]';
      if (!hasLiveStageSignoff('plan-approved') && !recordedLapseTargets.has(signoffAwait)) {
        addAwait(signoffAwait);
        const fromPicks = pickSignoffEvidence(dir, project, effectiveStage, now);
        const missing = fromPicks ? missingPickSignoffSteps(project, effectiveStage) : [];
        if (missing.length) {
          addAwait('plan.steps');
          moves.push({ role: 'agent', field: 'plan.steps', awaits: 'plan.steps', command: null,
            act: `add the missing plan steps with plan add: ${missing.join(', ')}`, unanswered_by_record: 'plan.steps' });
        } else if (fromPicks) moves.push({
          role: 'agent', field: 'signoffs', awaits: signoffAwait,
          command: `rig-create signoff ${effectiveStage} ${shellWord(dir)} --from-picks`,
          act: `record ${effectiveStage} approval from the ingested owner picks`,
        });
        else moves.push(numberedStageSignoffMove(dir, 'plan-approved', effectiveStage, {
          role: 'human',
          field: 'signoffs',
          awaits: signoffAwait,
          command: null,
          act: 'numbered stage plan-approved signs only on Create 1.27.x; use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)',
        }));
      } else if (hasLiveStageSignoff('plan-approved')) {
        const nextStage = nextStageInOrder(project, stage);
        if (nextStage !== null) {
          const cmd = candidateAdvance(dir, project, nextStage, now);
          if (cmd !== null) {
            addAwait('project.stage');
            moves.push({
              role: 'agent',
              field: 'stage',
              awaits: 'project.stage',
              command: cmd,
              act: `advance stage from ${stage} to ${canonicalProjectStage(nextStage) ?? nextStage}`,
            });
          }
        }
      }
    }
  } else if (effectiveStage === 'parts' || effectiveStage === 'parts-review') {
    const partsSteps = steps.filter(
      s => (s.phase === 'rig' || s.phase === 'post') && stageOfStep(s.phase, String(s.id)) === 'parts',
    );
    const openPartsSteps = partsSteps.filter(s => s.status !== 'done' && !derivedStepKind(project, s));

    if (numberedReadOnly && effectiveStage === 'parts' && asArray(project.drafts).length === 0) {
      addAwait('drafts');
      moves.push(numberedAuthoringUnavailable('drafts', 'Numbered drafts are read-only.'));
    }

    if (effectiveStage === 'parts' && openPartsSteps.length > 0) {
      for (const step of openPartsSteps) {
        const stepId = String(step.id);
        const currentStatus = String(step.status ?? 'pending');
        const nextStatus = nextStepStatus(currentStatus);
        if (nextStatus === undefined) continue;
        const cmd = candidateStepStatus(dir, project, stepId, nextStatus, now);
        if (cmd !== null) {
          const statusField = `plan.steps[${stepId}].status`;
          addAwait(statusField);
          moves.push({
            role: 'agent',
            field: statusField,
            awaits: statusField,
            command: cmd,
            act: `advance plan.steps[${stepId}].status from ${currentStatus} to ${nextStatus}`,
          });
        }
      }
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
        if (isObject(currentParts) && !report.warnings.some(w => w.code === 'OUTPUT_STALE' && w.path === 'current.parts')
          && currentHash(dir, outputRoot('parts')) === currentParts.files_sha256) {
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
        const nextStage = nextStageInOrder(project, stage);
        if (nextStage !== null) {
          const cmd = candidateAdvance(dir, project, nextStage, now);
          if (cmd !== null) {
            addAwait('project.stage');
            moves.push({
              role: 'agent',
              field: 'stage',
              awaits: 'project.stage',
              command: cmd,
              act: `advance stage from ${stage} to ${canonicalProjectStage(nextStage) ?? nextStage}`,
            });
          }
        }
      }
    }
  } else if (effectiveStage === 'rigging' || effectiveStage === 'rig-review') {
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
    const rigSteps = steps.filter(
      s => (s.phase === 'rig' || s.phase === 'post') && stageOfStep(s.phase, String(s.id)) === 'rigging',
    );
    const openRigSteps = rigSteps.filter(s => s.status !== 'done' && !derivedStepKind(project, s));
    const hasOpenRigSteps = effectiveStage === 'rigging' && openRigSteps.length > 0;
    const hasHistoryRig = parsedVersions.rigs.some(r => !r.live) || !liveSignoff(reopens, 'rig-review', -Infinity);

    if (hasOpenRigSteps) {
      for (const step of openRigSteps) {
        const stepId = String(step.id);
        const currentStatus = String(step.status ?? 'pending');
        const nextStatus = nextStepStatus(currentStatus);
        if (nextStatus === undefined) continue;
        const cmd = candidateStepStatus(dir, project, stepId, nextStatus, now);
        if (cmd !== null) {
          const statusField = `plan.steps[${stepId}].status`;
          addAwait(statusField);
          moves.push({
            role: 'agent',
            field: statusField,
            awaits: statusField,
            command: cmd,
            act: `advance plan.steps[${stepId}].status from ${currentStatus} to ${nextStatus}`,
          });
        }
      }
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
        const nextStage = nextStageInOrder(project, stage);
        if (nextStage !== null) {
          const cmd = candidateAdvance(dir, project, nextStage, now);
          if (cmd !== null) {
            addAwait('project.stage');
            moves.push({
              role: 'agent',
              field: 'stage',
              awaits: 'project.stage',
              command: cmd,
              act: `advance stage from ${stage} to ${canonicalProjectStage(nextStage) ?? nextStage}`,
            });
          }
        }
      }
    }
  } else if (effectiveStage === 'post' || effectiveStage === 'direction-review') {
    const postSteps = steps.filter(
      s => (s.phase === 'rig' || s.phase === 'post') && stageOfStep(s.phase, String(s.id)) === 'post',
    );
    const openPostSteps = postSteps.filter(s => s.status !== 'done' && !derivedStepKind(project, s));
    if (numberedReadOnly && (effectiveStage === 'post' || !hasLiveStageSignoff('direction-review'))) {
      addAwait('versions');
      moves.push(numberedAuthoringUnavailable('versions', 'Numbered scenes and posts are read-only.'));
    }

    if (effectiveStage === 'post' && openPostSteps.length > 0) {
      const directionRecorded = postOutputRecorded();
      for (const step of openPostSteps) {
        const stepId = String(step.id);
        const currentStatus = String(step.status ?? 'pending');
        const nextStatus = nextStepStatus(currentStatus);
        if (nextStatus === undefined || (nextStatus === 'done' && !directionRecorded)) continue;
        const cmd = candidateStepStatus(dir, project, stepId, nextStatus, now);
        if (cmd !== null) {
          const statusField = `plan.steps[${stepId}].status`;
          addAwait(statusField);
          moves.push({
            role: 'agent',
            field: statusField,
            awaits: statusField,
            command: cmd,
            act: `advance plan.steps[${stepId}].status from ${currentStatus} to ${nextStatus}`,
          });
        }
      }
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
        const nextStage = nextStageInOrder(project, stage);
        if (nextStage !== null) {
          const cmd = candidateAdvance(dir, project, nextStage, now);
          if (cmd !== null) {
            addAwait('project.stage');
            moves.push({
              role: 'agent',
              field: 'stage',
              awaits: 'project.stage',
              command: cmd,
              act: `advance stage from ${stage} to ${canonicalProjectStage(nextStage) ?? nextStage}`,
            });
          }
        }
      }
    }
  }

  const partsAdvancePrepared = laggingAdvance?.targetStage !== 'parts-review' || (() => {
    const drafts = asArray(project.drafts).filter(isObject);
    const id = drafts[drafts.length - 1]?.id;
    return typeof id === 'string' && partsStructureSnapshot(dir, project, id).valid && hasValidDiffMap(dir, project);
  })();
  if (laggingAdvance !== null && partsAdvancePrepared && !moves.some(m => m.role === 'agent' && m.command === laggingAdvance.command)) {
    const laggingTarget = laggingAdvance.targetStage === 'parts-review'
      ? 'rigging'
      : canonicalProjectStage(laggingAdvance.targetStage) ?? laggingAdvance.targetStage;
    addAwait('project.stage');
    moves.unshift({
      role: 'agent',
      field: 'stage',
      awaits: 'project.stage',
      command: laggingAdvance.command,
      act: `advance stage from ${stage} to ${laggingTarget}`,
    });
  }

  return {
    schema: NEXT_SCHEMA,
    project_id: String(project.name ?? ''),
    stage,
    effective_stage: effectiveStage,
    accepted: false,
    refusals,
    ...warningFields,
    awaits: awaitsList,
    moves: runnableNextMoves(dir, project, effectiveStage, moves),
  };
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
