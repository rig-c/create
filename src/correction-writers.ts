/** Human correction capture through Review's read-only feedback CLI. */
import { isObject } from './check-context.ts';
import { collectCorrectionBoundPaths } from './correction-writers-files.ts';
import { attachApply, captureArtifact, type FeedbackReader } from './correction-writers-feedback.ts';
import { correctionOptions, correctionProject } from './correction-writers-input.ts';
import { usage } from './correction-writers-options.ts';
import { refuseLegacyViewEdit } from './correction-writers-replay.ts';
import {
  correctionList, localValidation, objects, openStage, partsInventoryIdentity, rethrowCorrectionError, saveCorrectionRecord,
} from './correction-writers-save.ts';
import {
  CORRECTIONS_SPEC, CORRECTION_SPEC, CORRECTION_STAGES, CORRECTION_VIEW_STAMP, CorrectionError, correctionApplied,
  correctionApprovalFindings, correctionCheckCoverage, correctionIsLive, correctionsAdopted, currentDirectionIdentity,
  feedbackPackageInput, isLegacyCorrectionIdentity,
} from './corrections.ts';
import { DIRECTION_CORRECTION_SPEC, DirectionError } from './direction.ts';
import { toolSubject } from './history-subjects.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { readVerbatim } from './record-input.ts';
import { USAGE_EXIT, refuse } from './refusal.ts';
import { ReviewReadError, readReview, selectedReviewFeedback, type ReviewReadRunner } from './review-read.ts';
import type { JsonObject } from './templates.ts';

export type { MeshDeltaCorrectionAct } from './correction-writers-source.ts';
export type { MeshDeltaCorrectionResult } from './correction-writers-batch.ts';
export { CORRECTION_HELP } from './correction-writers-options.ts';
export {
  assertNewReviewMeshCorrectionAllowed, recordMeshDeltaCorrections, stageReviewMeshDeltaCorrections, applyMeshDeltaCorrections,
} from './correction-writers-mesh-flow.ts';

export function correctionCommand(args: string[], now: number, runner?: ReviewReadRunner): { stdout: string; exit: number; stderr?: string } {
  try { return command(args, now, runner); }
  catch (error) {
    if (error instanceof ReviewReadError || error instanceof DirectionError) refuse(error.code, error.message);
    return rethrowCorrectionError(error);
  }
}

function command(args: string[], now: number, runner?: ReviewReadRunner): { stdout: string; exit: number; stderr?: string } {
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
  if (action === '--adopt') {
    if (next.corrections_contract !== undefined) {
      const invalid = localValidation(dir, next, now)[0];
      if (invalid) refuse(invalid.code, invalid.message);
      if (correctionsAdopted(next)) return { stdout: 'correction: already adopted; original adoption preserved', exit: 0 };
    }
    next.corrections_contract = { schema: CORRECTIONS_SPEC, adopted_at: at };
    if (next.corrections === undefined) next.corrections = [];
    saveCorrectionRecord(dir, file, bytes, project, next, now, toolSubject('correction', `adopt ${CORRECTIONS_SPEC}`));
    return { stdout: json ? JSON.stringify(next.corrections_contract) : 'correction: adopted; historical records preserved', exit: 0 };
  }
  if (!correctionsAdopted(next)) throw new CorrectionError('CORRECTION_CONTRACT_INVALID', 'adopt corrections explicitly first');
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
  saveCorrectionRecord(dir, file, bytes, project, next, now, subject, bound);
  return { stdout: json ? JSON.stringify(record, null, 2) : `correction: ${action === 'record' ? 'recorded' : 'resolved'} ${String(record.id)}; stage unchanged${coverage ? `\n${coverage}` : ''}`, exit: 0 };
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
  if (matches.length !== 1) throw new CorrectionError('CORRECTION_SOURCE', 'resolve requires one existing correction');
  const record = matches[0]!;
  if (isObject(record.artifact) && record.artifact.kind === 'direction-patch') {
    refuse('CORRECTION_DIRECTION_PATCH_FILE_REMOVED', 'project.json.corrections: --direction-patch-file was removed; numbered direction posts are read-only — write the current direction spec with rig-create direction write [<dir>] --file <intent.json> and record the compose output with rig-create record direction --from <compose out> --direction specs/direction/direction.json', USAGE_EXIT);
  }
  if (record.outcome !== null) throw new CorrectionError('CORRECTION_OUTCOME', 'closure is write-once');
  if (!correctionIsLive(next, record)) throw new CorrectionError('CORRECTION_SOURCE', 'superseded correction cannot close a current review');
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
  if (opts['--by'] !== 'agent' || !opts['--reasoning-file']) usage('resolve requires --by agent --reasoning-file');
  openStage(next, String(record.stage));
  if (artifact.kind === 'unsupported') throw new CorrectionError('CORRECTION_UNSUPPORTED_OUTCOME', 'unsupported operation cannot claim checked completion');
  if ((opts['--applied-feedback'] === undefined) !== (opts['--feedback-id'] === undefined)) usage('applied-feedback and feedback-id are paired');
  if (artifact.kind === 'description' && (opts['--applied-feedback'] || opts['--feedback-id'])) usage('described closures take no Apply flags');
  if (directionDescription && opts['--parts-file']) usage('direction description closure takes no --parts-file');
  let coverage = '';
  if (artifact.kind === 'config-patch') {
    const summary = attachApply(opts, record, artifact, readFeedback, retained => correctionApplied(dir, retained));
    if (summary) coverage = correctionCheckCoverage(summary);
  }
  if (directionDescription) {
    record.outcome = currentDirectionIdentity(next, 'CORRECTION_OUTCOME');
  } else {
    record.outcome = partsInventoryIdentity(dir, next, opts['--parts-file'], String(record.stage));
  }
  record.closure = { by: 'agent', at, reasoning: readVerbatim(opts['--reasoning-file']) + (coverage ? `\n${coverage}` : '') };
  return { record, coverage };
}

/** Public approval paths that do not run checkProject still share the correction validator. */
export function assertCorrectionApproval(dir: string, project: JsonObject, stage: string, now: number, signoff?: JsonObject): void {
  const invalid = localValidation(dir, project, now)[0] ?? correctionApprovalFindings(project, stage, signoff)[0];
  if (invalid) refuse(invalid.code, invalid.message);
}
