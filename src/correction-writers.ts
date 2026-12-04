import { isDeepStrictEqual } from 'node:util';
import { readReview, selectedReviewFeedback, ReviewReadError, type ReviewReadRunner } from './review-read.ts';
import { DIRECTION_CORRECTION_SPEC, DirectionError } from './direction.ts';
/** Human correction capture through Review's read-only feedback CLI. */
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { lstatSync } from './check-reads.ts';
import { asArray, checkProject, collectSignoffs, isObject, type Finding } from './check.ts';
import { legacyViewSince } from './correction-legacy-view.ts';
import { CORRECTIONS_SPEC, CORRECTION_SPEC, CORRECTION_VIEW_STAMP, CORRECTION_STAGES, CorrectionError, checkCorrections, correctionApplied, correctionCheckCoverage, correctionApprovalFindings, currentDirectionIdentity, feedbackPackageInput, correctionBinding, correctionBytes, correctionFinding, correctionHash, correctionIsLive, correctionJson, correctionsAdopted, isLegacyCorrectionIdentity, meshDeltaKey, validateCorrectionIdentity, versionRecord } from './corrections.ts';
import { treeFiles } from './current.ts';
import { readProject } from './feedback.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { assertDraftHasRig, draftRigDirectory } from './draft-layout.ts';
import { checkReviewPackages } from './review-package.ts';
import { reviewActBy, reviewActVerbatim, reviewActVerdict, type CommentMeshAct, type DraftMeshVerdictAct, type MeshReviewVerdictAct } from './review-act.ts';
import { commentSource } from './comment-record.ts';
import { shortHistoryId, toolListSubject, toolSubject } from './history-subjects.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { readVerbatim } from './record-input.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import { applyMeshEdits, isMeshEditAct, type MeshEditAct, type MeshEditEntry, type MeshEditPaths, type MeshEditResult } from './mesh-edit.ts';
import type { Json, JsonObject } from './templates.ts';
import { eligibleBoundPaths } from './writer-commit-paths.ts';
import { afterWriteTime } from './write-time.ts';

export const CORRECTION_HELP = `correction --adopt [<dir>]
correction record [<dir>] --id <id> --path described|made --stage <review-stage>
  [--parts-file <inventory JSON>]
  --by <human|agent> [--verbatim-file <UTF-8 file>] [--source <text>] [--resolves <id>]
  made: (--patch-file <review package> | --feedback-file <review package>) --item <id>
correction resolve <id> [<dir>]
  [--parts-file <inventory JSON>]
  --by agent --reasoning-file <file> [--applied-feedback <review package> --feedback-id <id>]
  described direction-review: omit --parts-file to bind current.direction.
  --json prints the recorded object. No command executes a patch or producer.
  Config patches come only from the selected applied item through Review feedback.
  For repaint, rebuild with assemble.edited_parts and use rig-create record parts --from <dir> --config <file>.`;
const common = ['--parts-file', '--by'];
function usage(why: string): never { refuse('CORRECTION_USAGE', `corrections: ${why}; ${CORRECTION_HELP}`, USAGE_EXIT); }
function objects(v: JsonObject[string]): JsonObject[] { return asArray(v).filter(isObject); }
function refuseLegacyViewEdit(path: string): never {
  return refuse('CORRECTION_LEGACY_VIEW_READ_ONLY', `${path}: numbered and draft correction views are read-only for new edits; preserve the original evidence and request, and run rig-create next to continue on current outputs`);
}
function partsInventoryIdentity(dir: string, project: JsonObject, file: string | undefined, stage: string): JsonObject {
  if (!file) usage('supply --parts-file with a parts inventory');
  const value = correctionJson(correctionBytes(dir, file));
  if (value.kind !== 'parts') {
    throw new CorrectionError('CORRECTION_SOURCE', 'use --parts-file with a parts inventory, or record a described correction on current.direction');
  }
  return validateCorrectionIdentity(dir, project, value, stage);
}

