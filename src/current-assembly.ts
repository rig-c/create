import { assemblyConfigChanges } from '@rig-c/parts/assembly-reading';
import { readPartsManifest, type PartsFile } from '@rig-c/parts/src/parts.ts';
import { join } from 'node:path';
import { readFileSync, withExternalCheckRead } from './check-reads.ts';
import { asArray, isObject } from './check-context.ts';
import type { Json, JsonObject } from './templates.ts';
import {
  type CurrentKind, type FileBinding, sha256, currentRecordHash, hex64, literal, builtFromNameAllowed,
  upstreamKind, hashStaleWhy, regularProjectFile, readBoundFileBytes,
} from './current-inventory.ts';

export const PARTS_MANIFEST = 'outputs/parts/rig/parts.json';
export type AssemblyManifest = Parameters<typeof assemblyConfigChanges>[1];

/** The canonical parts manifest's hash in an output inventory, including before a staged tree is installed. */
export function currentPartsManifestHash(node: JsonObject): string | undefined {
  const file = asArray(node.files).filter(isObject).find(entry => entry.path === PARTS_MANIFEST);
  return hex64(file?.sha256) ? file.sha256 : undefined;
}

export function supersededByPartsReplacement(parts: Json | undefined, kind: CurrentKind, node: JsonObject): boolean {
  const replacement = isObject(parts) && isObject(parts.replacement) ? parts.replacement : undefined;
  const superseded = isObject(replacement?.superseded) ? replacement.superseded : undefined;
  const digest = superseded?.[kind];
  return typeof digest === 'string' && digest === currentRecordHash(node);
}

/** Source records in chronological order, ending with the live Parts record. */
export function partsReplacementChain(node: JsonObject): JsonObject[] {
  const chain = [node];
  let source = node;
  while (isObject(source.replacement) && isObject(source.replacement.previous)) {
    source = source.replacement.previous;
    chain.push(source);
  }
  return chain.reverse();
}

/** Older replacements have no own rows. Read their inputs without changing record identity. */
export function partsUpstreamBindings(chain: JsonObject[]): JsonObject[] {
  const outputs = new Set<string>();
  const inputs = new Map<string, JsonObject>();
  for (const node of chain) {
    for (const row of asArray(node.files).filter(isObject)) {
      if (typeof row.path === 'string') outputs.add(row.path);
    }
    if (isObject(node.replacement) && typeof node.replacement.source === 'string') outputs.add(node.replacement.source);
    for (const row of asArray(node.built_from).filter(isObject)) {
      if (literal(row.path) && hex64(row.sha256) && builtFromNameAllowed(row.path)
        && upstreamKind(row.path) !== 'parts' && !inputs.has(row.path)) inputs.set(row.path, row);
    }
  }
  return [...inputs.values()].filter(row => !outputs.has(String(row.path)));
}

export function producerOutputMatches(run: JsonObject, relativePath: string, digest: string): boolean {
  return asArray(run.outputs).some(row => isObject(row) && row.path === relativePath && row.sha256 === digest);
}

export function boundPartsManifest(dir: string, binding: FileBinding): PartsFile | undefined {
  if (!readBoundFileBytes(dir, binding.path, binding.sha256)) return;
  try {
    const manifest = withExternalCheckRead(() => readPartsManifest(join(dir, binding.path)));
    if (readBoundFileBytes(dir, binding.path, binding.sha256)) return manifest;
  } catch { /* Only readable, producer-valid manifests can establish changed membership. */ }
}

/** The recorded parts.json's assembly reading; undefined (whole-file hash) unless its bytes match the `files[]` entry recorded for it. */
export function partsAssemblyManifest(dir: string, node: JsonObject): AssemblyManifest | undefined {
  try {
    const file = regularProjectFile(dir, PARTS_MANIFEST);
    if (!file) return undefined;
    const bytes = readFileSync(file);
    if (sha256(bytes) !== currentPartsManifestHash(node)) return undefined;
    const parsed = JSON.parse(bytes.toString('utf8')) as Json;
    if (!isObject(parsed) || parsed.assembly_config === undefined) return undefined;
    return parsed as unknown as AssemblyManifest;
  } catch { return undefined; }
}

export function partsConfigStaleWhy(dir: string, binding: JsonObject, manifest: AssemblyManifest | undefined): string | undefined {
  // Legacy parts.json has no assembly_config, where assemblyConfigChanges returns []; keep whole-file sha256 there.
  if (manifest === undefined) return hashStaleWhy(dir, binding);
  const path = String(binding.path);
  const file = regularProjectFile(dir, path);
  if (!file) return `${path} is missing`;
  try { readFileSync(file); } catch { return `${path} is missing`; }
  try {
    const changes = withExternalCheckRead(() => assemblyConfigChanges(file, manifest));
    return changes.length === 0 ? undefined : `${path} assembly config changed (${changes.join(', ')})`;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return `${path} is unreadable (${detail})`;
  }
}

/** Whether the proposed rig config preserves the producer-stamped assembly settings. */
export function matchesCurrentPartsAssembly(dir: string, node: JsonObject, config: string): boolean {
  const manifest = partsAssemblyManifest(dir, node);
  return manifest !== undefined && partsConfigStaleWhy(dir, { path: config }, manifest) === undefined;
}
