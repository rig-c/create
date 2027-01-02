/** Mesh-delta staging, replay, and atomic batch persistence for correction writers. */
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { commentSource } from './comment-record.ts';
import { isObject } from './check-context.ts';
import { legacyViewSince } from './correction-legacy-view.ts';
import { bindMeshBatch, meshDeltaEntries, stageMeshBatch, type MeshDeltaCorrectionResult } from './correction-writers-batch.ts';
import { correctionWriteInput } from './correction-writers-input.ts';
import { refuseLegacyViewEdit, retainedMeshPaths } from './correction-writers-replay.ts';
import { correctionList, localValidation, objects, openStage, rethrowCorrectionError, saveCorrectionRecord } from './correction-writers-save.ts';
import { assertMeshAct, meshDraftSource, meshRigSource, validMeshPath, type MeshDeltaCorrectionAct } from './correction-writers-source.ts';
import {
  CorrectionError, correctionBytes, correctionFinding, correctionIsLive, correctionsAdopted, isLegacyCorrectionIdentity,
  validateCorrectionIdentity, versionRecord,
} from './corrections.ts';
import { treeFiles } from './current.ts';
import { assertDraftHasRig, draftRigDirectory } from './draft-layout.ts';
import { shortHistoryId, toolListSubject } from './history-subjects.ts';
import { applyMeshEdits, type MeshEditAct, type MeshEditPaths, type MeshEditResult } from './mesh-edit.ts';
import { refuse } from './refusal.ts';
import {
  reviewActBy, reviewActVerbatim, reviewActVerdict, type CommentMeshAct, type DraftMeshVerdictAct, type MeshReviewVerdictAct,
} from './review-act.ts';
import { checkReviewPackages } from './review-package.ts';
import type { JsonObject } from './templates.ts';

export type ReviewMeshAct = MeshReviewVerdictAct | DraftMeshVerdictAct | CommentMeshAct;
type StagedMeshAct = MeshDeltaCorrectionAct | DraftMeshVerdictAct | CommentMeshAct;

export function assertNewReviewMeshCorrectionAllowed(act: ReviewMeshAct, now: number): void {
  if (!Number.isFinite(now)) meshDeltaRefusal('expected a finite write time');
  if (now >= legacyViewSince && isLegacyCorrectionIdentity(act.source.selector)) {
    refuseLegacyViewEdit('project.json.review_acts.source.selector');
  }
}

function meshDeltaRefusal(detail: string): never {
  const finding = correctionFinding('CORRECTION_MESH_DELTA_INVALID', 'corrections', detail);
  return refuse(finding.code, finding.message);
}

function meshDeltaSource(dir: string, project: JsonObject, act: StagedMeshAct, now: number): JsonObject {
  if (!correctionsAdopted(project)) refuse('CORRECTION_CONTRACT_INVALID', 'corrections_contract: adopt corrections explicitly first');
  assertMeshAct(act, now, meshDeltaRefusal);
  const selector = act.source.selector;
  let on: JsonObject;
  if (selector.kind === 'draft') {
    const draft = objects(project.drafts).find(d => d.id === selector.id);
    if (!draft || !isObject(draft.parts)) throw new CorrectionError('CORRECTION_SOURCE', 'unknown draft');
    assertDraftHasRig(draft, `drafts[${selector.id}]`);
    const value = meshDraftSource(draft, draft.parts, selector.id);
    on = structuredClone(validateCorrectionIdentity(dir, project, value, 'rig-review', false, false, true));
  } else {
    on = meshRigSource(dir, versionRecord(project, selector.version), selector.version);
    validateCorrectionIdentity(dir, project, on, 'rig-review');
  }
  if (!isDeepStrictEqual(on.model, act.source.model)) return meshDeltaRefusal('the displayed act model differs from the retained source rig');
  return on;
}

