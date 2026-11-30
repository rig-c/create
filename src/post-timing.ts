import { isObject, type Item } from './check.ts';
import { ChoiceError, currentRigOptionContext, hasPendingOther, optionFile, postOptionRigWasReplaced, sha256 } from './choices.ts';
import { composeTilesIdle } from './compose-wind.ts';
import { currentRigFileBinding } from './current.ts';
import { SceneError, sceneBytes } from './scene.ts';
import type { Json, JsonObject } from './templates.ts';

export const TILED_TIMING_SOURCE = 'composition';

export type PostChoiceValue = { value: Json; path: string };

export function recordedPostChoice(item: Item): PostChoiceValue | undefined {
  const { state, path } = item;
  if (state.state === 'user' && !hasPendingOther(item) && state.answer.value !== undefined) {
    return { value: state.answer.value, path: `${path}.value` };
  }
  if (state.state === 'delegated' && state.decided && isObject(state.answer.agent_decision)
    && state.answer.agent_decision.value !== undefined) {
    return { value: state.answer.agent_decision.value, path: `${path}.agent_decision.value` };
  }
}

export function sourceIdlePeriod(dir: string, project: JsonObject, snapshots?: Map<string, Buffer>): { duration: number; path: string } {
  const binding = currentRigFileBinding(project, 'rig/motion.json') ?? currentRigFileBinding(project, 'motion.json');
  const stale = (path: string): never => {
    throw new ChoiceError('INTERVIEW_OPTIONS_STALE',
      `${path}: restore the recorded rig motion with its bound sha256 and positive rigc-motion/1 animations.idle.duration, or record the rebuilt rig and redraft against it`);
  };
  if (!binding) return stale('current.rig.files');
  let motion: Json;
  try {
    const bytes = sceneBytes(dir, binding.path, 'INTERVIEW_OPTIONS_STALE', snapshots);
    if (sha256(bytes) !== binding.sha256) return stale(binding.path);
    motion = JSON.parse(bytes.toString('utf8')) as Json;
  } catch (error) {
    if (error instanceof SceneError || error instanceof SyntaxError) return stale(binding.path);
    throw error;
  }
  // Parts compose copies this literal to report.characters[0].idle_duration.
  const idle = isObject(motion) && motion.spec === 'rigc-motion/1' && isObject(motion.animations) ? motion.animations.idle : undefined;
  const duration = isObject(idle) ? idle.duration : undefined;
  const path = `${binding.path}.animations.idle.duration`;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return stale(path);
  return { duration, path };
}

/** A tiled composition fixes the source clock when the timing set showed a replaced rig. */
export function replacedTiledTiming(dir: string, project: JsonObject, items: readonly Item[], now: number): boolean {
  const composition = items.find(item => item.id === 'post_composition');
  const recorded = composition && recordedPostChoice(composition);
  if (!isObject(recorded?.value) || !isObject(recorded.value.compose) || !composeTilesIdle(recorded.value.compose)) return false;
  const timing = items.find(item => item.id === 'post_timing');
  const choice = timing && 'answer' in timing.state ? timing.state.answer.choice : undefined;
  if (!isObject(choice) || !isObject(choice.set)) return false;
  try {
    const { set } = optionFile(dir, choice.set);
    const live = currentRigOptionContext(project, now, dir);
    return postOptionRigWasReplaced(dir, project, set, live);
  } catch (error) {
    if (!(error instanceof ChoiceError)) throw error;
    return false;
  }
}
