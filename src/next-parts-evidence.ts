import { LAST_NUMBERED_CREATE_RELEASE } from './numbered-retirement.ts';
import { existsSync } from './check-reads.ts';
import { join, posix, resolve } from 'node:path';
import { asArray, isObject, type Finding } from './check-context.ts';
import { collectSignoffs } from './check-signoffs.ts';
import { DIFF_MAP_AGENT_SINCE, diffStackCandidates, resolveDiffMapPartsFile, validateDiffMapRecord } from './diff-map.ts';
import { partsStructureSnapshot, shellWord } from './job-acts.ts';
import { CURRENT_PARTS_CHECK_ROOT, isPartsCheckMove, newPartsCheckDestination, PARTS_CHECK_FILE, partsCheckFindings, partsCheckRecord, readPartsCheckBytes, recordedPartsCheck } from './parts-check.ts';
import { isPartsReviewReceipt, latestPartsVerdictStatus, recordedPartsVerdict } from './parts-verdict-record.ts';
import { decodeRecordObject } from './record-json.ts';
import { Refusal } from './refusal.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { selectSignoffTarget } from './signoff-target.ts';
import { currentPartsStructureBinding } from './signoff.ts';
import type { Json, JsonObject } from './templates.ts';
import type { NextMove } from './next-report.ts';
import { candidateAdvance } from './next-advance.ts';
import { resolveDiffComponentsMove, resolveDiffClassesCommand } from './next-draft-diff.ts';
import { evidencePathState, partsCheckPaths, partsEvidencePaths, retouchPathExists, usableEvidenceDirectory } from './next-parts-evidence-paths.ts';

export { retouchPathExists } from './next-parts-evidence-paths.ts';

function hasApprovedPartsVerdictReceipt(dir: string, project: JsonObject, draftId: string | undefined): boolean {
  if (draftId === undefined) return false;
  try {
    recordedPartsVerdict(dir, project, draftId);
    return true;
  } catch {
    return false;
  }
}

export function hasValidDiffMap(dir: string, project: JsonObject, partsFile = resolveDiffMapPartsFile(dir, project)): boolean {
  if (isObject(project.diff_map)) {
    const errors: Finding[] = [];
    validateDiffMapRecord(dir, project.diff_map, 'diff_map', partsFile, errors, {
      requireAgent: true,
    });
    if (errors.length === 0) return true;
  }
  const reopens = collectReopens(project, []);
  const livePartsReview = collectSignoffs(project, []).filter(
    s => s.stage === 'parts-review' && s.checkpoint === null && liveSignoff(reopens, s.stage, s.at),
  );
  const latest = livePartsReview[livePartsReview.length - 1];
  if (
    latest !== undefined &&
    latest.at < Date.parse(DIFF_MAP_AGENT_SINCE) &&
    isObject(latest.record.diff_map)
  ) {
    const errors: Finding[] = [];
    validateDiffMapRecord(dir, latest.record.diff_map, `signoffs[${latest.index}].diff_map`, partsFile, errors, {
      requireAgent: false,
    });
    if (errors.length === 0) return true;
  }
  return false;
}

function isPartsCheckJson(bytes: Buffer): boolean {
  try { decodeRecordObject(bytes); return true; }
  catch { return false; }
}

function readablePartsCheck(dir: string, report: Json | undefined): Buffer | undefined {
  if (typeof report !== 'string') return;
  const bytes = readPartsCheckBytes(dir, report, report);
  return Buffer.isBuffer(bytes) && isPartsCheckJson(bytes) ? bytes : undefined;
}

function hasCurrentPartsCheck(dir: string, report: string, partsRoot: string): boolean {
  try {
    const bytes = readablePartsCheck(dir, report);
    if (!bytes) return false;
    const read = partsCheckRecord(dir, report, partsRoot, report, () => bytes);
    return !('refusal' in read) && partsCheckFindings(dir, read.record, report, true, () => bytes).length === 0;
  } catch { return false; }
}