function collectMeshDeltaCorrections(
  dir: string, project: JsonObject, act: StagedMeshAct, on: JsonObject,
  results: readonly MeshEditResult[], now: number, review?: ReviewMeshAct,
): { appended: JsonObject[]; returned: MeshDeltaCorrectionResult[] } {
  const commentAct = review?.schema === 'rig-review/act@10' ? review : undefined;
  const verdict = review && review.schema !== 'rig-review/act@10' ? reviewActVerdict(review)
    : commentAct ? { by: reviewActBy(commentAct), verbatim: reviewActVerbatim(commentAct), source: commentSource(commentAct) } : null;
  const comment = verdict ? String(verdict.verbatim) : act.value.comments?.map(item => item.text).join('\n\n');
  const { appended, returned } = bindMeshBatch(dir, objects(project.corrections), act, on, results, now, verdict, comment, meshDeltaRefusal);
  if (appended.length) {
    openStage(project, 'rig-review');
    if (appended.some(record => !correctionIsLive(project, record))) return meshDeltaRefusal('the act predates the live rig-review');
  }
  return { appended, returned };
}

function saveMeshBatch(dir: string, before: Buffer, project: JsonObject, appended: JsonObject[], now: number, actId: string): void {
  if (!appended.length) return;
  const subject = toolListSubject('correction', `mesh-delta ${shortHistoryId(actId)} (`,
    appended.map(row => String((row.artifact as JsonObject).attachment)), ')');
  saveCorrectionRecord(dir, join(dir, 'project.json'), before, project,
    { ...project, corrections: [...correctionList(project), ...appended] }, now, subject);
}

/** Atomically append the completed outcomes from one already-applied act. */
export function recordMeshDeltaCorrections(
  projectDir: string, act: MeshDeltaCorrectionAct, results: readonly MeshEditResult[], now: number,
): readonly MeshDeltaCorrectionResult[] {
  if (!validMeshPath(projectDir)) return meshDeltaRefusal('name a project directory without NUL or unpaired surrogates');
  const dir = resolve(projectDir);
  try {
    const before = correctionBytes(dir, 'project.json');
    const project = correctionWriteInput(dir, before);
    if (!Array.isArray(results)) return meshDeltaRefusal('expected an ordered Parts result list');
    if (now >= legacyViewSince && isLegacyCorrectionIdentity(act?.source?.selector)
      && results.some(result => result?.status === 'applied')) refuseLegacyViewEdit('project.json.corrections');
    const on = meshDeltaSource(dir, project, act, now);
    const { appended, returned } = collectMeshDeltaCorrections(dir, project, act, on, results, now);
    saveMeshBatch(dir, before, project, appended, now, act.actId);
    return returned;
  } catch (error) { return rethrowCorrectionError(error); }
}

function stageMeshDeltaCorrections(
  dir: string, original: JsonObject, act: StagedMeshAct, paths: Omit<MeshEditPaths, 'out'>,
  now: number, review?: ReviewMeshAct,
): { appended: JsonObject[]; returned: MeshDeltaCorrectionResult[]; discard: () => void } {
  const on = meshDeltaSource(dir, original, act, now);
  meshDeltaEntries(act, meshDeltaRefusal);
  openStage(original, 'rig-review');
  return stageMeshBatch(dir, act as MeshEditAct, paths, meshDeltaRefusal,
    results => collectMeshDeltaCorrections(dir, original, act, on, results, now, review));
}

