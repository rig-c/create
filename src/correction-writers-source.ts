/** Project the displayed mesh source before the shared correction identity check. */
import { asArray, isObject } from './review-versions.ts';
import { CorrectionError, correctionBinding } from './corrections-evidence.ts';
import { isMeshEditAct, type MeshEditAct } from './mesh-edit.ts';
import type { JsonObject } from './templates.ts';
import { afterWriteTime } from './write-time.ts';

/** The finalized act projection needed to bind its displayed rig. The live fetch owns decoding and authorization. */
type RequestChangesMeshAct = Extract<MeshEditAct, { readonly schema: 'rig-review/act@8' }>;
export type MeshDeltaCorrectionAct = Omit<RequestChangesMeshAct, 'source' | 'value'> & {
  readonly at: string;
  readonly source: RequestChangesMeshAct['source'] & {
    readonly selector: { readonly kind: 'rig'; readonly version: number };
    readonly model: { readonly path: string; readonly sha256: string };
  };
  readonly value: Omit<RequestChangesMeshAct['value'], 'comments'> & { readonly comments?: readonly { readonly text: string }[] };
};

type MeshCarrier = Parameters<typeof isMeshEditAct>[0] & { at: string; source: { selector: { kind: string } } };

export function assertMeshAct(act: MeshCarrier, now: number, meshDeltaRefusal: (detail: string) => never): void {
  // A comment's mesh carrier needs no verdict (#982); it still binds a retained rig or draft.
  const selectorKind = act?.source?.selector?.kind;
  if (!act?.value || !isMeshEditAct(act) || selectorKind !== 'rig' && selectorKind !== 'draft'
    || !Number.isFinite(now) || !Number.isFinite(new Date(now).getTime()) || typeof act.at !== 'string' || !Number.isFinite(Date.parse(act.at))) {
    return meshDeltaRefusal('expected a finalized act@8 mesh edit or act@10 mesh carrier for a retained rig or draft; publish the rig or draft and send the edit there');
  }
  const future = afterWriteTime('act.at', act.at, now);
  if (future) return meshDeltaRefusal(`${future}; the timestamp is in the future; correct the clocks before retrying`);
}

export function validMeshPath(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && !/[\0\uD800-\uDFFF]/u.test(path);
}

function objects(v: JsonObject[string]): JsonObject[] { return asArray(v).filter(isObject); }

export function meshDraftSource(draft: JsonObject, draftParts: JsonObject, id: string): JsonObject {
  const files = objects(draftParts.files);
  const models = objects(draft.files).filter(f => String(f.path).endsWith('/skeleton.model.json'));
  const manifest = files.find(f => f.path === `${String(draftParts.path)}/parts.json`);
  if (!manifest || models.length !== 1) throw new CorrectionError('CORRECTION_SOURCE', 'draft needs one retained compiled model and parts manifest');
  return { kind: 'draft', id, config: draft.config as JsonObject,
    parts: { manifest, files: files.sort((a, b) => String(a.path) < String(b.path) ? -1 : 1) }, model: models[0]! };
}

/** The retained Review mesh carrier has its own source selector, independent of correction CLI flags. */
export function meshRigSource(dir: string, version: JsonObject, n: number): JsonObject {
  if (!isObject(version.provenance) || !isObject(version.provenance.config)) throw new CorrectionError('CORRECTION_SOURCE', 'version needs retained provenance config');
  if (version.kind !== 'rig') throw new CorrectionError('CORRECTION_SOURCE', 'mesh edit needs a retained rig version');
  const { bytes, ...config } = version.provenance.config;
  if (!Object.hasOwn(config, 'path') || !Object.hasOwn(config, 'sha256') || Object.keys(config).length !== 2
    || (Object.hasOwn(version.provenance.config, 'bytes') && (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0))) {
    throw new CorrectionError('CORRECTION_MALFORMED', `versions[v${n}].provenance.config: expected path and sha256 with an optional nonnegative integer byte count`);
  }
  const model = correctionBinding(dir, `derived/review/v${n}/out/check/build/skeleton.model.json`);
  return { kind: 'rig', n, config, model };
}
