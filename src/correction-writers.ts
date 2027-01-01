/** Human correction capture through Review's read-only feedback CLI. */
import { isDeepStrictEqual } from 'node:util';
import { readReview, selectedReviewFeedback, ReviewReadError, type ReviewReadRunner } from './review-read.ts';
import { DIRECTION_CORRECTION_SPEC, DirectionError } from './direction.ts';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { asArray, checkProject, collectSignoffs, isObject, type Finding } from './check.ts';
import { treeFiles } from './current.ts';
import { legacyViewSince } from './correction-legacy-view.ts';
import { CORRECTIONS_SPEC, CORRECTION_SPEC, CORRECTION_VIEW_STAMP, CORRECTION_STAGES, CorrectionError, checkCorrections, correctionApplied, correctionCheckCoverage, correctionApprovalFindings, currentDirectionIdentity, feedbackPackageInput, correctionBytes, correctionFinding, correctionIsLive, correctionJson, correctionsAdopted, isLegacyCorrectionIdentity, validateCorrectionIdentity, versionRecord } from './corrections.ts';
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
import { applyMeshEdits, type MeshEditAct, type MeshEditPaths, type MeshEditResult } from './mesh-edit.ts';
import type { JsonObject } from './templates.ts';
import { eligibleBoundPaths } from './writer-commit-paths.ts';
import { attachApply, captureArtifact, type FeedbackReader } from './correction-writers-feedback.ts';
import { usage } from './correction-writers-options.ts';
import { collectCorrectionBoundPaths, replaceCorrectionRecord } from './correction-writers-files.ts';
import { assertMeshAct, meshDraftSource, meshRigSource, validMeshPath, type MeshDeltaCorrectionAct } from './correction-writers-source.ts';
import { refuseLegacyViewEdit, retainedMeshPaths } from './correction-writers-replay.ts';
import { bindMeshBatch, meshDeltaEntries, stageMeshBatch, type MeshDeltaCorrectionResult } from './correction-writers-batch.ts';
import { correctionOptions, correctionProject, correctionWriteInput } from './correction-writers-input.ts';

export type { MeshDeltaCorrectionAct } from './correction-writers-source.ts';
export type { MeshDeltaCorrectionResult } from './correction-writers-batch.ts';
export { CORRECTION_HELP } from './correction-writers-options.ts';

function objects(v: JsonObject[string]): JsonObject[] { return asArray(v).filter(isObject); }
function partsInventoryIdentity(dir: string, project: JsonObject, file: string | undefined, stage: string): JsonObject {
  if (!file) usage('supply --parts-file with a parts inventory');
  const value = correctionJson(correctionBytes(dir, file));
  if (value.kind !== 'parts') {
    throw new CorrectionError('CORRECTION_SOURCE', 'use --parts-file with a parts inventory, or record a described correction on current.direction');
  }
  return validateCorrectionIdentity(dir, project, value, stage);
}

/** Only first adoption may initialize an absent list. Never overwrite a partial record. */
function correctionList(project: JsonObject) {
  if (!Array.isArray(project.corrections)) {
    const why = project.corrections === undefined ? 'adopted contract needs an explicit list' : 'expected list';
    const finding = correctionFinding('CORRECTION_MALFORMED', 'corrections', why);
    refuse(finding.code, finding.message);
  }
  return project.corrections;
}

function localValidation(dir: string, project: JsonObject, now: number): Finding[] {
  const refusals: Finding[] = []; checkCorrections({dir,project,refusals,warnings:[]},now); return refusals;
}
/** Like choice ingestion, tolerate unrelated pre-existing holes but never a new finding or this record's own invalidity. */
function save(dir: string, file: string, beforeBytes: Buffer, original: JsonObject, next: JsonObject, now: number, subject: string, assets: readonly string[] = []): void {
  const own = localValidation(dir,next,now)[0]; if (own) refuse(own.code,own.message);
  const fresh = newFindings(baselineOf(checkProject(dir,original,{now})),checkProject(dir,next,{now}).refusals)[0];
  if (fresh) refuse(fresh.code,fresh.message);
  // Refuse concurrent record replacement rather than overwriting another writer.
  if (!correctionBytes(dir,'project.json').equals(beforeBytes)) refuse('CORRECTION_SOURCE','project.json: changed during capture; retry against the current record');
  const bound = eligibleBoundPaths(assets.map(p => relative(dir, resolve(dir, p)).split(sep).join('/')));
  assertCleanProjectStep(dir, ['project.json']);
  assertCleanProjectStep(dir, bound, true);
  replaceCorrectionRecord(file, next);
  commitToolWrite(dir, 'correction', ['project.json', ...bound], beforeBytes, subject);
}
function openStage(project: JsonObject, stage: string): void {
  const reopens=collectReopens(project,[]);
  if (collectSignoffs(project,[]).some(s=>s.stage===stage&&s.checkpoint===null&&liveSignoff(reopens,stage,s.at)) || objects(project.versions).some(v=>objects(v.verdicts).some(d=>d.review===stage&&d.verdict==='accepted'&&liveSignoff(reopens,stage,Date.parse(String(d.at)))))) throw new CorrectionError('CORRECTION_SOURCE',`approval for ${stage} is still live; record a human amendment with amend ${stage} before changing its corrections`);
}

