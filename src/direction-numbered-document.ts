/** The numbered direction document and adoption record can be checked without project I/O. */
import { createHash } from 'node:crypto';
import { asArray, isObject } from './job-publication-json.ts';
import { decodeRecordObject } from './record-json.ts';
import type { Json, JsonObject } from './templates.ts';

export const DIRECTION_SPEC = 'rig-create/direction@1';
export const DIRECTION_SCENE_SPEC = 'rig-create/direction@2';
export const DIRECTION_CONTRACT = 'rig-create/direction-contract@1';

export const directionHash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export const directionPath = (n: number): string => `evidence/direction/v${n}.json`;
export const objects = (v: Json | undefined): JsonObject[] => asArray(v).filter(isObject);
export const hex = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export function closed(v: unknown, required: string[], optional: string[] = []): v is JsonObject {
  const value = v as Json;
  return isObject(value) && required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}
export const positiveInt = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export class DirectionError extends Error {
  constructor(readonly code: string, readonly path: string, why: string,
    remedy = 'retain the source bytes, correct this record and retry direction check') {
    super(`${path}: ${why}; ${remedy}`);
  }
}
export function directionFail(code: string, path: string, why: string): never { throw new DirectionError(code, path, why); }

export function directionJson(bytes: Uint8Array, path: string): JsonObject {
  try { return decodeRecordObject(Buffer.from(bytes)); }
  catch { return directionFail('DIRECTION_SCHEMA', path, 'JSON object required'); }
}

export function directionContract(project: JsonObject, now: number): JsonObject | null {
  const value = project.direction_contract;
  if (value === undefined) return null;
  if (!closed(value, ['schema', 'adopted_at', 'grandfathered_posts']) || value.schema !== DIRECTION_CONTRACT
    || typeof value.adopted_at !== 'string' || !/Z$/.test(value.adopted_at)
    || !Array.isArray(value.grandfathered_posts)) {
    directionFail('DIRECTION_CONTRACT_INVALID', 'direction_contract', 'invalid explicit adoption');
  }
  const adoptedAt = Date.parse(value.adopted_at);
  if (!Number.isFinite(adoptedAt) || adoptedAt > now
    || value.grandfathered_posts.some((n, i, all) => !positiveInt(n) || i > 0 && Number(all[i - 1]) >= n)) {
    directionFail('DIRECTION_CONTRACT_INVALID', 'direction_contract', 'invalid explicit adoption');
  }
  for (const n of value.grandfathered_posts) {
    const matches = objects(project.versions).filter(v => v.n === n);
    const post = matches[0];
    if (matches.length !== 1 || post?.kind !== 'post' || typeof post.at !== 'string' || !(Date.parse(post.at) <= adoptedAt)) {
      directionFail('DIRECTION_CONTRACT_INVALID', 'direction_contract.grandfathered_posts', 'grandfathered posts must be existing pre-adoption posts');
    }
  }
  return value;
}

export function validateNumberedDirectionShape(doc: JsonObject, path: string): void {
  const bad = (why: string): never => directionFail('DIRECTION_SCHEMA', path, why);
  const scene = doc.schema === DIRECTION_SCENE_SPEC;
  if (!closed(doc, ['schema','rig','take','camera','timing','citations', ...(scene ? ['scene'] : [])]) || (!scene && doc.schema !== DIRECTION_SPEC)) bad('expected closed direction@1 or direction@2');
  if (scene && (!closed(doc.scene, ['n', 'path', 'sha256']) || !positiveInt(doc.scene.n) || typeof doc.scene.path !== 'string' || !hex(doc.scene.sha256))) bad('scene requires n, path and raw-byte sha256');
  if (!closed(doc.rig, ['version','model']) || !positiveInt(doc.rig.version) || !closed(doc.rig.model,['path','sha256']) || typeof doc.rig.model.path !== 'string' || !hex(doc.rig.model.sha256)) bad('rig needs version and model file binding');
  if (!closed(doc.take,['duration','loop']) || !finite(doc.take.duration) || doc.take.duration <= 0 || typeof doc.take.loop !== 'boolean') bad('take duration must be positive finite seconds and loop boolean');
  const duration = (doc.take as JsonObject).duration as number;
  for (const section of ['camera','timing'] as const) {
    const value = doc[section];
    if (!closed(value, section === 'camera' ? ['space','keys'] : ['keys']) || section === 'camera' && value.space !== 'rig-world-y-up' || !Array.isArray(value.keys) || value.keys.length < (section === 'camera' ? 1 : 2) || value.keys.length > 256) bad(`${section}: invalid space/keys count`);
    const keys = (value as JsonObject).keys as Json[];
    let previous = -Infinity;
    let source = -Infinity;
    for (const [i, key] of keys.entries()) {
      if (!closed(key, section === 'camera' ? ['time','box','easing'] : ['time','source_time','easing']) || !finite(key.time) || (key.easing !== 'linear' && key.easing !== 'hold' && key.easing !== 'smoothstep')) bad(`${section}.keys[${i}]: invalid typed key/easing`);
      const k = key as JsonObject;
      const t = k.time as number;
      if (t < 0 || t > duration || i === 0 && t !== 0 || section === 'timing' && i === keys.length - 1 && t !== duration) directionFail('DIRECTION_KEY_OUTSIDE_TAKE', `${path}.${section}.keys[${i}]`, 'keys must start at zero, stay inside take; timing ends at duration');
      if (t <= previous) directionFail('DIRECTION_TIME_NON_MONOTONIC', `${path}.${section}.keys[${i}]`, 'take times must strictly increase');
      previous = t;
      if (section === 'camera') {
        const box = k.box;
        if (!closed(box,['x','y','width','height']) || !Object.values(box).every(finite) || Number(box.width) <= 0 || Number(box.height) <= 0) bad('box needs finite x/y and positive width/height');
      } else {
        if (!finite(k.source_time) || k.source_time < 0) bad('source_time must be finite nonnegative seconds');
        if (Number(k.source_time) < source) directionFail('DIRECTION_TIME_NON_MONOTONIC', `${path}.timing.keys[${i}]`, 'source times cannot decrease');
        source = Number(k.source_time);
      }
    }
  }
}
