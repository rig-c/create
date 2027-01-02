import { PAINTING_IN_RIG_FILE } from '@rig-c/parts/src/parts.ts';
import { isDeepStrictEqual as equal } from 'node:util';
import { isObject, type Item } from './check-context.ts';
import { collectItems, loadCollection } from './check-interview.ts';
import { ChoiceError, compositionModelIdleDuration, declaredCompositionDuration } from './choices.ts';
import { composeTilesIdle } from './compose-wind.ts';
import { CAMERA_SCENE_BINDING_SINCE, cameraBindingFinding, cameraChoiceId, currentCameraBindingFinding, hasKeyedCamera } from './camera-choice.ts';
import { ComposeValueError, readComposeValue, type ComposeValueSpec } from './compose-value.ts';
import { currentFileBinding, currentRigFileBinding, outputRoot, sha256 } from './current.ts';
import { citedAnswerValues, citedValues, COMPOSE_CAMERA_REPORT_SPEC, composeDeclarationMismatch, composeGreenRemedy, composeSceneMismatch, compositionChoiceRef, formatCompositionChoiceRef, isTiledTimingCitation, readComposeRun, refuseComposeChoiceMismatch, requireCompositionCitation, validateComposeCameraModel, validateComposeCitations, validateComposeDuration, validateComposeRunInputs, type CompositionChoiceRef } from './direction-compose.ts';
import { COMPOSE_CHECK_PATH, COMPOSE_MODEL_PATH } from './direction-loop-seam.ts';
import { MOTION_SEAMS_FRAMES, MOTION_SEAMS_INVENTORY, MOTION_SEAMS_REPORT, motionSeamsIdleFps, readDirectionMotionSeams } from './direction-motion-seams.ts';
import { closed, DirectionError, directionBytes, directionFail, directionFinding, directionJson, hex, objects, validateCurrentCompositionPlan, validateDirectionCitations } from './direction.ts';
import { replacedTiledTiming, sourceIdlePeriod, TILED_TIMING_SOURCE } from './post-timing.ts';
import { adoptedOutputBindings } from './record-adopt-bindings.ts';
import { parseRigCheckReport, RIG_CHECK_REPORT_FILE, RIG_CHECK_REPORT_SPEC, unmetChecks } from './rig-check-report.ts';
import { CURRENT_SCENE_PATH, SceneError, partsSceneBuildPath, plateRegistration, sceneBinding, sceneBytes, validateCurrentScene } from './scene.ts';
import { validateAgentPlateRegistration } from './scene-authority.ts';
import { supersededPlanAnswerRepairs } from './plan-answer-repairs.ts';
import { readVisibleSway } from './visible-sway.ts';
import type { JsonObject } from './templates.ts';
import { bindComposeInputs } from './current-direction-compose-inputs.ts';
import { bindComposedTake } from './current-direction-compose-run.ts';
import { COMPOSE_RUN_PATH, CURRENT_DIRECTION_PATH, CURRENT_DIRECTION_SPEC, type Binding } from './current-direction-contract.ts';
import { bindComposedMotionSeams } from './current-direction-motion-seams.ts';
import { bindRetainedDirectionCitations } from './current-direction-retained-citations.ts';

export { COMPOSE_RUN_PATH, CURRENT_DIRECTION_PATH, CURRENT_DIRECTION_SPEC } from './current-direction-contract.ts';
export { DIRECTION_MOTION_SEAMS_SINCE } from './current-direction-motion-seams.ts';
export { DIRECTION_TIMING_DERIVED_SINCE } from './current-direction-retained-citations.ts';
export { COMPOSE_CHECK_PATH } from './direction-loop-seam.ts';

// Resolve the existing check and writer dependencies at call time across their import cycles.
export const { adoptedComposeBindings, readComposeSceneInputs, composeValueMismatch, matchesComposeValue } =
  bindComposeInputs<ComposeValueSpec, ReturnType<typeof composeSceneMismatch>>(() => ({
    adoptedOutputBindings, COMPOSE_CHECK_PATH, RIG_CHECK_REPORT_FILE, isObject, sceneBinding, directionFail,
    objects, partsSceneBuildPath, sceneBytes, sha256, plateRegistration, validateAgentPlateRegistration, composeSceneMismatch,
  }));

