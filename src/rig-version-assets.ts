import { createHash } from 'node:crypto';
import { readFileSync } from './check-reads.ts';
import { literalFile } from './choices-files.ts';
import { configInputReferences } from './config-inputs.ts';
import { isObject } from './review-versions.ts';
import { pointerValue, setPointerValue, type NormalizedAdapterRow } from './rig-version-assets-adapter.ts';
import { absolute, isPathString, literal, isValidAdaptedTarget } from './rig-version-assets-paths.ts';
import { collectDeclaredConfigAssets, type AssetRefSpec } from './rig-version-assets-refs.ts';
import { structurePathIsIgnored } from './structure-bound-paths.ts';
import type { Json, JsonObject } from './templates.ts';

export { checkPortable, parsePathAdapter, pointerValue, setPointerValue, type NormalizedAdapterRow } from './rig-version-assets-adapter.ts';
export { absolute, literal, isValidAdaptedTarget } from './rig-version-assets-paths.ts';
export { collectRequirementsAssetRefs, requirementsAssetTarget } from './rig-version-assets-refs.ts';

export const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

export function bytesAt(dir: string, binding: Json | undefined, output = false): Buffer {
  if (!isObject(binding) || !Object.hasOwn(binding, 'path') || !Object.hasOwn(binding, 'sha256')
    || typeof binding.path !== 'string' || !literal(binding.path)
    || typeof binding.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(binding.sha256)) throw Error('expected literal retained path and sha256');
  const file = literalFile(dir, binding.path);
  if (!output && structurePathIsIgnored(dir, binding.path)) throw Error('evidence is under an ignored root');
  const bytes = readFileSync(file);
  if (sha(bytes) !== binding.sha256) throw Error(`${binding.path} bytes changed`);
  return bytes;
}

function configAdapterMatches(config: JsonObject, ref: AssetRefSpec, before: string): boolean {
  return ref.value === before || /^assemble\.edited_parts\.receipts\.\d+\.file$/.test(ref.dotPath)
    && pointerValue(config, ref.pointer) === before;
}

function adaptConfigReference(config: JsonObject, refs: AssetRefSpec[], pointer: string, value: string): void {
  const ref = refs.find(entry => entry.pointer === pointer);
  // The producer setter also rebases shared directories and sibling receipt names.
  if (ref?.set) ref.set(value);
  else setPointerValue(config, pointer, value);
}

export function collectConfigAssetRefs(dir: string, config: JsonObject, strict = true): AssetRefSpec[] {
  return collectDeclaredConfigAssets(config, configInputReferences(dir, config), strict);
}

export function replayConfigAdapter(
  dir: string, config: JsonObject, refs: AssetRefSpec[], adapterRows: NormalizedAdapterRow[],
  pointerFormat: boolean, invalid: (why: string) => never,
): JsonObject {
  const expectedConfig = structuredClone(config);
  const expectedConfigRefs = collectConfigAssetRefs(dir, expectedConfig, pointerFormat);
  const adaptedConfigPointers = new Set<string>();
  for (const row of adapterRows.filter(r => r.doc === 'config')) {
    if (row.kind === 'legacy-abs') {
      const currentVal = row.pointer ? pointerValue(config, row.pointer) : undefined;
      if (row.pointer && typeof currentVal === 'string' && absolute(currentVal) && currentVal === row.originalString) {
        if (!row.sourcePath || !absolute(row.sourcePath) || !isPathString(row.sourcePath) || !isValidAdaptedTarget(row.adaptedString)) {
          invalid(`config ${row.pointer}: invalid legacy adapter`);
        }
        setPointerValue(expectedConfig, row.pointer, row.adaptedString);
        adaptedConfigPointers.add(row.pointer);
      }
      continue;
    }
    const ref = refs.find(r => r.pointer === row.pointer);
    if (!ref || !configAdapterMatches(config, ref, row.originalString)) {
      invalid(`config ${row.pointer}: adapter does not match config-source`);
    }
    adaptedConfigPointers.add(row.pointer);
    adaptConfigReference(expectedConfig, expectedConfigRefs, row.pointer, row.adaptedString);
  }
  if (!pointerFormat) {
    for (const ref of refs) {
      if (adaptedConfigPointers.has(ref.pointer)) continue;
      if (/^assemble\.take\.\d+\.(?:run_dir|st_input)$|^assemble\.editor_receipts\.receipts\.\d+\.file$/.test(ref.dotPath)
        && !absolute(ref.value)) {
        const target = ref.autoRelocate ? `inputs/${ref.dotPath.replaceAll('.', '/')}` : ref.value;
        setPointerValue(expectedConfig, ref.pointer, target);
      }
    }
  }
  return expectedConfig;
}
