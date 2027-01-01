import { posix } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import type { Json, JsonObject } from './templates.ts';

export const SCENE_SPEC = 'rig-create/scene@1';
export const CURRENT_SCENE_SPEC = 'rig-create/scene@2';
export const CURRENT_SCENE_PATH = 'specs/direction/scene.json';
export const scenePath = (n: number): string => `evidence/scene/s${n}.json`;
const positive = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
export const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

export const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const objects = (value: Json | undefined): JsonObject[] => Array.isArray(value) ? value.filter(isObject) : [];
export const hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function closed(value: unknown, required: string[], optional: string[] = []): value is JsonObject {
  return isObject(value) && required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

function fileText(value: unknown): value is string {
  return text(value) && !value.includes('\0') && Buffer.from(value).toString('utf8') === value;
}
export function pathShape(value: unknown): value is string {
  return fileText(value) && !value.includes('\\') && !/^[A-Za-z]:/.test(value)
    && value.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}
export const sceneBinding = (value: unknown): value is JsonObject => closed(value, ['path', 'sha256']) && pathShape(value.path) && hex(value.sha256);

/** Resolve the single character's Parts build path relative to the authored scene. */
export function partsSceneBuildPath(scenePath: string, scene: JsonObject): string | undefined {
  const characters = Array.isArray(scene.characters) ? scene.characters : [];
  const [character] = characters;
  if (!pathShape(scenePath) || scene.spec !== 'spine-parts-scene/1' || characters.length !== 1 || !isObject(character)
    || !fileText(character.build) || posix.isAbsolute(character.build) || /[\\:]/.test(character.build)) return;
  const path = posix.join(posix.dirname(scenePath), character.build).replace(/\/$/, '');
  if (pathShape(path)) return path;
}

export class SceneError extends Error {
  constructor(
    readonly code: string,
    readonly path: string,
    why: string,
    remedy = 'restore the retained sources and record a new scene with scene write',
  ) {
    super(`${path}: ${why}; ${remedy}`);
  }
}
export function sceneFail(code: string, path: string, why: string, remedy?: string): never { throw new SceneError(code, path, why, remedy); }

export const sceneAuthor = (value: unknown): value is string =>
  value === 'agent' || (text(value) && value.trim().toLowerCase() !== 'agent');

export function sceneEntries(project: JsonObject): JsonObject[] {
  if (project.scenes === undefined) return [];
  if (!Array.isArray(project.scenes)) sceneFail('SCENE_MALFORMED', 'scenes', 'expected an append-only array');
  for (const [index, entry] of project.scenes.entries()) {
    if (!closed(entry, ['n', 'path', 'sha256', 'at', 'by']) || entry.n !== index + 1 || !positive(entry.n)
      || entry.path !== scenePath(entry.n) || !hex(entry.sha256) || !text(entry.at) || !/Z$/.test(entry.at) || !Number.isFinite(Date.parse(entry.at)) || !sceneAuthor(entry.by)) {
      sceneFail('SCENE_MALFORMED', `scenes[${index}]`, 'expected consecutive n, immutable scene path, sha256, UTC at and by ("agent" or a human identifier)');
    }
  }
  return project.scenes as JsonObject[];
}
export function currentScene(project: JsonObject, at = Infinity): JsonObject | undefined {
  return sceneEntries(project).filter(entry => Date.parse(String(entry.at)) <= at).at(-1);
}
export function sceneReference(entry: JsonObject): JsonObject { return { n: entry.n!, path: entry.path!, sha256: entry.sha256! }; }

type Box = JsonObject & { x: number; y: number; width: number; height: number };
function boxShape(value: unknown): value is Box {
  return closed(value, ['x', 'y', 'width', 'height'])
    && typeof value.x === 'number' && typeof value.y === 'number'
    && typeof value.width === 'number' && typeof value.height === 'number';
}
export function finiteBox(value: unknown): value is Box {
  return boxShape(value) && value.width > 0 && value.height > 0
    && Number.isFinite(value.x + value.width) && Number.isFinite(value.y + value.height);
}

export function sceneCitation(value: unknown): value is JsonObject {
  return ((closed(value, ['guide', 'asks', 'quote']) && text(value.quote))
    || (closed(value, ['guide', 'asks', 'delegated']) && value.delegated === true))
    && value.guide === 'post_composition' && equal(value.asks, ['post_composition']);
}

function strings(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  for (const item of value) if (typeof item !== 'string') return false;
  return true;
}

export function validateSceneShape(doc: JsonObject, path = 'scene'): void {
  const bad = (why: string): never => sceneFail('SCENE_MALFORMED', path, why);
  if (!closed(doc, ['schema', 'n', 'rig', 'frame', 'plates', 'layers']) || doc.schema !== SCENE_SPEC || !positive(doc.n)) bad('expected closed scene@1 and positive n');
  const rig = doc.rig;
  if (!closed(rig, ['version', 'acceptance', 'model', 'animation']) || !positive(rig.version) || !sceneBinding(rig.model)
    || !closed(rig.animation, ['name'], ['frames']) || !text(rig.animation.name) || rig.animation.frames !== undefined && !sceneBinding(rig.animation.frames)) bad('rig needs version, model, animation name and optional frames binding');
  const acceptance = (rig as JsonObject).acceptance;
  if (!closed(acceptance, ['signoff', 'verdict', 'review_package']) || !closed(acceptance.signoff, ['stage', 'checkpoint', 'at'])
    || acceptance.signoff.stage !== 'rig-review' || acceptance.signoff.checkpoint !== null || !text(acceptance.signoff.at) || !Number.isFinite(Date.parse(acceptance.signoff.at))
    || !text(acceptance.verdict) || !/^versions\[\d+\]\.verdicts\[\d+\]$/.test(acceptance.verdict)
    || !closed(acceptance.review_package, ['path', 'sha256']) || !text(acceptance.review_package.path) || !hex(acceptance.review_package.sha256)) bad('acceptance needs the exact rig-review signoff identity, verdict and review-package target');
  validateSceneSurface(doc, bad);
}

export function validateSceneSurface(doc: JsonObject, bad: (why: string) => never): void {
  if (!closed(doc.frame, ['space', 'stage']) || doc.frame.space !== 'rig-world-y-up' || !boxShape(doc.frame.stage)) bad('frame needs rig-world-y-up and a stage box');
  if (!Array.isArray(doc.plates) || !strings(doc.layers)) bad('plates and layers must be arrays');
  for (const [index, plate] of (doc.plates as Json[]).entries()) {
    if (!closed(plate, ['role', 'path', 'sha256', 'width', 'height', 'rect', 'registered'], ['citation'])
      || (plate.role !== 'background' && plate.role !== 'foreground') || !pathShape(plate.path) || !hex(plate.sha256)
      || !positive(plate.width) || !positive(plate.height) || !boxShape(plate.rect)
      || !closed(plate.registered, ['kind', 'ref']) || (plate.registered.kind !== 'input' && plate.registered.kind !== 'derived') || !text(plate.registered.ref)) bad(`plates[${index}] has unknown keys or invalid fields`);
    const citation = (plate as JsonObject).citation;
    if (citation !== undefined) {
      if (!isObject(citation) || Object.keys(citation).some(key => !['guide', 'asks', 'quote', 'delegated'].includes(key))
        || citation.guide !== undefined && typeof citation.guide !== 'string' || citation.asks !== undefined && !strings(citation.asks)
        || citation.quote !== undefined && typeof citation.quote !== 'string' || citation.delegated !== undefined && typeof citation.delegated !== 'boolean') bad(`plates[${index}].citation has unknown keys or wrong type`);
    }
  }
}

export function sceneStage(model: JsonObject, path: string): JsonObject {
  if (model.stage === null || model.stage === undefined) sceneFail('SCENE_STAGE_MISSING', path, 'compile a model with a stage box');
  if (!finiteBox(model.stage)) sceneFail('SCENE_MALFORMED', `${path}.stage`, 'the model stage must be a finite positive box');
  return model.stage;
}
