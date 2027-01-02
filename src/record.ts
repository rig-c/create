/**
 * `record <kind>`: write `current.<kind>` and install the producer's output by rename (docs/CURRENT-DATA.md §1.3).
 * create reads the producer's run records and check report and never re-derives them (AGENTS.md invariant 1).
 * A refused write leaves project.json and outputs/<kind>/ byte-identical.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { acquireCandidateRecordWrite, retireSupersededCandidates } from './candidate-command.ts';
import { lstatSync, readFileSync } from './check-reads.ts';
import { asArray, checkProject, isObject, PROJECT_SCHEMA } from './check.ts';
import {
  CURRENT_PARTS_PUBLICATION_CHANGED, currentShapeFindings, outputRoot, outputSetHash,
  PARTS_WRAPPER_PNGS_UNBOUND, RIG_PARTS_MEMBERSHIP_CHANGED, treeFiles,
} from './current.ts';
import { DirectionError } from './direction.ts';
import { directionFeedbackRefFinding } from './feedback.ts';
import { recordCurrentPartsLedger } from './fix-ledger.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { tryJobDirectoryLock } from './job-outbox.ts';
import type { CommandResult } from './command-result.ts';
import { assertProjectWriterVersion } from './package-upgrades.ts';
import {
  assertCleanProjectStep, commitProjectStep, GITIGNORE_MIGRATION_LINE, migrateProjectGitignore,
  trackedProjectStepPaths,
} from './project-step-commit.ts';
import { writeRecord } from './record-input.ts';
import { Refusal, refuse } from './refusal.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import { ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED } from './stage-progress.ts';
import { trackableBoundPaths } from './structure.ts';
import { type JsonObject } from './templates.ts';
import { type RecordableKind, type FileHash, isAtOrUnder } from './record-inputs.ts';
import { requireProducerBarsForOutput } from './record-validation.ts';
import { recordAdoption, adoptedRigReplacementWarning } from './record-adoption.ts';
import { parseRecordOptions } from './record-options.ts';
import { readRecordProject } from './record-project.ts';
import { readRecordSource } from './record-source.ts';
import { applyDirectionFeedback } from './record-feedback.ts';

export { RECORD_HELP } from './record-options.ts';

function hasDestination(dir: string, root: string): boolean {
  const entry = lstatSync(join(dir, root), { throwIfNoEntry: false });
  if (entry && !entry.isDirectory()) {
    refuse('RECORD_DESTINATION_INVALID', `${root}: expected a folder or nothing; move the file away and record again`);
  }
  return entry !== undefined;
}

export function recordCommand(args: string[], now: number): CommandResult {
  const request = parseRecordOptions(args);
  const { kind, dir, root, from, config, sourceFlag, options, feedbackPairs, feedbackLeaves, adopt, json } = request;
  const { file } = readRecordProject(dir, 'record');
  assertProjectWriterVersion(dir);
  const lock = `${file}.record.lock`;
  const unlockRecord = tryJobDirectoryLock(lock);
  if (!unlockRecord) refuse('RECORD_BUSY', `${lock}: another record writer holds the project lock; let it finish and retry`);
  const affectsCandidates = kind === 'rig' || kind === 'motion';
  let release = () => {};
  let releaseCandidates: (() => void) | undefined;
  let wroteRecord = false;
  try {
    if (affectsCandidates) releaseCandidates = acquireCandidateRecordWrite(dir);
    // An open that creates the first candidate storage still needs this lock to publish.
    release = acquireBoundJobWrite(dir, { kind: 'record-only' }, true);
    if (affectsCandidates && !releaseCandidates) releaseCandidates = acquireCandidateRecordWrite(dir);
    const { bytes: original, project } = readRecordProject(dir, 'record');
    if (project.schema !== PROJECT_SCHEMA) refuse('SCHEMA_UNKNOWN', `project.json.schema: record ${kind} reads ${PROJECT_SCHEMA}`);
    assertCleanProjectStep(dir, ['project.json']);
    if (adopt) {
      const result = recordAdoption(dir, file, original, project, kind, now, json);
      wroteRecord = result.exit === 0;
      return result;
    }
    const current = isObject(project.current) ? project.current : {};
    const priorNode = isObject(current[kind]) ? current[kind] : undefined;
    const priorAnswers = kind === 'direction' ? priorNode?.answers_feedback : undefined;
    if (feedbackPairs.length > 0 && priorAnswers !== undefined && !Array.isArray(priorAnswers)) {
      const finding = directionFeedbackRefFinding('current.direction.answers_feedback', 'restore the existing answer array before adding an answer');
      refuse(finding.code, finding.message);
    }

    const { at, files, byPath, details, replacement, replacementPath, verifyBoundInputs } = readRecordSource(request, project, now);
    const keypointsReceipt = details.keypoints_receipt;
    const replacementWarning = kind === 'rig' ? adoptedRigReplacementWarning(dir, project, config!, details, byPath) : undefined;
    const node: JsonObject = {
      at,
      built_by: options['--by'] ?? 'agent',
      built_with: details.built_with,
      files,
      files_sha256: outputSetHash(files),
      built_from: details.built_from.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
      ...(kind === 'rig' ? { parts_publication_required: true } : {}),
      ...(details.run ? { run: details.run } : {}),
      ...(details.report ? { report: details.report } : {}),
      ...(details.visible_sway_required ? { visible_sway_required: true } : {}),
      ...(details.motion_seams ? { motion_seams_required: true, motion_seams: details.motion_seams } : {}),
      ...(details.rebuild ? { rebuild: details.rebuild } : {}),
      ...(details.motion_plan ? { motion_plan: details.motion_plan } : {}),
      ...(keypointsReceipt ? { keypoints_receipt_required: true, keypoints_receipt: keypointsReceipt } : {}),
      ...(replacement ? { replacement: replacement.replacement } : {}),
      ...(priorAnswers === undefined ? {} : { answers_feedback: priorAnswers }),
    };
    // An identical re-record of an earlier-release rig keeps the stored node, so a signoff bound to it stays valid.
    if (kind === 'rig' && priorNode && !Object.hasOwn(priorNode, 'parts_publication_required')) {
      const { parts_publication_required: _stamp, ...unstamped } = node;
      if (isDeepStrictEqual(unstamped, priorNode)) delete node.parts_publication_required;
    }
    const ledgerReport = options['--ledger-report'];
    const verifyLedger = kind === 'parts' ? recordCurrentPartsLedger(dir, project, node, ledgerReport, now) : undefined;
    const previousBuiltFrom = priorNode && Array.isArray(priorNode.built_from)
      ? (priorNode.built_from as JsonObject[])
        .filter((entry): entry is FileHash => isObject(entry) && typeof entry.path === 'string' && typeof entry.sha256 === 'string')
        .map(({ path, sha256 }) => ({ path, sha256 }))
      : undefined;
    const candidate: JsonObject = { ...project, current: { ...current, [kind]: node } };
    const shape = currentShapeFindings(kind, node, candidate)[0];
    if (shape) refuse(shape.code, shape.message);
    const before = checkProject(dir, undefined, { now });
    if (kind === 'direction') applyDirectionFeedback(project, node, before, now, feedbackPairs, feedbackLeaves);
    const baseline = baselineOf(before);
    const pendingPartsPublication = (finding: { code: string; path: string }): boolean =>
      finding.code === CURRENT_PARTS_PUBLICATION_CHANGED && finding.path === 'current.parts';
    const checkCandidate = (): ReturnType<typeof checkProject> => {
      const report = checkProject(dir, candidate, { now });
      requireProducerBarsForOutput(dir, candidate, kind, now);
      if (kind === 'rig') {
        // A prior rig can carry the same finding. The new write must resolve it
        // regardless of whether a stored advance already made it a refusal.
        const membership = [...report.refusals, ...report.warnings].find(finding => finding.code === RIG_PARTS_MEMBERSHIP_CHANGED);
        if (membership) refuse(membership.code, membership.message);
      }
      if (kind === 'rig') {
        const pending = report.refusals.find(pendingPartsPublication);
        if (pending) refuse(pending.code, pending.message);
      }
      // Review can publish only a recorded Parts set. Leave its publication
      // finding in the shared report while allowing this writer to install it.
      // Likewise a direction recorded at accepted is not yet the accepted one: the acceptance refuses
      // until the new direction is published and accepted again, which this writer must not block.
      const refusals = kind === 'parts' ? report.refusals.filter(finding => !pendingPartsPublication(finding))
        : kind === 'direction' ? report.refusals.filter(finding => !(finding.code === ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED && finding.path === 'current.direction'))
          : report.refusals;
      const [fresh, ...more] = newFindings(baseline, refusals);
      if (fresh) refuse(fresh.code, [fresh.message, ...more.map(f => `${f.code}: ${f.message}`)].join('\n  '));
      return report;
    };
    // The staged report was checked against its staged files. The project-level
    // check reads canonical bindings, so run it once those files are in place.
    const checkAfterInstall = from !== root && (kind === 'rig' || kind === 'motion' || kind === 'direction' || replacement !== undefined);
    let after = checkAfterInstall ? before : checkCandidate();
    verifyBoundInputs();

    const ledgerBinding = kind === 'parts' && isObject(node.ledger) && isObject(node.ledger.report)
      && typeof node.ledger.report.path === 'string' && typeof node.ledger.report.sha256 === 'string'
      ? { path: node.ledger.report.path, sha256: node.ledger.report.sha256 }
      : undefined;
    const rawBoundMap = new Map<string, string>();
    for (const entry of [...details.built_from, ...(details.extra_bound ?? []), ...(ledgerBinding ? [ledgerBinding] : [])]) {
      if (['rig', 'motion', 'direction'].some(up => isAtOrUnder(entry.path, outputRoot(up as RecordableKind)))) continue;
      if (isAtOrUnder(entry.path, root)) continue;
      if (lstatSync(join(dir, entry.path), { throwIfNoEntry: false })?.isFile()) {
        rawBoundMap.set(entry.path, entry.sha256);
      }
    }
    const commitBoundPaths = trackableBoundPaths(dir, [...rawBoundMap.keys()], { allowPartsOutputs: true });
    const commitBoundHashes = new Map(commitBoundPaths.map(path => [path, rawBoundMap.get(path)!]));

    // Install by rename (never copy): old tree aside, new tree in place, record, then delete the old tree.
    if (from !== root) hasDestination(dir, root);
    const trackedOutput = trackedProjectStepPaths(dir, [root]);
    const priorPaths = new Set(asArray(priorNode?.files).filter(isObject).map(entry => entry.path));
    const removed = trackedOutput.filter(path => !byPath.has(path) && (from !== root || priorPaths.has(path)));
    if (from !== root) {
      assertCleanProjectStep(dir, trackedOutput);
    } else {
      assertCleanProjectStep(dir, trackedOutput.filter(path => byPath.has(path) || priorPaths.has(path)), true);
    }
    if (commitBoundPaths.length) assertCleanProjectStep(dir, commitBoundPaths, true);
    const ignoreFile = join(dir, '.gitignore');
    if (lstatSync(ignoreFile, { throwIfNoEntry: false })?.isFile() && /^\/outputs\/\r?$/m.test(readFileSync(ignoreFile, 'latin1'))) {
      assertCleanProjectStep(dir, ['.gitignore']);
    }
    const staleBefore = new Set(before.warnings.filter(f => f.code === 'OUTPUT_STALE').map(f => f.path));
    const writer = ['record', kind, '--from', from,
      ...(replacementPath ? ['--replacement-record', replacementPath] : sourceFlag ? [sourceFlag, config ?? options[sourceFlag]!] : []),
      ...(ledgerReport ? ['--ledger-report', ledgerReport] : []),
      ...(keypointsReceipt ? ['--keypoints-receipt', keypointsReceipt.receipt.path, '--keypoints', keypointsReceipt.keypoints.path] : []),
      ...(options['--by'] ? ['--by', options['--by']] : []),
      ...feedbackPairs.flatMap(pair => ['--answers-feedback', pair]),
      ...feedbackLeaves.flatMap(value => ['--leaves-feedback', value]),
    ].map(value => /^[\w./@+-]+$/.test(value) ? value : JSON.stringify(value)).join(' ');
    const aside = `${root}.old-${process.pid}-${randomUUID()}`;
    let movedOld = false;
    let movedNew = false;
    let recorded = false;
    let commitWarning: string | undefined;
    let migration: ReturnType<typeof migrateProjectGitignore> | undefined;
    try {
      if (from !== root) {
        mkdirSync(join(dir, posix.dirname(root)), { recursive: true });
        if (hasDestination(dir, root)) { renameSync(join(dir, root), join(dir, aside)); movedOld = true; }
        renameSync(join(dir, from), join(dir, root));
        movedNew = true;
      }
      replacement?.verifySource(movedOld ? aside : undefined);
      replacement?.verifyResult(`${root}/rig`);
      if (!isDeepStrictEqual(treeFiles(dir, root), files)) refuse('RECORD_SOURCE_CHANGED', `${from}: changed while record ${kind} was validating; let the producer finish and record again`);
      migration = migrateProjectGitignore(dir);
      // Check the installed bytes while the output trees and ignore file can still be restored.
      if (movedNew || migration.changed) after = checkCandidate();
      verifyBoundInputs(movedNew);
      verifyLedger?.();
      const stale = after.warnings.filter(f => f.code === 'OUTPUT_STALE' && !staleBefore.has(f.path))
        .map(f => f.path.slice('current.'.length));
      writeRecord(file, original, candidate, `record-${kind}`, 'RECORD_SOURCE_CHANGED');
      commitWarning = commitProjectStep(dir, kind, writer, 'project.json', root, stale, {
        migratedGitignore: migration.changed,
        ...(!migration.changed && migration.failed && migration.warning ? { gitignoreError: migration.warning } : {}),
        exactPaths: [...files.map(f => f.path), ...removed, ...commitBoundPaths],
        ...(commitBoundHashes.size ? { boundHashes: commitBoundHashes } : {}),
        filesSha256: String(node.files_sha256),
        builtFrom: node.built_from as FileHash[],
        ...(previousBuiltFrom ? { previousBuiltFrom } : {}),
        inPlace: from === root,
        originals: original,
      });
      recorded = true;
      wroteRecord = true;
    } finally {
      if (!recorded) {
        try { if (migration?.changed) migration.restore(); }
        finally {
          if (movedNew) renameSync(join(dir, root), join(dir, from));
          if (movedOld) renameSync(join(dir, aside), join(dir, root));
        }
      }
    }
    if (movedOld) rmSync(join(dir, aside), { recursive: true, force: true });
    const migrationWarning = migration.changed || migration.failed ? undefined : migration.warning;
    // Keep machine-readable stdout a single JSON value.
    const notice = migration.changed ? GITIGNORE_MIGRATION_LINE : undefined;
    const unboundPngs = kind === 'parts' && after.warnings.find(warning => warning.code === PARTS_WRAPPER_PNGS_UNBOUND);
    const stderr = [notice, replacementWarning, migrationWarning, commitWarning,
      unboundPngs && `rig-create: WARN ${unboundPngs.code}: ${unboundPngs.message}`].filter(Boolean).join('\n');
    const bytes = files.reduce((total, f) => total + f.bytes, 0);
    const inputCount = details.built_from.length;
    const inputs = kind === 'parts' ? `${inputCount} ${inputCount === 1 ? 'input' : 'inputs'}`
      : details.built_from.map(binding => binding.path).join(', ');
    const summary = `record ${kind}: ${root} recorded (${files.length} files, ${bytes} bytes)${inputCount ? `; built from ${inputs}` : ''}`;
    return { stdout: json ? JSON.stringify(node, null, 2) : summary,
      exit: 0, ...(stderr ? { stderr } : {}) };
  } catch (error) {
    if (error instanceof Refusal) throw error;
    if (error instanceof DirectionError) return refuse(error.code, error.message);
    return refuse('RECORD_WRITE_FAILED', `record ${kind}: ${error instanceof Error ? error.message : String(error)}; the record and ${root} were left as they were`);
  } finally {
    try { unlockRecord(); }
    finally {
      try { release(); }
      finally { releaseCandidates?.(); }
    }
    if (affectsCandidates && wroteRecord) retireSupersededCandidates(dir, now);
  }
}
