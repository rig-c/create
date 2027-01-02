import { asArray, isObject } from './check-context.ts';
import type { Json, JsonObject } from './templates.ts';

function objects(value: Json | undefined): JsonObject[] {
  return asArray(value).filter(isObject);
}

export function unwrapCompose(value: Json | undefined): JsonObject | undefined {
  if (!isObject(value)) return undefined;
  const raw = Object.hasOwn(value, 'compose')
    && !('canvas' in value || 'plates' in value || 'order' in value || 'character' in value || 'idle_tracks' in value)
    ? value.compose
    : value;
  return isObject(raw) ? raw : undefined;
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
