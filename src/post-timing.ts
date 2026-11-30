import { isObject, type Item } from './check.ts';
import { ChoiceError, currentRigOptionContext, hasPendingOther, optionFile, postOptionRigWasReplaced, sha256 } from './choices.ts';
import { composeTilesIdle } from './compose-wind.ts';
import { currentFileBinding, currentRigFileBinding } from './current.ts';
import { DirectionError, directionJson, objects } from './direction.ts';
import { isTiledTimingCitation } from './direction-compose.ts';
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

const directionSpec = 'specs/direction/direction.json';

function retainedDerivedPeriod(dir: string, project: JsonObject, item: Item): number | undefined {
  const direction = isObject(project.current) ? project.current.direction : undefined;
  if (!isObject(direction) || direction.adopted !== undefined || !('answer' in item.state)
    || !(Date.parse(String(direction.at)) >= Date.parse(String(item.state.answer.at)))) return;
  const binding = objects(direction.built_from).find(row => row.path === directionSpec);
  if (!binding) return;
  try {
    const bytes = sceneBytes(dir, directionSpec, 'INTERVIEW_OPTIONS_STALE');
    const spec = directionJson(bytes, directionSpec);
    const citation = isObject(spec.citations) ? spec.citations.timing : undefined;
    if (!isTiledTimingCitation(citation)) return;
    if (sha256(bytes) === binding.sha256) return citation.seconds as number;
    // Resealing overwrites the spec. A resealed citation must still match the
    // immutable source clock in the previously recorded Parts scene report.
    const path = 'outputs/direction/scene.json';
    const report = currentFileBinding(project, 'direction', path);
    if (!report) return;
    const raw = sceneBytes(dir, path, 'INTERVIEW_OPTIONS_STALE');
    if (sha256(raw) !== report.sha256) return;
    const result = directionJson(raw, path);
    const [character] = objects(result.characters);
    if (['spine-parts-scene-report/1', 'spine-parts-scene-report/2'].includes(String(result.spec))
      && character?.idle_duration === citation.seconds) return citation.seconds as number;
  } catch (error) {
    if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
  }
}

export function rebuiltTimingBasis(dir: string, project: JsonObject, item: Item, tiled: boolean): string {
  const source = sourceIdlePeriod(dir, project);
  const recorded = recordedPostChoice(item);
  const value = recorded?.value;
  if (isObject(value) && value.seconds === source.duration && value.loop === true) {
    return `its looping period matches ${source.path} (${source.duration} s)`;
  }
  if (tiled && retainedDerivedPeriod(dir, project, item) === source.duration) {
    return `its derived citation matches ${source.path} (${source.duration} s)`;
  }
  throw new ChoiceError('POST_TIMING_TILED_MISMATCH',
    `${recorded?.path ?? item.path}: the retained timing or derived citation must match ${source.path} (${source.duration} s) with loop:true; redraft timing against the recorded source idle`);
}

/** After replacement a tiled composition can derive only a still-valid source clock. */
export function replacedTiledTiming(dir: string, project: JsonObject, items: readonly Item[], now: number): boolean {
  const composition = items.find(item => item.id === 'post_composition');
  const recorded = composition && recordedPostChoice(composition);
  if (!isObject(recorded?.value) || !isObject(recorded.value.compose) || !composeTilesIdle(recorded.value.compose)) return false;
  const timing = items.find(item => item.id === 'post_timing');
  const choice = timing && 'answer' in timing.state ? timing.state.answer.choice : undefined;
  if (!timing || !isObject(choice) || !isObject(choice.set)) return false;
  try {
    const { set } = optionFile(dir, choice.set);
    const live = currentRigOptionContext(project, now, dir);
    if (!postOptionRigWasReplaced(dir, project, set, live)) return false;
    rebuiltTimingBasis(dir, project, timing, true);
    return true;
  } catch (error) {
    if (!(error instanceof ChoiceError)) throw error;
    return false;
  }
}