function meshDraftIdentity(dir: string, project: JsonObject, id: string): JsonObject {
  const draft = objects(project.drafts).find(d => d.id === id);
  if (!draft || !isObject(draft.parts)) throw new CorrectionError('CORRECTION_SOURCE', 'unknown draft');
  assertDraftHasRig(draft, `drafts[${id}]`);
  const draftParts = draft.parts;
  const files = objects(draftParts.files);
  const models = objects(draft.files).filter(f => String(f.path).endsWith('/skeleton.model.json'));
  const manifest = files.find(f => f.path === `${String(draftParts.path)}/parts.json`);
  if (!manifest || models.length !== 1) throw new CorrectionError('CORRECTION_SOURCE', 'draft needs one retained compiled model and parts manifest');
  const value = { kind: 'draft', id, config: draft.config as JsonObject,
    parts: { manifest, files: files.sort((a, b) => String(a.path) < String(b.path) ? -1 : 1) }, model: models[0]! };
  return structuredClone(validateCorrectionIdentity(dir, project, value, 'rig-review', false, false, true));
}

/** The retained Review mesh carrier has its own source selector, independent of correction CLI flags. */
function meshRigIdentity(dir: string, project: JsonObject, n: number): JsonObject {
  const version = versionRecord(project, n);
  if (!isObject(version.provenance) || !isObject(version.provenance.config)) throw new CorrectionError('CORRECTION_SOURCE', 'version needs retained provenance config');
  if (version.kind !== 'rig') throw new CorrectionError('CORRECTION_SOURCE', 'mesh edit needs a retained rig version');
  const { bytes, ...config } = version.provenance.config;
  if (!Object.hasOwn(config, 'path') || !Object.hasOwn(config, 'sha256') || Object.keys(config).length !== 2
    || (Object.hasOwn(version.provenance.config, 'bytes') && (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0))) {
    throw new CorrectionError('CORRECTION_MALFORMED', `versions[v${n}].provenance.config: expected path and sha256 with an optional nonnegative integer byte count`);
  }
  const model = correctionBinding(dir, `derived/review/v${n}/out/check/build/skeleton.model.json`);
  const value = { kind: 'rig', n, config, model };
  validateCorrectionIdentity(dir, project, value, 'rig-review');
  return value;
}
function localValidation(dir: string, project: JsonObject, now: number): Finding[] {
  const refusals: Finding[] = []; checkCorrections({dir,project,refusals,warnings:[]},now); return refusals;
}
function collectCorrectionBoundPaths(value: Json | undefined, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectCorrectionBoundPaths(item, out);
    return out;
  }
  if (!isObject(value)) return out;
  if (typeof value.path === 'string' && typeof value.sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.sha256)) {
    out.push(value.path);
  }
  if (typeof value.file === 'string') out.push(value.file);
  if (Array.isArray(value.files) && value.files.every((entry): entry is string => typeof entry === 'string')) {
    out.push(...value.files);
  }
  for (const child of Object.values(value)) collectCorrectionBoundPaths(child, out);
  return out;
}
/** Like choice ingestion, tolerate unrelated pre-existing holes but never a new finding or this record's own invalidity. */
function save(dir: string, file: string, beforeBytes: string, original: JsonObject, next: JsonObject, now: number, subject: string, assets: readonly string[] = []): void {
  const own = localValidation(dir,next,now)[0]; if (own) refuse(own.code,own.message);
  const fresh = newFindings(baselineOf(checkProject(dir,original,{now})),checkProject(dir,next,{now}).refusals)[0];
  if (fresh) refuse(fresh.code,fresh.message);
  // Refuse concurrent record replacement rather than overwriting another writer.
  if (correctionBytes(dir,'project.json').toString('utf8') !== beforeBytes) refuse('CORRECTION_SOURCE','project.json: changed during capture; retry against the current record');
  const bound = eligibleBoundPaths(assets.map(p => relative(dir, resolve(dir, p)).split(sep).join('/')));
  assertCleanProjectStep(dir, ['project.json']);
  assertCleanProjectStep(dir, bound, true);
  const tmp = join(dirname(file),`.correction-${process.pid}-${crypto.randomUUID()}.tmp`);
  try { writeFileSync(tmp,`${JSON.stringify(next,null,2)}\n`,{flag:'wx'});renameSync(tmp,file); }
  finally { rmSync(tmp,{force:true}); }
  commitToolWrite(dir, 'correction', ['project.json', ...bound], Buffer.from(beforeBytes, 'utf8'), subject);
}
function openStage(project: JsonObject, stage: string): void {
  const reopens=collectReopens(project,[]);
  if (collectSignoffs(project,[]).some(s=>s.stage===stage&&s.checkpoint===null&&liveSignoff(reopens,stage,s.at)) || objects(project.versions).some(v=>objects(v.verdicts).some(d=>d.review===stage&&d.verdict==='accepted'&&liveSignoff(reopens,stage,Date.parse(String(d.at)))))) throw new CorrectionError('CORRECTION_SOURCE',`approval for ${stage} is still live; record a human amendment with amend ${stage} before changing its corrections`);
}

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
type ReviewMeshAct = MeshReviewVerdictAct | DraftMeshVerdictAct | CommentMeshAct;
type StagedMeshAct = MeshDeltaCorrectionAct | DraftMeshVerdictAct | CommentMeshAct;

