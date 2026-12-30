import { posix } from 'node:path';
import type { Binding } from './current-direction-contract.ts';
import type { Json, JsonObject } from './templates.ts';

type AdoptedBindings = { ok: false; path: string } | { ok: true; source: JsonObject; files: Binding[] };

export function bindComposeInputs<Choice, Mismatch>(dependencies: () => {
  adoptedOutputBindings: (project: JsonObject, kind: 'rig' | 'parts', version: number) => AdoptedBindings;
  COMPOSE_CHECK_PATH: string;
  RIG_CHECK_REPORT_FILE: string;
  isObject: (value: Json | undefined) => value is JsonObject;
  sceneBinding: (value: unknown) => value is JsonObject;
  directionFail: (code: string, path: string, why: string) => never;
  objects: (value: Json | undefined) => JsonObject[];
  partsSceneBuildPath: (scenePath: string, scene: JsonObject) => string | undefined;
  sceneBytes: (dir: string, path: string, code: string, snapshots?: Map<string, Buffer>) => Buffer;
  sha256: (bytes: Buffer) => string;
  plateRegistration: (project: JsonObject, binding: JsonObject) => JsonObject | null;
  validateAgentPlateRegistration: (dir: string, project: JsonObject, plates: JsonObject[], snapshots: Map<string, Buffer>) => void;
  composeSceneMismatch: (value: Choice, scene: JsonObject, character: JsonObject, idle: JsonObject, plates: JsonObject[]) => Mismatch;
}) {
  /** Compose-relative paths map to the same numbered rig and parts inventory. */
  function adoptedComposeBindings(project: JsonObject, version: number): Map<string, Binding> {
    const { adoptedOutputBindings, COMPOSE_CHECK_PATH, RIG_CHECK_REPORT_FILE, isObject, sceneBinding, directionFail } = dependencies();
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
  function readComposeSceneInputs(dir: string, project: JsonObject, source: Binding, scene: JsonObject, snapshots: Map<string, Buffer>) {
    const {
      objects, isObject, directionFail, partsSceneBuildPath, sceneBytes, sha256, plateRegistration, validateAgentPlateRegistration,
    } = dependencies();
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

  function composeValueMismatch(value: Choice, scene: JsonObject, character: JsonObject,
    idle: JsonObject, registered: ReturnType<typeof readComposeSceneInputs>['registered']) {
    const { objects, composeSceneMismatch } = dependencies();
    const plateValues = objects(scene.plates).map((plate, i) => ({
      name: plate.name!, image: registered[i]!.path, at: plate.at!,
      ...(plate.opaque_backdrop === undefined ? {} : { opaque_backdrop: plate.opaque_backdrop }),
    }));
    return composeSceneMismatch(value, scene, character, idle, plateValues);
  }

  function matchesComposeValue(value: Choice, scene: JsonObject, character: JsonObject,
    idle: JsonObject, registered: ReturnType<typeof readComposeSceneInputs>['registered']): boolean {
    return composeValueMismatch(value, scene, character, idle, registered) === undefined;
  }

  return { adoptedComposeBindings, readComposeSceneInputs, composeValueMismatch, matchesComposeValue };
}

export type ComposeSceneInputs = ReturnType<ReturnType<typeof bindComposeInputs>['readComposeSceneInputs']>;
