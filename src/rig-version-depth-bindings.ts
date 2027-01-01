import { isDeepStrictEqual } from 'node:util';
import { depthSelectionLeftOut, readDepthJson } from './rig-version-depth-json.ts';
import type { Json, JsonObject } from './templates.ts';

const DEPTH_MAP_BINDING_SPEC = 'rig-parts-depth-map-binding/1';

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value: Json | undefined): Json[] {
  return Array.isArray(value) ? value : [];
}

function isSourceCrop(value: Json | undefined): boolean {
  if (!Array.isArray(value) || value.length !== 4) return false;
  const [left, top, right, bottom] = value;
  return typeof left === 'number' && Number.isSafeInteger(left) && left >= 0
    && typeof top === 'number' && Number.isSafeInteger(top) && top >= 0
    && typeof right === 'number' && Number.isSafeInteger(right) && right > left
    && typeof bottom === 'number' && Number.isSafeInteger(bottom) && bottom > top;
}

type ReadBytes = (dir: string, binding: Json | undefined, output?: boolean) => Buffer;
type Literal = (path: string) => boolean;

type ReadDeclaration = (binding: Json | undefined, spec: string, output?: boolean, parts?: boolean) => JsonObject;
type OutputBytes = (relative: string) => Buffer;

function digest(value: Json | undefined, field: string): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw Error(`${field}: expected producer SHA-256`);
  return value;
}

type NamedPart = JsonObject & { part: string };

function isNamedPart(value: Json): value is NamedPart {
  return isObject(value) && typeof value.part === 'string' && value.part !== '';
}

function namedRows(value: Json | undefined, label: string): NamedPart[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every(isNamedPart)) throw Error(`${label}: expected nonempty named parts[]`);
  const rows = value;
  if (new Set(rows.map(row => row.part)).size !== rows.length) throw Error(`${label}: duplicate part`);
  return rows;
}

function sourceList(raw: Json | undefined, label: string, literal: Literal): JsonObject[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.some(row => !isObject(row))) throw Error(`${label}: expected depth sources[]`);
  const rows = raw as JsonObject[];
  for (const row of rows) {
    digest(row.sha256, `${label}.sha256`);
    if (typeof row.from !== 'string' || !row.from || typeof row.image !== 'string' || !literal(row.image)
      || !isSourceCrop(row.crop)) throw Error(`${label}: invalid declared depth source`);
  }
  return rows;
}

function validateSheets(declarations: Json | undefined, parts: JsonObject[], outputBytes: OutputBytes, literal: Literal): JsonObject[] {
  const sheets = namedRows(declarations, 'rig sheets');
  for (const row of sheets) {
    const ref = row.depth;
    if (!isObject(ref) || typeof ref.image !== 'string' || !literal(ref.image) || ref.image.includes('/')
      || (ref.near !== 'white' && ref.near !== 'black') || typeof ref.zScale !== 'number' || !(ref.zScale > 0) || !Number.isFinite(ref.zScale)
      || !Array.isArray(row.size) || row.size.length !== 2 || row.size.some(v => typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1)) throw Error('invalid consumed sheet metadata');
    const sources = sourceList(ref.sources, 'rig sheet sources', literal);
    // Rig may pad/crop a sheet. Its declared source provenance must still match
    // an assembled part; comparing the padded sheet hash to apply's would be wrong.
    if (!parts.some(part => isObject(part.depth) && part.depth.near === ref.near && part.depth.zScale === ref.zScale
      && isDeepStrictEqual(sourceList(part.depth.sources, 'assembled sheet sources', literal), sources))) throw Error('rig sheet sources do not bind the retained assembled parts');
    outputBytes(`rig/images/${ref.image}`);
  }
  return sheets;
}

interface AppliedDepthEvidence {
  readonly hasInput: (binding: JsonObject) => boolean;
  readonly inputBytes: (binding: JsonObject) => Buffer;
  readonly read: ReadDeclaration;
  readonly packagedPartsSha256: Json | undefined;
  readonly mappedParts: JsonObject[];
  readonly sheets: JsonObject[];
  readonly outputBytes: OutputBytes;
  readonly literal: Literal;
  readonly sha: (bytes: Buffer) => string;
  readonly missingMapBinding: (part: string) => void;
}

