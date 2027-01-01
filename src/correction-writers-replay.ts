/** Match a read-only replay to the complete prefix of its retained revision chain. */
import { dirname, isAbsolute, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { asArray, isObject } from './review-versions.ts';
import { lstatSync } from './check-reads.ts';
import { meshDeltaArtifact } from './correction-writers-mesh.ts';
import type { MeshDeltaCorrectionAct } from './correction-writers-source.ts';
import type { MeshEditEntry } from './mesh-edit.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

export function refuseLegacyViewEdit(path: string): never {
  return refuse('CORRECTION_LEGACY_VIEW_READ_ONLY', `${path}: numbered and draft correction views are read-only for new edits; preserve the original evidence and request, and run rig-create next to continue on current outputs`);
}

// treeFiles checks the descendants. Inspect the selected directory itself and
// every component reached through the project before opening that tree.
function assertRevisionDirectory(dir: string, rig: string): void {
  const rel = relative(dir, rig);
  const inside = rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  for (let at = rig; ; at = dirname(at)) {
    if (!lstatSync(at).isDirectory()) throw Error('not a revision directory');
    if (!inside || at === dir || dirname(at) === at) return;
  }
}

export function retainedMeshPaths(
  dir: string, project: JsonObject, act: MeshDeltaCorrectionAct, on: JsonObject, entries: ReadonlyMap<string, MeshEditEntry>, rig: string,
  treeFiles: (dir: string, root: string) => { path: string; sha256: string }[],
): Set<string> {
  const path = 'project.json.corrections';
  const corrections = asArray(project.corrections);
  const chain = corrections.flatMap((record, index) => isObject(record) && isDeepStrictEqual(record.on, on)
    && isObject(record.outcome) && record.outcome.kind === 'mesh-delta'
    ? [{ artifact: record.artifact, outcome: record.outcome, path: `corrections[${index}]` }] : []);
  let earliestHead = 0;
  for (const entry of entries.values()) {
    const artifact = meshDeltaArtifact(act, entry);
    const index = chain.findIndex(record => isDeepStrictEqual(record.artifact, artifact));
    if (index < 0) return refuseLegacyViewEdit(path);
    earliestHead = Math.max(earliestHead, index);
  }
  let actual: ReturnType<typeof treeFiles>;
  try {
    assertRevisionDirectory(dir, rig);
    actual = treeFiles(rig, '.');
  }
  catch { return refuseLegacyViewEdit(path); }
  const head = chain.slice(earliestHead).findIndex(({ outcome }) => {
    const expected = new Map(asArray(outcome.written).filter(isObject).map(file => [file.path, file.sha256]));
    return actual.length > 0 && actual.length === expected.size
      && actual.every(file => file.sha256 === expected.get(`${String(outcome.revision)}/${file.path.slice(2)}`));
  });
  if (head < 0) return refuseLegacyViewEdit(path);
  return new Set(chain.slice(0, earliestHead + head + 1).map(record => record.path));
}
