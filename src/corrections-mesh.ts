import { fail, hex, isObject, text } from './corrections-evidence.ts';
import { validateMeshDeltaOutcome } from './corrections-reports.ts';
import type { Json, JsonObject } from './templates.ts';

function rows(value: Json | undefined): JsonObject[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}

export function meshDeltaKey(artifact: JsonObject): string {
  return JSON.stringify([artifact.actId, artifact.skin, artifact.slot, artifact.attachment]);
}

/** The last applied edit per live source version is the head of its Parts revision chain. */
export function meshDeltaTargets(project: JsonObject, correctionIsLive: (project: JsonObject, record: JsonObject) => boolean): Map<number, { record: JsonObject; revision: string; written: JsonObject[] }> {
  const targets = new Map<number, { record: JsonObject; revision: string; written: JsonObject[] }>();
  for (const record of rows(project.corrections)) {
    if (record.verdict === 'withdrawn' || !isObject(record.artifact) || record.artifact.kind !== 'mesh-delta'
      || !isObject(record.on) || typeof record.on.n !== 'number' || !isObject(record.outcome)
      || record.outcome.kind !== 'mesh-delta' || !text(record.outcome.revision) || !correctionIsLive(project, record)) continue;
    targets.set(record.on.n, { record, revision: record.outcome.revision, written: rows(record.outcome.written) });
  }
  return targets;
}

export function meshDeltaSuccessor(project: JsonObject, n: number): JsonObject | undefined {
  return rows(project.versions).filter(v => v.kind === 'rig' && Number(v.n) > n).sort((a, b) => Number(a.n) - Number(b.n))[0];
}

export function versionUsesMeshDelta(version: JsonObject, target: { revision: string; written: JsonObject[] }): boolean {
  const files = new Map(rows(version.outputs).map(row => [row.path, row.sha256]));
  const root = `outputs/v${String(version.n)}/out/rig/`;
  return target.written.length > 0 && target.written.every(row => typeof row.path === 'string'
    && row.path.startsWith(`${target.revision}/`) && hex(row.sha256)
    && files.get(`${root}${row.path.slice(target.revision.length + 1)}`) === row.sha256);
}

export function meshReceiptChain() {
  const meshKeys = new Set<string>();
  const meshReceipts = new Map<number | string, JsonObject>();
  return (dir: string, record: JsonObject, art: JsonObject, on: JsonObject, now: number): void => {
    const receipt = validateMeshDeltaOutcome(dir, record, art, now);
    const key = meshDeltaKey(art);
    if (meshKeys.has(key)) fail('CORRECTION_MESH_DELTA_INVALID', 'act and attachment already have a completed mesh delta');
    const sourceVersion = on.kind === 'draft' ? String(on.id) : Number(on.n);
    const previous = meshReceipts.get(sourceVersion);
    if (previous) {
      const outcome = record.outcome as JsonObject;
      const provenance = outcome.provenance as JsonObject;
      const input = provenance.input;
      const parent = isObject(input) && rows(input.provenance).find(row => row.source === 'remesh.json' && row.sha256 === previous.sha256);
      if (!parent || !rows(outcome.written).some(row => row.path === `${String(outcome.revision)}/${String(parent.path)}` && hex(row.sha256) && row.sha256 === previous.sha256)) {
        fail('CORRECTION_MESH_DELTA_INVALID', 'Parts revision does not carry the previous applied mesh delta');
      }
    }
    meshKeys.add(key);
    meshReceipts.set(sourceVersion, receipt);
  };
}