function validateAppliedDepth(depth: JsonObject, evidence: AppliedDepthEvidence): void {
  const { hasInput, inputBytes, read, packagedPartsSha256, mappedParts, sheets, outputBytes, literal, sha, missingMapBinding } = evidence;
  const manifest = read(depth.manifest, 'rig-parts-depth-inputs/1');
  const report = read(depth.report, 'rig-parts-depth-report/1');
  for (const field of ['partsSha256', 'recipeSha256'] as const) {
    if (digest(report[field], `report.${field}`) !== digest(manifest[field], `manifest.${field}`)) throw Error(`producer ${field} declarations disagree`);
  }
  digest(report.rigConfigSha256, 'report.rigConfigSha256');
  if (digest(report.manifestSha256, 'report.manifestSha256') !== (depth.manifest as JsonObject).sha256) throw Error('producer report does not bind the retained prepare manifest');
  if (depth.source_parts !== undefined) {
    const binding = depth.source_parts;
    const sourceSha256 = depth.source_parts_applied === true
      ? packagedPartsSha256
      : manifest.partsSha256;
    if (!isObject(binding) || !hasInput(binding)
      || digest(binding.sha256, 'source parts') !== sourceSha256) throw Error('prepare manifest does not bind the retained source parts');
    inputBytes(binding);
  }
  const prepared = namedRows(manifest.parts, 'prepared parts');
  const applied = namedRows(report.parts, 'applied parts');
  const leftOut = report.selection === undefined ? [] : depthSelectionLeftOut(report.selection);
  if (leftOut.some(part => applied.some(row => row.part === part) || mappedParts.some(p => p.name === part && p.depth !== undefined))) throw Error('left-out part cannot be applied or retain a depth sheet');
  if (!isDeepStrictEqual(prepared.map(row => row.part).sort(), [...applied.map(row => row.part), ...leftOut].sort())) throw Error('prepare/apply part sets disagree');
  const bindings = depth.map_bindings === undefined ? [] : depth.map_bindings;
  const appliedNames = new Set(applied.map(row => row.part));
  const bindingsByPart = new Map<string, JsonObject>();
  if (!Array.isArray(bindings)) throw Error('expected unique map bindings for applied parts');
  for (const binding of bindings) {
    if (!isNamedPart(binding) || !appliedNames.has(binding.part) || bindingsByPart.has(binding.part)) {
      throw Error('expected unique map bindings for applied parts');
    }
    bindingsByPart.set(binding.part, binding);
  }
  for (const row of applied) {
    const input = prepared.find(p => p.part === row.part)!;
    const binding = bindingsByPart.get(row.part);
    if (binding === undefined) {
      missingMapBinding(row.part);
    } else {
      if (binding.spec !== DEPTH_MAP_BINDING_SPEC) throw Error('expected declared Parts map binding spec');
      const receipt = read(binding, DEPTH_MAP_BINDING_SPEC, false, false);
      if (!isDeepStrictEqual(Object.keys(receipt).sort(), ['inputSha256', 'mapSha256', 'part', 'spec'])
        || receipt.part !== row.part
        || digest(receipt.mapSha256, 'receipt.mapSha256') !== digest(row.mapSha256, 'report.mapSha256')
        || digest(receipt.inputSha256, 'receipt.inputSha256') !== digest(input.inputSha256, 'manifest.inputSha256')) throw Error('Parts map receipt disagrees with the applied map or prepared input');
    }
    const part = mappedParts.find(p => p.name === row.part);
    if (!part || !isObject(part.depth) || typeof part.name !== 'string' || !literal(part.name) || part.name.includes('/')
      || typeof part.depth.image !== 'string' || !literal(part.depth.image) || part.depth.image.includes('/')) throw Error('report part has no retained assembled depth declaration');
    const partDepth = part.depth;
    for (const field of ['sourceSha256', 'inputSha256'] as const) {
      if (digest(row[field], `report.${field}`) !== digest(input[field], `manifest.${field}`)) throw Error(`producer ${field} declarations disagree`);
    }
    if (digest(row.sourceSha256, 'report.sourceSha256') !== sha(outputBytes(`parts/${part.name}.png`))) throw Error('applied part art differs from the retained assembled part');
    if (digest(row.sheetSha256, 'report.sheetSha256') !== sha(outputBytes(`parts/${partDepth.image}`))) throw Error('applied sheet differs from the retained assembled sheet');
    const map = digest(row.mapSha256, 'report.mapSha256');
    const sources = sourceList(partDepth.sources, 'applied sheet sources', literal);
    if (!sources.some(source => source.sha256 === map && source.from === part.from)) throw Error('applied map hash is absent from the assembled depth sources');
    if (row.near !== partDepth.near || row.zScale !== partDepth.zScale) throw Error('applied depth units disagree with the assembled declaration');
    if (!sheets.some(sheet => isObject(sheet.depth) && isDeepStrictEqual(sheet.depth.sources, sources)
      && sheet.depth.near === partDepth.near && sheet.depth.zScale === partDepth.zScale)) throw Error('rig consumed no sheet from the reported applied part');
  }
}

