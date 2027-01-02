/** Correction contract adoption, liveness, and stage-approval gates. */
import { posix } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { isObject, type Finding } from './check.ts';
import { CORRECTIONS_SPEC, CorrectionError, bindings, correctionFile, correctionFinding, date, hex, text } from './corrections-identity.ts';
import { draftPartBinding, partImageResolvingDraft } from './corrections-images.ts';
import { meshDeltaSuccessor, meshDeltaTargets, versionUsesMeshDelta } from './corrections-mesh.ts';
import { collectReopens, reopenTime } from './reopen.ts';
import { RunRecordError, validateRunRecord } from './run-record.ts';
import type { JsonObject } from './templates.ts';

export function correctionsAdopted(project: JsonObject): boolean {
  return isObject(project.corrections_contract) && project.corrections_contract.schema === CORRECTIONS_SPEC;
}

export function correctionIsLive(project: JsonObject, r: JsonObject): boolean {
  return date(r.at) > reopenTime(collectReopens(project, []), String(r.stage));
}

export function versionBuiltMeshDelta(dir: string, version: JsonObject): boolean {
  const registration = version.registration;
  const runs = isObject(registration) ? bindings(registration.runs) : [];
  const source = runs.find(run => run.spec === 'rigc-run/1')?.source;
  if (!isObject(source) || !text(source.path) || !hex(source.sha256)) return false;
  const root = `outputs/v${String(version.n)}/out`;
  const outputs = new Map(bindings(version.outputs).map(row => [row.path, row.sha256]));
  const rig = outputs.get(`${root}/rig/rig.json`);
  const motion = outputs.get(`${root}/rig/motion.json`);
  const model = outputs.get(`${root}/check/build/skeleton.model.json`);
  if (!hex(rig) || !hex(motion) || !hex(model)) return false;
  try {
    const { spec, record } = validateRunRecord(correctionFile(dir, { path: source.path, sha256: source.sha256 }), source.path);
    const inputs = bindings(record.inputs);
    return spec === 'rigc-run/1'
      && inputs.some(row => row.role === 'rig' && row.sha256 === rig)
      && inputs.some(row => row.role === 'motion' && row.sha256 === motion)
      && bindings(record.outputs).some(row => typeof row.path === 'string' && posix.basename(row.path) === 'skeleton.model.json' && row.sha256 === model);
  } catch (error) {
    if (error instanceof CorrectionError || error instanceof RunRecordError) return false;
    throw error;
  }
}

export function pendingMeshDeltaRevision(project: JsonObject): { sourceVersion: number; revision: string } | null {
  for (const [sourceVersion, target] of meshDeltaTargets(project, correctionIsLive)) {
    const successor = meshDeltaSuccessor(project, sourceVersion);
    if (!successor || !versionUsesMeshDelta(successor, target)) return { sourceVersion, revision: target.revision };
  }
  return null;
}

export function correctionApprovalFindings(project: JsonObject, stage: string, signoff?: JsonObject): Finding[] {
  const out: Finding[] = [];
  if (!correctionsAdopted(project)) return out;
  const adoptedAt = date((project.corrections_contract as JsonObject).adopted_at);
  const hasSignoffAt = signoff !== undefined && signoff.at !== undefined;
  const signoffAt = hasSignoffAt ? date(signoff.at) : NaN;
  const records = bindings(project.corrections);
  const relevant = records.filter(r => r.stage === stage && r.verdict !== 'withdrawn' && correctionIsLive(project, r)
    && Number.isFinite(adoptedAt) && date(r.at) >= adoptedAt);
  if (stage === 'rig-review') {
    for (const [n, target] of meshDeltaTargets(project, correctionIsLive)) {
      const successor = meshDeltaSuccessor(project, n);
      const registeredAt = successor ? date(isObject(successor.registration) ? successor.registration.at : successor.at) : undefined;
      if (!successor || !versionUsesMeshDelta(successor, target)
        || (signoff && (registeredAt === undefined || !Number.isFinite(registeredAt) || (hasSignoffAt && (!Number.isFinite(signoffAt) || registeredAt > signoffAt))))) {
        out.push(correctionFinding('CORRECTION_PENDING', `corrections[${String(target.record.id)}]`, `register a new rig version using Parts revision ${target.revision} before approving rig-review`));
      }
    }
  }
  for (const r of relevant) {
    if (isObject(r.artifact) && r.artifact.kind === 'direction-patch') continue;
    const replacement = relevant.find(next => next.resolves === r.id
      && ((next.outcome !== undefined && next.outcome !== null) || partImageResolvingDraft(project, next) !== null));
    if (replacement) continue;
    const path = `corrections[${String(r.id)}]`;
    if (isObject(r.artifact) && r.artifact.kind === 'mesh-delta') continue;
    if (isObject(r.artifact) && r.artifact.kind === 'part-image') {
      const resolving = partImageResolvingDraft(project, r);
      const resolvedAt = isObject(r.closure) ? date(r.closure.at) : resolving ? date(resolving.at) : Infinity;
      if (!resolving || (signoff && (!Number.isFinite(resolvedAt) || (hasSignoffAt && (!Number.isFinite(signoffAt) || resolvedAt > signoffAt))))) {
        out.push(correctionFinding('CORRECTION_PENDING', path, `resolve active correction before approving ${stage}`));
        continue;
      }
      if (stage === 'parts-review' && signoff) {
        const signedDraft = bindings(project.drafts).find(d => d.id === signoff.draft_id);
        const signedPart = signedDraft ? draftPartBinding(signedDraft, String(r.artifact.part)) : null;
        if (!signedDraft || (isObject(r.outcome) && r.outcome.id !== signoff.draft_id) || !signedPart || !isObject(r.artifact.after) || signedPart.sha256 !== r.artifact.after.sha256) {
          out.push(correctionFinding('CORRECTION_OUTCOME', path, 'approved draft does not bind the repainted part image'));
        }
      }
      continue;
    }
    const closureAt = isObject(r.closure) ? date(r.closure.at) : NaN;
    if (!isObject(r.outcome) || (signoff && (!isObject(r.closure) || !Number.isFinite(closureAt) || (hasSignoffAt && (!Number.isFinite(signoffAt) || closureAt > signoffAt))))) {
      out.push(correctionFinding('CORRECTION_PENDING', path, `resolve active correction before approving ${stage}`));
      continue;
    }
    if (stage === 'parts-review' && signoff) {
      const outcome = r.outcome;
      if (outcome.kind === 'draft' && outcome.id !== signoff.draft_id) out.push(correctionFinding('CORRECTION_OUTCOME', path, 'approved draft is not the corrected draft'));
      else if (outcome.kind === 'parts') {
        const draft = bindings(project.drafts).find(d => d.id === signoff.draft_id);
        if (!draft || !isObject(draft.parts) || !equal(bindings(draft.parts.files).map(f => f.sha256).sort(), bindings(outcome.files).map(f => f.sha256).sort())) out.push(correctionFinding('CORRECTION_OUTCOME', path, 'approved draft does not use corrected parts'));
      }
    }
    if (stage === 'direction-review' && signoff && isObject(signoff.target) && signoff.target.subject === 'current.direction'
      && isObject(r.on) && r.on.kind === 'current.direction' && signoff.target.record_sha256 === r.on.record_sha256) {
      out.push(correctionFinding('CORRECTION_OUTCOME', path, 'approved current.direction is the uncorrected source'));
    }
  }
  return out;
}
