import { type ComposeValueSpec } from './compose-value.ts';
import { deriveFixedCompositionScene, PARTS_SCENE_PATH } from './composition-writer.ts';
import { literalFile } from './choices.ts';
import { readFileSync } from './check-reads.ts';
import { currentRigFileBinding, sha256 } from './current.ts';
import { COMPOSE_CHECK_PATH } from './current-direction.ts';
import { asArray, isObject } from './check-context.ts';
import type { Json, JsonObject } from './templates.ts';
import { sceneBinding, sceneBytes, SceneError } from './scene.ts';
import { DirectionError, directionJson } from './direction.ts';

/** Snapshot only the seam evidence. The record writer inventories the full producer tree. */
export function stagedSeamInventory(dir: string, root: string, from: string, kind: 'motion' | 'direction'): Map<string, string> {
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

export function compositionSceneVariant(dir: string, project: JsonObject, choice: ComposeValueSpec, sealed: JsonObject | undefined,
  resealingRebuiltRig = false) {
  // An active seal identifies the source in use. Other retained inputs can coexist with it.
  const path = sealed ? String(sealed.path) : PARTS_SCENE_PATH;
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
