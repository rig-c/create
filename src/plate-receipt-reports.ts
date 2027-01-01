import { resolve } from 'node:path';
import { checkPlateArtifactPath, hex, lowercaseHash, receiptArtifactPath, relativePath, verifyReceiptFiles, type ReceiptFile } from './plate-receipt-files.ts';
import type { Json, JsonObject } from './templates.ts';

export interface ReceiptReaders {
  readonly asArray: (value: Json | undefined) => Json[];
  readonly isObject: (value: Json | undefined) => value is JsonObject;
}

export const PLATE_SPEC = 'rig-parts-plate-receipt/1';
export const MATTE_RECEIPT_SPEC = 'rig-parts-matte-receipt/1';
export const EXTERNAL_RECEIPT_SPEC = 'rig-parts-external-receipt/1';
export const MASK_RECEIPT_SPECS = `${MATTE_RECEIPT_SPEC} or ${EXTERNAL_RECEIPT_SPEC}`;
export type MaskReceiptSpec = typeof MATTE_RECEIPT_SPEC | typeof EXTERNAL_RECEIPT_SPEC;
export const KNOWN_SPECS = [PLATE_SPEC, MATTE_RECEIPT_SPEC, EXTERNAL_RECEIPT_SPEC].join(' or ');

const PLATE_KEYS = ['spec', 'mode', 'painting', 'mask', 'model', 'params', 'graph', 'gpu'];
const MATTE_KEYS = ['spec', 'painting', 'model', 'params', 'graph', 'gpu', 'input_transform', 'input_sha256', 'raw_output', 'output'];
function orderedKeys(value: JsonObject, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key, index) => actual[index] === key);
}

export function verifyPlateReport({ asArray, isObject }: ReceiptReaders, dir: string, entry: JsonObject, base: string, report: JsonObject): void {
  const keys = [...PLATE_KEYS, ...(report.grid_transform === undefined ? [] : ['grid_transform']), 'output'];
  if (!orderedKeys(report, keys)) throw Error('published receipt key order required');
  const fileFields = [
    ['painting', ['path', 'sha256']],
    ['mask', ['source', 'from', 'path', 'sha256']],
    ['output', ['path', 'sha256']],
  ] as const;
  for (const [field, fields] of fileFields) {
    const record = report[field];
    if (!isObject(record) || !orderedKeys(record, fields)
      || !relativePath(record.path) || !hex(record.sha256)) {
      throw Error(`${field} needs the published path and sha256 fields`);
    }
  }
  const matches = (declared: JsonObject, recorded: JsonObject): boolean =>
    relativePath(recorded.path) && hex(recorded.sha256)
    && resolve(base, String(declared.path)) === resolve(dir, recorded.path)
    && String(declared.sha256).toLowerCase() === recorded.sha256.toLowerCase();
  const sources = entry.sources === undefined ? [entry.source] : asArray(entry.sources);
  const painting = report.painting as JsonObject;
  const mask = report.mask as JsonObject;
  const [first, second] = sources;
  const output = report.output as JsonObject;
  if (sources.length !== 2 || !isObject(first) || !isObject(second)
    || !(matches(painting, first) && matches(mask, second) || matches(painting, second) && matches(mask, first))
    || !matches(output, entry)) {
    throw Error('painting, uploaded mask and output must match the recorded source and result paths and hashes');
  }
  const paintingSource = matches(painting, first) ? first : second;
  const maskSource = paintingSource === first ? second : first;
  for (const [field, declared, recorded] of [
    ['painting', painting, paintingSource], ['mask', mask, maskSource], ['output', output, entry],
  ] as const) {
    const path = receiptArtifactPath(dir, base, String(declared.path));
    checkPlateArtifactPath(field, dir, path);
    if (recorded.path !== path) checkPlateArtifactPath(field, dir, String(recorded.path));
  }
}

/** Matte leaves pixel, graph and transform derivation with Parts. */
export function verifyMatteReport(readers: ReceiptReaders, dir: string, entry: JsonObject, base: string, report: JsonObject): void {
  const { isObject } = readers;
  if (!orderedKeys(report, MATTE_KEYS)
    || !isObject(report.model) || !isObject(report.params) || !isObject(report.graph)
    || typeof report.gpu !== 'string' || !report.gpu
    || (report.input_transform !== null && !isObject(report.input_transform))
    || !hex(report.input_sha256)) {
    throw Error(`complete ordered ${MATTE_RECEIPT_SPEC} fields required`);
  }
  const painting = report.painting;
  const raw = report.raw_output;
  const output = report.output;
  if (!isObject(painting) || !relativePath(painting.path) || !lowercaseHash(painting.sha256)) {
    throw Error('painting needs a receipt-relative path and lowercase sha256');
  }
  if (!matteArtifact(isObject, raw, 'model-mask.png') || !matteArtifact(isObject, output, 'mask.png')) {
    throw Error('raw_output and output need fixed paths model-mask.png and mask.png, lowercase sha256 and positive integer dimensions');
  }
  const paintingFile = { path: resolve(base, painting.path), sha256: painting.sha256 };
  const outputFile = { path: resolve(base, output.path), sha256: output.sha256 };
  const rawPath = resolve(base, raw.path);
  const recorded = preparedReceiptFiles(readers, dir, entry, paintingFile, outputFile);
  if (!recorded || paintingFile.path === rawPath) {
    throw Error('prepared-input needs the receipt painting as its only source and the receipt output as its distinct result, with matching paths and hashes');
  }
  verifyReceiptFiles(dir, [
    ['painting', receiptArtifactPath(dir, base, painting.path), paintingFile.sha256, recorded.sourcePath],
    ['raw_output', receiptArtifactPath(dir, base, raw.path), raw.sha256],
    ['output', receiptArtifactPath(dir, base, output.path), outputFile.sha256, recorded.outputPath],
  ]);
}