export const { missingComposeRunError, missingComposeRunFinding, readComposedTake } =
  bindComposedTake<ComposeValueSpec, CompositionChoiceRef, ReturnType<typeof readComposeRun>,
    NonNullable<ReturnType<typeof composeDeclarationMismatch>>, DirectionError>(() => ({
    DirectionError, directionFail, directionJson, hex, isObject, objects, sha256, sceneBinding, sceneBytes,
    COMPOSE_CHECK_PATH, COMPOSE_MODEL_PATH, COMPOSE_CAMERA_REPORT_SPEC, RIG_CHECK_REPORT_SPEC, PAINTING_IN_RIG_FILE,
    parseRigCheckReport, unmetChecks, readComposeRun, validateComposeRunInputs, adoptedComposeBindings,
    outputRoot, currentFileBinding, composeDeclarationMismatch, refuseComposeChoiceMismatch,
    validateComposeCameraModel, composeGreenRemedy, validateComposeDuration,
  }));

export const { missingDirectionMotionSeamsError, boundComposeSeamFps, readComposedMotionSeams, checkCurrentDirectionMotionSeams } =
  bindComposedMotionSeams(() => ({
    DirectionError, SceneError, directionFail, directionFinding, directionJson, hex, isObject, objects,
    outputRoot, sceneBinding, sceneBytes, sha256, MOTION_SEAMS_FRAMES, MOTION_SEAMS_INVENTORY,
    MOTION_SEAMS_REPORT, motionSeamsIdleFps, readDirectionMotionSeams,
  }));

function projectAtDirectionRecord(project: JsonObject, cutoff: number): JsonObject {
  if (!Number.isFinite(cutoff) || !isObject(project.interview) || !isObject(project.interview.post)
    || !Array.isArray(project.interview.post.items)) return project;
  let changed = false;
  const items = project.interview.post.items.map(entry => {
    if (!isObject(entry) || (entry.id !== 'post_composition' && entry.id !== 'post_timing')) return entry;
    const guide = entry.guide;
    const guideAt = isObject(guide) ? Date.parse(String(guide.at)) : NaN;
    if (!Number.isFinite(guideAt) || guideAt <= cutoff) return entry;
    const prior = objects(entry.history)
      .filter(answer => Date.parse(String(answer.at)) <= cutoff)
      .sort((a, b) => Date.parse(String(b.at)) - Date.parse(String(a.at)))[0];
    changed = true;
    const { pending_options: _, ...rest } = entry;
    return { ...rest, guide: prior ?? null };
  });
  return changed
    ? { ...project, interview: { ...project.interview, post: { ...project.interview.post, items } } }
    : project;
}

const { readLegacyCurrentTiming, checkCurrentDirectionCamera } = bindRetainedDirectionCitations<Item, ComposeValueSpec>(() => ({
  isObject, objects, projectAtDirectionRecord, collectItems, loadCollection, replacedTiledTiming, composeTilesIdle, isTiledTimingCitation,
  sourceIdlePeriod, citedValues, citedAnswerValues, DirectionError, SceneError, directionFail, directionJson,
  sceneBinding, sceneBytes, sha256, hasKeyedCamera, cameraChoiceId, cameraBindingFinding, CAMERA_SCENE_BINDING_SINCE,
}));
export { checkCurrentDirectionCamera };

function transitionError(error: unknown): never {
  if (error instanceof ChoiceError) directionFail(error.code, 'direction.citations.timing', error.message);
  if (error instanceof SceneError || error instanceof ComposeValueError) directionFail(error.code, error.path, error.message);
  throw error;
}

/** Validate the spec and producer input against current bindings and the existing owner answers. */
interface PendingDirectionScene { sealed: Buffer; compose?: Buffer }

