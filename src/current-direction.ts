import { PAINTING_IN_RIG_FILE } from '@rig-c/parts/src/parts.ts';
import { join, resolve, posix } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { collectItems, isObject, loadCollection, type Finding, type Item } from './check.ts';
import { ChoiceError, compositionModelIdleDuration, declaredCompositionDuration } from './choices.ts';
import { composeTilesIdle } from './compose-wind.ts';
import { CAMERA_SCENE_BINDING_SINCE, cameraBindingFinding, cameraChoiceId, currentCameraBindingFinding, hasKeyedCamera } from './camera-choice.ts';
import { ComposeValueError, readComposeValue, type ComposeValueSpec } from './compose-value.ts';
import { lstatSync } from './check-reads.ts';
import { currentFileBinding, currentRigFileBinding, outputRoot, sha256 } from './current.ts';
import { citedAnswerValues, citedValues, COMPOSE_CAMERA_REPORT_SPEC, composeDeclarationMismatch, composeGreenRemedy, composeSceneMismatch, compositionChoiceRef, formatCompositionChoiceRef, isTiledTimingCitation, readComposeRun, refuseComposeChoiceMismatch, requireCompositionCitation, validateComposeCameraModel, validateComposeCitations, validateComposeDuration, validateComposeRunInputs, type CompositionChoiceRef } from './direction-compose.ts';
import { COMPOSE_CHECK_PATH, COMPOSE_MODEL_PATH } from './direction-loop-seam.ts';
import { MOTION_SEAMS_FRAMES, MOTION_SEAMS_INVENTORY, MOTION_SEAMS_REPORT, motionSeamsIdleFps, readDirectionMotionSeams } from './direction-motion-seams.ts';
import { closed, DirectionError, directionBytes, directionFail, directionFinding, directionJson, hex, objects, validateCurrentCompositionPlan, validateDirectionCitations } from './direction.ts';
import { replacedTiledTiming, sourceIdlePeriod, TILED_TIMING_SOURCE } from './post-timing.ts';
import { adoptedOutputBindings } from './record-adopt.ts';
import { parseRigCheckReport, RIG_CHECK_REPORT_FILE, RIG_CHECK_REPORT_SPEC, unmetChecks } from './rig-check-report.ts';
import { CURRENT_SCENE_PATH, SceneError, partsSceneBuildPath, plateRegistration, sceneBinding, sceneBytes, validateCurrentScene } from './scene.ts';
import { validateAgentPlateRegistration } from './scene-authority.ts';
import { supersededPlanAnswerRepairs } from './plan-answer-repairs.ts';
import { readVisibleSway } from './visible-sway.ts';
import type { JsonObject } from './templates.ts';

export const CURRENT_DIRECTION_PATH = 'specs/direction/direction.json';
export const CURRENT_DIRECTION_SPEC = 'rig-create/direction@4';
export const COMPOSE_RUN_PATH = 'compose-run.json';
const MOTION_SEAMS_BINDING = 'DIRECTION_MOTION_SEAMS_BINDING';
export const DIRECTION_MOTION_SEAMS_SINCE = '2026-12-04T10:00:00Z';
/** Next whole UTC hour after the Create 2.4.1 tag; earlier recorded takes WARN. */
export const DIRECTION_TIMING_DERIVED_SINCE = '2026-11-30T05:00:00Z';
export { COMPOSE_CHECK_PATH } from './direction-loop-seam.ts';
const REQUIRED_CHARACTER_FILES = ['check/check.json', 'parts.json', 'rig/rig.json', 'rig/motion.json'];
type Binding = { path: string; sha256: string };

export function missingComposeRunError(from: string): DirectionError {
  return new DirectionError('DIRECTION_COMPOSE_RUN', `${from}/${COMPOSE_RUN_PATH}`, 'the Parts compose run is missing',
    'stage the recorded inputs with rig-create scene stage-compose --compose-scene <Parts scene file>, then run rig-parts compose into a fresh output before recording direction');
}

export function missingDirectionMotionSeamsError(): DirectionError {
  return new DirectionError('DIRECTION_MOTION_SEAMS_MISSING', 'current.direction.motion_seams',
    'the composed take has no bound Parts motion-seams report and frame inventory',
    'follow rig-create next to recompose in a fresh output with --motion-seams at the recorded motion fps, verify the bundle and record direction again');
}

