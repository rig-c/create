import { queryScenePlacement } from '@rig-c/parts/scene-placement';
import { PartsError } from '@rig-c/parts/src/errors.ts';
import { PAINTING_IN_RIG_FILE } from '@rig-c/parts/src/parts.ts';
import { closeSync, constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, openSync, realpathSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { ADOPTED_COMPOSE_BUILD, adoptedComposeBuildMatches, stageAdoptedCompose } from './adopted-compose.ts';
import { asArray, isObject } from './check-context.ts';
import { literalFile } from './choices.ts';
import { adoptedComposeBindings } from './current-direction.ts';
import { CURRENT_KINDS, currentRigFileBinding, currentShapeFindings, isRunRecordFile, outputRoot, sha256, treeFiles } from './current.ts';
import { DirectionError } from './direction.ts';
import type { CommandResult } from './command-result.ts';
import { shellWord } from './job-acts.ts';
import { tryJobDirectoryLock } from './job-outbox.ts';
import { Refusal, USAGE_EXIT, refuse } from './refusal.ts';
import { SceneError, partsSceneBuildPath, sceneBinding, sceneBytes, sceneFail } from './scene.ts';
import type { Json, JsonObject } from './templates.ts';
import { BASELINE_PATHS } from './writer-commit-paths.ts';

export const STAGE_COMPOSE_HELP = 'scene stage-compose --compose-scene <Parts scene file> [<dir>]';
const CODE = 'SCENE_COMPOSE_STAGE_INVALID';
const CHECK = 'check/check.json';
const RIG_ROOT = outputRoot('rig');
const RESERVED_OUTPUTS = [
  ...CURRENT_KINDS.flatMap(kind => [outputRoot(kind), `${outputRoot(kind)}.next`]),
  ADOPTED_COMPOSE_BUILD,
];
const REPO_METADATA = new Set([
  ...BASELINE_PATHS, '.git', '.github', '.gitignore', '.gitattributes', '.gitmodules', '.direction.lock',
  '.plan.lock', 'project.json.record.lock', 'collection.json', 'review-live.json', 'node_modules',
  'bun.lockb', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock',
]);
type Binding = { path: string; sha256: string };
type CopyPlan = Map<string, Binding>;

function fail(path: string, why: string): never {
  return sceneFail(CODE, path, why, 'restore the recorded inputs or preserve the occupied staging tree elsewhere, then retry rig-create scene stage-compose');
}

function failStaleStaging(build: string, scenePath: string, detail: string): never {
  return sceneFail(
    CODE,
    build,
    `staged bytes differ from the record (${detail})`,
    `move ${build} to an unused path to preserve it, then rerun rig-create scene stage-compose --compose-scene ${shellWord(scenePath)}`,
  );
}

/** Fresh character builds must stay outside the repositories and producer trees they read. */
export function composeBuildDestinationProblem(project: JsonObject, build: string): string | undefined {
  const path = build.toLowerCase();
  if (path.split('/').some(part => REPO_METADATA.has(part) || part.startsWith('.rig-create-'))) {
    return `${build} names protected repository or project metadata`;
  }
  const overlaps = (other: string): boolean => {
    const name = other.toLowerCase();
    return path === name || path.startsWith(`${name}/`) || name.startsWith(`${path}/`);
  };
  const reserved = RESERVED_OUTPUTS.find(overlaps);
  if (reserved) return `${build} overlaps the reserved producer tree ${reserved}`;
  if (/^outputs\/v[1-9][0-9]*(\/|$)/.test(path)) return `${build} names a numbered producer tree`;
  const current = isObject(project.current) ? Object.values(project.current).filter(isObject) : [];
  const drafts = asArray(project.drafts).filter(isObject);
  const draftRoot = drafts.map(draft => `derived/drafts/${String(draft.id)}`).find(overlaps);
  if (draftRoot) return `${build} overlaps the recorded draft tree ${draftRoot}`;
  const recorded = [
    ...current.flatMap(node => asArray(node.files)),
    ...asArray(project.versions).filter(isObject).flatMap(node => asArray(node.outputs)),
  ].filter(isObject).find(file => typeof file.path === 'string' && overlaps(file.path));
  if (recorded) return `${build} overlaps the recorded file ${String(recorded.path)}`;
}

function read(dir: string, path: string): Buffer {
  try { return sceneBytes(dir, path, CODE); }
  catch { return fail(path, 'expected a literal regular project file'); }
}

function object(bytes: Buffer, path: string): JsonObject {
  try {
    const value = JSON.parse(bytes.toString()) as Json;
    if (isObject(value)) return value;
  } catch { /* Report the bound path below. */ }
  return fail(path, 'expected a JSON object');
}

function stat(path: string): ReturnType<typeof lstatSync> | undefined {
  try { return lstatSync(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

function currentInventory(project: JsonObject, kind: 'parts' | 'rig') {
  const node = isObject(project.current) ? project.current[kind] : undefined;
  const [finding] = currentShapeFindings(kind, node, project);
  if (finding || !isObject(node)) return fail(finding?.path ?? `current.${kind}`, `record a valid current ${kind} output before staging`);
  return { node, files: asArray(node.files).filter(isObject).map(file => ({ path: String(file.path), sha256: String(file.sha256) })) };
}

function copyPlan(project: JsonObject): CopyPlan {
  const { node, files: rig } = currentInventory(project, 'rig');
  if (isObject(node.adopted) && typeof node.adopted.version === 'number') {
    const bindings = adoptedComposeBindings(project, node.adopted.version);
    const copies = new Map([...bindings].filter(([path]) => path === CHECK || path === 'rig/rig.json'
      || path === 'rig/motion.json' || path.startsWith('rig/images/')
      || (!path.startsWith('rig/') && !path.startsWith('check/') && !isRunRecordFile(path))));
    requiredFiles(copies, 'current.rig.files');
    return copies;
  }
  const copies: CopyPlan = new Map();
  const add = (target: string, file: Binding) => {
    if (copies.has(target)) fail(file.path, `duplicate staged path ${target}`);
    copies.set(target, file);
  };
  const combined = rig.some(file => file.path === `${RIG_ROOT}/parts.json`);
  const parts = combined ? { files: rig, node: {} } : currentInventory(project, 'parts');
  const adopted = parts.node.adopted;
  const partsRoot = combined ? RIG_ROOT : isObject(adopted) ? `outputs/v${String(adopted.version)}/out` : 'outputs/parts/rig';
  for (const file of parts.files) {
    if (!file.path.startsWith(`${partsRoot}/`) || isRunRecordFile(file.path)) continue;
    const relative = file.path.slice(partsRoot.length + 1);
    if (combined && relative !== 'parts.json' && relative !== PAINTING_IN_RIG_FILE && !relative.startsWith('parts/')) continue;
    add(relative, file);
  }
  const rigPrefix = rig.some(file => file.path === `${RIG_ROOT}/rig/rig.json`) ? `${RIG_ROOT}/rig/` : `${RIG_ROOT}/`;
  for (const file of rig) {
    if (file.path === `${RIG_ROOT}/${CHECK}`) add(CHECK, file);
    if (!file.path.startsWith(rigPrefix)) continue;
    const relative = file.path.slice(rigPrefix.length);
    if (relative === 'rig.json' || relative === 'motion.json' || relative.startsWith('images/')) add(`rig/${relative}`, file);
  }
  requiredFiles(copies, combined ? 'current.rig.files' : 'current.parts.files');
  return copies;
}

function requiredFiles(copies: CopyPlan, partsField: string): void {
  for (const path of ['parts.json', 'rig/rig.json', 'rig/motion.json', CHECK]) {
    if (!copies.has(path)) fail(path === 'parts.json' ? partsField : 'current.rig.files', `expected a recorded binding for ${path}`);
  }
}

function verifyBytes(dir: string, path: string, expected: string): Buffer {
  const bytes = read(dir, path);
  if (sha256(bytes) !== expected) fail(path, `bytes differ from recorded SHA256 ${expected}`);
  return bytes;
}

/** Adapt the recorded inputs to Parts' path-based query without staging anything in the project. */
export function recordedComposePlacement(dir: string, project: JsonObject, scene: JsonObject) {
  const characters = asArray(scene.characters);
  const [actor] = characters;
  if (!isObject(actor) || characters.length !== 1) return undefined;
  let scratch: string | undefined;
  try {
    const copies = copyPlan(project);
    const manifest = copies.get('parts.json')!;
    const parts = verifyBytes(dir, manifest.path, manifest.sha256);
    const { painting_in_rig: painting } = object(parts, manifest.path);
    const raster = copies.get(PAINTING_IN_RIG_FILE);
    if (painting !== undefined && (!isObject(painting) || painting.path !== PAINTING_IN_RIG_FILE || painting.sha256 !== raster?.sha256)) {
      return undefined;
    }
    scratch = mkdtempSync(join(tmpdir(), 'rig-create-placement-'));
    writeFileSync(join(scratch, 'parts.json'), parts);
    if (painting !== undefined && raster) {
      writeFileSync(join(scratch, PAINTING_IN_RIG_FILE), verifyBytes(dir, raster.path, raster.sha256));
    }
    const path = join(scratch, 'scene.json');
    writeFileSync(path, JSON.stringify({ ...scene, characters: [{ ...actor, build: '.' }] }));
    return queryScenePlacement(path)[0];
  } catch (error) {
    if (!(error instanceof SceneError || error instanceof DirectionError || error instanceof PartsError)
      && !(error instanceof Error && 'code' in error)) throw error;
    return undefined;
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

function verifySources(dir: string, copies: CopyPlan, adoptedModel?: string): void {
  const manifest = copies.get('parts.json')!;
  const { painting_in_rig: painting } = object(verifyBytes(dir, manifest.path, manifest.sha256), manifest.path);
  const binding = isObject(painting) ? { path: painting.path, sha256: painting.sha256 } : undefined;
  if (painting !== undefined && (!sceneBinding(binding) || binding.path !== PAINTING_IN_RIG_FILE
    || binding.sha256 !== copies.get(PAINTING_IN_RIG_FILE)?.sha256)) {
    fail(`${manifest.path}.painting_in_rig`, 'expected the declared painting raster in the recorded Parts inventory');
  }
  for (const file of copies.values()) {
    if (file === manifest) continue;
    const bytes = verifyBytes(dir, file.path, file.sha256);
    if (adoptedModel !== undefined && file === copies.get(CHECK)) {
      const report = object(bytes, file.path);
      if (report.spec !== 'rig-parts-check/1' || !isObject(report.build) || report.build.model_sha256 !== adoptedModel) {
        fail(file.path, 'the check report must bind the adopted compiled model');
      }
    }
  }
}

function verifyBuild(dir: string, build: string, copies: CopyPlan, project: JsonObject, scenePath?: string): void {
  const target = join(dir, build);
  if (!stat(target)?.isDirectory() || realpathSync(target) !== target) fail(build, 'expected a real staging directory');
  const direct = build === RIG_ROOT;
  if (direct && [...copies].some(([path, file]) => file.path !== `${build}/${path}`)) {
    fail(build, 'set characters[0].build to a separate in-project folder for the split Parts and rig outputs');
  }
  const expected = direct ? new Map(currentInventory(project, 'rig').files.map(file => [file.path, file.sha256]))
    : new Map([...copies].map(([path, file]) => [`${build}/${path}`, file.sha256]));
  for (const file of treeFiles(dir, build)) {
    const recorded = expected.get(file.path);
    if (recorded !== file.sha256) {
      if (!direct && scenePath !== undefined) {
        return failStaleStaging(build, scenePath, recorded === undefined ? `extra staged file ${file.path}` : `first differing file ${file.path}`);
      }
      fail(file.path, 'staged file differs from the recorded build inventory');
    }
    expected.delete(file.path);
  }
  if (expected.size) {
    const missing = expected.keys().next().value!;
    if (!direct && scenePath !== undefined) {
      return failStaleStaging(build, scenePath, `missing staged file ${missing}`);
    }
    fail(missing, 'staged file is missing');
  }
}

export function currentComposeBuildMatches(dir: string, project: JsonObject, build: string): boolean {
  try {
    if (adoptedComposeBuildMatches(dir, project, build)) return true;
    if (build !== RIG_ROOT && composeBuildDestinationProblem(project, build) !== undefined) return false;
    verifyBuild(realpathSync(dir), build, copyPlan(project), project);
    return true;
  } catch { return false; }
}

export function stageCompose(args: string[]): CommandResult {
  const positional = [...args];
  const flag = positional.indexOf('--compose-scene');
  const scenePath = flag < 0 ? undefined : positional.splice(flag, 2)[1];
  if (!scenePath || scenePath.startsWith('-') || positional.length > 1 || positional[0]?.startsWith('-')) {
    refuse(CODE, `characters[0].build: use ${STAGE_COMPOSE_HELP}`, USAGE_EXIT);
  }
  let unlockRecord: (() => void) | null = null;
  let lock: { path: string; fd: number } | undefined;
  let temp: string | undefined;
  const created: string[] = [];
  try {
    const dir = realpathSync(resolve(positional[0] ?? process.cwd()));
    unlockRecord = tryJobDirectoryLock(join(dir, 'project.json.record.lock'));
    if (!unlockRecord) return fail('project.json', 'another record writer holds the lock');
    const original = read(dir, 'project.json');
    const project = object(original, 'project.json');
    if (project.schema !== 'rig-create/project@0') fail('project.json.schema', 'expected rig-create/project@0');
    const sceneBytes = read(dir, scenePath);
    const build = partsSceneBuildPath(scenePath, object(sceneBytes, scenePath));
    if (!build) return fail(`${scenePath}.characters[0].build`, 'name one in-project build relative to the Parts scene');
    const { node: rig } = currentInventory(project, 'rig');
    let adoptedModel: string | undefined;
    if (isObject(rig.adopted)) {
      if (build === ADOPTED_COMPOSE_BUILD) return stageAdoptedCompose([dir]);
      if (adoptedComposeBuildMatches(dir, project, build)) return { stdout: `scene: verified adopted compose build at ${build}`, exit: 0 };
      adoptedModel = currentRigFileBinding(project, 'check/build/skeleton.model.json')?.sha256;
      if (!adoptedModel) return fail('current.rig.files', 'expected the recorded adopted compiled model');
    }
    const problem = build === RIG_ROOT && !isObject(rig.adopted) ? undefined : composeBuildDestinationProblem(project, build);
    if (problem) return fail(`${scenePath}.characters[0].build`, `${problem}. Choose a separate in-project staging folder`);
    const lockPath = join(dir, '.direction.lock');
    try { lock = { path: lockPath, fd: openSync(lockPath, 'wx') }; }
    catch { return fail(scenePath, 'another scene or direction writer holds the lock'); }
    const copies = copyPlan(project);
    verifySources(dir, copies, adoptedModel);
    const target = join(dir, build);
    if (build === RIG_ROOT || stat(target)) {
      verifyBuild(dir, build, copies, project, scenePath);
    } else {
      let parent = dir;
      for (const part of posix.dirname(build).split('/')) {
        parent = join(parent, part);
        if (!stat(parent)) { mkdirSync(parent); created.push(parent); }
        if (!lstatSync(parent).isDirectory()) fail(build, 'expected literal staging directories');
      }
      temp = mkdtempSync(join(parent, '.compose-'));
      for (const [path, source] of copies) {
        const destination = join(temp, path);
        mkdirSync(dirname(destination), { recursive: true });
        copyFileSync(literalFile(dir, source.path), destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      }
      verifyBuild(dir, posix.relative(dir, temp), copies, project);
      verifySources(dir, copies, adoptedModel);
    }
    if (!read(dir, 'project.json').equals(original)) fail('project.json', 'the record changed during staging');
    if (!read(dir, scenePath).equals(sceneBytes)) fail(scenePath, 'the Parts scene changed during staging');
    if (temp) {
      if (stat(target)) fail(build, 'the destination became occupied during staging');
      renameSync(temp, target);
      temp = undefined;
    }
    return { stdout: `scene: staged compose build at ${build} (${copies.size} verified files)`, exit: 0 };
  } catch (error) {
    if (error instanceof SceneError || error instanceof Refusal) throw error;
    if (error instanceof DirectionError) return fail(error.path, error.message);
    return fail(scenePath, `could not verify or publish the build (${(error as NodeJS.ErrnoException).code ?? 'invalid inventory'})`);
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
    for (const path of created.reverse()) { try { rmdirSync(path); } catch { /* Keep directories with a published build. */ } }
    if (lock) { closeSync(lock.fd); rmSync(lock.path); }
    unlockRecord?.();
  }
}
