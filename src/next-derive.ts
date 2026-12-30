import { postRebuildWarning, type PostRebuild } from './post-rebuild.ts';
import { resolveCandidateSet } from './candidate.ts';
import { ASSEMBLE_VALUE_OPTIONS } from './assemble-answers.ts';
import { RIG_TYPES } from './cg-gates.ts';
import { MESHES_KEY_HINT } from './meshes-bust.ts';
import { composableOptions, ComposeValueError, readComposeValue, type ComposeValueSpec } from './compose-value.ts';
import { deriveFixedCompositionScene, PARTS_SCENE_PATH } from './composition-writer.ts';
import { COMPOSE_WIND_GUIDANCE, DIRECTION_PHYSICS_CLIP_UNDECLARED, readComposeWind } from './compose-wind.ts';
import { derivedPlanFields, derivedStepKind } from './derived-plan.ts';
import { spawnGitSync } from './git-spawn.ts';
import { missingPickSignoffSteps, pickSignoffEvidence, requiredInterviewSteps } from './pick-signoff.ts';
import { ChoiceError, compositionOptionText, expectedRigContextKind, hasPendingOther, isUndecidedDelegation, literalFile, optionContext, optionFile, pendingInterviewOptions, pendingInterviewOptionsPath, recommendedValueOption, selection } from './choices.ts';
import { reviewVerdictSignable, rigVerdictIngestible } from './signable.ts';
import { checkpointEnabled, checkpointRequired } from './plan-history.ts';
import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { lstatSync, readdirSync, readFileSync, realpathSync } from './check-reads.ts';
import { currentHash, currentPartsManifestHash, isCurrentInputCoverageWarning, isCurrentProject, OUTPUT_CONFIG_UNAFFECTED, outputRoot, partsReplacementChain, PHYSICS_PLAN_PATH, PHYSICS_PLAN_STEP, PLANNED_RIG_PHYSICS_MISSING, PLANNED_RIG_PHYSICS_UNAVAILABLE, PLANNED_RIG_PHYSICS_UNDECLARED, RIG_PARTS_MANIFEST_REBUILT, RIG_PARTS_MEMBERSHIP_CHANGED, RUN_RECORD_NAME, sha256, type CurrentKind } from './current.ts';
import { adoptedComposeBuildMatches } from './adopted-compose.ts';
import { stepPlanProposalHash, validMotionPlanFacts } from './motion-plan.ts';
import { composeValueMismatch, CURRENT_DIRECTION_PATH, readComposeSceneInputs } from './current-direction.ts';
import { currentComposeBuildMatches, recordedComposePlacement } from './scene-stage-compose.ts';
import { validateComposeDuration } from './direction-compose.ts';
import { currentAdvanceOutputFinding, isPublishAdvanceStage } from './job-advance.ts';
import { eligibleRigDraftModel, optionPublicationStage, riggingDraftPartsChange } from './job-publication.ts';
import { latestRigDraftVerdict } from './rig-draft-verdict.ts';
import { join } from 'node:path';
import { answered, activeCurrentSignoffTargetPath, asArray, checkProject, collectItems, collectSignoffs, isObject, loadCollection, PLANNED_MOTION_RENDER_MISSING, PLANNED_SEETHROUGH_LAYERS_MISSING, postNotPassed, type CheckReport, type Finding, type Item } from './check.ts';
import { amendedAnswerId, amendmentLapsedSteps, collectAmendments, historicalStepAmendments, liveRecordedSignoff } from './amend.ts';
import { correctionApprovalFindings } from './corrections.ts';
import { partsStructureSnapshot, shellWord } from './job-acts.ts';
import { INPUT_PAINTING_BORDER_TRANSPARENT } from './painting-opacity.ts';
import { acknowledgedDirectionCitation } from './job-outbox.ts';
import { latestRiggingDraftFeedback } from './parts-verdict-record.ts';
import { assertPartsActSource } from './parts-act.ts';
import { pausedFrom } from './pause.ts';
import { carriedRefusals, newFindings } from './refusal-baseline.ts';
import { Refusal } from './refusal.ts';
import { reopenLapseWarnings } from './reopen-lapses.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { resolveAdoptSource } from './record-adopt.ts';
import { humanReviewVerdicts, latestAccepted, readVersions } from './review.ts';
import { commentChestAct, decodeReviewAct, SIGNOFF_TARGET_KINDS } from './review-act.ts';
import { selectSignoffTarget } from './signoff-target.ts';
import { bustLandmarkCommands, currentUsesBustVersion } from './review-bust.ts';
import { ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED, nextStepStatus, stepStatusEntry, statusTransitionFinding } from './stage-progress.ts';
import { coveredByStepPlan, canonicalProjectStage, currentStepPlan, hasStageOrder, interviewStageOfGuide, PLAN_STEPS, planStepOfGuide, isOpenInterviewStage, matchesStageValues, PAUSED_STAGE, STAGE_VALUES, stageIndex, stageOfStep, stepCoveredByApproval, stepPlanValue, isUnansweredCodeReadValue, unansweredCodeReadValues, type PlanStep } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';
import { CURRENT_POST_QUESTION, isRetiredPostQuestion, SECTIONLESS_POST_ITEMS } from './waypoints.ts';
import { CURRENT_SCENE_PATH, currentScene, currentSceneRig, plateRegistration, sceneBinding, sceneBytes, SceneError } from './scene.ts';
import { ACCEPTED_TURN_VALUES, depthPlanMoves, turnExtraGroupMoves } from './rig-version.ts';
import { postCompositionSetOffersScene } from './scene-authority.ts';
import { DirectionError, directionJson, directionPath, missingDirectionStepApprovals, missingPostPlanRows, POST_PLAN_ROWS } from './direction.ts';
import { isOpenOutputCommentFinding, type NextComment } from './comment-closures.ts';
import type {
  NextLapse,
  NextMove,
  NextRefusal,
  NextReport,
  NextReviewAct,
} from './next.ts';
import {
  NEEDS_DIRECTION_PUBLICATION,
  OPEN_REVIEW_HOST,
  OWNER_CHAT_COMMAND_FLAGS,
  candidateAdvance,
  currentBuildMove,
  currentOpenMove,
  currentPartsAdvanceMove,
  currentPartsSnapshotMove,
  currentPostOutputMove,
  directionPublicationRepairMove,
  emptyPlacementMove,
  hasValidDiffMap,
  layersOutputMove,
  nextStageInOrder,
  numberedAuthoringUnavailable,
  numberedVerdictUnavailable,
  optionCommand,
  partsDraftEvidenceMoves,
  previewAdvance,
  producerHashMatches,
  resolveLaggingAdvance,
  restoreRecordedLayersMove,
  stagePlanMove,
  stageSignedThrough,
} from './next-layers-parts.ts';