/** Parts retains the check on a completed red compose and only stamps a green run. */
export function missingComposeRunFinding(dir: string, from: string, reportSha256?: string): DirectionError | undefined {
  const runPath = `${from}/${COMPOSE_RUN_PATH}`;
  try {
    lstatSync(join(dir, runPath));
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
  }
  const reportPath = `${from}/${COMPOSE_CHECK_PATH}`;
  try {
    const bytes = sceneBytes(dir, reportPath, 'DIRECTION_COMPOSE_RUN');
    if (reportSha256 !== undefined && sha256(bytes) !== reportSha256) return;
    const report = parseRigCheckReport(bytes);
    if (report.spec !== RIG_CHECK_REPORT_SPEC || report.PASS !== false || typeof report.gate_spine_html_green !== 'boolean'
      || !isObject(report.build) || !hex(report.build.model_sha256)) return;
    const failed = unmetChecks(report);
    if (failed.length === 0) return;
    const checks = failed.map(({ kind, id, status }) => kind === 'line' ? `requirement ${JSON.stringify(id)} (${status})` : id);
    return new DirectionError('DIRECTION_COMPOSE_RUN', runPath,
      `Parts reports a failed compose check in ${reportPath} (${checks.join(', ')})`,
      'fix the rig, rebuild and repeat the rig step before composing again');
  } catch {
    // Missing or unreadable diagnostics leave the original missing-receipt error in place.
  }
}

function transitionError(error: unknown): never {
  if (error instanceof ChoiceError) directionFail(error.code, 'direction.citations.timing', error.message);
  if (error instanceof SceneError || error instanceof ComposeValueError) directionFail(error.code, error.path, error.message);
  throw error;
}

/** Compose-relative paths map to the same numbered rig and parts inventory. */
export function adoptedComposeBindings(project: JsonObject, version: number): Map<string, Binding> {
  const rig = adoptedOutputBindings(project, 'rig', version);
  const parts = adoptedOutputBindings(project, 'parts', version);
  const bad = (path: string): never => directionFail('DIRECTION_COMPOSE_RUN_RIG', path,
    'restore the uniquely bound numbered rig and parts inventory and stage its exact files before composing');
  if (!rig.ok) return bad(rig.path);
  if (!parts.ok) return bad(parts.path);
  const root = `outputs/v${version}/out/`;
  const bindings = new Map<string, Binding>();
  for (const { path, sha256 } of [...rig.files, ...parts.files]) {
    if (!path.startsWith(root)) continue;
    const relative = path.slice(root.length);
    if (bindings.has(relative)) return bad(path);
    bindings.set(relative, { path, sha256 });
  }
  // Numbered registration can retain the check independently of the frozen output tree.
  const registration = rig.source.registration;
  if (!bindings.has(COMPOSE_CHECK_PATH) && isObject(registration) && registration.kind === 'frozen-rig/1' && isObject(registration.check_report)) {
    const { path, sha256 } = registration.check_report;
    const binding = { path, sha256 };
    if (path === `evidence/v${version}/registration/${RIG_CHECK_REPORT_FILE}` && sceneBinding(binding)) {
      bindings.set(COMPOSE_CHECK_PATH, { path, sha256: String(sha256) });
    }
  }
  return bindings;
}

