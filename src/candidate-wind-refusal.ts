import { lstatSync, mkdirSync, mkdtempSync, linkSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PAINTING_IN_RIG_FILE } from '@rig-c/parts/src/parts.ts';
import { adoptedComposeBuildMatches } from './adopted-compose.ts';
import { isObject } from './check-context.ts';
import { RETAINED_COMPOSE_REFUSAL_SUFFIX } from './compose-refusal-suffix.ts';
import { currentFileBinding, currentRigFileBinding, outputRoot, sha256 } from './current.ts';
import { COMPOSE_CHECK_PATH, COMPOSE_MODEL_PATH } from './direction-loop-seam.ts';
import { directionFail, directionJson, hex } from './direction.ts';
import { sceneBinding, sceneBytes } from './scene.ts';
import type { JsonObject } from './templates.ts';

const RIG_MISMATCH = 'DIRECTION_COMPOSE_RUN_RIG';
type Binding = { path: string; sha256: string };

function numericClips(character: JsonObject): string[] {
  if (!isObject(character.with_idle)) return [];
  return Object.entries(character.with_idle).filter(([, count]) =>
    typeof count === 'number' && Number.isSafeInteger(count) && count >= 1).map(([name]) => name);
}

type WindAttempt = {
  source: Binding;
  build: string;
  modelSha256: string;
  rigModelPath: string;
  character: JsonObject;
};

/** Bind what Parts was about to read. A refused compose has no green run receipt. */
export function readCandidateWindAttempt(root: string, input: WindAttempt, snapshots: Map<string, Buffer>): Buffer | undefined {
  if (!numericClips(input.character).length) return;
  const fail = (path: string): never => directionFail(RIG_MISMATCH, path,
    'refusal evidence requires the exact current rig, Parts build and scene bytes');
  const project = directionJson(sceneBytes(root, 'project.json', RIG_MISMATCH), 'project.json');
  const read = (path: string) => sceneBytes(root, path, RIG_MISMATCH, snapshots);
  const model = currentRigFileBinding(project, COMPOSE_MODEL_PATH);
  if (!model || model.path !== input.rigModelPath || model.sha256 !== input.modelSha256
    || sha256(read(model.path)) !== model.sha256) return fail(input.rigModelPath);
  const bytes = read(input.source.path);
  if (sha256(bytes) !== input.source.sha256) return fail(input.source.path);

  const buildFile = (relative: string) => `${input.build}/${relative}`;
  const checkPath = buildFile(COMPOSE_CHECK_PATH);
  const check = directionJson(read(checkPath), checkPath);
  if (check.spec !== 'rig-parts-check/1' || !isObject(check.build) || check.build.model_sha256 !== model.sha256) {
    return fail(checkPath);
  }
  const rig = isObject(project.current) ? project.current.rig : undefined;
  if (isObject(rig) && isObject(rig.adopted)) {
    if (!adoptedComposeBuildMatches(root, project, input.build)) return fail(input.build);
    return bytes;
  }

  const verify = (relative: string, binding: Binding | undefined): Buffer => {
    const path = buildFile(relative);
    if (!binding || sha256(read(binding.path)) !== binding.sha256) return fail(binding?.path ?? path);
    const staged = read(path);
    if (sha256(staged) !== binding.sha256) return fail(path);
    return staged;
  };
  const rigBinding = (relative: string) => currentRigFileBinding(project, relative)
    ?? (relative.startsWith('rig/') ? currentRigFileBinding(project, relative.slice('rig/'.length)) : undefined);
  const partsBinding = (relative: string) => currentRigFileBinding(project, relative)
    ?? currentFileBinding(project, 'parts', `${outputRoot('parts')}/rig/${relative}`);
  verify(COMPOSE_CHECK_PATH, rigBinding(COMPOSE_CHECK_PATH));
  const rigPath = 'rig/rig.json';
  const rigSpec = directionJson(verify(rigPath, rigBinding(rigPath)), buildFile(rigPath));
  verify('rig/motion.json', rigBinding('rig/motion.json'));
  const parts = directionJson(verify('parts.json', partsBinding('parts.json')), buildFile('parts.json'));
  if (parts.painting_in_rig !== undefined) {
    const painting = parts.painting_in_rig;
    const path = buildFile(PAINTING_IN_RIG_FILE);
    const binding = partsBinding(PAINTING_IN_RIG_FILE);
    if (!isObject(painting) || painting.path !== PAINTING_IN_RIG_FILE || !hex(painting.sha256)
      || sha256(read(path)) !== painting.sha256) return fail(path);
    if (binding) {
      if (binding.sha256 !== painting.sha256) return fail(path);
      verify(PAINTING_IN_RIG_FILE, binding);
    }
  }

  // Parts reads the normal and generator images named by the default skin.
  // Enumerate those paths from the bound source so unused staging files do not affect evidence.
  const skin = isObject(rigSpec.skins) ? rigSpec.skins.default : undefined;
  const images = new Set<string>();
  for (const slot of Object.values(isObject(skin) ? skin : {})) {
    if (!isObject(slot)) continue;
    for (const attachment of Object.values(slot)) {
      if (!isObject(attachment)) continue;
      if (typeof attachment.image === 'string') images.add(`rig/images/${attachment.image}`);
      if (isObject(attachment.generator) && typeof attachment.generator.image === 'string') {
        images.add(`rig/images/${attachment.generator.image}`);
      }
    }
  }
  for (const path of images) verify(path, rigBinding(path));
  return bytes;
}

function sameFileOrMissing(path: string, bytes: Buffer): boolean {
  let stat: ReturnType<typeof lstatSync>;
  try { stat = lstatSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  if (!stat.isFile() || !readFileSync(path).equals(bytes)) throw Error(`${path} already holds different evidence`);
  return true;
}

export function retainWindRefusal(root: string, modelSha: string, source: Binding, scene: Buffer, report: Buffer) {
  if (!hex(modelSha) || !sceneBinding(source) || sha256(scene) !== source.sha256) {
    throw Error('refusal evidence needs the bound model and literal scene bytes');
  }
  const stem = `evidence/wind/${modelSha}/${source.sha256}/${source.path}`;
  const bindings = { scene: { path: `${stem}.scene.json`, sha256: source.sha256 },
    compose: { path: `${stem}${RETAINED_COMPOSE_REFUSAL_SUFFIX}`, sha256: sha256(report) } };
  // Check every ancestor before creating anything through it.
  const rootPath = realpathSync(root);
  let parent = rootPath;
  for (const segment of dirname(stem).split('/')) {
    parent = join(parent, segment);
    try { mkdirSync(parent, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    if (!lstatSync(parent).isDirectory()) throw Error(`${parent} is not a literal evidence directory`);
  }
  const targets = Object.entries(bindings).map(([name, binding]) => ({ name, path: join(rootPath, binding.path),
    bytes: name === 'scene' ? scene : report })).filter(file => !sameFileOrMissing(file.path, file.bytes));
  if (targets.length) {
    const staging = mkdtempSync(join(parent, '.wind-refusal-'));
    try {
      for (const file of targets) {
        const staged = join(staging, file.name);
        writeFileSync(staged, file.bytes, { flag: 'wx', mode: 0o600 });
        try { linkSync(staged, file.path); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !sameFileOrMissing(file.path, file.bytes)) throw error;
        }
      }
    } finally { rmSync(staging, { recursive: true }); }
  }
  return bindings;
}
