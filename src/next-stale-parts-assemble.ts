import { accessSync, constants } from 'node:fs';
import { dirname, join } from 'node:path';
import { lstatSync, realpathSync } from './check-reads.ts';
import { asArray, isObject } from './check-context.ts';
import { PARTS_MANIFEST, currentPartsManifestHash, type AssemblyManifest } from './current-assembly.ts';
import { readBoundFileBytes } from './current-inventory.ts';
import type { JsonObject } from './templates.ts';
import { partsRecoveryJson } from './next-stale-parts-json.ts';

export function freshPartsStage(root: string, stage: string): string | undefined {
  try { accessSync(root, constants.W_OK | constants.X_OK); }
  catch { return 'Restore write access to the project root before rebuilding and recording Parts.'; }
  const out = join(root, dirname(stage));
  try {
    if (realpathSync(out) !== out || !lstatSync(out).isDirectory()) throw new Error('not a literal directory');
    accessSync(out, constants.W_OK | constants.X_OK);
  } catch {
    return `Restore write access to the literal ${dirname(stage)}/ directory before rebuilding Parts.`;
  }
  try {
    lstatSync(join(root, stage));
    return `Preserve the occupied ${stage} at an unused path before rebuilding.`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return `Verify that ${stage} is available as a fresh staging directory before rebuilding.`;
    }
  }
}

export function replayConfigPath(run: JsonObject, bindings: JsonObject[], consumed: string[]): string | undefined {
  if (!isObject(run.config)) return;
  const digest = run.config.sha256;
  const matches = bindings.filter(binding => binding.sha256 === digest && typeof binding.path === 'string');
  // A config and a producer input can share a digest. Exclude the exact producer
  // inputs resolved from built_from, including output-relative and wrapper paths.
  const candidates = matches.length > 1 ? matches.filter(binding => !consumed.includes(String(binding.path))) : matches;
  if (candidates.length === 1) return String(candidates[0]!.path);
}

export function boundAssemblyReading(root: string, node: JsonObject): AssemblyManifest | undefined {
  const bytes = readBoundFileBytes(root, PARTS_MANIFEST, currentPartsManifestHash(node));
  const manifest = bytes && partsRecoveryJson(bytes);
  if (manifest && isObject(manifest.assembly_config)) return manifest as unknown as AssemblyManifest;
}

export function verifyStagedCheckBytes(bytes: Buffer, checkPath: string): void {
  const checkJson = partsRecoveryJson(bytes);
  if (!checkJson) throw new Error(`${checkPath} must contain unambiguous UTF-8 JSON with finite numbers`);
  for (const row of asArray(checkJson.inputs).filter(isObject)) {
    const path = String(row.path);
    if (path.includes('\0') || Buffer.from(path).toString('utf8') !== path) {
      throw new Error(`${checkPath}.inputs names a nonliteral file ${JSON.stringify(path)}`);
    }
  }
}
