import { isDeepStrictEqual } from 'node:util';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lstatSync } from './check-reads.ts';
import { CORRECTION_SPEC, correctionBinding, correctionHash, isObject } from './corrections-evidence.ts';
import { validateMeshDeltaOutcome } from './corrections-reports.ts';
import { meshDeltaKey } from './corrections-mesh.ts';
import { validMeshPath } from './correction-writers-source.ts';
import { checkMeshResult, meshDeltaArtifact } from './correction-writers-mesh.ts';
import { applyMeshEdits, type MeshEditAct, type MeshEditEntry, type MeshEditPaths, type MeshEditResult } from './mesh-edit.ts';
import type { JsonObject } from './templates.ts';

type Reject = (detail: string) => never;
type BatchAct = Pick<MeshEditAct, 'actId' | 'source'> & {
  readonly at: string;
  readonly value: { readonly meshEdits: readonly MeshEditEntry[] };
};

export type MeshDeltaCorrectionResult =
  | { status: 'applied'; code: null; object: null; correction: JsonObject }
  | { status: 'replayed'; code: null; object: null }
  | { status: 'superseded'; code: string; object: string; detail: string };

export function meshDeltaEntries(act: BatchAct, meshDeltaRefusal: Reject): Map<string, MeshEditEntry> {
  const entries = new Map<string, MeshEditEntry>();
  for (const entry of act.value.meshEdits) {
    if (!entry?.edit) return meshDeltaRefusal('expected a mesh edit for every attachment');
    const key = meshDeltaKey(meshDeltaArtifact(act, entry));
    const existing = entries.get(key);
    if (existing && !isDeepStrictEqual(existing, entry)) return meshDeltaRefusal('the same act and attachment carry conflicting mesh edits');
    entries.set(key, entry);
  }
  return entries;
}

function validateResult(result: MeshEditResult, reject: Reject): void {
  if (!result?.input || !validMeshPath(result.input.rig)) reject('expected a Parts result and its input rig');
  if (result.status === 'superseded') {
    if (!result.problem) reject('expected the Parts superseded problem');
    return;
  }
  if ((result.status !== 'applied' && result.status !== 'replayed') || !result.provenance || !Array.isArray(result.written)) {
    reject('expected an applied or replayed Parts result with provenance and written files');
  }
  if (result.status === 'applied' && !validMeshPath(result.input.out)) reject('expected a Parts revision path');
  for (const path of result.written) if (!validMeshPath(path)) reject('expected a literal Parts written path');
}

/** Bind a complete ordered batch before the caller checks stage eligibility and publishes it. */
export function bindMeshBatch(
  dir: string, records: JsonObject[], act: BatchAct, on: JsonObject, results: readonly MeshEditResult[],
  now: number, verdict: JsonObject | null, comment: string | undefined, meshDeltaRefusal: Reject,
): { appended: JsonObject[]; returned: MeshDeltaCorrectionResult[] } {
  const entries = [...meshDeltaEntries(act, meshDeltaRefusal).values()];
  if (results.length !== entries.length) return meshDeltaRefusal('expected one ordered Parts result for each unique act attachment');
  const known = new Map(records.filter(r => isObject(r.artifact) && r.artifact.kind === 'mesh-delta')
    .map(r => [meshDeltaKey(r.artifact as JsonObject), r]));
  const appended: JsonObject[] = [];
  const returned: MeshDeltaCorrectionResult[] = [];
  let chainedRig: string | undefined;
  for (const [index, result] of results.entries()) {
    validateResult(result, meshDeltaRefusal);
    const entry = entries[index]!;
    const artifact = meshDeltaArtifact(act, entry);
    const key = meshDeltaKey(artifact);
    const prior = known.get(key);
    const checked = checkMeshResult(result, {
      dir, act, entry, artifact, on, prior, chainedRig, meshDeltaRefusal, correctionBinding,
    });
    chainedRig = checked.rig;
    if (checked.status === 'superseded') {
      returned.push({ status: 'superseded', ...checked.problem });
      continue;
    }
    if (checked.status === 'replayed') {
      // A replay appends nothing, so it would otherwise skip the writer's validation of retained bytes.
      if (!prior) return meshDeltaRefusal('exact replay needs a recorded Parts result');
      validateMeshDeltaOutcome(dir, prior, artifact, now);
      returned.push({ status: 'replayed', code: null, object: null });
      continue;
    }
    const { revision, written, provenance } = checked;
    const record: JsonObject = {
      schema: CORRECTION_SPEC, id: `mesh-${correctionHash(Buffer.from(key)).slice(0, 59)}`, path: 'made',
      by: verdict?.by ?? 'user', at: act.at, verbatim: comment?.trim() ? comment : null, stage: 'rig-review', on, artifact,
      ...(verdict ? { source: verdict.source } : {}),
      resolves: null, closure: { by: 'agent', at: new Date(now).toISOString(), reasoning: 'Applied the finalized Review mesh edit through Parts.' },
      outcome: { kind: 'mesh-delta', revision, code: null, object: null, provenance: structuredClone(provenance), written },
    };
    appended.push(record);
    returned.push({ status: 'applied', code: null, object: null, correction: record });
  }
  return { appended, returned };
}

export function stageMeshBatch(
  dir: string, act: MeshEditAct, paths: Omit<MeshEditPaths, 'out'>, meshDeltaRefusal: Reject,
  collect: (results: readonly MeshEditResult[]) => { appended: JsonObject[]; returned: MeshDeltaCorrectionResult[] },
) {
  const derived = join(dir, 'derived');
  if (!lstatSync(derived, { throwIfNoEntry: false })?.isDirectory()) return meshDeltaRefusal('derived must be a retained project directory');
  const root = mkdtempSync(join(derived, 'mesh-delta-'));
  const discard = () => rmSync(root, { force: true, recursive: true });
  try {
    const results = applyMeshEdits(dir, act, (_entry, prior) => ({
      rig: resolve(dir, paths.rig), config: resolve(dir, paths.config), parts: resolve(dir, paths.parts),
      out: join(root, String(prior.length + 1)),
    }));
    const collected = collect(results);
    if (!collected.appended.length) discard();
    return { ...collected, discard };
  } catch (error) { discard(); throw error; }
}
