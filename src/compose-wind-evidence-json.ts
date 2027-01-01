import { isObject } from './job-publication-json.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import type { Json, JsonObject } from './templates.ts';

export const WITH_IDLE = 'scene.characters[0].with_idle';

export function decodeWindJson(bytes: Buffer, path: string, preserveBom = false): Json {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: preserveBom }).decode(bytes);
  const parsed: Json = JSON.parse(text);
  try { checkNoDuplicateKeys(text); }
  catch { throw Error(`${path}: retain one value per JSON key`); }
  return parsed;
}

export function eligibleWindClips(scene: JsonObject, noPair: (path: string) => boolean, scaleRefused: boolean): string[] {
  if (scene.spec !== 'spine-parts-scene/1' || !Array.isArray(scene.characters) || scene.characters.length !== 1
    || !isObject(scene.characters[0])) return [];
  const { with_idle: declarations, scale = 1 } = scene.characters[0];
  if (!isObject(declarations)) return [];
  const scaled = scaleRefused && typeof scale === 'number' && Number.isFinite(scale) && scale > 0 && scale !== 1;
  return Object.entries(declarations).flatMap(([clip, count]) =>
    typeof count === 'number' && Number.isSafeInteger(count) && count > 0
      && (scaled || noPair(`${WITH_IDLE}[${JSON.stringify(clip)}]`)) ? [clip] : []);
}

/** Only historical .compose.txt citations can use the old console evidence. */
export function legacyEligibleWindRefusalClips(scene: JsonObject, stdout: string): string[] {
  const lines = stdout.split(/\r?\n/);
  const scalePrefix = `[compose]   FAIL  SCENE_SCALE_EXACT: ${WITH_IDLE} — `;
  return eligibleWindClips(scene, path => {
    const prefix = `[compose]   FAIL  SCENE_WITH_IDLE_DURATION: ${path} — `;
    return lines.some(line => line.startsWith(prefix) && line.slice(prefix.length).includes('No pair within'));
  }, lines.some(line => line.startsWith(scalePrefix) && line.length > scalePrefix.length));
}