function isOpenInterviewTodo(finding: Finding, effectiveStage: string, openPaths?: ReadonlySet<string>): boolean {
  if (!isOpenInterviewStage(effectiveStage)) return false;
  if (finding.code === 'INTERVIEW_VALUE_UNANSWERED') return openPaths?.has(finding.path) === true;
  return finding.code === 'INTERVIEW_INCOMPLETE' || finding.code === 'INTERVIEW_CHOICE_REQUIRED';
}

const SCENE_OTHER_FOLLOW_UP = 'use the recorded Other words to draft concrete scene options with fragment.scene. Write the option text in the owner’s declared language. Register the new set for an owner pick, then cite that pick in scene write';
const COMPOSE_OTHER_FOLLOW_UP = 'use the recorded Other words to draft concrete composition options with fragment.compose. Start from the retained compose options and preserve the physics-only clip declarations in fragment.compose.character.with_idle when present. Write the prompts, labels, effects and recommendation reasons in the owner’s declared language. Register the new set, relay a concrete pick, then run next for the scene writer';

export function pendingComposeOther(dir: string, item: Item): boolean {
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
export const SCENE_OPTIONS_REPAIR_ACT = 'register a post_composition option set whose value options carry value.scene, then have the owner answer it before scene write';
export const POST_RIG_REASK_PREFIX = 'The replaced rig was shown by';
export const POST_CONTEXT_REMEDY_SOURCE = ' (from rig-create next)';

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

export function adoptionMove(dir: string, project: JsonObject, kind: CurrentKind): NextMove | undefined {
  const source = resolveAdoptSource(project, kind);
  if (!source.ok || !source.files.every(file => producerHashMatches(dir, file.path, file.sha256, file.bytes))) return;
  const field = `current.${kind}`;
  return { role: 'agent', field, awaits: field,
    command: `rig-create record ${kind} --adopt ${shellWord(dir)}`,
    act: `Adopt the bound ${kind} output of v${source.version} in place.` };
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

export function pendingCompositionPlacement(dir: string, project: JsonObject, item: Item, now: number): NextMove | undefined {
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

export function interviewQuestionMoves(dir: string, stageItems: Item[], effectiveStage: string): NextMove[] {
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

export function stepPlanChatMove(dir: string, project: JsonObject, step: PlanStep,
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

export function interviewPlanMoves(dir: string, project: JsonObject, stageItems: Item[], stage: string, steps: JsonObject[],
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

export function runnableNextMoves(dir: string, project: JsonObject, effectiveStage: string, moves: NextMove[]): NextMove[] {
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

export function withReplacedRigPostAnswers(dir: string, project: JsonObject, items: Item[], next: NextReport, now: number,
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

export function postAnswerNewerThan(items: Item[], at: number): boolean {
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

/** Whether the active acceptance carries the direction publication citation its writer stamps. */
function stampedAcceptance(project: JsonObject): boolean {
  const accepted = asArray(project.advances).filter(isObject).findLast(entry => entry.stage === 'accepted');
  return isObject(accepted?.direction_publication);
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

export function directionCommentFields(direction: Json | undefined, openComments: NextComment[]): string[] {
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

export function deriveNextProject(dir: string, project: JsonObject, report: CheckReport, now: number,
  steps: JsonObject[], staleSteps: { finding: Finding; step: JsonObject }[], currentPath: boolean,
  collection: ReturnType<typeof loadCollection>, allItems: Item[], compositionReady: boolean,
  { flattenedPainting, layerInputPaths }: { flattenedPainting?: string; layerInputPaths: readonly string[] },
  { NEXT_SCHEMA, remedyForFinding }: Pick<typeof import('./next.ts'), 'NEXT_SCHEMA' | 'remedyForFinding'>): NextReport & { blocksOutputMoves?: true } {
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