export function assertNewReviewMeshCorrectionAllowed(act: ReviewMeshAct, now: number): void {
  if (now >= legacyViewSince && isLegacyCorrectionIdentity(act.source.selector)) {
    refuseLegacyViewEdit('project.json.review_acts.source.selector');
  }
}

export type MeshDeltaCorrectionResult =
  | { status: 'applied'; code: null; object: null; correction: JsonObject }
  | { status: 'replayed'; code: null; object: null }
  | { status: 'superseded'; code: string; object: string; detail: string };

function meshDeltaRefusal(detail: string): never {
  const finding = correctionFinding('CORRECTION_MESH_DELTA_INVALID', 'corrections', detail);
  return refuse(finding.code, finding.message);
}

function meshDeltaArtifact(act: StagedMeshAct, entry: MeshEditEntry): JsonObject {
  const { skin, slot, attachment } = entry.edit;
  return { kind: 'mesh-delta', actId: act.actId, sourceHash: act.source.sourceHash, payloadSha256: entry.sha256, skin, slot, attachment };
}

function meshDeltaSource(dir: string, project: JsonObject, act: StagedMeshAct, now: number): JsonObject {
  if (!correctionsAdopted(project)) refuse('CORRECTION_CONTRACT_INVALID', 'corrections_contract: adopt corrections explicitly first');
  // A comment's mesh carrier needs no verdict (#982); it still binds a retained rig or draft.
  const selectorKind = (act.source.selector as { kind?: unknown } | null | undefined)?.kind;
  if (!isMeshEditAct(act) || !['rig', 'draft'].includes(String(selectorKind))
    || !Number.isFinite(Date.parse(act.at))) {
    return meshDeltaRefusal('expected a finalized act@8 mesh edit or act@10 mesh carrier for a retained rig or draft; publish the rig or draft and send the edit there');
  }
  const future = afterWriteTime('act.at', act.at, now);
  if (future) return meshDeltaRefusal(`${future}; the timestamp is in the future; correct the clocks before retrying`);
  const selector = act.source.selector;
  const on = selector.kind === 'draft'
    ? meshDraftIdentity(dir, project, selector.id)
    : meshRigIdentity(dir, project, selector.version);
  if (!isDeepStrictEqual(on.model, act.source.model)) return meshDeltaRefusal('the displayed act model differs from the retained source rig');
  return on;
}

function meshDeltaEntries(act: StagedMeshAct): Map<string, MeshEditEntry> {
  const entries = new Map<string, MeshEditEntry>();
  for (const entry of act.value.meshEdits) {
    const key = meshDeltaKey(meshDeltaArtifact(act, entry));
    const existing = entries.get(key);
    if (existing && !isDeepStrictEqual(existing, entry)) return meshDeltaRefusal('the same act and attachment carry conflicting mesh edits');
    entries.set(key, entry);
  }
  return entries;
}