/** Apply against the displayed package and stage the correction records in the verdict's pending write. */
export function stageReviewMeshDeltaCorrections(
  dir: string, original: JsonObject, next: JsonObject, act: ReviewMeshAct, now: number,
): () => void {
  try {
    assertNewReviewMeshCorrectionAllowed(act, now);
    const invalid = localValidation(dir, original, now)[0];
    if (invalid) refuse(invalid.code, invalid.message);
    const selector = act.source.selector;
    if (selector.kind === 'draft') {
      const draft = objects(original.drafts).find(d => d.id === selector.id);
      const rig = draft && draftRigDirectory(draft);
      if (!draft || !isObject(draft.config) || !rig) return meshDeltaRefusal('the draft needs a unique retained rig and config to apply its mesh edits');
      openStage(original, 'rig-review');
      const prior = objects(original.corrections).findLast(record => isObject(record.on) && record.on.kind === 'draft'
        && record.on.id === selector.id && isObject(record.outcome) && record.outcome.kind === 'mesh-delta');
      const paths = { rig: prior ? String((prior.outcome as JsonObject).revision) : rig,
        config: String(draft.config.path), parts: dirname(act.source.parts.manifest.path) };
      const { appended, discard } = stageMeshDeltaCorrections(dir, original, act, paths, now, act);
      next.corrections = [...correctionList(original), ...appended];
      return discard;
    }
    const version = versionRecord(original, selector.version);
    const packageCheck: Parameters<typeof checkReviewPackages>[0] = { dir, project: original, refusals: [], warnings: [] };
    checkReviewPackages(packageCheck, selector.version);
    const packageProblem = packageCheck.refusals[0];
    if (packageProblem) refuse(packageProblem.code, packageProblem.message);
    openStage(original, 'rig-review');
    const root = `derived/review/v${selector.version}`;
    const prior = objects(original.corrections).findLast(record => isObject(record.on) && record.on.n === version.n
      && isObject(record.outcome) && record.outcome.kind === 'mesh-delta');
    const paths = { rig: prior ? String((prior.outcome as JsonObject).revision) : `${root}/out/rig`,
      config: `${root}/config.json`, parts: dirname(act.source.parts.manifest.path) };
    const { appended, discard } = stageMeshDeltaCorrections(dir, original, act, paths, now, act);
    next.corrections = [...correctionList(original), ...appended];
    return discard;
  } catch (error) { return rethrowCorrectionError(error); }
}

/** In read-only mode, only send a complete, already-recorded revision chain to Parts. */
function replayLegacyMeshDeltaCorrections(
  dir: string, project: JsonObject, act: MeshDeltaCorrectionAct, paths: Omit<MeshEditPaths, 'out'>, now: number,
): readonly MeshDeltaCorrectionResult[] {
  const path = 'project.json.corrections';
  const on = meshDeltaSource(dir, project, act, now);
  const entries = meshDeltaEntries(act, meshDeltaRefusal);
  const rig = resolve(dir, paths.rig);
  const retainedPaths = retainedMeshPaths(dir, project, act, on, entries, rig, treeFiles);
  const invalid = localValidation(dir, project, now).find(finding => retainedPaths.has(finding.path));
  if (invalid) refuse(invalid.code, invalid.message);
  // Parts recognizes the retained tree before allocating output. The existing
  // input directory also prevents a new revision if replay stops matching.
  const results = applyMeshEdits(dir, act, () => ({
    rig, config: resolve(dir, paths.config), parts: resolve(dir, paths.parts), out: rig,
  }));
  if (results.some(result => result.status === 'applied')) return refuseLegacyViewEdit(path);
  return collectMeshDeltaCorrections(dir, project, act, on, results, now).returned;
}

/** Apply a finalized act using fresh owned destinations, then record only after the whole batch succeeds. */
export function applyMeshDeltaCorrections(
  projectDir: string, act: MeshDeltaCorrectionAct, paths: Omit<MeshEditPaths, 'out'>, now: number,
): readonly MeshDeltaCorrectionResult[] {
  if (!validMeshPath(projectDir)) return meshDeltaRefusal('name a project directory without NUL or unpaired surrogates');
  const dir = resolve(projectDir);
  if (![paths?.rig, paths?.config, paths?.parts].every(validMeshPath)) {
    return meshDeltaRefusal('supply rig, config and parts paths without NUL or unpaired surrogates');
  }
  try {
    const before = correctionBytes(dir, 'project.json');
    const project = correctionWriteInput(dir, before);
    if (now >= legacyViewSince && isLegacyCorrectionIdentity(act?.source?.selector)) {
      return replayLegacyMeshDeltaCorrections(dir, project, act, paths, now);
    }
    const { appended, returned, discard } = stageMeshDeltaCorrections(dir, project, act, paths, now);
    try {
      saveMeshBatch(dir, before, project, appended, now, act.actId);
    } catch (error) { discard(); throw error; }
    return returned;
  } catch (error) { return rethrowCorrectionError(error); }
}
