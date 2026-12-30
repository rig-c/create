/**
 * `record <kind>`: write `current.<kind>` and install the producer's output by rename (docs/CURRENT-DATA.md §1.3).
 * create reads the producer's run records and check report and never re-derives them (AGENTS.md invariant 1).
 * A refused write leaves project.json and outputs/<kind>/ byte-identical.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { acquireCandidateRecordWrite, retireSupersededCandidates } from './candidate-command.ts';
import { existsSync, lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { asArray, checkProject, isObject, PROJECT_SCHEMA } from './check.ts';
import { literalFile } from './choices.ts';
import {
  DIRECTION_MOTION_SEAMS_SINCE, missingComposeRunError, missingDirectionMotionSeamsError, readDirectionOutput,
} from './current-direction.ts';
import { directionLoopSeamFindings } from './direction-loop-seam.ts';
import {
  CURRENT_KINDS, CURRENT_PARTS_PUBLICATION_CHANGED, currentHash, currentShapeFindings, outputRoot, outputSetHash,
  PARTS_WRAPPER_PNGS_UNBOUND, RIG_PARTS_MEMBERSHIP_CHANGED, sha256, treeFiles,
} from './current.ts';
import { DirectionError } from './direction.ts';
import {
  directionFeedbackLeaveDetails, directionFeedbackRefFinding, openDirectionFeedback, parseFeedbackPair, readProject,
  type DirectionFeedbackLeave,
} from './feedback.ts';
import { recordCurrentPartsLedger } from './fix-ledger.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { tryJobDirectoryLock } from './job-outbox.ts';
import { type CommandResult } from './interview.ts';
import { readMotionLoopSeamPolicy } from './motion-loop-seam.ts';
import { assertProjectWriterVersion } from './package-upgrades.ts';
import {
  assertCleanProjectStep, commitProjectStep, GITIGNORE_MIGRATION_LINE, migrateProjectGitignore,
  trackedProjectStepPaths,
} from './project-step-commit.ts';
import { writeRecord } from './record-input.ts';
import { readPartsReplacement } from './record-replacement.ts';
import { Refusal, refuse, USAGE_EXIT } from './refusal.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import { ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED } from './stage-progress.ts';
import { trackableBoundPaths } from './structure.ts';
import { type JsonObject } from './templates.ts';
import { type RecordableKind, type FileHash, isAtOrUnder, type RecordDetails } from './record-inputs.ts';
import { partsReportRel, readPartsCheck, recordPartsOrRig, recordMotion } from './record-outputs.ts';
import { requireProducerBarsForOutput } from './record-validation.ts';
import { recordAdoption, adoptedRigReplacementWarning } from './record-adoption.ts';

export const RECORD_HELP = `record:
  rig-create record parts [<dir>] --from <producer out> --config <rig config> [--ledger-report <file>] [--by <who>] [--json]
                 record the producer's parts output as current.parts and rename it into outputs/parts/ (the old tree is
                 deleted after). <producer out> must be a folder beside outputs/parts/ (normally outputs/parts.next) or
                 outputs/parts itself, holding the parts assemble output with run.json (rig-run/1) and check/parts-check.json
                 (rig-parts-parts-check/1 or /2). --config must be the config the run names by sha256. Supply a retained,
                 project-relative --ledger-report when the fix ledger has a live row or the current parts bind a report.
                 --by defaults to agent.
  rig-create record parts [<dir>] --from <producer out> --replacement-record <receipt> [--ledger-report <file>] [--by <who>] [--json]
                 record a derived Parts set under <producer out>/rig with its Parts replacement receipt and green check.
  rig-create record rig [<dir>] --from <producer out> --config <rig config> [--keypoints-receipt <file> --keypoints <file>] [--by <who>] [--json]
                 record the producer's rig output as current.rig and rename it into outputs/rig/ (the old tree is deleted
                 after). <producer out> must be a folder beside outputs/rig/ (normally outputs/rig.next) or outputs/rig itself,
                 holding the parts rig output with run.json (rig-run/1) or build-run.json (rig-run/2 or rig-run/3), check/check.json
                 (rig-parts-check/1), check/build/ with its run.json (rigc-run/1), and optional check/check-run.json (rig-run/2)
                 and render-run.json (rigc-run/2). --config must match the config path and sha256 in the Parts run.
                 To retain a keypoint-guided proposal, pass both the original propose-write-config.json and its keypoints
                 file from retained project paths outside the producer output. --by defaults to agent.
  rig-create record motion [<dir>] --from <render out> [--by <who>] [--json]
                 record rigc frames.json and its render tree beside outputs/motion/, with render-run.json when present.
  rig-create record direction [<dir>] --from <compose out> --direction specs/direction/direction.json [--by <who>] [--json]
                 record green rig-parts compose output beside outputs/direction/, with compose-run.json and check/check.json.
                 For each open numbered direction-review bounce, repeat --answers-feedback <N>:<K> or
                 --leaves-feedback '<N>:<K>=<owner|agent>:<reason>'. The leave value splits at the first = and the first : after it.
                 The rest is the verbatim reason (1–300 characters), which may contain : and =.
  rig-create record <kind> [<dir>] --adopt [--json]
                 record the latest live legacy version's bound output in place, when current.<kind> is absent.
                 For eligible adopted motion, also backfill its verified numbered provenance in place.`;

const usage = (why: string, kind: RecordableKind = 'rig'): never => refuse(
  'RECORD_USAGE',
  `record: ${why}; rig-create record ${kind} [<dir>] --from <producer out>${kind === 'motion' ? '' : kind === 'direction' ? ' --direction specs/direction/direction.json' : ' --config <rig config>'}${kind === 'parts' ? ' [--ledger-report <file>]' : ''} [--by <who>] [--json], or rig-create record ${kind} [<dir>] --adopt [--json]`,
  USAGE_EXIT,
);

/** A path named on the command line as a project-relative literal path inside the project, with no symlink on the way. */
function projectPath(dir: string, arg: string, flag: string, code: string, kind: RecordableKind): string {
  const rel = relative(dir, resolve(dir, arg)).split(sep).join('/');
  if (!rel || isAbsolute(rel) || rel.split('/').some(part => part === '..' || part === '' || part === '.')) {
    refuse(code, `record ${kind} ${flag} ${arg}: name a path inside the project`);
  }
  return rel;
}