function collectMeshDeltaCorrections(
  dir: string, project: JsonObject, act: StagedMeshAct, on: JsonObject,
  results: readonly MeshEditResult[], now: number, review?: ReviewMeshAct,
): { appended: JsonObject[]; returned: MeshDeltaCorrectionResult[] } {
  const entries = [...meshDeltaEntries(act).values()];
  if (results.length !== entries.length) return meshDeltaRefusal('expected one ordered Parts result for each unique act attachment');
  const records = objects(project.corrections);
  const known = new Map(records.filter(r => isObject(r.artifact) && r.artifact.kind === 'mesh-delta')
    .map(r => [meshDeltaKey(r.artifact as JsonObject), r]));
  const appended: JsonObject[] = [];
  const returned: MeshDeltaCorrectionResult[] = [];
  const commentAct = review?.schema === 'rig-review/act@10' ? review : undefined;
  const verdict = review && review.schema !== 'rig-review/act@10' ? reviewActVerdict(review)
    : commentAct ? { by: reviewActBy(commentAct), verbatim: reviewActVerbatim(commentAct), source: commentSource(commentAct) } : null;
  const comment = verdict ? String(verdict.verbatim) : act.value.comments?.map(item => item.text).join('\n\n');
  let chainedRig: string | undefined;
  for (const [index, result] of results.entries()) {
    const entry = entries[index]!;
    const artifact = meshDeltaArtifact(act, entry);
    const key = meshDeltaKey(artifact);
    const { input } = result;
    const rig = resolve(input.rig);
    if (input.actId !== act.actId || input.actSourceHash !== act.source.sourceHash || input.payloadSha256 !== entry.sha256
      || input.part !== entry.edit.attachment || !isDeepStrictEqual(input.edit, entry.edit) || chainedRig !== undefined && rig !== chainedRig) {
      return meshDeltaRefusal('Parts result does not follow the act and the current revision chain');
    }
    const prior = known.get(key);
    if (prior && (!isDeepStrictEqual(prior.artifact, artifact) || !isDeepStrictEqual(prior.on, on))) {
      return meshDeltaRefusal('completed act and attachment have a different source or payload binding');
    }
    chainedRig = rig;
    if (result.status === 'superseded') {
      if (result.problem.code !== 'REMESH_DELTA_ACT_SUPERSEDED') return meshDeltaRefusal('expected the Parts superseded result');
      returned.push({ status: 'superseded', ...result.problem });
      continue;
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
      returned.push({ status: 'replayed', code: null, object: null });
      continue;
    }
    if (prior) return meshDeltaRefusal('Parts reported a new write for an already completed act attachment; replay from the recorded revision');
    const out = resolve(input.out);
    chainedRig = out;
    const revision = relative(dir, out).split(sep).join('/');
    if (!revision || revision === '..' || revision.startsWith('../')) return meshDeltaRefusal('Parts must return a retained project-relative revision');
    const written = result.written.map(path => {
      if (posix.isAbsolute(path) || path.split('/').some(piece => !piece || piece === '.' || piece === '..')) {
        return meshDeltaRefusal('Parts written paths must be literal paths relative to the revision');
      }
      return correctionBinding(dir, `${revision}/${path}`);
    });
    const record: JsonObject = {
      schema: CORRECTION_SPEC, id: `mesh-${correctionHash(Buffer.from(key)).slice(0, 59)}`, path: 'made',
      by: verdict?.by ?? 'user', at: act.at, verbatim: comment?.trim() ? comment : null, stage: 'rig-review', on, artifact,
      ...(verdict ? { source: verdict.source } : {}),
      resolves: null, closure: { by: 'agent', at: new Date(now).toISOString(), reasoning: 'Applied the finalized Review mesh edit through Parts.' },
      outcome: { kind: 'mesh-delta', revision, code: null, object: null, provenance: structuredClone(result.provenance), written },
    };
    appended.push(record);
    returned.push({ status: 'applied', code: null, object: null, correction: record });
  }
  if (appended.length) {
    openStage(project, 'rig-review');
    if (appended.some(record => !correctionIsLive(project, record))) return meshDeltaRefusal('the act predates the live rig-review');
  }
  return { appended, returned };
}

function rethrowCorrectionError(error: unknown): never {
  if (error instanceof CorrectionError) {
    const finding = correctionFinding(error.code, 'corrections', error.message);
    refuse(finding.code, finding.message);
  }
  throw error;
}

