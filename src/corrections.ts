/** Correction inventory reads retained producer evidence; it never applies a patch or builds a rig. */
import { isDeepStrictEqual as equal } from 'node:util';
import { asArray, collectItems, collectSignoffs, interpretProjectStage, isObject, loadCollection, type Ctx, type Finding } from './check.ts';
import { collectAmendments } from './amend.ts';
import { correctionApplied, validateApplied } from './corrections-applied.ts';
import { correctionApprovalFindings, correctionIsLive, correctionsAdopted, pendingMeshDeltaRevision, versionBuiltMeshDelta } from './corrections-approval.ts';
import { draftHandoffFiles, rigHandoffFiles } from './corrections-handoff.ts';
import {
  CORRECTIONS_SPEC, CORRECTION_STAGES, DESCRIBED_DIRECTION_SINCE, CorrectionError, bindings, closed,
  correctionFinding, date, draftRecord, fail, isLegacyCorrectionIdentity, sameHash, text,
  validateCorrectionIdentity, versionRecord,
} from './corrections-identity.ts';
import { partImageResolvingDraft, validatePartImageArtifact, checkUnrecordedPartRepaints } from './corrections-images.ts';
import { meshDeltaSuccessor, meshDeltaTargets, meshReceiptChain, versionUsesMeshDelta } from './corrections-mesh.ts';
import { CORRECTION_VIEW_STAMP, readCorrectionRow, validateApiArtifact } from './corrections-record.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { DIRECTION_CORRECTION_SPEC, directionPatchLegacyFinding } from './direction.ts';
import { type PartImageIdentity } from './edited-part-inputs.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { ReviewReadError, retainedReviewRead, reviewReadLegacy } from './review-read.ts';
import { stageIndex } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';

export { feedbackPackageInput } from './corrections-handoff.ts';
export { meshDeltaKey } from './corrections-mesh.ts';
export { CORRECTION_VIEW_STAMP } from './corrections-record.ts';
export {
  CORRECTIONS_SPEC, CORRECTION_SPEC, DESCRIBED_DIRECTION_SINCE, CORRECTION_STAGES, correctionCheckCoverage,
  correctionHash, CorrectionError, correctionFinding, isLegacyCorrectionIdentity, correctionBytes,
  correctionBinding, correctionFile, correctionJson, validateCorrectionPatch, versionRecord,
  currentDirectionIdentity, validateCurrentDirectionIdentity, validateCorrectionIdentity,
} from './corrections-identity.ts';
export { draftPartBinding, validatePartImageArtifact, partImageResolvingDraft, checkUnrecordedPartRepaints } from './corrections-images.ts';
export { CORRECTION_LEGACY_VIEW_SINCE } from './correction-legacy-view.ts';
export { correctionApplied, correctionsAdopted, correctionIsLive, pendingMeshDeltaRevision, correctionApprovalFindings };
export { draftHandoffFiles, rigHandoffFiles };

function identityTime(project: JsonObject, v: JsonObject): number {
  if (v.kind === 'current.direction') return date(v.at);
  return v.kind === 'rig' || v.kind === 'post' ? date(versionRecord(project, v.n).at) : v.kind === 'draft' ? date(draftRecord(project, v.id).at) : -Infinity;
}

function changed(a: JsonObject, b: JsonObject): boolean {
  const inventory = (v: JsonObject): Json[] => bindings(v.kind === 'draft' && isObject(v.parts) ? v.parts.files : v.files).map(f => f.sha256).sort();
  if (a.kind === 'parts' || b.kind === 'parts') return !equal(inventory(a), inventory(b));
  // A part-image draft identity binds no model (null); its parts inventory alone says whether the draft changed.
  if (a.kind === 'draft' && b.kind === 'draft') return (a.model !== null && b.model !== null && !sameHash(a.model, b.model)) || !equal(inventory(a), inventory(b));
  return !sameHash(a.model, b.model);
}