/** Validate the producer declarations and their byte bindings without running the producer. */
export function validateDepthBindings(
  dir: string, version: JsonObject, record: JsonObject | undefined, depth: JsonObject,
  missingMapBinding: (part: string) => void, bytesAt: ReadBytes, literal: Literal, sha: (bytes: Buffer) => string,
): void {
  if (depth.route !== 'per-part' && depth.route !== 'per-layer') throw Error('expected per-part or per-layer route');
  if (depth.route === 'per-layer' && (depth.manifest !== undefined || depth.report !== undefined
    || depth.source_parts !== undefined || depth.source_parts_applied !== undefined || depth.map_bindings !== undefined)) {
    throw Error('per-part reports require the per-part route');
  }
  if (depth.source_parts_applied !== undefined && (typeof depth.source_parts_applied !== 'boolean' || depth.source_parts === undefined)) {
    throw Error('prepare manifest does not bind the retained source parts');
  }
  const inputs = asArray(record?.files).filter(isObject);
  const outputs = asArray(version.outputs).filter(isObject);
  const inInventory = (binding: JsonObject, inventory: JsonObject[]): boolean =>
    inventory.some(row => row.path === binding.path && row.sha256 === binding.sha256);
  const read = (binding: Json | undefined, spec: string, output = false, parts = true): JsonObject => {
    if (!isObject(binding) || !inInventory(binding, output ? outputs : inputs)) throw Error('depth file is absent from the retained inventory');
    const doc = readDepthJson(bytesAt(dir, binding, output));
    if (!isObject(doc) || doc.spec !== spec || parts && !Array.isArray(doc.parts)) throw Error(`expected ${spec}${parts ? ' with parts[]' : ''}`);
    return doc;
  };
  const outputRoot = `outputs/v${String(version.n)}/out`;
  const outputBytes = (relative: string): Buffer => {
    const path = `${outputRoot}/${relative}`;
    const binding = outputs.find(row => row.path === path);
    if (!binding) throw Error(`${path}: absent from retained outputs`);
    return bytesAt(dir, binding, true);
  };
  const parts = readDepthJson(outputBytes('parts.json'));
  if (!isObject(parts) || !Array.isArray(parts.parts)) throw Error('retained assembled parts.json has no parts[]');
  const mappedParts = parts.parts.filter((part): part is JsonObject => isObject(part) && typeof part.name === 'string' && part.name !== '');
  if (mappedParts.length !== parts.parts.length || new Set(mappedParts.map(part => part.name)).size !== mappedParts.length) {
    throw Error('retained assembled parts.json has invalid or duplicate part rows');
  }
  const sheets = validateSheets(read(depth.sheets, 'rig-parts-depth-sheets/1', true).parts, mappedParts, outputBytes, literal);
  if (depth.route === 'per-part') {
    validateAppliedDepth(depth, {
      hasInput: binding => inInventory(binding, inputs),
      inputBytes: binding => bytesAt(dir, binding),
      read,
      packagedPartsSha256: outputs.find(row => row.path === `${outputRoot}/parts.json`)?.sha256,
      mappedParts, sheets, outputBytes, literal, sha, missingMapBinding,
    });
  }
}