/** Resolve the literal producer inputs for either a recorded direction or a candidate preview. */
export function readComposeSceneInputs(dir: string, project: JsonObject, source: Binding, scene: JsonObject, snapshots: Map<string, Buffer>) {
  const characters = objects(scene.characters);
  const plates = objects(scene.plates);
  const idle = isObject(scene.animations) ? scene.animations.idle : undefined;
  if (scene.spec !== 'spine-parts-scene/1' || characters.length !== 1 || !Array.isArray(scene.characters) || scene.characters.length !== 1
    || scene.plate !== undefined || !Array.isArray(scene.plates) || plates.length !== scene.plates.length || !isObject(idle)) {
    return directionFail('DIRECTION_COMPOSE_SCHEMA', source.path, 'declare one current character, named plates and an idle in a Parts spine-parts-scene/1 scene');
  }
  const character = characters[0]!;
  const sourceRelative = (path: string): string => posix.normalize(posix.join(posix.dirname(source.path), path));
  if (typeof character.id !== 'string' || typeof character.build !== 'string' || posix.isAbsolute(character.build)
    || character.build.includes('\\') || character.build.includes(':')) {
    return directionFail('DIRECTION_COMPOSE_RUN_RIG', `${source.path}.characters[0].build`, 'use an in-project build path relative to the Parts scene');
  }
  const build = partsSceneBuildPath(source.path, scene);
  if (!build) {
    return directionFail('DIRECTION_COMPOSE_RUN_RIG', `${source.path}.characters[0].build`, 'use outputs/rig or stage the exact producer files inside the project');
  }
  const registered = plates.map(plate => {
    if (typeof plate.image !== 'string' || posix.isAbsolute(plate.image)) {
      return directionFail('DIRECTION_COMPOSE_SCHEMA', source.path, 'name each plate image relative to the Parts scene');
    }
    const path = sourceRelative(plate.image);
    const binding = { path, sha256: sha256(sceneBytes(dir, path, 'DIRECTION_COMPOSE_FILE', snapshots)) };
    const registration = plateRegistration(project, binding);
    if (!registration) return directionFail('DIRECTION_COMPOSE_PLATE_UNREGISTERED', path, 'register the plate or its prepared-input receipt chain');
    return { ...binding, registered: registration };
  });
  validateAgentPlateRegistration(dir, project, registered, snapshots);
  return { character, build, registered, idle };
}

export function composeValueMismatch(value: ComposeValueSpec, scene: JsonObject, character: JsonObject,
  idle: JsonObject, registered: ReturnType<typeof readComposeSceneInputs>['registered']) {
  const plateValues = objects(scene.plates).map((plate, i) => ({
    name: plate.name!, image: registered[i]!.path, at: plate.at!,
    ...(plate.opaque_backdrop === undefined ? {} : { opaque_backdrop: plate.opaque_backdrop }),
  }));
  return composeSceneMismatch(value, scene, character, idle, plateValues);
}

export function matchesComposeValue(value: ComposeValueSpec, scene: JsonObject, character: JsonObject,
  idle: JsonObject, registered: ReturnType<typeof readComposeSceneInputs>['registered']): boolean {
  return composeValueMismatch(value, scene, character, idle, registered) === undefined;
}

function validateDerivedTimingCitation(dir: string, project: JsonObject, chosen: { character?: unknown } | undefined,
  items: readonly Item[], now: number): void {
  if (!composeTilesIdle(chosen) || !replacedTiledTiming(dir, project, items, now)) {
    throw new DirectionError(
      'DIRECTION_TIMING_NOT_DERIVED',
      'direction.citations.timing',
      'derived timing requires a cited tiled composition after a rig replacement',
      'cite the recorded post_timing choice and run rig-create next',
    );
  }
}