function matteArtifact(isObject: ReceiptReaders['isObject'], value: Json | undefined, path: string): value is ReceiptFile {
  return isObject(value) && value.path === path && lowercaseHash(value.sha256)
    && positiveGrid(value);
}

function matchesReceiptFile(dir: string, recorded: JsonObject, file: ReceiptFile): recorded is JsonObject & ReceiptFile {
  return relativePath(recorded.path) && resolve(dir, recorded.path) === file.path
    && hex(recorded.sha256) && recorded.sha256.toLowerCase() === file.sha256;
}

function preparedReceiptFiles({ asArray, isObject }: ReceiptReaders, dir: string, entry: JsonObject, painting: ReceiptFile, result: ReceiptFile) {
  const sources = entry.sources === undefined ? [entry.source] : asArray(entry.sources);
  const source = sources[0];
  if (entry.kind === 'prepared-input' && sources.length === 1 && isObject(source)
    && matchesReceiptFile(dir, source, painting) && matchesReceiptFile(dir, entry, result)
    && painting.path !== result.path) return { sourcePath: source.path, outputPath: entry.path };
}

function positiveGrid(value: JsonObject): boolean {
  return [value.width, value.height].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n > 0);
}

function hasKeys(isObject: ReceiptReaders['isObject'], value: Json | undefined, keys: string[]): value is JsonObject {
  return isObject(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function nonblank(value: Json | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function externalFile(isObject: ReceiptReaders['isObject'], value: Json | undefined): value is ReceiptFile {
  return hasKeys(isObject, value, ['path', 'sha256']) && relativePath(value.path) && nonblank(value.path)
    && !/^[A-Za-z]:/.test(value.path) && lowercaseHash(value.sha256);
}

/** External receipts bind the producer's measured grid without decoding either PNG. */
export function verifyExternalReport(readers: ReceiptReaders, dir: string, entry: JsonObject, base: string, report: JsonObject): void {
  if (report.kind !== 'mask') {
    throw Error(`${EXTERNAL_RECEIPT_SPEC} requires kind "mask"; accepted derived receipt specs are ${KNOWN_SPECS}`);
  }
  const { isObject } = readers;
  const { file, painting, grid, producer } = report;
  if (!hasKeys(isObject, report, ['spec', 'kind', 'file', 'painting', 'grid', 'producer'])
    || !externalFile(isObject, file) || !externalFile(isObject, painting) || !hasKeys(isObject, grid, ['width', 'height']) || !positiveGrid(grid)) {
    throw Error(`${EXTERNAL_RECEIPT_SPEC} requires receipt-relative file and painting paths with lowercase sha256 and a positive integer grid`);
  }
  if (!isObject(producer) || !nonblank(producer.tool)
    || (Object.hasOwn(producer, 'model') && !nonblank(producer.model))) {
    throw Error('producer requires a nonblank tool and an optional nonblank model');
  }
  const digests = ['checkpoint_sha256', 'graph_sha256', 'script_sha256'].filter(key => Object.hasOwn(producer, key));
  if (digests.length !== 1 || !lowercaseHash(producer[digests[0]!])
    || !Object.keys(producer).every(key => key === 'tool' || key === 'model' || key === digests[0])) {
    throw Error('producer requires exactly one lowercase SHA-256 in checkpoint_sha256, graph_sha256 or script_sha256 and no other fields');
  }
  const paintingFile = { path: resolve(base, painting.path), sha256: painting.sha256 };
  const maskFile = { path: resolve(base, file.path), sha256: file.sha256 };
  const recorded = preparedReceiptFiles(readers, dir, entry, paintingFile, maskFile);
  if (!recorded) {
    throw Error('prepared-input needs the receipt painting as its only source and the receipt mask as its distinct result, with matching paths and hashes');
  }
  verifyReceiptFiles(dir, [
    ['painting', receiptArtifactPath(dir, base, painting.path), paintingFile.sha256, recorded.sourcePath],
    ['file', receiptArtifactPath(dir, base, file.path), maskFile.sha256, recorded.outputPath],
  ]);
}