/** Atomically append the completed outcomes from one already-applied act. */
export function recordMeshDeltaCorrections(
  projectDir: string, act: MeshDeltaCorrectionAct, results: readonly MeshEditResult[], now: number,
): readonly MeshDeltaCorrectionResult[] {
  const dir = resolve(projectDir);
  try {
    const before = correctionBytes(dir, 'project.json');
    const project = correctionJson(before);
    if (now >= legacyViewSince && isLegacyCorrectionIdentity(act.source.selector)
      && results.some(result => result.status === 'applied')) refuseLegacyViewEdit('project.json.corrections');
    const on = meshDeltaSource(dir, project, act, now);
    const { appended, returned } = collectMeshDeltaCorrections(dir, project, act, on, results, now);
    if (appended.length) {
      const subject = toolListSubject('correction', `mesh-delta ${shortHistoryId(act.actId)} (`,
        appended.map(row => String((row.artifact as JsonObject).attachment)), ')');
      save(dir, join(dir, 'project.json'), before.toString('utf8'), project,
        { ...project, corrections: [...asArray(project.corrections), ...appended] }, now, subject);
    }
    return returned;
  } catch (error) { return rethrowCorrectionError(error); }
}

function stageMeshDeltaCorrections(
  dir: string, original: JsonObject, act: StagedMeshAct, paths: Omit<MeshEditPaths, 'out'>,
  now: number, review?: ReviewMeshAct,
): { appended: JsonObject[]; returned: MeshDeltaCorrectionResult[]; discard: () => void } {
  const on = meshDeltaSource(dir, original, act, now);
  meshDeltaEntries(act);
  const derived = join(dir, 'derived');
  if (!lstatSync(derived).isDirectory()) return meshDeltaRefusal('derived must be a retained project directory');
  const root = mkdtempSync(join(derived, 'mesh-delta-'));
  const discard = () => rmSync(root, { force: true, recursive: true });
  try {
    const results = applyMeshEdits(dir, act as MeshEditAct, (_entry, prior) => ({
      rig: resolve(dir, paths.rig), config: resolve(dir, paths.config), parts: resolve(dir, paths.parts),
      out: join(root, String(prior.length + 1)),
    }));
    const collected = collectMeshDeltaCorrections(dir, original, act, on, results, now, review);
    if (!collected.appended.length) discard();
    return { ...collected, discard };
  } catch (error) { discard(); throw error; }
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
      next.corrections = [...asArray(original.corrections), ...appended];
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
    next.corrections = [...asArray(original.corrections), ...appended];
    return discard;
  } catch (error) { return rethrowCorrectionError(error); }
}

/** In read-only mode, only send a complete, already-recorded revision chain to Parts. */
function replayLegacyMeshDeltaCorrections(
  dir: string, project: JsonObject, act: MeshDeltaCorrectionAct, paths: Omit<MeshEditPaths, 'out'>, now: number,
): readonly MeshDeltaCorrectionResult[] {
  const path = 'project.json.corrections';
  const on = meshDeltaSource(dir, project, act, now);
  const entries = meshDeltaEntries(act);
  const rig = resolve(dir, paths.rig);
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
  try { actual = treeFiles(rig, '.'); }
  catch { return refuseLegacyViewEdit(path); }
  const head = chain.slice(earliestHead).findIndex(({ outcome }) => {
    const expected = new Map(objects(outcome.written).map(file => [file.path, file.sha256]));
    return actual.length > 0 && actual.length === expected.size
      && actual.every(file => file.sha256 === expected.get(`${String(outcome.revision)}/${file.path.slice(2)}`));
  });
  if (head < 0) return refuseLegacyViewEdit(path);
  const retainedPaths = new Set(chain.slice(0, earliestHead + head + 1).map(record => record.path));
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
  const dir = resolve(projectDir);
  const before = correctionBytes(dir, 'project.json');
  const project = correctionJson(before);
  if (now >= legacyViewSince && isLegacyCorrectionIdentity(act.source.selector)) {
    try { return replayLegacyMeshDeltaCorrections(dir, project, act, paths, now); }
    catch (error) { return rethrowCorrectionError(error); }
  }
  const { appended, returned, discard } = stageMeshDeltaCorrections(dir, project, act, paths, now);
  try {
    if (appended.length) {
      const subject = toolListSubject('correction', `mesh-delta ${shortHistoryId(act.actId)} (`,
        appended.map(row => String((row.artifact as JsonObject).attachment)), ')');
      save(dir, join(dir, 'project.json'), before.toString('utf8'), project,
        { ...project, corrections: [...asArray(project.corrections), ...appended] }, now, subject);
    }
  } catch (error) { discard(); return rethrowCorrectionError(error); }
  return returned;
}