export function currentPartsAdvanceMove(dir: string, project: JsonObject, now: number): NextMove | undefined {
  const root = CURRENT_PARTS_CHECK_ROOT;
  const field = 'advances[].parts_check';
  const retained = new Set(asArray(project.advances).filter(isObject).flatMap(entry =>
    isObject(entry.parts_check) && typeof entry.parts_check.path === 'string' ? [entry.parts_check.path] : []));
  // A replaced parts tree needs a new report path. Keep earlier bound bytes intact.
  const paths = partsCheckPaths(dir, PARTS_CHECK_FILE, retained, newPartsCheckDestination);
  if (!paths) {
    return { role: 'agent', field, awaits: field, command: null,
      act: 'PARTS_CHECK_UNREAD: Restore evidence as a readable project directory before retaining a Parts check.' };
  }
  for (const report of new Set([...retained, ...paths.existing])) {
    if (!hasCurrentPartsCheck(dir, report, root)) continue;
    const command = candidateAdvance(dir, project, 'rigging', now, { report, root });
    return command ? { role: 'agent', field: 'stage', awaits: 'project.stage', command,
      act: 'Advance to rigging with the retained check of the recorded parts.' } : undefined;
  }
  const report = paths.fresh;
  const bytes = recordedPartsCheck(dir, project);
  if (Buffer.isBuffer(bytes) && isPartsCheckJson(bytes)) {
    const command = candidateAdvance(dir, project, 'rigging', now, { report, root, bytes });
    if (command) return { role: 'agent', field: 'stage', awaits: 'project.stage', command,
      act: 'Advance to rigging and retain the check already bound to the recorded parts.' };
  }
  const out = posix.dirname(report);
  const guards = [...new Set(['evidence', out])].map(path => `test ! -L ${shellWord(path)}`).join(' && ');
  return { role: 'producer', field, awaits: field,
    command: `(cd ${shellWord(dir)} && ${guards} && rig-parts check-parts --parts ${root} --out ${shellWord(out)})`,
    act: 'Retain a passing check of the recorded parts in evidence, then run next for the advance to rigging.' };
}

export function currentPartsSnapshotMove(dir: string, project: JsonObject, now: number): NextMove | undefined {
  let target: JsonObject | undefined;
  try {
    target = selectSignoffTarget(dir, project, 'parts-review');
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return;
  }
  if (!target) return;
  const awaits = 'current.parts.structure';
  try {
    currentPartsStructureBinding(dir, project, target, undefined, now);
    return;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    if (error.code !== 'STRUCTURE_DECISIONS_MISSING') {
      return { role: 'agent', field: 'current.parts.structure', awaits, command: null,
        act: `${error.code}: ${error.message}` };
    }
    return { role: 'agent', field: 'current.parts.structure', awaits, command: `rig-create structure-snapshot ${shellWord(dir)}`,
      act: 'Retain the structure snapshot of the recorded parts.' };
  }
}

export function numberedAuthoringUnavailable(field: string, detail: string): NextMove {
  return {
    role: 'agent', field, awaits: field, command: null,
    act: `NUMBERED_ACT_RETIRED: ${detail} To continue on the current path, follow the adoption or rebuild instructions in docs/PROJECT.md#adopting-existing-numbered-outputs. To complete the numbered flow, use Create ${LAST_NUMBERED_CREATE_RELEASE}.`,
  };
}

export function numberedVerdictUnavailable(field: string, awaits: string, detail: string): NextMove {
  return {
    role: 'human', field, awaits, command: null,
    act: `NUMBERED_ACT_RETIRED: ${detail} To continue on the current path, follow the adoption or rebuild instructions in docs/PROJECT.md#adopting-existing-numbered-outputs. To complete the numbered verdict gate, use Create ${LAST_NUMBERED_CREATE_RELEASE}.`,
  };
}