function readLegacyCurrentTiming(dir: string, project: JsonObject, doc: JsonObject, chosen: ComposeValueSpec,
  snapshots: Map<string, Buffer>, now: number): JsonObject[] {
  const timingCitation = (doc.citations as JsonObject).timing;
  if (isTiledTimingCitation(timingCitation)) {
    validateDerivedTimingCitation(dir, project, chosen, collectItems(project, { collection: loadCollection(dir, project) }), now);
    const { duration } = sourceIdlePeriod(dir, project, snapshots);
    if (timingCitation.seconds !== duration) {
      directionFail('DIRECTION_CURRENT_SPEC_INVALID', CURRENT_DIRECTION_PATH,
        `derived timing differs from the bound source idle period ${duration} s; run direction write again`);
    }
    return [timingCitation];
  }
  const timing = citedValues(dir, project, doc, 'post_timing', true, snapshots);
  if (!timing.some(value => value.loop === true)) directionFail('DIRECTION_COMPOSE_LOOP', 'direction.take.loop', 'cite the current looping post_timing value');
  return timing;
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

type ComposedTakeInput = ReturnType<typeof readComposeSceneInputs> & {
  source: Binding;
  scene: JsonObject;
  takeDuration: number;
  canvas: { width: number; height: number };
  chosen: ComposeValueSpec;
  pickedChoice?: CompositionChoiceRef;
  timing?: JsonObject[];
  sourceIdle?: number;
};

/** Verify producer evidence against the bound scene, rig and resolved composition. */
export function readComposedTake(dir: string, project: JsonObject, from: string, destination: string,
  input: ComposedTakeInput, modelSha256: string, inventory: Map<string, string>, snapshots: Map<string, Buffer>,
  allowedOutputProfile?: 'no-extremes') {
  const output = (rel: string, code: string): { bytes: Buffer; binding: Binding } => {
    const path = `${destination}/${rel}`;
    const raw = sceneBytes(dir, `${from}/${rel}`, code, snapshots);
    const sha = sha256(raw);
    if (inventory.get(path) !== sha) directionFail(code, path, 'compose output changed during recording; run compose into a clean tree and record again');
    return { bytes: raw, binding: { path, sha256: sha } };
  };
  const run = output(COMPOSE_RUN_PATH, 'DIRECTION_COMPOSE_RUN');
  const consumed = readComposeRun(run.bytes, `${from}/${COMPOSE_RUN_PATH}`, input.scene, allowedOutputProfile);
  if (resolve(dir, consumed.scene.path) !== resolve(dir, input.source.path)) {
    directionFail('DIRECTION_COMPOSE_RUN_SCENE', `${from}/${COMPOSE_RUN_PATH}.scene`, 'run Parts compose from the project root with the scene named by scene write');
  }
  validateComposeRunInputs(consumed, input.scene, input.source.sha256,
    input.registered.map((plate, i) => ({ ...plate, path: objects(input.scene.plates)[i]!.image! })), `${from}/${COMPOSE_RUN_PATH}`);
  const entry = consumed.characters[0];
  if (consumed.plate !== null || consumed.characters.length !== 1 || !entry || entry.id !== input.character.id || entry.build !== input.character.build
    || !REQUIRED_CHARACTER_FILES.every(path => entry.files.some(file => file.path === path))) {
    return directionFail('DIRECTION_COMPOSE_RUN_RIG', `${from}/${COMPOSE_RUN_PATH}.characters`, 'compose from the current rig build with its check, parts, rig and motion files');
  }
  const currentRig = isObject(project.current) && isObject(project.current.rig) ? project.current.rig : undefined;
  const adopted = isObject(currentRig?.adopted) && typeof currentRig.adopted.version === 'number'
    ? adoptedComposeBindings(project, currentRig.adopted.version) : undefined;
  const rigFiles: Binding[] = [];
  const consumedFile = (file: Binding) => {
    const readPath = `${input.build}/${file.path}`;
    const raw = sceneBytes(dir, readPath, 'DIRECTION_COMPOSE_RUN_RIG', snapshots);
    if (sha256(raw) !== file.sha256) {
      directionFail('DIRECTION_COMPOSE_RUN_RIG', readPath, 'restore the exact consumed bytes or recompose from the current rig');
    }
    const root = outputRoot('rig');
    // A standalone rig does not own parts.json. Prefer the current parts manifest when recorded,
    // otherwise retain the hash of the manifest the compose producer actually read.
    const binding = adopted ? adopted.get(file.path) : currentFileBinding(project, 'rig', `${root}/${file.path}`)
      ?? (file.path.startsWith('rig/') ? currentFileBinding(project, 'rig', `${root}/${file.path.slice('rig/'.length)}`) : undefined)
      ?? (file.path === 'parts.json'
        ? currentFileBinding(project, 'parts', 'outputs/parts/rig/parts.json') ?? { path: readPath, sha256: file.sha256 }
        : undefined);
    if (!binding || binding.sha256 !== file.sha256
      || sha256(sceneBytes(dir, binding.path, 'DIRECTION_COMPOSE_RUN_RIG', snapshots)) !== file.sha256) {
      directionFail('DIRECTION_COMPOSE_RUN_RIG', readPath, 'the consumed file differs from the recorded current build; stage the exact current producer files and recompose');
    }
    if (file.path !== COMPOSE_CHECK_PATH) rigFiles.push(binding);
    return raw;
  };
  for (const file of entry.files) {
    const raw = consumedFile(file);
    if (!adopted) continue;
    if (file.path === COMPOSE_CHECK_PATH) {
      const report = directionJson(raw, `${input.build}/${file.path}`);
      if (report.spec !== 'rig-parts-check/1' || !isObject(report.build) || report.build.model_sha256 !== modelSha256) {
        directionFail('DIRECTION_COMPOSE_RUN_RIG', `${input.build}/${file.path}`, 'restore the numbered check report that binds the adopted compiled model before composing');
      }
    }
    if (file.path === 'parts.json') {
      // Parts reads the declared raster through readParts without a separate run row.
      const painting = directionJson(raw, `${input.build}/${file.path}`).painting_in_rig;
      if (painting !== undefined) {
        const binding = isObject(painting) ? { path: painting.path, sha256: painting.sha256 } : undefined;
        if (!sceneBinding(binding) || binding.path !== PAINTING_IN_RIG_FILE) {
          directionFail('DIRECTION_COMPOSE_RUN_RIG', `${input.build}/parts.json.painting_in_rig`, 'restore the numbered parts manifest and its bound painting raster before composing');
        }
        consumedFile({ path: PAINTING_IN_RIG_FILE, sha256: String(binding.sha256) });
      }
    }
  }
  const sceneReportPath = 'scene.json';
  const sceneReportFile = output(sceneReportPath, 'DIRECTION_COMPOSE_FILE');
  const sceneReport = directionJson(sceneReportFile.bytes, `${from}/${sceneReportPath}`);
  const placement = objects(sceneReport.characters);
  const reportedPlates = objects(sceneReport.plates);
  const sourcePlates = objects(input.scene.plates);
  const placed = placement[0];
  if ((sceneReport.spec !== 'spine-parts-scene-report/1' && sceneReport.spec !== COMPOSE_CAMERA_REPORT_SPEC) || typeof sceneReport.scene !== 'string'
    || resolve(dir, sceneReport.scene) !== resolve(dir, input.source.path) || !equal(sceneReport.canvas, input.scene.canvas)
    || placement.length !== 1 || !placed || placed.id !== entry.id || placed.build !== entry.build
    || !equal(placed.offset, input.character.offset) || (placed.scale ?? 1) !== (input.character.scale ?? 1)
    || !equal(placed.clipped_bounds, entry.placement?.clipped_bounds) || reportedPlates.length !== sourcePlates.length
    || reportedPlates.some((plate, i) => plate.name !== sourcePlates[i]!.name || plate.image !== sourcePlates[i]!.image
      || !equal(plate.at, sourcePlates[i]!.at) || (plate.opaque_backdrop ?? false) !== (sourcePlates[i]!.opaque_backdrop ?? false)
      || plate.sha256 !== input.registered[i]!.sha256)) {
    directionFail('DIRECTION_COMPOSE_PLACEMENT', `${from}/${sceneReportPath}`, 'retain the Parts scene report matching the source, placement, plates and run; compose again');
  }
  const mismatch = composeDeclarationMismatch(input.chosen, placed, sceneReport);
  if (mismatch) refuseComposeChoiceMismatch(`${from}/${sceneReportPath}`, mismatch, input.pickedChoice);
  const check = output(COMPOSE_CHECK_PATH, 'DIRECTION_COMPOSE_GREEN');
  const report = directionJson(check.bytes, check.binding.path);
  const model = output(COMPOSE_MODEL_PATH, 'DIRECTION_COMPOSE_FILE');
  validateComposeCameraModel(sceneReport, model.binding.sha256, `${from}/${sceneReportPath}`);
  if (report.spec !== RIG_CHECK_REPORT_SPEC || report.PASS !== true || report.gate_spine_html_green !== true
    || !isObject(report.build) || report.build.model_sha256 !== model.binding.sha256) {
    directionFail('DIRECTION_COMPOSE_GREEN', check.binding.path,
      `retain the green Parts compose check binding this compiled model. Compose again. ${composeGreenRemedy()}`);
  }
  const composed = directionJson(model.bytes, model.binding.path);
  validateComposeDuration(model.binding.path, {
    value: input.chosen, take: input.takeDuration, sceneIdle: input.idle.duration,
    timing: input.timing, sourceIdle: input.sourceIdle,
    produced: { modelIdles: objects(composed.animations).filter(value => value.name === 'idle'), report: sceneReport, character: placed },
  });
  const { width, height } = input.canvas;
  if (!equal(composed.stage, { x: -width / 2, y: 0, width, height })) {
    directionFail('DIRECTION_COMPOSE_PLACEMENT', model.binding.path, 'composed model stage must match the cited canvas; compose again');
  }
  return { run, check, model, sceneReport, report: sceneReportFile, rigFiles, partsVersion: consumed.parts_version };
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

export function boundComposeSeamFps(dir: string, frames: Binding, snapshots?: Map<string, Buffer>): number {
  const bytes = sceneBytes(dir, frames.path, MOTION_SEAMS_BINDING, snapshots);
  if (sha256(bytes) !== frames.sha256) {
    directionFail(MOTION_SEAMS_BINDING, frames.path, 'restore the frame manifest sealed by the direction scene or record motion and reseal the scene');
  }
  return motionSeamsIdleFps(bytes, frames.path);
}

export function readComposedMotionSeams(dir: string, from: string, destination: string, frames: Binding,
  duration: number, inventory?: Map<string, string>, snapshots?: Map<string, Buffer>) {
  function present(relative: string): boolean {
    if (inventory) return inventory.has(`${destination}/${relative}`);
    try { lstatSync(join(dir, from, relative)); return true; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      return directionFail(MOTION_SEAMS_BINDING, `${from}/${relative}`, 'inspect and restore the Parts motion-seams bundle');
    }
  }
  if (!present(MOTION_SEAMS_REPORT) && !present(MOTION_SEAMS_INVENTORY)) return;
  const bound = readDirectionMotionSeams({
    outputPath: from,
    fps: boundComposeSeamFps(dir, frames, snapshots), duration, animation: 'idle',
    framePaths: inventory === undefined ? undefined : [...inventory.keys()]
      .filter(path => path.startsWith(`${destination}/${MOTION_SEAMS_FRAMES}`)).map(path => path.slice(destination.length + 1)),
    read: relative => {
      if (!present(relative)) return;
      const path = `${from}/${relative}`;
      const bytes = sceneBytes(dir, path, MOTION_SEAMS_BINDING, snapshots);
      if (inventory && sha256(bytes) !== inventory.get(`${destination}/${relative}`)) {
        directionFail(MOTION_SEAMS_BINDING, path, 'restore the bound output bytes or recompose with --motion-seams and record direction again');
      }
      return bytes;
    },
  });
  if (!bound) return;
  return {
    report: { ...bound.report, path: `${destination}/${bound.report.path}` },
    inventory: { ...bound.inventory, path: `${destination}/${bound.inventory.path}` },
    verdict: bound.verdict,
  };
}

/** Replay the same attestation used at record time, from the recorded file set. */
export function checkCurrentDirectionMotionSeams(dir: string, project: JsonObject, refusals: Finding[], warnings: Finding[]): void {
  const node = isObject(project.current) ? project.current.direction : undefined;
  if (!isObject(node) || node.adopted !== undefined) return;
  // OUTPUT_STALE already directs the operator to rebuild from the changed inputs.
  if (warnings.some(w => w.code === 'OUTPUT_STALE' && w.path === 'current.direction')) return;
  const root = outputRoot('direction');
  const inventory = new Map(objects(node.files).flatMap(({ path, sha256 }) =>
    typeof path === 'string' && hex(sha256) ? [[path, sha256] as const] : []));
  const hasEvidence = Object.hasOwn(node, 'motion_seams') || inventory.has(`${root}/${MOTION_SEAMS_REPORT}`)
    || inventory.has(`${root}/${MOTION_SEAMS_INVENTORY}`);
  const where = 'current.direction.motion_seams';
  const inputs = objects(node.built_from);
  const specBinding = inputs.find(row => row.path === CURRENT_DIRECTION_PATH);
  if (!hasEvidence && !specBinding) return;
  try {
    function sealed(binding: unknown): JsonObject {
      if (!sceneBinding(binding) || !inputs.some(row => row.path === binding.path && row.sha256 === binding.sha256)) {
        return directionFail(MOTION_SEAMS_BINDING, where, 'retain the sealed direction and scene inputs; recompose and record direction');
      }
      const bytes = sceneBytes(dir, String(binding.path), MOTION_SEAMS_BINDING);
      if (sha256(bytes) !== binding.sha256) {
        directionFail(MOTION_SEAMS_BINDING, String(binding.path), 'restore the sealed direction inputs or recompose and record direction');
      }
      return directionJson(bytes, String(binding.path));
    }
    const spec = sealed(specBinding);
    if (!hasEvidence) {
      if (spec.schema !== CURRENT_DIRECTION_SPEC) return;
      const target = Object.hasOwn(node, 'motion_seams_required') ? refusals : warnings;
      target.push(directionFinding(missingDirectionMotionSeamsError()));
      return;
    }
    const scene = sealed(spec.scene);
    const animation = isObject(scene.rig) ? scene.rig.animation : undefined;
    const frames = isObject(animation) ? animation.frames : undefined;
    const duration = isObject(spec.take) ? spec.take.duration : undefined;
    if (!sceneBinding(frames) || typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
      return directionFail(MOTION_SEAMS_BINDING, where, 'reseal the direction with its recorded motion frames and take duration, then recompose and record');
    }
    const expected = readComposedMotionSeams(dir, root, root, { path: String(frames.path), sha256: String(frames.sha256) }, duration, inventory);
    if (!expected || !equal(node.motion_seams, expected)) {
      directionFail(MOTION_SEAMS_BINDING, where, 'record the verified Parts motion-seams report and inventory from the same composed output');
    }
  } catch (error) {
    if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
    // Without seam evidence, only an intact current direction spec establishes this contract.
    if (hasEvidence) refusals.push({ code: error.code, path: error.path, message: error.message });
  }
}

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

/** Replay only the intact, recorded direction inputs. Changed inputs are already OUTPUT_STALE. */
export function checkCurrentDirectionCamera(dir: string, project: JsonObject, refusals: Finding[], warnings?: Finding[]): void {
  const node = isObject(project.current) ? project.current.direction : undefined;
  if (!isObject(node) || node.adopted !== undefined) return;
  const inputs = objects(node.built_from);
  function retained(binding: unknown): JsonObject | undefined {
    if (!sceneBinding(binding) || !inputs.some(row => row.path === binding.path && row.sha256 === binding.sha256)) return;
    try {
      const bytes = sceneBytes(dir, String(binding.path), 'DIRECTION_COMPOSE_FILE');
      if (sha256(bytes) === binding.sha256) return directionJson(bytes, String(binding.path));
    } catch {
      // The current output checker handles stale input bytes.
    }
  }
  const spec = retained(inputs.find(row => row.path === CURRENT_DIRECTION_PATH));
  if (spec?.schema !== CURRENT_DIRECTION_SPEC || !isObject(spec.citations)) return;
  const at = Date.parse(String(node.at));
  const stale = warnings?.some(w => w.code === 'OUTPUT_STALE' && w.path === 'current.direction') === true;
  if (!stale && isTiledTimingCitation(spec.citations.timing)) {
    const cutoff = Number.isFinite(at) ? at : Infinity;
    const rigAt = isObject(project.current) && isObject(project.current.rig) ? Date.parse(String(project.current.rig.at)) : NaN;
    const checkAt = Math.max(Date.now(), Number.isFinite(at) ? at : 0, Number.isFinite(rigAt) ? rigAt : 0);
    const snapshot = projectAtDirectionRecord(project, cutoff);
    const collection = loadCollection(dir, snapshot);
    const target = Number.isFinite(at) && at < Date.parse(DIRECTION_TIMING_DERIVED_SINCE) ? warnings : refusals;
    try {
      let chosen: { character?: unknown } | undefined;
      if (isObject(spec.citations.composition)) {
        const [cited] = citedAnswerValues(dir, project, spec, 'post_composition', false, undefined, cutoff)
          .sort((a, b) => Date.parse(String(b.answer.at)) - Date.parse(String(a.answer.at)));
        if (cited && isObject(cited.value.compose)) chosen = cited.value.compose;
      }
      validateDerivedTimingCitation(dir, snapshot, chosen, collectItems(snapshot, { collection }), checkAt);
    } catch (error) {
      if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
      target?.push({ code: error.code, path: error.path, message: error.message });
    }
  }
  if (!isObject(spec.citations.composition)) return;
  const authored = retained(spec.scene);
  const source = authored?.compose;
  if (!sceneBinding(source)) return;
  const scene = retained(source);
  if (!scene) return;
  const keyed = hasKeyedCamera(scene);
  let finding: SceneError | undefined;
  try {
    const [cited] = citedAnswerValues(dir, project, spec, 'post_composition', false, undefined, at)
      .sort((a, b) => Date.parse(String(b.answer.at)) - Date.parse(String(a.answer.at)));
    if (cited) {
      const compose = cited.value.compose;
      finding = cameraBindingFinding(source, keyed, cameraChoiceId(cited.answer), isObject(compose) ? compose.camera_scene : undefined);
    }
  } catch {
    finding = cameraBindingFinding(source, keyed, '(missing)', undefined);
  }
  if (!finding) return;
  const target = at >= Date.parse(CAMERA_SCENE_BINDING_SINCE) ? refusals : warnings;
  target?.push({ code: finding.code, path: finding.path, message: finding.message });
}