/** The output parent may be missing too. An existing parent must itself be a directory. */
function literalOutputParent(dir: string, from: string): boolean {
  try { return lstatSync(join(dir, posix.dirname(from))).isDirectory(); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
}

export function recordCommand(args: string[], now: number): CommandResult {
  const [rawKind, ...rest] = args;
  if (!(CURRENT_KINDS as readonly string[]).includes(rawKind ?? '')) return usage(`${JSON.stringify(rawKind ?? null)} is not a kind this release records; choose ${CURRENT_KINDS.join(', ')}`);
  const kind = rawKind as RecordableKind;
  const sourceFlag = kind === 'direction' ? '--direction' : kind === 'motion' ? undefined : '--config';
  const keypointFlags = ['--keypoints-receipt', '--keypoints'] as const;
  const valueFlags = ['--from', '--by', sourceFlag, ...(kind === 'parts' ? ['--ledger-report', '--replacement-record'] : []),
    ...(kind === 'rig' ? keypointFlags : [])];
  const positional: string[] = [];
  const options: Record<string, string> = {};
  const feedbackPairs: string[] = [];
  const feedbackLeaves: string[] = [];
  let adopt = false;
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === '--json' && !json) json = true;
    else if (arg === '--adopt' && !adopt) adopt = true;
    else if (arg === '--answers-feedback' && kind === 'direction') {
      const value = rest[++i];
      if (value === undefined || value.startsWith('--') || !value.trim()) usage(`${arg} needs one value`, kind);
      feedbackPairs.push(value!);
    }
    else if (arg === '--leaves-feedback' && kind === 'direction') {
      const value = rest[++i];
      if (value === undefined || value.startsWith('--')) {
        refuse('DIRECTION_FEEDBACK_LEAVE_INVALID', "current.direction.leaves_feedback: supply --leaves-feedback '<N>:<K>=<owner|agent>:<reason>'");
      }
      feedbackLeaves.push(value);
    }
    else if (valueFlags.includes(arg) && options[arg] === undefined) {
      const value = rest[++i];
      if (value === undefined || value.startsWith('--') || !value.trim()) usage(`${arg} needs one value`, kind);
      options[arg] = value!;
    } else if (arg.startsWith('-')) usage(`unexpected or repeated option ${arg}`, kind);
    else positional.push(arg);
  }
  if (adopt && (positional.length > 1 || Object.keys(options).length || feedbackPairs.length || feedbackLeaves.length)) {
    usage('pass --adopt with at most one project folder and optional --json', kind);
  }
  const replacementFlag = options['--replacement-record'];
  const [receiptArg, keypointsArg] = keypointFlags.map(flag => options[flag]);
  if ((receiptArg === undefined) !== (keypointsArg === undefined)) {
    usage('pass --keypoints-receipt and --keypoints together', kind);
  }
  if (replacementFlag && options['--config']) usage('omit --config when supplying a replacement receipt', kind);
  if (!adopt && (positional.length > 1 || !options['--from'] || (sourceFlag && !options[sourceFlag] && !replacementFlag))) {
    usage(`pass --from${sourceFlag ? ` and ${sourceFlag}` : ''}, and at most one project folder`, kind);
  }
  const dir = resolve(positional[0] ?? process.cwd());
  const root = outputRoot(kind);
  const from = adopt ? root : projectPath(dir, options['--from']!, '--from', 'RECORD_FROM_INVALID', kind);
  const config = !adopt && !replacementFlag && sourceFlag === '--config'
    ? projectPath(dir, options[sourceFlag]!, sourceFlag, 'RECORD_CONFIG_MISMATCH', kind)
    : undefined;
  if (posix.dirname(from) !== posix.dirname(root) || (from !== root && CURRENT_KINDS.some(other => from === outputRoot(other)))) {
    refuse('RECORD_FROM_INVALID', `record ${kind} --from ${from}: name a folder beside ${root}/, normally ${root}.next, or ${root} itself`);
  }
  if (config && (config === from || config.startsWith(`${from}/`) || config.startsWith(`${root}/`))) {
    refuse('RECORD_CONFIG_MISMATCH', `record ${kind} --config ${config}: the config is a source, not part of the output; keep it under specs/rig/`);
  }
  const proposal = receiptArg && keypointsArg ? {
    receipt: projectPath(dir, receiptArg, '--keypoints-receipt (current.rig.keypoints_receipt.receipt)', 'RIG_KEYPOINTS_RECEIPT_INVALID', kind),
    keypoints: projectPath(dir, keypointsArg, '--keypoints (current.rig.keypoints_receipt.keypoints)', 'RIG_KEYPOINTS_RECEIPT_INVALID', kind),
  } : undefined;
  const { file } = readProject(dir);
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
    const original = readFileSync(file);
    const project = JSON.parse(original.toString('utf8')) as JsonObject;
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

    // The producer's tree, read in place: every regular file, recorded at its path after the rename.
    let fromIsDir = false;
    const fromPath = join(dir, from);
    let fromStat: ReturnType<typeof lstatSync> | undefined;
    try { fromStat = lstatSync(fromPath); }
    catch (error) {
      if (kind === 'direction' && (error as NodeJS.ErrnoException).code === 'ENOENT' && literalOutputParent(dir, from)) {
        throw missingComposeRunError(from);
      }
    }
    try { fromIsDir = fromStat?.isDirectory() === true && realpathSync(fromPath) === join(realpathSync(dir), from); }
    catch { /* The folder must still be literal when resolved. */ }
    if (!fromIsDir) refuse('RECORD_FROM_INVALID', `record ${kind} --from ${from}: expected a real folder inside the project, with no symlink on the way`);
    let files: { path: string; sha256: string; bytes: number }[];
    try { files = treeFiles(dir, from, root); }
    catch (error) { return refuse('RECORD_FROM_INVALID', `record ${kind} --from ${from}: ${error instanceof Error ? error.message : String(error)}; keep only regular files in the producer output`); }
    const byPath = new Map(files.map(f => [f.path, f.sha256]));

    const at = new Date(now).toISOString();
    const replacementPath = replacementFlag
      ? projectPath(dir, replacementFlag, '--replacement-record', 'RECORD_REPLACEMENT_INVALID', kind) : undefined;
    const replacement = replacementPath ? readPartsReplacement(dir, project, from, replacementPath) : undefined;
    const snapshots = new Map<string, Buffer>();
    let details: RecordDetails;
    if (replacement && replacementPath) {
      const receipt = `${root}${replacementPath.slice(from.length)}`;
      const report = `${root}/${partsReportRel}`;
      const reportHash = readPartsCheck(dir, from);
      if (byPath.get(receipt) !== replacement.sha256 || byPath.get(report) !== reportHash) {
        refuse('RECORD_SOURCE_CHANGED', `${from}: the replacement receipt or Parts check changed during validation; let the producer finish and record again`);
      }
      details = {
        built_with: {}, built_from: [],
        run: { path: receipt, sha256: replacement.sha256 },
        report: { path: report, sha256: reportHash },
      };
    } else if (kind === 'direction') {
      const { policy, binding: seamBinding, finding } = readMotionLoopSeamPolicy(dir);
      const direction = readDirectionOutput(dir, project, from, options['--direction']!, byPath, snapshots, now);
      const seamProblem = finding ?? (policy && directionLoopSeamFindings(dir, policy, byPath, from, direction.report, direction.takeDuration)[0]);
      if (seamProblem) refuse(seamProblem.code, seamProblem.message);
      if (direction.motion_seams === undefined && now >= Date.parse(DIRECTION_MOTION_SEAMS_SINCE)) {
        throw missingDirectionMotionSeamsError();
      }
      details = { ...direction, ...(seamBinding ? { extra_bound: [seamBinding] } : {}) };
    } else {
      details = kind === 'motion' ? recordMotion(dir, project, from, byPath, now)
        : recordPartsOrRig(dir, project, kind, from, config!, at, files, byPath, proposal);
    }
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
    if (kind === 'direction') {
      const refs = Array.isArray(priorAnswers) ? [...priorAnswers] : [];
      const open = openDirectionFeedback(before);
      const openPairs = new Map(open.map(row => [`${row.version}:${row.index}`, row]));
      const missing = new Set(openPairs.keys());
      for (const pair of feedbackPairs) {
        const ref = parseFeedbackPair(pair);
        const key = ref && `${ref.version}:${ref.verdict}`;
        if (!ref || !key || !openPairs.has(key)) {
          const finding = directionFeedbackRefFinding(`current.direction.answers_feedback[${refs.length}]`, `${JSON.stringify(pair)} does not identify a retained open numbered direction-review verdict`);
          refuse(finding.code, finding.message);
        }
        if (!missing.delete(key)) {
          refuse('FEEDBACK_REF_DUPLICATE', `current.direction.answers_feedback[${refs.length}]: duplicate ${key}; name each feedback verdict once`);
        }
        refs.push(ref);
      }
      const leaves: DirectionFeedbackLeave[] = [];
      for (const value of feedbackLeaves) {
        const match = /^(\d+:\d+)=([^:]+):([\s\S]*)$/.exec(value);
        const ref = match && parseFeedbackPair(match[1]!);
        const key = ref && `${ref.version}:${ref.verdict}`;
        const details = directionFeedbackLeaveDetails(match?.[2], match?.[3]);
        const verdict = key ? openPairs.get(key) : undefined;
        const path = `current.direction.leaves_feedback[${leaves.length}]`;
        if (!ref || !key || !verdict?.at || !(Date.parse(verdict.at) <= now) || !details) {
          refuse('DIRECTION_FEEDBACK_LEAVE_INVALID', `${path}: ${JSON.stringify(value)} must name a retained open numbered direction-review verdict at or before this recording, owner or agent, and a nonblank reason of at most 300 characters. Use --leaves-feedback '<N>:<K>=<owner|agent>:<reason>'`);
        }
        if (!missing.delete(key)) {
          refuse('DIRECTION_FEEDBACK_DISPOSITION_CONFLICT', `${path}: ${key} already has a disposition. Use exactly one --answers-feedback or --leaves-feedback flag for this verdict`);
        }
        leaves.push({ ...ref, ...details });
      }
      if (missing.size > 0) {
        const versions = asArray(project.versions).filter(isObject);
        const required = open.filter(row => missing.has(`${row.version}:${row.index}`)).map(row => {
          const pair = `${row.version}:${row.index}`;
          const verdict = asArray(versions.find(version => version.n === row.version)?.verdicts)[row.index];
          const words = isObject(verdict) ? verdict.verbatim : null;
          return `${row.verdict} ${JSON.stringify(words ?? null)}: add --answers-feedback ${pair} or --leaves-feedback '${pair}=<owner|agent>:<reason>'`;
        });
        refuse('DIRECTION_FEEDBACK_REQUIRED', `current.direction: record one disposition for each open direction verdict.\n  ${required.join('\n  ')}`);
      }
      if (feedbackPairs.length > 0) node.answers_feedback = refs;
      if (leaves.length > 0) node.leaves_feedback = leaves;
    }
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
    const requireHash = (path: string, expected: string): void => {
      let actual: string | undefined;
      try {
        const absolute = join(dir, path);
        if (lstatSync(absolute).isDirectory() && realpathSync(absolute) === join(realpathSync(dir), path)) {
          actual = currentHash(dir, path);
        } else actual = sha256(readFileSync(literalFile(dir, path)));
      } catch { /* Refuse below. */ }
      if (actual !== expected) {
        refuse('RECORD_SOURCE_CHANGED', `${path}: changed while record ${kind} was validating (sha256 ${actual ?? 'missing'}, expected ${expected}); restore the source and record again`);
      }
    };
    const verifyBoundInputs = (afterMove = false): void => {
      const locate = (path: string): string =>
        afterMove && movedNew && isAtOrUnder(path, from) ? `${root}${path.slice(from.length)}` : path;
      for (const binding of details.built_from) requireHash(locate(binding.path), binding.sha256);
      for (const binding of details.extra_bound ?? []) requireHash(locate(binding.path), binding.sha256);
      for (const [path, bytes] of snapshots) requireHash(locate(path), sha256(bytes));
    };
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
    if (from !== root && existsSync(join(dir, root)) && !lstatSync(join(dir, root)).isDirectory()) {
      refuse('RECORD_DESTINATION_INVALID', `${root}: expected a folder or nothing; move the file away and record again`);
    }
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
        if (existsSync(join(dir, root))) { renameSync(join(dir, root), join(dir, aside)); movedOld = true; }
        renameSync(join(dir, from), join(dir, root));
        movedNew = true;
      }
      replacement?.verifySource(movedOld ? aside : undefined);
      replacement?.verifyResult(`${root}/rig`);
      if (!isDeepStrictEqual(treeFiles(dir, root), files)) refuse('RECORD_SOURCE_CHANGED', `${from}: changed while record ${kind} was validating; let the producer finish and record again`);
      migration = migrateProjectGitignore(dir);
      // Check the installed bytes while the output trees and ignore file can still be restored.
      if (movedNew || migration.changed) after = checkCandidate();
      verifyBoundInputs(true);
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
