import { asArray, isObject, type Item } from './check-context.ts';
import { collectItems, loadCollection } from './check-interview.ts';
import { refuse } from './refusal.ts';
import { currentRigOptionContext, optionFile, postOptionRigWasReplaced } from './choices.ts';
import { composeTilesIdle } from './compose-wind.ts';
import { isCurrentProject } from './current.ts';
import { POST_TIMING_REASK } from './direction-compose.ts';
import { latestPostMotionAmendment, postChoicePredatesAmendment, recordedMotionAfterAmendment, recordedPostChoice, replacedTiledTiming, sourceIdlePeriod, type PostChoiceValue } from './post-timing.ts';
import type { JsonObject } from './templates.ts';

/** Retained three-answer projects still bind a tiled take to their separate timing choice. */
export function validateTiledTiming(dir: string, project: JsonObject, question: string, proposed: readonly PostChoiceValue[], now: number, registering = false): void {
  if (!isCurrentProject(project) || !proposed.length || (question !== 'post_timing' && question !== 'post_composition')) return;
  const writingTiming = question === 'post_timing';
  const items = collectItems(project, { collection: loadCollection(dir) });
  const other = items.find(item => item.id === (writingTiming ? 'post_composition' : 'post_timing'));
  const recorded = other && recordedPostChoice(other);
  if (!other || !recorded) return;
  const tiled = (writingTiming ? [recorded] : proposed).find(({ value }) =>
    isObject(value) && isObject(value.compose) && composeTilesIdle(value.compose));
  if (!tiled) return;
  if (!writingTiming && !timingContextStillLive(dir, project, other, now)) return;
  const derived = replacedTiledTiming(dir, project, items, now);
  if (!writingTiming && derived) return;
  const source = sourceIdlePeriod(dir, project);
  for (const timing of writingTiming ? proposed : [recorded]) {
    const seconds = isObject(timing.value) ? timing.value.seconds : undefined;
    const loop = isObject(timing.value) ? timing.value.loop : undefined;
    if (seconds === source.duration && loop === true) continue;
    const remedy = derived ? 'Use the tiled composition citation in direction write.'
      : `Use seconds:${source.duration} and loop:true in the timing choice. ${POST_TIMING_REASK}`;
    refuse('POST_TIMING_TILED_MISMATCH', `${timing.path}: post_timing.seconds=${JSON.stringify(seconds) ?? 'missing'}, `
      + `post_timing.loop=${JSON.stringify(loop) ?? 'missing'}, source idle period=${source.duration} s (${source.path}), `
      + `tiled composition at ${tiled.path}. ${remedy}`);
  }
  if (writingTiming && registering && derived) {
    refuse('POST_TIMING_FIXED_BY_COMPOSITION', `${tiled.path}: the tiled composition fixes post_timing at ${source.duration} s with loop:true; use direction write with the recorded composition citation`);
  }
}

function timingContextStillLive(dir: string, project: JsonObject, item: Item, now: number): boolean {
  const choice = 'answer' in item.state ? item.state.answer.choice : undefined;
  if (!isObject(choice) || !isObject(choice.set)) return true;
  const { set } = optionFile(dir, choice.set);
  if (postOptionRigWasReplaced(dir, project, set, currentRigOptionContext(project, now, dir))) return false;
  const amendment = latestPostMotionAmendment(project, now);
  return !(amendment && postChoicePredatesAmendment(item, set, amendment)
    && recordedMotionAfterAmendment(dir, project, amendment, now));
}

export function offeredPostValues(set: JsonObject, path: string): PostChoiceValue[] {
  // These two post questions each have one applicable ask.
  const ask = asArray(set.asks)[0];
  return isObject(ask) ? asArray(ask.options).flatMap((option, index) => isObject(option) && option.kind === 'value'
    && option.fragment !== undefined ? [{ value: option.fragment, path: `${path}.asks[0].options[${index}].fragment` }] : []) : [];
}
