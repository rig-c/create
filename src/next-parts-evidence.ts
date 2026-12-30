import { LAST_NUMBERED_CREATE_RELEASE } from './numbered-retirement.ts';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from './check-reads.ts';
import { basename, dirname, join, posix, relative, resolve, sep } from 'node:path';
import { asArray, collectSignoffs, isObject, type Finding } from './check.ts';
import { DIFF_MAP_AGENT_SINCE, DIFF_MAP_MAX_FLOOR_PX, DIFF_MAP_MAX_THRESHOLD, diffReportBytes, diffStackCandidates, reportShape, resolveDiffMapPartsFile, validateDiffMapRecord } from './diff-map.ts';
import { partsStructureSnapshot, shellWord } from './job-acts.ts';
import { CURRENT_PARTS_CHECK_ROOT, isPartsCheckMove, newPartsCheckDestination, PARTS_CHECK_FILE, partsCheckFindings, partsCheckRecord, recordedPartsCheck } from './parts-check.ts';
import { isPartsReviewReceipt, latestPartsVerdictStatus, recordedPartsVerdict } from './parts-verdict-record.ts';
import { Refusal } from './refusal.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { selectSignoffTarget } from './signoff-target.ts';
import { currentPartsStructureBinding } from './signoff.ts';
import type { Json, JsonObject } from './templates.ts';
import type { NextMove } from './next.ts';
import { candidateAdvance } from './next-advance.ts';

function hasApprovedPartsVerdictReceipt(dir: string, project: JsonObject, draftId: string | undefined): boolean {
  if (draftId === undefined) return false;
  try {
    recordedPartsVerdict(dir, project, draftId);
    return true;
  } catch {
    return false;
  }
}

function resolveDraftStackPath(
  dir: string,
  partsRoot: string,
  draftReport: JsonObject | null,
): { stackPath: string; singleCandidate: boolean } {
  const candidates = diffStackCandidates(resolve(dir, partsRoot, 'parts.json'));
  const present = candidates.filter(file => existsSync(file));
  if (present.length === 1) {
    return {
      stackPath: relative(dir, present[0]!).split(sep).join('/'),
      singleCandidate: true,
    };
  }
  if (isObject(draftReport?.stack) && typeof draftReport.stack.path === 'string') {
    const recorded = draftReport.stack.path.trim();
    if (recorded.length > 0 && existsSync(join(dir, recorded))) {
      return { stackPath: recorded, singleCandidate: false };
    }
  }
  if (basename(partsRoot) === 'rig' && existsSync(resolve(dir, partsRoot, '..', 'render'))) {
    return {
      stackPath: relative(dir, resolve(dir, partsRoot, '..', 'render', 'recomposite_rig.png')).split(sep).join('/'),
      singleCandidate: false,
    };
  }
  return { stackPath: `${partsRoot}/recomposite_rig.png`, singleCandidate: false };
}

function resolveDraftFigureMaskPath(dir: string, partsRoot: string, stackPath: string): string | undefined {
  let maskName: string | undefined;
  try {
    const rawParts = JSON.parse(readFileSync(resolve(dir, partsRoot, 'parts.json'), 'utf8')) as Json;
    if (isObject(rawParts) && isObject(rawParts.scene) && typeof rawParts.scene.figure_mask === 'string') {
      const trimmed = rawParts.scene.figure_mask.trim();
      if (trimmed.length > 0) maskName = trimmed;
    }
  } catch {
    // Fallback to checking figure_rig.png presence if parts.json is unreadable.
  }
  const names = maskName ? [maskName] : ['figure_rig.png'];
  const searchDirs = [dirname(stackPath), partsRoot];
  for (const name of names) {
    for (const base of searchDirs) {
      const candidate = resolve(dir, base, name);
      if (existsSync(candidate)) {
        return relative(dir, candidate).split(sep).join('/');
      }
    }
  }
  if (maskName !== undefined) {
    return relative(dir, resolve(dir, dirname(stackPath), maskName)).split(sep).join('/');
  }
  return undefined;
}

