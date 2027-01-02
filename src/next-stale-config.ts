// Resolve rig amendments, adopted configs and changes to the Parts assembly inputs.

import { assemblyConfigChanges } from '@rig-c/parts/assembly-reading';
import { collectAmendments } from './amend.ts';
import { readFileSync, withExternalCheckRead } from './check-reads.ts';
import { asArray, isObject } from './check-context.ts';
import { literalFile } from './choices-files.ts';
import { partsAssemblyManifest, sha256 } from './current.ts';
import type { NextMove } from './next-report.ts';
import { loadPartsSource, locateParts } from './parts-sections.ts';
import type { Json, JsonObject } from './templates.ts';
import { type ShellWord, DEFAULT_RIG_CONFIG, RIG_ROOT, RIG_STAGE, currentOutputMove, within } from './next-stale-output.ts';

function isPartsRigConfig(dir: string, path: string, bytes?: Buffer): boolean {
  try {
    const value: Json = JSON.parse((bytes ?? readFileSync(literalFile(dir, path))).toString('utf8'));
    if (!isObject(value)) return false;
    const partsDir = locateParts(dir);
    if (partsDir === null) return false;
    const parser = loadPartsSource(partsDir, 'src/config.ts') as { parseConfig?: (raw: JsonObject) => unknown };
    if (typeof parser.parseConfig !== 'function') return false;
    parser.parseConfig(value);
    return true;
  } catch {
    return false;
  }
}

/** Find the newest rigging amendment naming a rig config, including changes at the recorded rig time. */
export function amendedRigConfig(dir: string, project: JsonObject, rig?: JsonObject): string | undefined {
  return amendedRigConfigBinding(dir, project, rig)?.path;
}

export function amendedRigConfigBinding(dir: string, project: JsonObject, rig?: JsonObject): { path: string; sha256: string } | undefined {
  const rigAt = isObject(rig) ? Date.parse(String(rig.at)) : -Infinity;
  if (Number.isNaN(rigAt)) return undefined;
  const registered = isObject(rig) ? asArray(rig.built_from).find(isObject)?.path : undefined;
  const rawAmendments = asArray(project.amendments);
  const amendments = collectAmendments(project, [])
    .filter(amendment => amendment.stage === 'rigging' && rigAt <= amendment.at)
    .sort((a, b) => b.at - a.at || b.index - a.index);
  for (const amendment of amendments) {
    const raw = rawAmendments[amendment.index];
    for (const change of asArray(isObject(raw) ? raw.changes : undefined)) {
      if (!isObject(change) || typeof change.path !== 'string' || typeof change.sha256 !== 'string') continue;
      const { path, sha256 } = change;
      if (path === DEFAULT_RIG_CONFIG || path === registered || isPartsRigConfig(dir, path)) return { path, sha256 };
    }
  }
}

export function verifiedRigConfig(root: string, config: JsonObject | undefined, allowEditedBytes = false): { path: string; bytes: Buffer } | undefined {
  const path = config?.path;
  if (typeof path !== 'string' || /[\\:\0]/.test(path) || path.startsWith('-') || within(path, RIG_STAGE) || within(path, RIG_ROOT)) return;
  try {
    const bytes = readFileSync(literalFile(root, path));
    if ((allowEditedBytes || sha256(bytes) === config?.sha256) && isPartsRigConfig(root, path, bytes)) return { path, bytes };
  } catch { /* A replay config must be a literal, readable file. */ }
}

export function migratedConfigMove(dir: string, kind: 'parts' | 'rig', quote: ShellWord, node?: JsonObject,
  amendment?: { path: string; sha256: string }): NextMove {
  // Rig adoption copies only the registered config binding into built_from.
  // An amendment replaces both the adopted path and its digest.
  const binding = (kind === 'rig' ? amendment : undefined) ?? asArray(node?.built_from).find(isObject);
  const configured = binding?.path;
  const path = configured ?? DEFAULT_RIG_CONFIG;
  if (typeof path === 'string') {
    try {
      const bytes = readFileSync(literalFile(dir, path));
      if (!binding || sha256(bytes) === binding.sha256) return currentOutputMove(dir, kind, quote, path);
    } catch { /* Leave the build blocked until the operator supplies its config. */ }
  }
  const source = typeof configured === 'string' ? ` (${configured})` : '';
  const field = `current.${kind}`;
  return { role: 'agent', field, awaits: field, command: null,
    act: `RECORD_CONFIG_MISMATCH: ${field} has no readable matching build config${source}. Restore the registered config or obtain the producer config from the operator, then build and record the output with record ${kind} --from and --config.` };
}

export function rigInputAssemblyChanges(dir: string, parts: Json | undefined, config: string): string[] {
  if (!isObject(parts)) return [];
  const manifest = partsAssemblyManifest(dir, parts);
  if (manifest === undefined) return [];
  try {
    const file = literalFile(dir, config);
    return withExternalCheckRead(() => assemblyConfigChanges(file, manifest));
  } catch { return []; }
}
