import { relative, resolve, sep } from 'node:path';
import { type FileBinding } from './parts-verdict.ts';
import type { Json, JsonObject } from './templates.ts';
import { nonempty, hex, joinMember, isObject } from './prepared-inputs-run.ts';

const asArray = (v: Json | undefined): Json[] => Array.isArray(v) ? v : [];

export const DERIVED_LAYERS_SOURCE_MISMATCH = 'DERIVED_LAYERS_SOURCE_MISMATCH';
type LayersExportSource =
  | ({ kind: 'psd' } & FileBinding)
  | ({ kind: 'wrapper' } & FileBinding)
  | { kind: 'invalid-psd' };

export function layersExportSource(bytes: Buffer): LayersExportSource | undefined {
  let manifest: Json;
  try { manifest = JSON.parse(bytes.toString('utf8')) as Json; } catch { return undefined; }
  if (!isObject(manifest) || !isObject(manifest.source)) return undefined;
  const source = manifest.source;
  if (!nonempty(source.path) || !hex(source.sha256)
      || source.sha256 !== source.sha256.toLowerCase() || !nonempty(source.parts_version)
      || source.command !== 'rig-parts layers --export') {
    if (source.format === 'psd') return { kind: 'invalid-psd' };
    return undefined;
  }
  if (source.format === 'psd') return { kind: 'psd', path: source.path, sha256: source.sha256 };
  // The wrapper receipt hashes its manifest. It carries no painting binding.
  if (source.format === 'wrapper-directory') return { kind: 'wrapper', path: joinMember(source.path, 'layers.json'), sha256: source.sha256 };
  if (source.format === 'layers.json') return { kind: 'wrapper', path: source.path, sha256: source.sha256 };
}

/** Read the PSD binding on a derived record, including runs written before producer receipts. */
export function authoredLayersSource(entry: JsonObject): FileBinding | undefined {
  if (entry.kind !== 'run' || (entry.source !== undefined && entry.sources !== undefined)) return;
  const sources = entry.sources === undefined ? [entry.source] : asArray(entry.sources);
  const source = sources[0];
  if (sources.length === 1 && isObject(source) && nonempty(source.path) && /\.psd$/i.test(source.path) && hex(source.sha256)) {
    return { path: source.path, sha256: source.sha256.toLowerCase() };
  }
}

export function registeredLayersPsdPath(dir: string, project: JsonObject, source: FileBinding): string | undefined {
  const path = relative(dir, resolve(dir, source.path)).split(sep).join('/');
  if (asArray(project.inputs).some(input => isObject(input) && input.path === path
    && hex(input.sha256) && input.sha256.toLowerCase() === source.sha256)) return path;
}

export function hasPsdHeader(bytes: Buffer): boolean {
  return bytes.length >= 26 && bytes.toString('ascii', 0, 4) === '8BPS' && bytes.readUInt16BE(4) === 1;
}
