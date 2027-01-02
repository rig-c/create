import { RETAINED_COMPOSE_REFUSAL_SUFFIX } from './compose-refusal-suffix.ts';
import { characterOf, composeOf, windOptions } from './compose-wind-values.ts';
import { isObject } from './job-publication-json.ts';
import { sceneBinding } from './scene-shape.ts';
import type { Json, JsonObject } from './templates.ts';

export const WIND_EVIDENCE_ROOT = 'evidence/wind/';

export function windRefusalCitation(value: Json | undefined) {
  if (isObject(value) && Object.keys(value).length === 2 && sceneBinding(value.scene) && sceneBinding(value.compose)) {
    return { scene: value.scene, compose: value.compose };
  }
}

export function windRefusalOriginalScene(scene: JsonObject, modelSha256: string): string | undefined {
  const prefix = `${WIND_EVIDENCE_ROOT}${modelSha256}/${String(scene.sha256)}/`;
  const path = String(scene.path);
  if (path.startsWith(prefix) && path.endsWith('.scene.json')) return path.slice(prefix.length, -'.scene.json'.length);
}

export function matchingWindRefusalCompose(scene: JsonObject, compose: JsonObject, original: string): boolean {
  const stem = String(scene.path).slice(0, -'.scene.json'.length);
  return sceneBinding({ path: original, sha256: scene.sha256 })
    && (compose.path === `${stem}${RETAINED_COMPOSE_REFUSAL_SUFFIX}` || compose.path === `${stem}.compose.txt`);
}

/** Read sealed citations without requiring the historical rig or its generated outputs on disk. */
export function optionSetWindRefusalBindings(set: JsonObject): JsonObject[] {
  return windOptions(set).flatMap(option => {
    const character = characterOf(composeOf(option.fragment));
    const refusals = character?.with_idle_refused;
    const declarations = character?.with_idle;
    if (!isObject(refusals) || !isObject(declarations)) return [];
    return Object.entries(refusals).flatMap(([clip, value]) => {
      const citation = windRefusalCitation(value);
      if (!citation || !Object.hasOwn(declarations, clip) || declarations[clip] !== false) return [];
      const { scene, compose } = citation;
      const [model] = String(scene.path).slice(WIND_EVIDENCE_ROOT.length).split('/');
      if (!model || !/^[a-f0-9]{64}$/.test(model)) return [];
      const original = windRefusalOriginalScene(scene, model);
      return original && matchingWindRefusalCompose(scene, compose, original) ? [scene, compose] : [];
    });
  });
}