function checkPendingLegacyView(record: JsonObject, on: JsonObject, path: string, warnings: Finding[]): void {
  if (!isLegacyCorrectionIdentity(on)) return;
  const view = String(on.kind);
  if (record[CORRECTION_VIEW_STAMP] === true) {
    fail('CORRECTION_LEGACY_VIEW_READ_ONLY', `${view} is a retired correction view for new captures. Use the current output workflow and preserve the original request`);
  }
  const remedy = view === 'post' && record.schema === DIRECTION_CORRECTION_SPEC && record.path === 'described'
    ? `write the requested revision with rig-create direction write --file <intent.json>, record the compose output with rig-create record direction --from <compose-out> --direction ${CURRENT_DIRECTION_PATH}, then run rig-create correction resolve ${String(record.id)} --by agent --reasoning-file <file>`
    : `run rig-create next to continue on current outputs, carry forward the exact request, and use a supported correction response or relay an actual owner amendment at ${String(record.stage)}`;
  const evidence = record.verbatim === null ? 'its evidence' : "its evidence and owner's words";
  warnings.push({ code: 'CORRECTION_LEGACY_PENDING', path,
    message: `${path}: correction ${String(record.id)} was captured by an earlier release and remains open on a retired ${view} view; it stays readable. Preserve ${evidence} and ${remedy}.` });
}