export function correctionCommand(args: string[], now: number, runner?: ReviewReadRunner): {stdout:string;exit:number;stderr?:string} {
  try { return command(args,now,runner); } catch(e) { if(e instanceof ReviewReadError) refuse(e.code,e.message); if(e instanceof DirectionError) refuse(e.code,e.message); if(e instanceof CorrectionError) { const f=correctionFinding(e.code,'corrections',e.message);refuse(f.code,f.message); } throw e; }
}
function command(args:string[],now:number,runner?:ReviewReadRunner): {stdout:string;exit:number;stderr?:string} {
  if(args.some(arg=>arg==='--direction-patch-file'||arg.startsWith('--direction-patch-file=')))refuse('CORRECTION_DIRECTION_PATCH_FILE_REMOVED','project.json.corrections: --direction-patch-file was removed; numbered direction posts are read-only — write the current direction spec with rig-create direction write [<dir>] --file <intent.json> and record the compose output with rig-create record direction --from <compose out> --direction specs/direction/direction.json',USAGE_EXIT);
  const action=args[0];const opts:Record<string,string>={};const positional:string[]=[];let json=false;
  const allowed=action==='record'?[...common,'--id','--path','--stage','--verbatim-file','--source','--resolves','--patch-file','--feedback-file','--item']:action==='resolve'?[...common,'--reasoning-file','--applied-feedback','--feedback-id']:[];
  for(let i=1;i<args.length;i++) {const arg=args[i] as string;if(arg==='--json'){if(json)usage('duplicate --json');json=true;}else if(allowed.includes(arg)){const value=args[++i];if(!value||value.startsWith('--')||opts[arg]!==undefined)usage(`${arg} requires one value`);opts[arg]=value;}else if(arg.startsWith('-'))usage(`unknown ${arg}`);else positional.push(arg);}
  if(!['--adopt','record','resolve'].includes(action??'')||positional.length>(action==='resolve'?2:1))usage('invalid action or directory count');
  if(action==='resolve'&&!positional[0])usage('resolve requires correction id');
  const dir=resolve(positional[action==='resolve'?1:0]??process.cwd());
  readProject(dir);
  const release=acquireBoundJobWrite(dir,undefined,true);
  try {
  const {file,project}=readProject(dir);const originalBytes=correctionBytes(dir,'project.json').toString('utf8');const next=structuredClone(project);const at=new Date(now).toISOString();
  if(action==='--adopt') {
    if (next.corrections_contract !== undefined) {
      const invalid=localValidation(dir,next,now)[0];if(invalid)refuse(invalid.code,invalid.message);
      if(correctionsAdopted(next))return{stdout:'correction: already adopted; original adoption preserved',exit:0};
    }
    next.corrections_contract={schema:CORRECTIONS_SPEC,adopted_at:at};next.corrections=next.corrections??[];
    save(dir,file,originalBytes,project,next,now,toolSubject('correction', `adopt ${CORRECTIONS_SPEC}`));
    return{stdout:json?JSON.stringify(next.corrections_contract):'correction: adopted; historical records preserved',exit:0};
  }
  if(!correctionsAdopted(next))throw new CorrectionError('CORRECTION_CONTRACT_INVALID','adopt corrections explicitly first');
  const records=objects(next.corrections);
  let record:JsonObject;
  let coverage = '';
  if(action==='record') {
    const stage=opts['--stage'];const path=opts['--path'];
    const by=opts['--by'];
    if(!opts['--id']||!stage||!CORRECTION_STAGES.includes(stage)||!['described','made'].includes(path??'')||!by)usage('record requires id/path/stage/by');
    const currentDirection = path === 'described' && stage === 'direction-review';
    const replaced = records.find(row => row.id === opts['--resolves']);
    // An earlier release's open request on a retired view can still be replaced on current outputs.
    if (replaced && isLegacyCorrectionIdentity(replaced.on) && replaced[CORRECTION_VIEW_STAMP] === true) {
      refuseLegacyViewEdit(`project.json.corrections[${String(replaced.id)}].on`);
    }
    if (currentDirection && opts['--parts-file']) usage('direction description takes no --parts-file');
    if (!currentDirection && !opts['--parts-file']) usage('supply --parts-file with a parts inventory');
    openStage(next,stage);
    const on = currentDirection ? currentDirectionIdentity(next) : partsInventoryIdentity(dir, next, opts['--parts-file'], stage);
    let artifact:JsonObject;let verbatim:string;
    if(path==='described') {
      if(opts['--patch-file']||opts['--feedback-file']||opts['--item']||!opts['--verbatim-file'])usage('described requires only verbatim text, not producer artifact flags');
      artifact={kind:'description'};verbatim=readVerbatim(opts['--verbatim-file']);
    }else {
      if(by!=='user')throw new CorrectionError('CORRECTION_MALFORMED','made requires --by user');
      if(Number(Boolean(opts['--patch-file']))+Number(Boolean(opts['--feedback-file']))!==1)usage('made requires exactly one patch-file or feedback-file');
      if(!opts['--item']||opts['--verbatim-file'])usage('API capture requires item and uses its summary verbatim');
      const input = feedbackPackageInput(dir, (opts['--feedback-file'] ?? opts['--patch-file']) as string, false);
      const read = readReview(dir,input,runner);
      const feedback=read.value;
      const items=selectedReviewFeedback(feedback,opts['--item'] as string);const item=items[0];
      if(items.length!==1||!item||typeof item.summary!=='string'||!isObject(item.context)||!isObject(item.context.applied))throw new CorrectionError('CORRECTION_APPLIED_INVALID','session needs exactly one applied item');
      verbatim=item.summary;const applied=item.context.applied;
      if(opts['--patch-file'] && applied.schema!=='rig-review-applied/2')throw new CorrectionError('CORRECTION_APPLIED_INVALID','patch-file requires a config patch applied through Review');
      if(applied.schema==='rig-review-applied/2' && on.kind!=='post') artifact={kind:'config-patch',state:'preview/pending',feedback:{file:read.file,item_id:opts['--item']},review_read:read.receipt};
      else artifact={kind:'unsupported',operation:applied.schema==='rig-review-applied/3'?'mesh-delta':String(applied.op).includes('retarget')?'retarget':String(applied.op).includes('key')?'keyed-animation':'other',reason:'No checked create adapter for this producer-owned operation',files:[read.file],producer_schema:String(applied.schema),review_read:read.receipt};
    }
    record={schema:currentDirection?DIRECTION_CORRECTION_SPEC:CORRECTION_SPEC,id:opts['--id'],path:path as string,by,at,verbatim,stage,on,artifact,outcome:null,resolves:opts['--resolves']??null,
      // This release's writer binds only Parts or current direction; the stamp marks a record that met the retired-view rule.
      [CORRECTION_VIEW_STAMP]:true};
    if(opts['--source']!==undefined)record.source=opts['--source'];
    next.corrections=[...asArray(next.corrections),record];
  } else {
    const matches=records.filter(r=>r.id===positional[0]);
    if(matches.length!==1)throw new CorrectionError('CORRECTION_SOURCE','resolve requires one existing correction');
    record=matches[0] as JsonObject;
    if(isObject(record.artifact)&&record.artifact.kind==='direction-patch')refuse('CORRECTION_DIRECTION_PATCH_FILE_REMOVED','project.json.corrections: --direction-patch-file was removed; numbered direction posts are read-only — write the current direction spec with rig-create direction write [<dir>] --file <intent.json> and record the compose output with rig-create record direction --from <compose out> --direction specs/direction/direction.json',USAGE_EXIT);
    if(record.outcome!==null)throw new CorrectionError('CORRECTION_OUTCOME','closure is write-once');
    if(!correctionIsLive(next,record))throw new CorrectionError('CORRECTION_SOURCE','superseded correction cannot close a current review');
    const artifact=record.artifact;
    if (!isObject(artifact)) throw new CorrectionError('CORRECTION_MALFORMED', 'restore the recorded correction artifact before resolving');
    if (artifact.kind === 'part-image') {
      throw new CorrectionError('CORRECTION_OUTCOME', 'retain the part-image correction and record new edited parts through assemble.edited_parts and rig-create record parts');
    }
    const directionDescription = record.schema === DIRECTION_CORRECTION_SPEC && artifact.kind === 'description';
    if (!directionDescription && isObject(record.on) && (record.on.kind === 'rig' || record.on.kind === 'post')) {
      throw new CorrectionError('CORRECTION_OUTCOME', 'retain the numbered correction and use the current output workflow for new work');
    }
    {
      // Only a capture this release stamped is held read-only; an earlier release's request still resolves as it did there.
      const migratingDirection = directionDescription && isObject(record.on) && record.on.kind === 'post';
      if (!migratingDirection && isLegacyCorrectionIdentity(record.on) && record[CORRECTION_VIEW_STAMP] === true) {
        refuseLegacyViewEdit(`project.json.corrections[${String(record.id)}].on`);
      }
      const replaced = records.find(row => row.id === record.resolves);
      if (!migratingDirection && replaced && isLegacyCorrectionIdentity(replaced.on) && replaced[CORRECTION_VIEW_STAMP] === true) {
        refuseLegacyViewEdit(`project.json.corrections[${String(replaced.id)}].on`);
      }
    }
    if(opts['--by']!=='agent'||!opts['--reasoning-file'])usage('resolve requires --by agent --reasoning-file');
    openStage(next,String(record.stage));
    if(artifact.kind==='unsupported')throw new CorrectionError('CORRECTION_UNSUPPORTED_OUTCOME','unsupported operation cannot claim checked completion');
    if((opts['--applied-feedback']===undefined)!==(opts['--feedback-id']===undefined))usage('applied-feedback and feedback-id are paired');
    if(artifact.kind==='description'&&(opts['--applied-feedback']||opts['--feedback-id']))usage('described closures take no Apply flags');
    if(artifact.kind==='config-patch') {
      if(opts['--applied-feedback']) {
        const previousPatch = artifact.review_read === undefined ? undefined : correctionApplied(dir,artifact).applied.patch;
        const read=readReview(dir,feedbackPackageInput(dir,opts['--applied-feedback'],isObject(record.on)&&record.on.kind==='draft'),runner);
        const selected=selectedReviewFeedback(read.value,opts['--feedback-id'] as string);
        const selectedApplied=selected.length===1 && isObject(selected[0]?.context) ? selected[0].context.applied : undefined;
        if(previousPatch !== undefined && (!isObject(selectedApplied) || !isDeepStrictEqual(previousPatch,selectedApplied.patch)))throw new CorrectionError('CORRECTION_APPLIED_INVALID','selected Apply patch differs from the captured correction');
        artifact.feedback={file:read.file,item_id:opts['--feedback-id'] as string};
        artifact.review_read=read.receipt;
      }
      const {item, applied}=correctionApplied(dir,artifact);
      if (isObject(applied.check) && isObject(applied.check.bars)) coverage = correctionCheckCoverage(applied.check);
      // A preview's human words cannot silently change when an Apply is attached.
      if(record.verbatim!==item.summary)throw new CorrectionError('CORRECTION_APPLIED_INVALID','selected feedback summary differs from retained human correction');
      artifact.state='applied-and-checked';
    }
    if (directionDescription) {
      if (opts['--parts-file']) usage('direction description closure takes no --parts-file');
      record.outcome = currentDirectionIdentity(next, 'CORRECTION_OUTCOME');
    } else {
      record.outcome=partsInventoryIdentity(dir, next, opts['--parts-file'], String(record.stage));
    }
    record.closure={by:'agent',at,reasoning:readVerbatim(opts['--reasoning-file']) + (coverage ? `\n${coverage}` : '')};
  }
  const bound = [
    ...(opts['--parts-file'] ? [opts['--parts-file']] : []),
    ...collectCorrectionBoundPaths(action === 'record' ? { on: record.on, artifact: record.artifact } : { artifact: record.artifact, outcome: record.outcome }),
  ];
  const subject = toolSubject('correction', `${action!} ${String(record.id)} (${String(record.stage)})`);
  save(dir,file,originalBytes,project,next,now,subject,bound);
  return{stdout:json?JSON.stringify(record,null,2):`correction: ${action==='record'?'recorded':'resolved'} ${String(record.id)}; stage unchanged${coverage ? `\n${coverage}` : ''}`,exit:0};
  } finally { release(); }
}

/** Public approval paths that do not run checkProject still share the correction validator. */
export function assertCorrectionApproval(dir:string,project:JsonObject,stage:string,now:number,signoff?:JsonObject):void {
  const invalid=localValidation(dir,project,now)[0]??correctionApprovalFindings(project,stage,signoff)[0];if(invalid)refuse(invalid.code,invalid.message);
}