export function currentDirectionSource(dir: string, project: JsonObject, doc: JsonObject, snapshots: Map<string, Buffer>,
  now = Date.now(), pending?: PendingDirectionScene) {
  const bad = (why: string): never => directionFail('DIRECTION_CURRENT_SPEC_INVALID', CURRENT_DIRECTION_PATH, why);
  if (!closed(doc, ['schema', 'rig', 'scene', 'take'], ['citations']) || doc.schema !== CURRENT_DIRECTION_SPEC
    || !closed(doc.rig, ['model']) || !sceneBinding(doc.rig.model) || !sceneBinding(doc.scene) || doc.scene.path !== CURRENT_SCENE_PATH
    || !closed(doc.take, ['duration', 'loop']) || typeof doc.take.duration !== 'number' || !Number.isFinite(doc.take.duration)
    || doc.take.duration <= 0 || doc.take.loop !== true) return bad('write a direction spec with the current rig, scene and a positive looping take');
  const takeDuration = doc.take.duration;
  const citationForm = validateComposeCitations(doc, bad, true);
  const sceneBytesRaw = pending?.sealed ?? sceneBytes(dir, CURRENT_SCENE_PATH, 'DIRECTION_CURRENT_SPEC_INVALID', snapshots);
  const actualSceneSha = sha256(sceneBytesRaw);
  if (actualSceneSha !== doc.scene.sha256) {
    bad(`the scene changed (${CURRENT_SCENE_PATH} sha256 ${actualSceneSha} differs from ${String(doc.scene.sha256)}); run direction write again`);
  }
  const authoredScene = directionJson(sceneBytesRaw, CURRENT_SCENE_PATH);
  validateCurrentScene(dir, project, authoredScene, snapshots, pending?.compose);
  const { model, animation } = authoredScene.rig as JsonObject;
  if (!equal(doc.rig.model, model) || (animation as JsonObject).name !== 'idle' || !sceneBinding(authoredScene.compose)) {
    return bad('run scene write --compose-scene with the current rig and idle frames, then run direction write');
  }
  const source = authoredScene.compose as Binding;
  const sourceBytes = pending?.compose ?? directionBytes(dir, source.path);
  const actualSourceSha = sha256(sourceBytes);
  if (actualSourceSha !== source.sha256) {
    bad(`the Parts scene changed (${source.path} sha256 ${actualSourceSha} differs from ${source.sha256}); run scene write and direction write again`);
  }
  if (!pending?.compose) {
    const original = snapshots.get(source.path);
    if (original && !original.equals(sourceBytes)) bad(`${source.path} changed while validating; retry direction write`);
    snapshots.set(source.path, sourceBytes);
  }
  const scene = directionJson(sourceBytes, source.path);
  const keyed = hasKeyedCamera(scene);
  if (citationForm === 'legacy' && now >= Date.parse(CAMERA_SCENE_BINDING_SINCE)) {
    const finding = currentCameraBindingFinding(dir, project, source, keyed, snapshots);
    if (finding) throw finding;
  }
  const { character, build, registered, idle } = readComposeSceneInputs(dir, project, source, scene, snapshots);
  if (citationForm === 'legacy') validateDirectionCitations(dir, project, doc, true);
  else validateCurrentCompositionPlan(project);
  const composition = citedAnswerValues(dir, project, doc, 'post_composition', true, snapshots).filter(({ value }) => value.compose !== undefined)
    .map(({ value, answer }) => ({ answer, compose: readComposeValue(value.compose, 'direction.citations.composition.value.compose') }));
  const matching = composition.filter(({ compose }) => matchesComposeValue(compose, scene, character, idle, registered));
  const selected = matching.find(({ compose }) => (compose.idle?.duration ?? takeDuration) === idle.duration) ?? matching[0];
  const chosen = selected?.compose;
  if (!chosen) {
    const entry = composition[0];
    const picked = compositionChoiceRef(entry?.answer);
    const mismatch = entry && composeValueMismatch(entry.compose, scene, character, idle, registered);
    if (mismatch) refuseComposeChoiceMismatch(source.path, mismatch, picked);
    return directionFail('DIRECTION_COMPOSE_CHOICE_MISMATCH', source.path, `copy the current cited compose choice${formatCompositionChoiceRef(picked)} into the scene`);
  }
  const pickedChoice = compositionChoiceRef(selected?.answer);
  let timing: JsonObject[] | undefined;
  let sourceIdle: number | undefined;
  if (citationForm === 'composition') {
    const finding = cameraBindingFinding(source, keyed, cameraChoiceId(selected?.answer), chosen.camera_scene);
    if (finding) throw finding;
    const modelPath = String(doc.rig.model.path);
    const duration = keyed ? idle.duration : declaredCompositionDuration(chosen)
      ?? compositionModelIdleDuration(directionJson(sceneBytes(dir, modelPath, 'DIRECTION_COMPOSE_DURATION', snapshots), modelPath));
    if (duration === undefined) {
      directionFail('DIRECTION_COMPOSE_DURATION', modelPath, 'restore a current model with a positive idle duration');
    }
    if (takeDuration !== duration) {
      directionFail('DIRECTION_COMPOSE_DURATION', 'direction.take.duration',
        `take duration ${takeDuration} must match the cited composition duration ${JSON.stringify(duration)}; reseal the Parts scene and run direction write`);
    }
    try { sourceIdle = sourceIdlePeriod(dir, project, snapshots).duration; }
    catch (error) {
      if (!(error instanceof ChoiceError)) throw error;
      directionFail('DIRECTION_COMPOSE_DURATION', 'current.rig.files', error.message);
    }
  } else {
    try { timing = readLegacyCurrentTiming(dir, project, doc, chosen, snapshots, now); }
    catch (error) { return transitionError(error); }
  }
  validateComposeDuration('direction.take.duration', { value: chosen, take: takeDuration, sceneIdle: idle.duration, timing });
  return { authoredScene, source, scene, character, build, registered, idle, chosen, ...(pickedChoice ? { pickedChoice } : {}), takeDuration, timing, sourceIdle };
}