type ReviewMeshAct = MeshReviewVerdictAct | DraftMeshVerdictAct | CommentMeshAct;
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

function rethrowCorrectionError(error: unknown): never {
  if (error instanceof CorrectionError) {
    const finding = correctionFinding(error.code, 'corrections', error.message);
    refuse(finding.code, finding.message);
  }
  throw error;
}

function saveMeshBatch(dir: string, before: Buffer, project: JsonObject, appended: JsonObject[], now: number, actId: string): void {
  if (!appended.length) return;
  const subject = toolListSubject('correction', `mesh-delta ${shortHistoryId(actId)} (`,
    appended.map(row => String((row.artifact as JsonObject).attachment)), ')');
  save(dir, join(dir, 'project.json'), before, project,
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
  const before = correctionBytes(dir, 'project.json');
  const project = correctionWriteInput(dir, before);
  if (now >= legacyViewSince && isLegacyCorrectionIdentity(act?.source?.selector)) {
    try { return replayLegacyMeshDeltaCorrections(dir, project, act, paths, now); }
    catch (error) { return rethrowCorrectionError(error); }
  }
  const { appended, returned, discard } = stageMeshDeltaCorrections(dir, project, act, paths, now);
  try {
    saveMeshBatch(dir, before, project, appended, now, act.actId);
  } catch (error) { discard(); return rethrowCorrectionError(error); }
  return returned;
}

export function correctionCommand(args: string[], now: number, runner?: ReviewReadRunner): {stdout:string;exit:number;stderr?:string} {
  try { return command(args, now, runner); }
  catch (error) {
    if (error instanceof ReviewReadError || error instanceof DirectionError) refuse(error.code, error.message);
    return rethrowCorrectionError(error);
  }
}
function command(args:string[],now:number,runner?:ReviewReadRunner): {stdout:string;exit:number;stderr?:string} {
  const options = correctionOptions(args, now);
  correctionProject(options.dir);
  const release = acquireBoundJobWrite(options.dir, undefined, true);
  try { return writeCorrection(options, now, runner); }
  finally { release(); }
}

function writeCorrection({ action, opts, positional, json, dir }: ReturnType<typeof correctionOptions>, now: number, runner?: ReviewReadRunner) {
  const { file, project, bytes } = correctionProject(dir);
  const next = structuredClone(project);
  const at = new Date(now).toISOString();
  if(action==='--adopt') {
    if (next.corrections_contract !== undefined) {
      const invalid=localValidation(dir,next,now)[0];if(invalid)refuse(invalid.code,invalid.message);
      if(correctionsAdopted(next))return{stdout:'correction: already adopted; original adoption preserved',exit:0};
    }
    next.corrections_contract = { schema: CORRECTIONS_SPEC, adopted_at: at };
    if (next.corrections === undefined) next.corrections = [];
    save(dir,file,bytes,project,next,now,toolSubject('correction', `adopt ${CORRECTIONS_SPEC}`));
    return{stdout:json?JSON.stringify(next.corrections_contract):'correction: adopted; historical records preserved',exit:0};
  }
  if(!correctionsAdopted(next))throw new CorrectionError('CORRECTION_CONTRACT_INVALID','adopt corrections explicitly first');
  const readFeedback: FeedbackReader = (path, id, draft) => {
    const { file, receipt, value } = readReview(dir, feedbackPackageInput(dir, path, draft), runner);
    return { file, receipt, items: selectedReviewFeedback(value, id) };
  };
  const change = { dir, opts, positional, next, at, readFeedback };
  const { record, coverage } = action === 'record' ? captureCorrection(change) : resolveCorrection(change);
  const bound = [
    ...(opts['--parts-file'] ? [opts['--parts-file']] : []),
    ...collectCorrectionBoundPaths(action === 'record' ? { on: record.on, artifact: record.artifact } : { artifact: record.artifact, outcome: record.outcome }),
  ];
  const subject = toolSubject('correction', `${action!} ${String(record.id)} (${String(record.stage)})`);
  save(dir,file,bytes,project,next,now,subject,bound);
  return{stdout:json?JSON.stringify(record,null,2):`correction: ${action==='record'?'recorded':'resolved'} ${String(record.id)}; stage unchanged${coverage ? `\n${coverage}` : ''}`,exit:0};
}

type CorrectionChange = Pick<ReturnType<typeof correctionOptions>, 'dir' | 'opts' | 'positional'> & {
  next: JsonObject; at: string; readFeedback: FeedbackReader;
};

function captureCorrection({ dir, opts, next, at, readFeedback }: CorrectionChange) {
  const stage = opts['--stage'];
  const path = opts['--path'];
  const by = opts['--by'];
  if (!opts['--id'] || !stage || !CORRECTION_STAGES.includes(stage) || !['described', 'made'].includes(path) || !by) {
    usage('record requires id/path/stage/by');
  }
  const currentDirection = path === 'described' && stage === 'direction-review';
  const replaced = objects(next.corrections).find(row => row.id === opts['--resolves']);
  // An earlier release's open request on a retired view can still be replaced on current outputs.
  if (replaced && isLegacyCorrectionIdentity(replaced.on) && replaced[CORRECTION_VIEW_STAMP] === true) {
    refuseLegacyViewEdit(`project.json.corrections[${String(replaced.id)}].on`);
  }
  if (currentDirection && opts['--parts-file']) usage('direction description takes no --parts-file');
  if (!currentDirection && !opts['--parts-file']) usage('supply --parts-file with a parts inventory');
  const history = correctionList(next);
  openStage(next, stage);
  const on = currentDirection ? currentDirectionIdentity(next) : partsInventoryIdentity(dir, next, opts['--parts-file'], stage);
  const { artifact, verbatim } = captureArtifact(opts, on, readFeedback);
  const record: JsonObject = {
    schema: currentDirection ? DIRECTION_CORRECTION_SPEC : CORRECTION_SPEC,
    id: opts['--id'], path, by, at, verbatim, stage, on, artifact, outcome: null, resolves: opts['--resolves'] ?? null,
    // The stamp marks a record that met the retired-view rule.
    [CORRECTION_VIEW_STAMP]: true,
  };
  if (opts['--source'] !== undefined) record.source = opts['--source'];
  next.corrections = [...history, record];
  return { record, coverage: '' };
}

function resolveCorrection({ dir, opts, positional, next, at, readFeedback }: CorrectionChange) {
  const records = objects(next.corrections);
  const matches = records.filter(r => r.id === positional[0]);
  if(matches.length!==1)throw new CorrectionError('CORRECTION_SOURCE','resolve requires one existing correction');
  const record = matches[0]!;
  if(isObject(record.artifact)&&record.artifact.kind==='direction-patch')refuse('CORRECTION_DIRECTION_PATCH_FILE_REMOVED','project.json.corrections: --direction-patch-file was removed; numbered direction posts are read-only — write the current direction spec with rig-create direction write [<dir>] --file <intent.json> and record the compose output with rig-create record direction --from <compose out> --direction specs/direction/direction.json',USAGE_EXIT);
  if(record.outcome!==null)throw new CorrectionError('CORRECTION_OUTCOME','closure is write-once');
  if(!correctionIsLive(next,record))throw new CorrectionError('CORRECTION_SOURCE','superseded correction cannot close a current review');
  const artifact = record.artifact;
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
  let coverage = '';
  if (artifact.kind === 'config-patch') {
    const summary = attachApply(opts, record, artifact, readFeedback, retained => correctionApplied(dir, retained));
    if (summary) coverage = correctionCheckCoverage(summary);
  }
  if (directionDescription) {
    if (opts['--parts-file']) usage('direction description closure takes no --parts-file');
    record.outcome = currentDirectionIdentity(next, 'CORRECTION_OUTCOME');
  } else {
    record.outcome=partsInventoryIdentity(dir, next, opts['--parts-file'], String(record.stage));
  }
  record.closure={by:'agent',at,reasoning:readVerbatim(opts['--reasoning-file']) + (coverage ? `\n${coverage}` : '')};
  return { record, coverage };
}

/** Public approval paths that do not run checkProject still share the correction validator. */
export function assertCorrectionApproval(dir:string,project:JsonObject,stage:string,now:number,signoff?:JsonObject):void {
  const invalid=localValidation(dir,project,now)[0]??correctionApprovalFindings(project,stage,signoff)[0];if(invalid)refuse(invalid.code,invalid.message);
}
