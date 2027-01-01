import { closed, finiteBox, hex, isObject, objects, pathShape, sceneBinding, sceneFail } from './scene-shape.ts';
import type { JsonObject } from './templates.ts';

/** Prepared-input receipts may fan in. Every branch terminates at a registered input. */
function sameFile(entry: JsonObject, binding: JsonObject): boolean { return entry.path === binding.path && entry.sha256 === binding.sha256; }
function receiptChain(project: JsonObject, entry: JsonObject, visiting: Set<JsonObject>): boolean {
  if (entry.kind !== 'prepared-input' || !pathShape(entry.path) || !hex(entry.sha256) || visiting.has(entry)) return false;
  const sources = entry.sources === undefined ? [entry.source] : entry.sources;
  if (!Array.isArray(sources) || !sources.length) return false;
  const next = new Set([...visiting, entry]);
  for (const source of sources) {
    if (!sceneBinding(source)) return false;
    if (objects(project.inputs).some(input => sameFile(input, source))) continue;
    if (!objects(project.derived).some(parent => sameFile(parent, source) && receiptChain(project, parent, next))) return false;
  }
  return true;
}

export function plateRegistration(project: JsonObject, binding: JsonObject): JsonObject | null {
  if (!pathShape(binding.path) || !hex(binding.sha256)) return null;
  const input = Array.isArray(project.inputs)
    ? project.inputs.findIndex(entry => isObject(entry) && sameFile(entry, binding)) : -1;
  if (input >= 0) return { kind: 'input', ref: `inputs[${input}]` };
  const derived = Array.isArray(project.derived)
    ? project.derived.findIndex(entry => isObject(entry) && sameFile(entry, binding) && receiptChain(project, entry, new Set())) : -1;
  return derived < 0 ? null : { kind: 'derived', ref: `derived[${derived}]` };
}

/** Resolve the cited record without substituting another registration for the same file. */
export function plateRecord(project: JsonObject, plate: JsonObject) {
  const registration = plate.registered;
  if (!closed(registration, ['kind', 'ref']) || typeof registration.ref !== 'string') return;
  const match = /^(inputs|derived)\[(\d+)\]$/.exec(registration.ref);
  if (!match || registration.kind !== (match[1] === 'inputs' ? 'input' : 'derived')) return;
  const list = project[match[1]!];
  const entry = Array.isArray(list) ? list[Number(match[2])] : undefined;
  if (!isObject(entry) || !sameFile(entry, plate)) return;
  return { entry, kind: registration.kind, ref: registration.ref };
}

export function pngDimensions(bytes: Buffer, path: string): { width: number; height: number } {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || bytes.readUInt32BE(8) !== 13 || bytes.readUInt32BE(12) !== 0x49484452 /* IHDR */
    || bytes.readInt32BE(16) <= 0 || bytes.readInt32BE(20) <= 0) sceneFail('SCENE_PLATE_DIMENSIONS', path, 'retain a PNG with a valid IHDR');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

export function validatePlate(project: JsonObject, plate: JsonObject, path: string, bytes: Buffer): void {
  const size = pngDimensions(bytes, String(plate.path));
  if (size.width !== plate.width || size.height !== plate.height) sceneFail('SCENE_PLATE_DIMENSIONS', path, 'declared dimensions must equal PNG IHDR dimensions');
  const rect = plate.rect;
  if (!finiteBox(rect)) sceneFail('SCENE_PLACEMENT_INVALID', `${path}.rect`, 'use a finite positive box and uniform scale within relative 1e-9');
  const a = rect.width * size.height;
  const b = rect.height * size.width;
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) > 1e-9 * Math.max(Math.abs(a), Math.abs(b))) {
    sceneFail('SCENE_PLACEMENT_INVALID', `${path}.rect`, 'use a finite positive box and uniform scale within relative 1e-9');
  }
  const record = plateRecord(project, plate);
  if (!record || record.kind === 'derived' && !receiptChain(project, record.entry, new Set())) {
    sceneFail('SCENE_PLATE_UNREGISTERED', `${path}.registered`, 'register this exact path and sha256 as an input or a complete prepared-input receipt chain');
  }
}