export function assertCurrentDirectionPlanAnswers(dir: string, project: JsonObject): void {
  const repairs = supersededPlanAnswerRepairs(dir, project, collectItems(project, { collection: loadCollection(dir, project) }));
  if (repairs.length > 0) {
    const rows = repairs.map(({ path, command, message }) => `${path}: ${command ?? message}`);
    throw new DirectionError('DIRECTION_PLAN_ANSWER_SUPERSEDED', 'project.json.plan.steps',
      'one or more rows rest on a superseded answer', `review each definition against the current answer, then retry direction write:\n${rows.join('\n')}`);
  }
}

export function prepareCurrentDirection(dir: string, project: JsonObject, intent: JsonObject, snapshots: Map<string, Buffer>,
  now: number, pending?: PendingDirectionScene): JsonObject {
  try {
    if (!closed(intent, ['take'], ['citations'])) directionFail('DIRECTION_CURRENT_SPEC_INVALID', 'direction --file', 'supply a JSON object containing the take and citations');
    requireCompositionCitation(intent.citations);
    const raw = pending?.sealed ?? sceneBytes(dir, CURRENT_SCENE_PATH, 'DIRECTION_CURRENT_SPEC_INVALID', snapshots);
    const binding = currentRigFileBinding(project, COMPOSE_MODEL_PATH);
    if (!binding) directionFail('SCENE_CURRENT_RIG_REQUIRED', 'current.rig.files', 'record the rig before direction write');
    let citations = intent.citations!;
    if (isObject(citations) && 'camera' in citations && replacedTiledTiming(dir, project, collectItems(project, { collection: loadCollection(dir) }), now)) {
      const { duration } = sourceIdlePeriod(dir, project, snapshots);
      citations = { ...citations, timing: { derived_from: TILED_TIMING_SOURCE, seconds: duration, loop: true } };
    }
    const doc: JsonObject = { schema: CURRENT_DIRECTION_SPEC, rig: { model: binding }, scene: { path: CURRENT_SCENE_PATH, sha256: sha256(raw) },
      take: intent.take!, citations };
    currentDirectionSource(dir, project, doc, snapshots, now, pending);
    return doc;
  } catch (error) { return transitionError(error); }
}

export function readDirectionOutput(dir: string, project: JsonObject, from: string, spec: string, inventory: Map<string, string>, snapshots: Map<string, Buffer>, now: number) {
  try {
    if (spec !== CURRENT_DIRECTION_PATH) directionFail('DIRECTION_CURRENT_SPEC_INVALID', spec, `pass --direction ${CURRENT_DIRECTION_PATH} after direction write`);
    const bytes = sceneBytes(dir, spec, 'DIRECTION_CURRENT_SPEC_INVALID', snapshots);
    const doc = directionJson(bytes, spec);
    const input = currentDirectionSource(dir, project, doc, snapshots, now);
    const rig = doc.rig as { model: Binding };
    const destination = outputRoot('direction');
    const reportSha256 = inventory.get(`${destination}/${COMPOSE_CHECK_PATH}`);
    if (!inventory.has(`${destination}/${COMPOSE_RUN_PATH}`)) {
      const failure = reportSha256 === undefined ? undefined : missingComposeRunFinding(dir, from, reportSha256);
      if (failure) throw failure;
      throw missingComposeRunError(from);
    }
    const { run, check, model, rigFiles, partsVersion } = readComposedTake(dir, project, from, destination, {
      ...input, canvas: input.chosen.canvas,
    }, rig.model.sha256, inventory, snapshots);
    const sway = readVisibleSway(parseRigCheckReport(check.bytes), `${check.binding.path}.visible_sway`, model.binding.sha256);
    if (sway.finding) directionFail(sway.finding.code, sway.finding.path, sway.finding.message);
    const animation = (input.authoredScene.rig as { animation: { frames: Binding; motion: Binding } }).animation;
    const motionSeams = readComposedMotionSeams(dir, from, destination, animation.frames, input.takeDuration, inventory, snapshots);
    const bindings = [{ path: spec, sha256: sha256(bytes) }, doc.scene as Binding, input.source, rig.model, animation.frames, animation.motion,
      ...rigFiles, ...input.registered.map(({ path, sha256 }) => ({ path, sha256 }))];
    const builtWith: JsonObject = partsVersion === undefined ? {} : { '@rig-c/parts': partsVersion };
    return { built_with: builtWith, built_from: [...new Map(bindings.map(binding => [binding.path, binding])).values()], run: run.binding,
      report: check.binding, takeDuration: input.takeDuration, ...(sway.reading ? { visible_sway_required: true as const } : {}), ...(motionSeams ? { motion_seams: motionSeams } : {}) };
  } catch (error) { return transitionError(error); }
}
