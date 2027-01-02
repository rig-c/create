import { isDeepStrictEqual as equal } from 'node:util';
import { asArray, isObject } from './check-context.ts';
import { collectItems, loadCollection } from './check-interview.ts';
import { ChoiceError } from './choices.ts';
import { sceneBinding, sceneBytes, SceneError } from './scene.ts';
import { resolveAnswerValue } from './scene-authority.ts';
import { directionHash, directionJson, objects } from './direction.ts';
import { boundPathExclusion } from './structure-bound-paths.ts';
import type { Json, JsonObject } from './templates.ts';

export const CAMERA_SCENE_BINDING_SINCE = '2026-11-28T00:00:00Z';

export interface CameraSceneBinding {
  path: string;
  sha256: string;
}

export function hasKeyedCamera(scene: JsonObject): boolean {
  return isObject(scene.camera) && isObject(scene.camera.tracks)
    && Object.values(scene.camera.tracks).some(keys => Array.isArray(keys) && keys.length > 0);
}

function unwrapCompose(value: Json | undefined): JsonObject | undefined {
  if (!isObject(value)) return undefined;
  const raw = 'compose' in value && !('canvas' in value || 'plates' in value || 'order' in value || 'character' in value || 'idle_tracks' in value)
    ? value.compose
    : value;
  return isObject(raw) ? raw : undefined;
}

export function validateCameraSceneBinding(dir: string, path: string, binding: Json | undefined): CameraSceneBinding {
  const file = String(isObject(binding) ? binding.path : '(missing)');
  const invalid = (exclusion?: string): never => {
    const detail = exclusion ? ` (excluded by ${exclusion})` : '';
    throw new ChoiceError('INTERVIEW_CAMERA_SCENE_INVALID',
      `${path}.camera_scene: ${file}${detail} must bind a retained keyed Parts scene by path and sha256. Fix the option file and regenerate its preview from that scene`);
  };
  if (!sceneBinding(binding)) return invalid();
  const preExclusion = boundPathExclusion(dir, file);
  if (preExclusion) return invalid(preExclusion);
  let bytes: Buffer;
  let scene: JsonObject;
  try {
    bytes = sceneBytes(dir, file, 'INTERVIEW_CAMERA_SCENE_INVALID');
    scene = directionJson(bytes, file);
  } catch {
    return invalid();
  }
  const exclusion = boundPathExclusion(dir, file);
  if (exclusion) return invalid(exclusion);
  if (scene.spec !== 'spine-parts-scene/1' || !hasKeyedCamera(scene) || directionHash(bytes) !== binding.sha256) invalid();
  return { path: file, sha256: String(binding.sha256) };
}

export function validateCameraOptions(dir: string, set: JsonObject): CameraSceneBinding[] {
  if (set.question !== 'post_composition') return [];
  const bindings: CameraSceneBinding[] = [];
  for (const ask of objects(set.asks)) {
    for (const option of objects(ask.options)) {
      const fragment = option.fragment;
      if (!isObject(fragment) || !isObject(fragment.compose) || !('camera_scene' in fragment.compose)) continue;
      bindings.push(validateCameraSceneBinding(dir, `options[${String(option.id)}].fragment.compose`, fragment.compose.camera_scene));
    }
  }
  return bindings;
}

export function validateOtherCameraFragments(dir: string, question: string, picks: readonly JsonObject[]): CameraSceneBinding[] {
  if (question !== 'post_composition') return [];
  const bindings: CameraSceneBinding[] = [];
  for (const pick of picks) {
    if (!('other_fragment' in pick)) continue;
    const compose = unwrapCompose(pick.other_fragment);
    if (!compose || !('camera_scene' in compose)) continue;
    bindings.push(validateCameraSceneBinding(dir, `picks[${String(pick.ask)}].other_fragment.compose`, compose.camera_scene));
  }
  return bindings;
}

export function optionSetCameraScenes(set: JsonObject): Json[] {
  if (set.question !== 'post_composition') return [];
  const out: Json[] = [];
  for (const ask of objects(set.asks)) {
    for (const option of objects(ask.options)) {
      const compose = isObject(option.fragment) && isObject(option.fragment.compose) ? option.fragment.compose : undefined;
      if (compose?.camera_scene !== undefined) out.push(compose.camera_scene);
    }
  }
  return out;
}

export function answerCameraScenes(answer: JsonObject): Json[] {
  const out: Json[] = [];
  const values: (Json | undefined)[] = [
    answer.value,
    isObject(answer.agent_decision) ? answer.agent_decision.value : undefined,
    ...asArray(answer.additions).filter(isObject).map(add => add.value),
    ...(isObject(answer.choice) ? asArray(answer.choice.picks).filter(isObject).map(pick => pick.other_fragment) : []),
  ];
  for (const candidate of values) {
    const compose = unwrapCompose(candidate);
    if (compose?.camera_scene !== undefined) out.push(compose.camera_scene);
  }
  return out;
}

export function cameraChoiceId(answer: JsonObject | undefined): string {
  const choice = answer?.choice;
  const pick = isObject(choice) ? objects(choice.picks).find(row => row.ask === 'post_composition') : undefined;
  return String(pick?.option_id ?? '(missing)');
}

export function currentCameraChoice(dir: string, project: JsonObject, snapshots?: Map<string, Buffer>) {
  const item = collectItems(project, { collection: loadCollection(dir) }).find(row => row.id === 'post_composition');
  if (!item || (item.state.state !== 'user' && item.state.state !== 'delegated')) return;
  const answer = item.state.answer;
  const recorded = answer.delegated === true && isObject(answer.agent_decision) ? answer.agent_decision.value : answer.value;
  if (!isObject(answer.choice) || !isObject(recorded) || !isObject(recorded.compose) || recorded.compose.camera_scene === undefined) {
    return { answer, binding: undefined };
  }
  const citation: JsonObject = answer.delegated === true ? { delegated: true } : { quote: String(answer.verbatim ?? '') };
  const { value } = resolveAnswerValue(dir, item.path, answer, citation, snapshots);
  return { answer, binding: isObject(value) && isObject(value.compose) ? value.compose.camera_scene : undefined };
}

export function cameraBindingFinding(source: JsonObject, keyed: boolean, choice: string, selected: Json | undefined): SceneError | undefined {
  const binding = isObject(selected) ? selected : undefined;
  if (keyed ? equal(source, binding) : !binding) return;
  return new SceneError(keyed && binding ? 'SCENE_CAMERA_CHOICE_MISMATCH' : 'SCENE_CAMERA_CHOICE_MISSING', String(source.path),
    `post_composition choice ${choice} camera_scene path ${String(binding?.path ?? '(missing)')}, sha256 ${String(binding?.sha256 ?? '(missing)')}; authored scene sha256 ${String(source.sha256 ?? '(missing)')}${keyed ? '' : ' has no keyed camera'}`,
    binding ? `pass ${String(binding.path)} to scene write with its originally shown bytes, or register a new option file and relay the new pick`
      : 'add camera_scene to a new post_composition option file, register it and relay the owner pick before running scene write');
}

export function currentCameraBindingFinding(dir: string, project: JsonObject, source: JsonObject, keyed: boolean, snapshots?: Map<string, Buffer>): SceneError | undefined {
  const chosen = currentCameraChoice(dir, project, snapshots);
  return cameraBindingFinding(source, keyed, cameraChoiceId(chosen?.answer), chosen?.binding);
}
