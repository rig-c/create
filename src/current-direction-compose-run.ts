import { join, resolve } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { lstatSync } from './check-reads.ts';
import type { ComposeSceneInputs } from './current-direction-compose-inputs.ts';
import { COMPOSE_RUN_PATH, type Binding, type DirectionFailure, type DirectionFailureClass } from './current-direction-contract.ts';
import type { Json, JsonObject } from './templates.ts';

const REQUIRED_CHARACTER_FILES = ['check/check.json', 'parts.json', 'rig/rig.json', 'rig/motion.json'];

type ConsumedRun = {
  scene: Binding;
  plate: Binding | null;
  characters: { id: string; build: string; files: Binding[]; placement?: { clipped_bounds: unknown } }[];
  parts_version?: string;
};

type ComposedTakeInput<Choice, ChoiceRef> = ComposeSceneInputs & {
  source: Binding;
  scene: JsonObject;
  takeDuration: number;
  canvas: { width: number; height: number };
  chosen: Choice;
  pickedChoice?: ChoiceRef;
  timing?: JsonObject[];
  sourceIdle?: number;
};

export function bindComposedTake<Choice, ChoiceRef, Run extends ConsumedRun, Mismatch, Failure extends DirectionFailure>(dependencies: () => {
  DirectionError: DirectionFailureClass<Failure>;
  directionFail: (code: string, path: string, why: string) => never;
  directionJson: (bytes: Buffer, path: string) => JsonObject;
  hex: (digest: unknown) => digest is string;
  isObject: (value: Json | undefined) => value is JsonObject;
  objects: (value: Json | undefined) => JsonObject[];
  sha256: (bytes: Buffer) => string;
  sceneBinding: (value: unknown) => value is JsonObject;
  sceneBytes: (dir: string, path: string, code: string, snapshots?: Map<string, Buffer>) => Buffer;
  COMPOSE_CHECK_PATH: string;
  COMPOSE_MODEL_PATH: string;
  COMPOSE_CAMERA_REPORT_SPEC: string;
  RIG_CHECK_REPORT_SPEC: string;
  PAINTING_IN_RIG_FILE: string;
  parseRigCheckReport: (bytes: Buffer) => JsonObject;
  unmetChecks: (report: JsonObject) => { kind: string; id: string; status: string }[];
  readComposeRun: (bytes: Buffer, path: string, scene?: JsonObject, allowedOutputProfile?: 'no-extremes') => Run;
  validateComposeRunInputs: (run: Run, scene: JsonObject, sceneSha256: string, registered: JsonObject[], path: string) => void;
  adoptedComposeBindings: (project: JsonObject, version: number) => Map<string, Binding>;
  outputRoot: (kind: 'rig') => string;
  currentFileBinding: (project: JsonObject, kind: 'rig' | 'parts', path: string) => Binding | undefined;
  composeDeclarationMismatch: (value: Choice, character: JsonObject, scene: JsonObject) => Mismatch | undefined;
  refuseComposeChoiceMismatch: (path: string, mismatch: Mismatch, picked?: ChoiceRef) => never;
  validateComposeCameraModel: (report: JsonObject, modelSha256: string, path: string) => void;
  composeGreenRemedy: () => string;
  validateComposeDuration: (path: string, clocks: {
    value: Choice;
    take: number;
    sceneIdle: Json | undefined;
    timing?: JsonObject[];
    sourceIdle?: number;
    produced: { modelIdles: JsonObject[]; report: JsonObject; character: JsonObject };
  }) => void;
}) {
  function missingComposeRunError(from: string): Failure {
    const { DirectionError } = dependencies();
    return new DirectionError('DIRECTION_COMPOSE_RUN', `${from}/${COMPOSE_RUN_PATH}`, 'the Parts compose run is missing',
      'stage the recorded inputs with rig-create scene stage-compose --compose-scene <Parts scene file>, then run rig-parts compose into a fresh output before recording direction');
  }

  /** Parts retains the check on a completed red compose and only stamps a green run. */
  function missingComposeRunFinding(dir: string, from: string, reportSha256?: string): Failure | undefined {
    const {
      DirectionError, COMPOSE_CHECK_PATH, sceneBytes, sha256, parseRigCheckReport, RIG_CHECK_REPORT_SPEC, isObject, hex, unmetChecks,
    } = dependencies();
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

  /** Verify producer evidence against the bound scene, rig and resolved composition. */
  function readComposedTake(dir: string, project: JsonObject, from: string, destination: string,
    input: ComposedTakeInput<Choice, ChoiceRef>, modelSha256: string, inventory: Map<string, string>, snapshots: Map<string, Buffer>,
    allowedOutputProfile?: 'no-extremes') {
    const {
      sceneBytes, sha256, directionFail, readComposeRun, validateComposeRunInputs, objects, isObject, adoptedComposeBindings,
      outputRoot, currentFileBinding, COMPOSE_CHECK_PATH, directionJson, sceneBinding, PAINTING_IN_RIG_FILE,
      COMPOSE_CAMERA_REPORT_SPEC, composeDeclarationMismatch, refuseComposeChoiceMismatch, COMPOSE_MODEL_PATH,
      validateComposeCameraModel, RIG_CHECK_REPORT_SPEC, composeGreenRemedy, validateComposeDuration,
    } = dependencies();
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
        return directionFail('DIRECTION_COMPOSE_RUN_RIG', readPath, 'the consumed file differs from the recorded current build; stage the exact current producer files and recompose');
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
            return directionFail('DIRECTION_COMPOSE_RUN_RIG', `${input.build}/parts.json.painting_in_rig`, 'restore the numbered parts manifest and its bound painting raster before composing');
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

  return { missingComposeRunError, missingComposeRunFinding, readComposedTake };
}