function resolveDiffComponentsMove(
  dir: string,
  draftId: string,
  partsRoot: string,
  paintingPath: string,
  reportPath = 'evidence/diff-components.json',
): { command: string; act: string } {
  const draftReportPath = `derived/drafts/${draftId}/diff-components.json`;
  let draftReport: JsonObject | null = null;
  if (existsSync(join(dir, draftReportPath))) {
    try {
      const bytes = diffReportBytes(dir, draftReportPath);
      const parsed = JSON.parse(bytes.toString('utf8')) as Json;
      if (isObject(parsed) && reportShape(parsed)) {
        draftReport = parsed;
      }
    } catch {
      draftReport = null;
    }
  }

  const { stackPath, singleCandidate } = resolveDraftStackPath(dir, partsRoot, draftReport);
  const figureMaskPath = resolveDraftFigureMaskPath(dir, partsRoot, stackPath);

  if (draftReport !== null && singleCandidate) {
    try {
      const components = draftReport.components as { id: string }[];
      const uniqueIds = new Set(components.map(c => c.id)).size === components.length;
      const definition = draftReport.definition as {
        floor_px: number;
        threshold: number;
        inside_sha256: string | null;
      };
      const withinPolicy =
        definition.floor_px <= DIFF_MAP_MAX_FLOOR_PX && definition.threshold <= DIFF_MAP_MAX_THRESHOLD;
      const maskSatisfied = figureMaskPath === undefined || definition.inside_sha256 !== null;
      if (uniqueIds && withinPolicy && maskSatisfied) {
        const stackSha = createHash('sha256').update(diffReportBytes(dir, stackPath)).digest('hex');
        const paintingSha = createHash('sha256').update(diffReportBytes(dir, paintingPath)).digest('hex');
        const recordedStackSha = (draftReport.stack as { sha256: string }).sha256;
        const recordedPaintingSha = (draftReport.painting as { sha256: string }).sha256;
        if (stackSha === recordedStackSha && paintingSha === recordedPaintingSha) {
          return {
            command: `cp ${shellWord(resolve(dir, draftReportPath))} ${shellWord(resolve(dir, reportPath))}`,
            act: `copy ${draftReportPath} for drafts[${draftId}] to ${reportPath}`,
          };
        }
      }
    } catch {
      // Fall through to rig-parts diff-components command if verification fails.
    }
  }

  const figureFlag = figureMaskPath !== undefined ? ` --figure ${shellWord(resolve(dir, figureMaskPath))}` : '';
  return {
    command: `rig-parts diff-components --stack ${shellWord(resolve(dir, stackPath))} --painting ${shellWord(resolve(dir, paintingPath))} --parts ${shellWord(resolve(dir, partsRoot, 'parts.json'))}${figureFlag} --floor 2 --threshold 40 --out ${shellWord(resolve(dir, reportPath))}`,
    act: `run rig-parts diff-components for drafts[${draftId}]`,
  };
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

function resolveDiffClassesCommand(dir: string, reportPath = 'evidence/diff-components.json', triagePath = 'evidence/diff-triage.json'): string {
  if (!existsSync(join(dir, triagePath))) {
    try {
      const bytes = diffReportBytes(dir, reportPath);
      const parsed = JSON.parse(bytes.toString('utf8')) as Json;
      if (isObject(parsed) && reportShape(parsed) && (parsed.components as unknown[]).length === 0) {
        return `rig-create diff-classes ${shellWord(dir)} --diff-report ${shellWord(reportPath)} --by agent`;
      }
    } catch {
      // Fall through to default command with --triage-file.
    }
  }
  return `rig-create diff-classes ${shellWord(dir)} --diff-report ${shellWord(reportPath)} --triage-file ${shellWord(triagePath)} --by agent`;
}

function partsEvidencePaths(draftId: string, retouch: boolean): { directory: string; check: string; diff: string; triage: string } {
  const directory = retouch ? `evidence/parts-${encodeURIComponent(draftId)}` : 'evidence';
  return { directory, check: `${directory}/parts-check.json`, diff: `${directory}/diff-components.json`, triage: `${directory}/diff-triage.json` };
}

function hasCurrentPartsCheck(dir: string, report: string, partsRoot: string): boolean {
  try {
    const read = partsCheckRecord(dir, report, partsRoot, report);
    return !('refusal' in read) && partsCheckFindings(dir, read.record, report, true).length === 0;
  } catch { return false; }
}

export function currentPartsAdvanceMove(dir: string, project: JsonObject, now: number): NextMove | undefined {
  const root = CURRENT_PARTS_CHECK_ROOT;
  const field = 'advances[].parts_check';
  const retained = new Set(asArray(project.advances).filter(isObject).flatMap(entry =>
    isObject(entry.parts_check) && typeof entry.parts_check.path === 'string' ? [entry.parts_check.path] : []));
  // A replaced parts tree needs a new report path. Keep earlier bound bytes intact.
  const reportPaths = [`evidence/${PARTS_CHECK_FILE}`];
  for (let suffix = 1; retained.has(reportPaths.at(-1)!) || retouchPathExists(dir, reportPaths.at(-1)!); suffix++) {
    reportPaths.push(`evidence/parts-check-${suffix}/${PARTS_CHECK_FILE}`);
  }
  for (const report of new Set([...retained, ...reportPaths])) {
    if (!hasCurrentPartsCheck(dir, report, root)) continue;
    const command = candidateAdvance(dir, project, 'rigging', now, { report, root });
    return command ? { role: 'agent', field: 'stage', awaits: 'project.stage', command,
      act: 'Advance to rigging with the retained check of the recorded parts.' } : undefined;
  }
  const report = reportPaths.at(-1)!;
  const bytes = recordedPartsCheck(dir, project);
  if (Buffer.isBuffer(bytes) && newPartsCheckDestination(dir, report)) {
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

/** An occupied path is never a fresh producer destination, including dangling links. */
export function retouchPathExists(dir: string, path: string): boolean {
  try { lstatSync(resolve(dir, path)); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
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
  const partsRoot =
    isObject(latestDraft?.parts) && typeof latestDraft.parts.path === 'string'
      ? latestDraft.parts.path
      : undefined;
  const hasApprovedPartsVerdict = hasApprovedPartsVerdictReceipt(dir, project, draftId);
  const structure = draftId === undefined ? undefined : partsStructureSnapshot(dir, project, draftId);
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
  const arrivalCheckValid = isObject(arrival?.parts_check)
    && partsCheckFindings(dir, arrival.parts_check, 'advances.parts_check', true).length === 0;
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
  if (reusedDraftNeedsStack && !currentDiff) {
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
