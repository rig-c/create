import { isDeepStrictEqual } from 'node:util';
import { isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { type MeshEditAct, type MeshEditEntry, type MeshEditResult } from './mesh-edit.ts';
import type { Json, JsonObject } from './templates.ts';

const isObject = (v: Json | undefined): v is JsonObject => v !== null && typeof v === 'object' && !Array.isArray(v);

type MeshSource = Pick<MeshEditAct, 'actId' | 'source'>;
type Reject = (detail: string) => never;

export function meshDeltaArtifact(act: MeshSource, entry: MeshEditEntry): JsonObject {
  const { skin, slot, attachment } = entry.edit;
  return { kind: 'mesh-delta', actId: act.actId, sourceHash: act.source.sourceHash, payloadSha256: entry.sha256, skin, slot, attachment };
}

interface MeshResultContext {
  dir: string;
  act: MeshSource;
  entry: MeshEditEntry;
  artifact: JsonObject;
  on: JsonObject;
  prior: JsonObject | undefined;
  chainedRig: string | undefined;
  meshDeltaRefusal: Reject;
  correctionBinding: (dir: string, path: string) => JsonObject;
}

/** Validate the result chain before binding files or appending a correction. */
export function checkMeshResult(result: MeshEditResult, context: MeshResultContext) {
  const { dir, act, entry, artifact, on, prior, chainedRig, meshDeltaRefusal, correctionBinding } = context;
  const { input } = result;
  const rig = resolve(input.rig);
  if (input.actId !== act.actId || input.actSourceHash !== act.source.sourceHash || input.payloadSha256 !== entry.sha256
    || input.part !== entry.edit.attachment || !isDeepStrictEqual(input.edit, entry.edit) || chainedRig !== undefined && rig !== chainedRig) {
    return meshDeltaRefusal('Parts result does not follow the act and the current revision chain');
  }
  if (prior && (!isDeepStrictEqual(prior.artifact, artifact) || !isDeepStrictEqual(prior.on, on))) {
    return meshDeltaRefusal('completed act and attachment have a different source or payload binding');
  }
  if (result.status === 'superseded') {
    if (result.problem.code !== 'REMESH_DELTA_ACT_SUPERSEDED') return meshDeltaRefusal('expected the Parts superseded result');
    return { status: 'superseded' as const, rig, problem: result.problem };
  }
  const request = result.provenance.request;
  if (result.provenance.spec !== 'rig-parts-remesh/1' || !isObject(request) || request.act_id !== act.actId
    || request.act_source_hash !== act.source.sourceHash || request.payload_sha256 !== entry.sha256
    || request.part !== entry.edit.attachment || !isDeepStrictEqual(request.edit, entry.edit)) {
    return meshDeltaRefusal('Parts result provenance differs from the finalized act and attachment');
  }
  if (result.status === 'replayed') {
    if (result.written.length || prior && (!isObject(prior.outcome) || !isDeepStrictEqual(prior.outcome.provenance, result.provenance))) {
      return meshDeltaRefusal('exact replay differs from its recorded Parts result');
    }
    return { status: 'replayed' as const, rig };
  }
  if (prior) return meshDeltaRefusal('Parts reported a new write for an already completed act attachment; replay from the recorded revision');
  const out = resolve(input.out);
  const revision = relative(dir, out).split(sep).join('/');
  if (!revision || isAbsolute(revision) || revision === '..' || revision.startsWith('../')) return meshDeltaRefusal('Parts must return a retained project-relative revision');
  const written = result.written.map(path => {
    if (posix.isAbsolute(path) || path.includes('\\') || path.split('/').some(piece => !piece || piece === '.' || piece === '..')) {
      return meshDeltaRefusal('Parts written paths must be literal paths relative to the revision');
    }
    return correctionBinding(dir, `${revision}/${path}`);
  });
  return { status: 'applied' as const, rig: out, revision, written, provenance: result.provenance };
}