export function checkCorrections(
  ctx: Pick<Ctx, 'dir' | 'project' | 'refusals' | 'warnings'> & Partial<Pick<Ctx, 'items'>>,
  now: number,
  partImages?: PartImageIdentity[],
): void {
  const { dir, project, refusals, warnings } = ctx;
  const contract = project.corrections_contract;
  const validContract = isObject(contract) && closed(contract, ['schema', 'adopted_at']) && contract.schema === CORRECTIONS_SPEC
    && Number.isFinite(date(contract.adopted_at)) && date(contract.adopted_at) <= now;
  if (contract === undefined) warnings.push(correctionFinding('CORRECTION_PATH_LEGACY', 'corrections_contract', 'correction paths are not adopted; adopt explicitly without rewriting history'));
  else if (!validContract) refusals.push(correctionFinding('CORRECTION_CONTRACT_INVALID', 'corrections_contract', 'invalid explicit adoption'));
  if (project.corrections === undefined) { if (contract !== undefined) refusals.push(correctionFinding('CORRECTION_MALFORMED', 'corrections', 'adopted contract needs an explicit list')); return; }
  if (!Array.isArray(project.corrections)) { refusals.push(correctionFinding('CORRECTION_MALFORMED', 'corrections', 'expected list')); return; }
  if (!correctionsAdopted(project) && project.corrections.length) refusals.push(correctionFinding('CORRECTION_CONTRACT_INVALID', 'corrections_contract', 'records require explicit adoption'));
  const seen = new Map<string, JsonObject>();
  const checkMeshReceipt = meshReceiptChain();
  for (const [index, raw] of project.corrections.entries()) {
    const path = `corrections[${index}]`;
    if (isObject(raw) && isObject(raw.artifact) && raw.artifact.kind === 'direction-patch') {
      if (typeof raw.id === 'string') seen.set(raw.id, raw);
      warnings.push(directionPatchLegacyFinding(`${path}.artifact.patch`));
      continue;
    }
    try {
      const { record, partImage, meshDelta } = readCorrectionRow(raw, seen, now, CORRECTION_STAGES, DIRECTION_CORRECTION_SPEC);
      const direction = record.schema === DIRECTION_CORRECTION_SPEC;
      const currentDirection = isObject(record.on) && record.on.kind === 'current.direction';
      const describedDirection = record.path === 'described' && record.stage === 'direction-review' && isObject(record.on) && (record.on.kind === 'post' || currentDirection);
      if (direction && (!describedDirection || partImage)) fail('CORRECTION_MALFORMED', 'correction@2 requires a direction description');
      if (!direction && currentDirection) fail('CORRECTION_MALFORMED', 'current.direction binding requires correction@2');
      if (!direction && describedDirection) {
        const version = versionRecord(project, (record.on as JsonObject).n);
        if (isObject(version.provenance) && isObject(version.provenance.direction)) {
          if (date(record.at) >= Date.parse(DESCRIBED_DIRECTION_SINCE)) fail('DESCRIBED_DIRECTION_REQUIRED', 'authored direction description requires correction@2 and exact direction identity');
          warnings.push(correctionFinding('DESCRIBED_DIRECTION_LEGACY', path, 'historical description lacks the exact direction identity; preserve it and capture a new correction@2 request'));
        }
      }
      const on = validateCorrectionIdentity(dir, project, record.on, String(record.stage), direction, partImage,
        meshDelta && isObject(record.on) && record.on.kind === 'draft', date(record.at));
      if (identityTime(project, on) > date(record.at)) fail('CORRECTION_SOURCE', 'correction predates its source');
      if (record.resolves !== null && (on.kind === 'rig' || on.kind === 'post') && bindings(project.versions).some(v => v.kind === on.kind && Number(v.n) > Number(on.n) && date(v.at) <= date(record.at))) fail('CORRECTION_SOURCE', 'correction must name the latest reviewed version at capture');
      const artifact = record.artifact;
      if (!isObject(artifact)) fail('CORRECTION_MALFORMED', 'missing artifact');
      const art = artifact as JsonObject;
      if (meshDelta) {
        checkMeshReceipt(dir, record, art, on, now);
        continue;
      }
      const apiArtifact = record.path === 'made' && !direction && !partImage;
      const legacyRead = apiArtifact && art.review_read === undefined && reviewReadLegacy(record.at);
      if (legacyRead) warnings.push(correctionFinding('REVIEW_READ_LEGACY', path, 'historical correction has no CLI response receipt; preserve history and capture new results through Review feedback'));
      if (legacyRead) validateApiArtifact(record, art, on, true);
      if (apiArtifact && !legacyRead) {
        try { retainedReviewRead(dir, art.review_read, art.kind === 'unsupported' ? asArray(art.files)[0] : isObject(art.feedback) ? art.feedback.file : undefined); }
        catch (error) { if (error instanceof ReviewReadError) fail(error.code, error.message); throw error; }
      }
      if (record.path === 'described') {
        if (!closed(art, ['kind']) || art.kind !== 'description') fail('CORRECTION_MALFORMED', 'described artifact is description');
      } else if (partImage) {
        if (record.path !== 'made') fail('CORRECTION_MALFORMED', 'part-image requires made path');
        validatePartImageArtifact(dir, project, record, art, on);
        if (correctionsAdopted(project)) {
          const after = art.after as JsonObject;
          partImages?.push({ name: String(art.part), path: String(after.path), sha256: String(after.sha256) });
        }
      } else if (!legacyRead) {
        validateApiArtifact(record, art, on, false);
        if (art.kind === 'config-patch') {
          if (art.feedback !== null) {
            try { validateApplied(dir, project, record, art, on, warnings, path); }
            catch (error) { if (error instanceof CorrectionError) throw error; fail('CORRECTION_APPLIED_INVALID', `config-named inputs unreadable: ${error instanceof Error ? error.message : String(error)}`); }
          } else fail('CORRECTION_APPLIED_INVALID', 'missing preview patch or checked session');
          if (record.outcome !== null && art.state !== 'applied-and-checked') fail('CORRECTION_APPLIED_INVALID', 'pending preview cannot claim completed outcome');
        }
      }
      if (record.outcome !== null) {
        const closure = record.closure;
        let outcome: JsonObject;
        try { outcome = validateCorrectionIdentity(dir, project, record.outcome, String(record.stage), direction, partImage, false, isObject(closure) ? date(closure.at) : undefined); } catch (e) { if (e instanceof CorrectionError && e.code === 'CORRECTION_SOURCE') fail('CORRECTION_OUTCOME', e.message); throw e; }
        const directionChanged = on.kind === 'post' && outcome.kind === 'post'
          ? (record.path === 'described' || sameHash(on.model, outcome.model)) && !sameHash(on.direction, outcome.direction) && Number(outcome.n) > Number(on.n)
          : on.kind === 'current.direction' && outcome.kind === 'current.direction'
            ? on.record_sha256 !== outcome.record_sha256 && !sameHash(on.direction, outcome.direction)
            : on.kind === 'post' && outcome.kind === 'current.direction'
              ? !sameHash(on.direction, outcome.direction)
              : false;
        if (!isObject(closure) || !closed(closure, ['by', 'at', 'reasoning']) || closure.by !== 'agent' || !text(closure.reasoning) || !Number.isFinite(date(closure.at)) || date(closure.at) < date(record.at) || date(closure.at) > now || outcome.kind !== 'parts' && identityTime(project, outcome) < date(record.at) || identityTime(project, outcome) > date(closure.at) || !(direction ? directionChanged : changed(on, outcome)) || equal(on, outcome) || !direction && (on.kind === 'rig' || on.kind === 'post') && (outcome.kind !== on.kind || Number(outcome.n) <= Number(on.n)) || on.kind === 'draft' && outcome.kind === 'draft' && on.id === outcome.id) fail('CORRECTION_OUTCOME', 'outcome must be distinct/later/changed with one labelled agent closure');
        if (partImage && (outcome.kind !== 'draft' || !partImageResolvingDraft(project, record))) {
          fail('CORRECTION_OUTCOME', 'part-image outcome must be a later draft whose bound part file equals after');
        }
        if (record.path === 'made' && !legacyRead && on.kind === 'rig' && outcome.kind === 'rig') {
          const target = versionRecord(project, outcome.n); const { applied } = correctionApplied(dir, art);
          const origin = target.review_origin;
          if (!isObject(origin) || origin.source_version !== on.n || !equal(origin.applied, applied) || !isObject(art.feedback) || !equal(origin.feedback, art.feedback.file) || origin.feedback_id !== art.feedback.item_id) fail('CORRECTION_OUTCOME', 'result version must preserve the same review_origin');
        }
      } else if (record.closure !== undefined) fail('CORRECTION_MALFORMED', 'open record cannot carry closure');
      if (record.outcome !== null || record.verdict === 'withdrawn' || !correctionIsLive(project, record)) continue;
      const replacement = bindings(project.corrections).some(r => r.resolves === record.id && r.verdict !== 'withdrawn'
        && ((r.outcome !== undefined && r.outcome !== null) || partImageResolvingDraft(project, r) !== null) && correctionIsLive(project, r));
      if (replacement) continue;
      if (partImage) {
        if (partImageResolvingDraft(project, record)) continue;
        const laterDraftExists = bindings(project.drafts).some(d => d.id !== art.draft && Number.isFinite(date(d.at)) && date(d.at) >= date(record.at));
        if (laterDraftExists) refusals.push(correctionFinding('CORRECTION_PENDING', path, 'open part-image correction has no resolving draft binding its after bytes'));
        else warnings.push(correctionFinding('CORRECTION_OPEN', path, 'part-image correction awaits its resolving draft'));
      } else {
        warnings.push(correctionFinding(art.kind === 'unsupported' ? 'CORRECTION_UNSUPPORTED' : 'CORRECTION_OPEN', path, art.kind === 'unsupported' ? 'operation has no checked adapter' : 'correction awaits its outcome'));
      }
      if (validContract) checkPendingLegacyView(record, on, path, warnings);
    } catch (e) {
      if (!(e instanceof CorrectionError)) throw e;
      refusals.push(correctionFinding(e.code, path, e.message));
    }
  }
  for (const [n, target] of meshDeltaTargets(project, correctionIsLive)) {
    const successor = meshDeltaSuccessor(project, n);
    if (successor && (!versionUsesMeshDelta(successor, target) || !versionBuiltMeshDelta(dir, successor))) {
      refusals.push(correctionFinding('CORRECTION_MESH_DELTA_REVISION', `versions[v${String(successor.n)}]`, `register the next rig version from Parts revision ${target.revision} with the rigc-run/1 receipt binding its rig, motion and compiled model`));
    }
  }
  checkUnrecordedPartRepaints(dir, project, refusals, warnings);
  const reopens = collectReopens(project, []);
  const signoffs = collectSignoffs(project, []);
  const pushUnique = (findings: readonly Finding[]): void => {
    for (const f of findings) {
      if (!refusals.some(x => x.code === f.code && x.path === f.path)) refusals.push(f);
    }
  };
  for (const signoff of signoffs.filter(s => s.checkpoint === null && liveSignoff(reopens, s.stage, s.at))) {
    if (!CORRECTION_STAGES.includes(signoff.stage) || !isObject(contract) || signoff.at <= date(contract.adopted_at)) continue;
    pushUnique(correctionApprovalFindings(project, signoff.stage, signoff.record));
  }
  for (const version of bindings(project.versions)) for (const verdict of bindings(version.verdicts)) {
    if (verdict.verdict === 'accepted' && CORRECTION_STAGES.includes(String(verdict.review)) && liveSignoff(reopens, String(verdict.review), date(verdict.at)) && isObject(contract) && date(verdict.at) > date(contract.adopted_at)) {
      pushUnique(correctionApprovalFindings(project, String(verdict.review), verdict));
    }
  }
  const amendments = collectAmendments(project, []);
  const items = ctx.items ?? collectItems(project, { collection: loadCollection(dir, project) });
  const phase = interpretProjectStage(project, items) ?? String(project.stage);
  const phaseIndex = stageIndex(phase);
  for (const stage of CORRECTION_STAGES) {
    const accepted = bindings(project.versions).some(v => bindings(v.verdicts).some(d => d.review === stage && d.verdict === 'accepted' && date(d.at) > date(isObject(contract) ? contract.adopted_at : undefined) && liveSignoff(reopens, stage, date(d.at))));
    const awaitsReapproval = amendments.some(a => stageIndex(a.stage) <= stageIndex(stage))
      && !signoffs.some(s => s.stage === stage && s.checkpoint === null && liveSignoff(reopens, stage, s.at));
    if (accepted || (phaseIndex > stageIndex(stage) && !awaitsReapproval)) {
      pushUnique(correctionApprovalFindings(project, stage));
    }
  }
}