export function partsDraftEvidenceMoves(
  dir: string,
  project: JsonObject,
  effectiveStage: string,
  now: number,
): {
  draftId: string | undefined;
  hasApprovedPartsVerdict: boolean;
  retouching: boolean;
  moves: NextMove[];
} {
  const drafts = asArray(project.drafts).filter(isObject);
  const latestDraft = drafts[drafts.length - 1];
  const draftId = typeof latestDraft?.id === 'string' ? latestDraft.id : undefined;
  if (draftId !== undefined && /[\0\uD800-\uDFFF]/u.test(draftId)) {
    return { draftId, hasApprovedPartsVerdict: false, retouching: false, moves: [{
      role: 'agent', field: 'drafts', awaits: 'drafts', command: null,
      act: 'DRAFT_RIG_MALFORMED: Restore the original draft identity before preparing evidence.',
    }] };
  }
  const partsRoot =
    isObject(latestDraft?.parts) && typeof latestDraft.parts.path === 'string'
      ? latestDraft.parts.path
      : undefined;
  const hasApprovedPartsVerdict = hasApprovedPartsVerdictReceipt(dir, project, draftId);
  if (effectiveStage === 'parts-review' && draftId !== undefined && latestPartsVerdictStatus(project, draftId) === 'changes-requested') {
    const field = `drafts[${draftId}]`;
    return {
      draftId,
      hasApprovedPartsVerdict,
      retouching: true,
      moves: [{
        role: 'agent', field, awaits: field, command: null,
        act: `Draft ${draftId} requests changes. Read the owner's comments in Review and preserve the draft and its evidence while preparing replacement parts.`,
      }],
    };
  }
  const arrival = asArray(project.advances).filter(isObject).filter(isPartsCheckMove).at(-1);
  const retouch = effectiveStage === 'parts-review' && isObject(arrival?.parts_check)
    && arrival.parts_check.parts !== partsRoot;
  const evidence = partsEvidencePaths(draftId ?? '', retouch);
  if (draftId !== undefined && !usableEvidenceDirectory(dir, evidence.directory)) {
    return { draftId, hasApprovedPartsVerdict, retouching: false, moves: [{
      role: 'agent', field: 'drafts', awaits: evidence.directory, command: null,
      act: `PARTS_CHECK_UNREAD: Restore ${evidence.directory} as a project directory before preparing draft evidence.`,
    }] };
  }
  const structure = draftId === undefined ? undefined : partsStructureSnapshot(dir, project, draftId);
  const previousPartsActAt = Math.max(
    -Infinity,
    ...asArray(project.review_acts)
      .filter((entry): entry is JsonObject => isObject(entry) && entry.draft_id !== draftId && isPartsReviewReceipt(entry))
      .map(entry => {
        if (typeof entry.at === 'string') return Date.parse(entry.at);
        if (typeof entry.bytes === 'string') {
          try {
            const parsed: Json = JSON.parse(entry.bytes);
            if (isObject(parsed) && typeof parsed.at === 'string') return Date.parse(parsed.at);
          } catch { /* Handled by reviewActFindings. */ }
        }
        return -Infinity;
      })
      .filter(Number.isFinite),
  );
  const diffAt = isObject(project.diff_map) ? Date.parse(String(project.diff_map.at)) : NaN;
  const draftAt = Date.parse(String(latestDraft?.at));
  const diffForCurrentDraft = !retouch
    || (isObject(project.diff_map) && (
      (isObject(project.diff_map.report) && project.diff_map.report.path === evidence.diff)
      || (Number.isFinite(diffAt) && Number.isFinite(draftAt) && diffAt >= draftAt && diffAt > previousPartsActAt)
    ));
  const currentDiff = diffForCurrentDraft
    && hasValidDiffMap(dir, project, partsRoot === undefined ? undefined : resolve(dir, partsRoot, 'parts.json'));
  const arrivalCheck = isObject(arrival?.parts_check) ? arrival.parts_check : undefined;
  const arrivalBytes = arrivalCheck === undefined ? undefined : readablePartsCheck(dir, arrivalCheck.path);
  const arrivalCheckValid = arrivalBytes !== undefined
    && partsCheckFindings(dir, arrivalCheck, 'advances.parts_check', true, () => arrivalBytes).length === 0;
  const currentCheck = partsRoot !== undefined && (
    hasCurrentPartsCheck(dir, evidence.check, partsRoot)
    || (effectiveStage === 'parts-review' && Boolean(structure?.valid) && currentDiff && arrivalCheckValid)
  );

  const moves: NextMove[] = [];
  if (partsRoot !== undefined && !currentCheck) {
    moves.push({
      role: 'producer',
      field: 'drafts',
      awaits: evidence.check,
      command: `rig-parts check-parts --parts ${shellWord(resolve(dir, partsRoot))} --out ${shellWord(resolve(dir, evidence.directory))}`,
      act: `produce and retain ${evidence.check} for the current draft before asking for its verdict`,
    });
  }
  if (draftId !== undefined && structure !== undefined && !structure.valid) {
    moves.push({
      role: 'agent',
      field: `drafts[${draftId}]`,
      awaits: structure.path,
      command: `rig-create structure-snapshot ${shellWord(dir)} --draft ${shellWord(draftId)}`,
      act: `write structure-snapshot for drafts[${draftId}] to ${structure.path}`,
    });
  }
  const inputsList = asArray(project.inputs).filter(isObject);
  const paintingPath =
    typeof inputsList[0]?.path === 'string'
      ? inputsList[0].path
      : existsSync(join(dir, 'inputs/painting.png'))
        ? 'inputs/painting.png'
        : undefined;
  const reusedDraftNeedsStack = isObject(latestDraft?.reuse) && partsRoot !== undefined &&
    !diffStackCandidates(resolve(dir, partsRoot, 'parts.json')).some(file => existsSync(file));
  if (!currentDiff && (evidencePathState(dir, evidence.diff) === 'directory'
    || retouchPathExists(dir, evidence.diff) && !existsSync(join(dir, evidence.diff)))) {
    moves.push({ role: 'agent', field: 'diff_map', awaits: evidence.diff, command: null,
      act: `DIFF_MAP_REPORT: Preserve the occupied path at ${evidence.diff} and restore a readable report or clear the destination before rerunning next.` });
  } else if (reusedDraftNeedsStack && !currentDiff) {
    moves.push({
      role: 'agent',
      field: `drafts[${draftId}].parts`,
      awaits: `${partsRoot}/recomposite_rig.png`,
      command: null,
      act: 'restore the retained recomposite_rig.png for the reused parts before checking their diff map',
    });
  } else if (
    draftId !== undefined &&
    partsRoot !== undefined &&
    paintingPath !== undefined &&
    !currentDiff &&
    !existsSync(join(dir, evidence.diff))
  ) {
    const diffMove = resolveDiffComponentsMove(dir, draftId, partsRoot, paintingPath, evidence.diff);
    moves.push({
      role: 'producer',
      field: `drafts[${draftId}].parts`,
      awaits: evidence.diff,
      command: diffMove.command,
      act: diffMove.act,
    });
  } else if (
    existsSync(join(dir, evidence.diff)) &&
    !currentDiff
  ) {
    moves.push({
      role: 'agent',
      field: 'diff_map',
      awaits: 'diff_map',
      command: resolveDiffClassesCommand(dir, evidence.diff, evidence.triage),
      act: `record agent component classification for ${evidence.diff} in diff_map`,
    });
  }
  if (effectiveStage === 'parts' && partsRoot !== undefined && structure?.valid && currentDiff && currentCheck) {
    const advCmd = candidateAdvance(dir, project, 'parts-review', now, {
      report: evidence.check,
      root: partsRoot,
    });
    if (advCmd !== null) {
      moves.push({
        role: 'agent',
        field: 'stage',
        awaits: 'project.stage',
        command: advCmd,
        act: 'advance stage from parts to rigging',
      });
    }
  }
  if (draftId !== undefined && !hasApprovedPartsVerdict && effectiveStage === 'parts-review' && currentCheck && structure?.valid && currentDiff) {
    const verdictAwait = `review_acts[kind=parts-verdict,draft_id=${draftId}]`;
    moves.push(numberedVerdictUnavailable('review_acts', verdictAwait, `Draft ${draftId} needs an accepted live parts-review verdict.`));
  }
  return {
    draftId,
    hasApprovedPartsVerdict,
    retouching: false,
    moves,
  };
}
