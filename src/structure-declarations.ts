import { isDeepStrictEqual } from 'node:util';
import { parseEvidenceJson } from './evidence-json.ts';
import { refuse } from './refusal.ts';
import { currentPartsBytes, type Binding } from './structure-files.ts';
import type { Json, JsonObject } from './templates.ts';

/** Human-approved structure declarations, without applying producer patches or measuring meshes. */
export const STRUCTURE_SCHEMA = 'rig-create/structure-decisions@0';

function object(value: Json | undefined): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function currentStructureObject(dir: string, binding: Binding): JsonObject {
  const value = parseEvidenceJson(currentPartsBytes(dir, binding));
  if (!object(value)) throw Error(`${binding.path}: expected an object`);
  return value;
}

export function currentSnapshot(dir: string, binding: Binding): JsonObject {
  const snapshot = currentStructureObject(dir, binding);
  if (snapshot.schema !== STRUCTURE_SCHEMA || Object.keys(snapshot).length !== 5 || !object(snapshot.target)
    || !object(snapshot.run) || !object(snapshot.config) || !Array.isArray(snapshot.entries)) {
    throw Error('expected a current parts structure snapshot');
  }
  conflictingEntry(snapshot.entries, undefined);
  return snapshot;
}

export function meshEntries(config: Binding, configValue: JsonObject): JsonObject[] {
  const meshes = configValue.meshes;
  if (meshes !== undefined && (!object(meshes) || Object.hasOwn(meshes, ''))) {
    refuse('STRUCTURE_DECISIONS_INVALID', `${config.path}.meshes: expected an object of named mesh declarations. Record a valid producer config and retain its structure snapshot.`);
  }
  return Object.entries(meshes ?? {}).map(([part, value]) => ({
    path: `/meshes/${part.replaceAll('~', '~0').replaceAll('/', '~1')}`, value,
  }));
}

function declaration(config: JsonObject, path: string): Json | undefined {
  const part = path.slice('/meshes/'.length).replaceAll('~1', '/').replaceAll('~0', '~');
  return object(config.meshes) && Object.hasOwn(config.meshes, part) ? config.meshes[part] : undefined;
}

/** A missing historical config still requires distinct, complete JSON pointers. */
export function conflictingEntry(entries: Json[], config: JsonObject | undefined): string | undefined {
  const seen = new Set<string>();
  for (const raw of entries) {
    if (!object(raw) || typeof raw.path !== 'string' || !/^\/meshes\/(?:[^~/]|~[01])+$/.test(raw.path)
      || seen.has(raw.path) || !Object.hasOwn(raw, 'value')) throw Error('entries require distinct complete /meshes/<part> declarations');
    seen.add(raw.path);
    if (config !== undefined && !isDeepStrictEqual(declaration(config, raw.path), raw.value)) return raw.path;
  }
}

/** Snapshot order is retained; null denotes a declaration absent from the version. */
export function structureDelta(snapshot: JsonObject, config: JsonObject): JsonObject[] {
  if (!Array.isArray(snapshot.entries)) return [];
  return snapshot.entries.flatMap(entry => {
    if (!object(entry) || typeof entry.path !== 'string') return [];
    const value = declaration(config, entry.path);
    return isDeepStrictEqual(value, entry.value) ? [] : [{ entry: entry.path, snapshot: entry.value!, version: value ?? null }];
  });
}
