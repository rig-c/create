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
import { configInputBinding, configInputReferences } from './config-inputs.ts';
import { DIRECTION_MOTION_SEAMS_SINCE, missingComposeRunError, missingDirectionMotionSeamsError, readDirectionOutput } from './current-direction.ts';
import { derivedStepKind } from './derived-plan.ts';
import { producerBarFinding } from './plan-bar-amendments.ts';
import { readVisibleSway } from './visible-sway.ts';
import { directionLoopSeamFindings } from './direction-loop-seam.ts';
import { builtFromNameAllowed, CURRENT_KINDS, CURRENT_PARTS_PUBLICATION_CHANGED, currentFileBinding, currentHash, currentRigFileBinding, currentShapeFindings, isMotionFramesReport, isRunRecordFile, outputRoot, outputSetHash, PARTS_WRAPPER_PNGS_UNBOUND, PHYSICS_PLAN_STEP, plannedRigPhysicsFinding, RIG_PARTS_MEMBERSHIP_CHANGED, rigBuildWrapperPngCoverage, rigModelAtlasRelatives, RUN_RECORD_NAME, sha256, treeFiles, UNPLANNED_RIG_PHYSICS_PRESENT, verifiedLegacyMotionProvenance, type CurrentKind, type RebuildRunSpec } from './current.ts';
import { DirectionError } from './direction.ts';
import { directionFeedbackLeaveDetails, directionFeedbackRefFinding, openDirectionFeedback, parseFeedbackPair, readProject,
  type DirectionFeedbackLeave } from './feedback.ts';
import { recordCurrentPartsLedger } from './fix-ledger.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { tryJobDirectoryLock } from './job-outbox.ts';
import type { CommandResult } from './interview.ts';
import { motionLoopSeamFindings, readMotionLoopSeamPolicy } from './motion-loop-seam.ts';
import { compareMotionPlanFacts, motionPlanForRecording, type MotionPlanReference } from './motion-plan.ts';
import { assertProjectWriterVersion } from './package-upgrades.ts';
import { PARTS_CHECK_FILE, PARTS_CHECK_SPEC, PARTS_CHECK_SPEC_V2, partsCheckFindings, partsCheckRecord } from './parts-check.ts';
import { toolSubject } from './history-subjects.ts';
import { assertCleanProjectStep, commitProjectStep, commitToolWrite, GITIGNORE_MIGRATION_LINE, migrateProjectGitignore, trackedProjectStepPaths } from './project-step-commit.ts';
import { adoptedOutputBindings, adoptedRigConfigBinding, resolveAdoptSource, wasNumberedRigAccepted } from './record-adopt.ts';
import { writeRecord } from './record-input.ts';
import { partsReplacementApi, readPartsReplacement } from './record-replacement.ts';
import { Refusal, refuse, USAGE_EXIT } from './refusal.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import { retainedReviewConfigInputHashes } from './review-package.ts';
import { checkRigReport, parseRigCheckReport, RIG_CHECK_REPORT_FILE } from './rig-check-report.ts';
import { bindRigKeypointsReceipt } from './rig-keypoints-receipt.ts';
import { ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED } from './stage-progress.ts';
import { assembleInputPaths, assembleWrapperPngBindings, RunRecordError, validateRunRecord, type RunSpec } from './run-record.ts';
import { trackableBoundPaths } from './structure.ts';
import type { JsonObject } from './templates.ts';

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

type RecordableKind = CurrentKind;
type FileHash = { path: string; sha256: string };

const CHECK_DIR = 'check';
const CHECK_RUN_FILE = `${CHECK_DIR}/check-run.json`;
const BUILD_RUN_FILE = 'build-run.json';
const RENDER_RUN_FILE = 'render-run.json';
const BUILD_DIR = `${CHECK_DIR}/build`;
const MODEL_FILE = `${BUILD_DIR}/skeleton.model.json`;
const REBUILD_NOTE = 'The rig check and idle render arguments are not recorded: no producer report records its arguments yet.';
const MOTION_REBUILD_NOTE = 'The render has no render-run.json recording the rigc render arguments or input hashes.';
const UNRECORDED_RENDER_NOTE = 'An output outside the rig and check directories has no render-run.json recording its arguments.';
const isAtOrUnder = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);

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

function runAt(
  dir: string,
  from: string,
  rel: string,
  spec: RunSpec | readonly RunSpec[],
  command: string,
  files: Map<string, string>,
  kind: RecordableKind,
): { record: JsonObject; outputs: Set<string> } {
  const path = `${from}/${rel}`;
  let bytes: Buffer;
  try { bytes = readFileSync(literalFile(dir, path)); }
  catch { return refuse('RECORD_RUN_INVALID', `${path}: the producer run record is missing; re-run the producer into ${from} so it writes ${rel}`); }
  if (sha256(bytes) !== files.get(`${outputRoot(kind)}/${rel}`)) {
    return refuse('RECORD_SOURCE_CHANGED', `${path}: the run record changed after the output inventory was read; let the producer finish and record again`);
  }
  let record: JsonObject;
  try {
    const validated = validateRunRecord(bytes, path, { allowAssembleInputs: command === 'assemble' });
    const specs = typeof spec === 'string' ? [spec] : spec;
    if (!specs.includes(validated.spec)) throw new RunRecordError('RUN_RECORD_SPEC_UNKNOWN', `${path}.spec`, `expected ${specs.join(' or ')}`);
    record = validated.record;
  } catch (error) {
    const why = error instanceof RunRecordError ? `${error.code} ${error.path}: ${error.why}` : String(error);
    return refuse('RECORD_RUN_INVALID', `${path}: ${why}; re-run the producer into ${from} and record again`);
  }
  if (record.command !== command) refuse('RECORD_RUN_INVALID', `${path}.command: expected ${command}, got ${JSON.stringify(record.command)}`);
  if (command === 'assemble' && !Array.isArray(record.inputs)) {
    refuse('RECORD_RUN_INVALID', `${path}.inputs: expected source, full and optional head inputs; re-run rig-parts assemble into ${from} and record again`);
  }
  const base = posix.dirname(rel);
  const outputs = new Set<string>();
  for (const out of record.outputs as JsonObject[]) {
    const inside = posix.normalize(posix.join(base, String(out.path)));
    const target = `${outputRoot(kind)}/${inside}`;
    if (files.get(target) !== out.sha256) {
      refuse('RECORD_RUN_INVALID', `${path}: output ${String(out.path)} is missing from ${from} or differs from the run's sha256; re-run the producer into ${from} and record again`);
    }
    outputs.add(target);
  }
  return { record, outputs };
}

function recordRigBuildInputs(
  dir: string,
  from: string,
  root: string,
  run: JsonObject,
  builtFrom: FileHash[],
): void {
  const inputs = new Map<string, string>();
  const outputRoots = [from, root, `${root}.next`];
  for (const [index, input] of (run.inputs as JsonObject[]).entries()) {
    const where = `${from}/${BUILD_RUN_FILE}.inputs[${index}] (${String(input.role)} ${String(input.path)})`;
    // Parts reports paths from --out and names the file it hashed, including layers.json for a See-through directory.
    const path = posix.normalize(posix.join(from, String(input.path)));
    if (path === '.' || path === '..' || path.startsWith('../') || posix.isAbsolute(path)) {
      refuse('RECORD_INPUT_CHANGED', `${where}: resolves outside the project or does not name a project file; rebuild from files inside the project and record again`);
    }
    if (outputRoots.some(output => isAtOrUnder(path, output))) {
      refuse('RECORD_BUILT_FROM_INVALID', `${where}: ${path} lies inside a rig output tree; keep build inputs outside the rig output trees and record again`);
    }
    if (!builtFromNameAllowed(path)) {
      refuse('RECORD_BUILT_FROM_INVALID', `${where}: ${path} names a provenance record; rebuild from product files and record again`);
    }
    let bytes: Buffer | undefined;
    try {
      const file = literalFile(dir, path);
      if (realpathSync(file) === file) bytes = readFileSync(file);
    } catch { bytes = undefined; }
    const actual = bytes && sha256(bytes);
    if (bytes === undefined || actual !== input.sha256) {
      const detail = actual === undefined
        ? `${path} is not a literal regular file`
        : `${path} has sha256 ${actual}, differing from ${String(input.sha256)} read by the run`;
      refuse('RECORD_INPUT_CHANGED', `${where}: ${detail}; rebuild from current input files and record again`);
    }
    if (!builtFrom.some(entry => entry.path === path)) builtFrom.push({ path, sha256: String(input.sha256) });
    inputs.set(String(input.role), path);
  }
  recordWrapperPngInputs(run, `${from}/${BUILD_RUN_FILE}.wrapper_pngs`, inputs, outputRoots, builtFrom, 'build',
    (path, digest) => literalHashMatches(dir, path, digest));
}

function literalHashMatches(dir: string, path: string, digest: string): boolean {
  try { return sha256(readFileSync(literalFile(dir, path))) === digest; }
  catch { return false; }
}

function bindRunInputs(
  dir: string,
  from: string,
  root: string,
  rel: string,
  inputs: JsonObject[],
  byPath: Map<string, string>,
  builtFrom: { path: string; sha256: string }[],
  staleRemedy: string,
): void {
  const base = posix.dirname(rel);
  for (const input of inputs) {
    const resolved = posix.normalize(posix.join(from, base, String(input.path)));
    const where = `${from}/${rel} input ${String(input.role)} ${String(input.path)}`;
    if (resolved === from || resolved.startsWith(`${from}/`)) {
      // Inputs inside the producer folder must match the files on disk, or the folder mixes an earlier and later run.
      if (byPath.get(`${root}${resolved.slice(from.length)}`) !== input.sha256) {
        refuse('RECORD_INPUT_CHANGED', `${where}: ${resolved} is missing or now differs from the sha256 the run read, so the folder mixes runs; ${staleRemedy}`);
      }
      continue;
    }
    if (resolved.startsWith('..') || posix.isAbsolute(resolved)) refuse('RECORD_INPUT_CHANGED', `${where}: resolves outside the project; build from inputs inside the project`);
    if (!builtFromNameAllowed(resolved)) refuse('RECORD_BUILT_FROM_INVALID', `${where}: a run record is provenance and never a built_from input; name the product file the build read`);
    let bytes: Buffer | undefined;
    try { bytes = readFileSync(literalFile(dir, resolved)); } catch { bytes = undefined; }
    const actual = bytes && sha256(bytes);
    if (bytes === undefined || actual !== input.sha256) {
      const detail = actual === undefined
        ? `${resolved} is missing`
        : `${resolved} has sha256 ${actual}, differing from ${String(input.sha256)} read by the run`;
      refuse('RECORD_INPUT_CHANGED', `${where}: ${detail}; rebuild from the current input and record again`);
    }
    if (!builtFrom.some(entry => entry.path === resolved)) builtFrom.push({ path: resolved, sha256: String(input.sha256) });
  }
}

function recordPartsInputs(
  dir: string,
  from: string,
  root: string,
  run: JsonObject,
  builtFrom: { path: string; sha256: string }[],
): void {
  const insideProject = (path: string): boolean =>
    Boolean(path) && path !== '.' && !path.startsWith('..') && !posix.isAbsolute(path)
    && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');

  const matchesHash = (candidate: string, expectedSha256: string): boolean =>
    insideProject(candidate) && literalHashMatches(dir, candidate, expectedSha256);

  const policyRefusal = (candidate: string, where: string): { code: string; message: string } | undefined => {
    if (isAtOrUnder(candidate, from) || isAtOrUnder(candidate, root)) {
      return { code: 'RECORD_BUILT_FROM_INVALID', message: `${where}: ${candidate} lies inside the parts output; keep assemble inputs outside ${root}/ and record again` };
    }
    if (!builtFromNameAllowed(candidate)) {
      return { code: 'RECORD_BUILT_FROM_INVALID', message: `${where}: a run record is provenance and never a built_from input; name the product file assemble read` };
    }
    return undefined;
  };

  const inputs = new Map<string, string>();
  for (const input of run.inputs as JsonObject[]) {
    const rawInput = String(input.path);
    const expectedSha256 = String(input.sha256);
    const where = `${from}/${RUN_RECORD_NAME} input ${String(input.role)} ${rawInput}`;
    // New convention (parts#1555): path is relative to --out and already names <dir>/layers.json for a See-through directory.
    const { outRelative: fromCandidate, projectRelative: rawRoot, legacyManifest } = assembleInputPaths(from, rawInput, String(input.role));
    // Old convention (Parts <= 2.56.0): path is relative to cwd, naming <dir> with the sha256 of <dir>/layers.json.
    let rootIsDir = false;
    if (rawRoot === '.') rootIsDir = true;
    else if (insideProject(rawRoot)) {
      try { rootIsDir = realpathSync(join(dir, rawRoot)) === join(realpathSync(dir), rawRoot) && lstatSync(join(dir, rawRoot)).isDirectory(); }
      catch { rootIsDir = false; }
    }
    const rootCandidate = rootIsDir ? legacyManifest ?? rawRoot : rawRoot;
    const candidates = fromCandidate === rootCandidate ? [fromCandidate] : [fromCandidate, rootCandidate];
    // The first candidate whose bytes match is the file assemble read; its policy refusal stands, with no fallback.
    const candidate = candidates.find(c => matchesHash(c, expectedSha256));
    if (candidate !== undefined) {
      const problem = policyRefusal(candidate, where);
      if (problem) refuse(problem.code, problem.message);
      inputs.set(String(input.role), candidate);
      if (!builtFrom.some(entry => entry.path === candidate)) builtFrom.push({ path: candidate, sha256: expectedSha256 });
    } else {
      const observed = candidates.flatMap(c => {
        if (!insideProject(c)) return [];
        try { return [`${c} has sha256 ${sha256(readFileSync(literalFile(dir, c)))}`]; }
        catch { return []; }
      });
      refuse(
        'RECORD_INPUT_CHANGED',
        `${where}: neither ${fromCandidate} (from ${from}) nor ${rootCandidate} (from project root) matches the sha256 ${expectedSha256} assemble read${observed.length ? ` (${observed.join('; ')})` : ''}; run rig-parts assemble from the project root on inputs inside the project and record again`,
      );
    }
  }
  recordWrapperPngInputs(run, `${from}/${RUN_RECORD_NAME}.wrapper_pngs`, inputs, [from, root, `${root}.next`], builtFrom,
    'assemble', matchesHash);
}

function recordWrapperPngInputs(
  run: JsonObject, at: string, inputs: ReadonlyMap<string, string>, outputRoots: readonly string[], builtFrom: FileHash[],
  command: 'assemble' | 'build', matchesHash: (path: string, digest: string) => boolean,
): void {
  let pngs: FileHash[];
  try { pngs = assembleWrapperPngBindings(run, at, inputs, outputRoots); }
  catch (error) {
    if (!(error instanceof RunRecordError)) throw error;
    return refuse(error.code, `${error.path}: ${error.why}; rerun rig-parts ${command} with retained project inputs and record again`);
  }
  for (const binding of pngs) {
    const existing = builtFrom.find(entry => entry.path === binding.path);
    if (existing && existing.sha256 !== binding.sha256) {
      refuse('RECORD_BUILT_FROM_INVALID', `${at}: ${binding.path} has conflicting input hashes; rerun rig-parts ${command} and record again`);
    }
    if (!matchesHash(binding.path, binding.sha256)) {
      refuse('RECORD_INPUT_CHANGED', `${at}: ${binding.path} is not a literal project file with sha256 ${binding.sha256}; restore the consumed PNG or rerun rig-parts ${command} and record again`);
    }
    if (!existing) builtFrom.push(binding);
  }
}

interface RecordDetails {
  built_with: JsonObject;
  built_from: FileHash[];
  config_refs?: (FileHash & { at: string })[];
  extra_bound?: FileHash[];
  keypoints_receipt?: ReturnType<typeof bindRigKeypointsReceipt>;
  run?: JsonObject;
  report?: JsonObject;
  motion_seams?: JsonObject;
  visible_sway_required?: true;
  rebuild?: JsonObject;
  motion_plan?: MotionPlanReference;
}

const partsReportRel = `${CHECK_DIR}/${PARTS_CHECK_FILE}`;

function readPartsCheck(dir: string, from: string): string {
  const reportPath = `${from}/${partsReportRel}`;
  let reportBytes: Buffer;
  try { reportBytes = readFileSync(literalFile(dir, reportPath)); }
  catch (error) { return refuse('RECORD_REPORT_INVALID', `${reportPath}: ${error instanceof Error ? error.message : String(error)}; run rig-parts check-parts --parts ${from}/rig --out ${from}/${CHECK_DIR} and record again`); }
  const checked = partsCheckRecord(dir, reportPath, `${from}/rig`, reportPath, () => reportBytes);
  if ('refusal' in checked || (checked.record.spec !== PARTS_CHECK_SPEC && checked.record.spec !== PARTS_CHECK_SPEC_V2)) {
    refuse('RECORD_REPORT_INVALID', `${reportPath}: expected a ${PARTS_CHECK_SPEC} or ${PARTS_CHECK_SPEC_V2} report; run rig-parts check-parts --parts ${from}/rig --out ${from}/${CHECK_DIR} and record again`);
  }
  const outcome = partsCheckFindings(dir, checked.record, reportPath, true, () => reportBytes)[0];
  if (outcome) refuse(outcome.code, `${outcome.message}; record parts records a green check only`);
  return sha256(reportBytes);
}

function bindRigPartsInput(dir: string, project: JsonObject, from: string, rig: JsonObject, check: JsonObject | undefined): FileHash | undefined {
  const stamps = [
    { receipt: `${from}/${RUN_RECORD_NAME}`, input: rig.parts_input },
    { receipt: `${from}/${CHECK_RUN_FILE}`, input: check?.parts_input },
  ].flatMap(({ receipt, input }) => isObject(input)
    ? [{ receipt, path: posix.normalize(posix.join(posix.dirname(receipt), String(input.path))), sha256: String(input.sha256) }]
    : []);
  if (!stamps.length) return;
  const invalid = (path: string, detail: string): never => refuse('RECORD_INPUT_CHANGED',
    `${path}.parts_input: ${detail}; rebuild and check the rig against the same recorded Parts set`);
  const first = stamps[0]!;
  for (const stamp of stamps) {
    if (stamp.path !== first.path || stamp.sha256 !== first.sha256) {
      return invalid(stamp.receipt, 'the rig and check stamps cite different Parts inputs');
    }
  }
  const current = isObject(project.current) ? project.current.parts : undefined;
  const canonical = isObject(current) && current.adopted === undefined;
  const partsRoot = outputRoot('parts');
  if (canonical && first.path !== `${partsRoot}/rig`) {
    return invalid(first.receipt, `expected the recorded Parts directory ${partsRoot}/rig`);
  }
  let actual: string;
  try {
    const root = realpathSync(dir);
    const path = join(root, first.path);
    if (first.path === '..' || first.path.startsWith('../') || realpathSync(path) !== path || !lstatSync(path).isDirectory()) {
      throw Error('the input must be a literal Parts directory inside the project');
    }
    actual = partsReplacementApi().replacementTreeDigest(path);
  } catch (error) { return invalid(first.receipt, String(error)); }
  if (actual !== first.sha256) return invalid(first.receipt, `the Parts tree now hashes to ${actual}, expected ${first.sha256}`);
  // Only the rig stamp attests which Parts bytes the rig itself consumed.
  if (!canonical || !isObject(rig.parts_input)) return;
  const target = currentHash(dir, partsRoot);
  if (currentShapeFindings('parts', current, project).length || target === undefined || current.files_sha256 !== target) {
    return invalid(first.receipt, 'the current Parts output differs from its recorded inventory');
  }
  return { path: partsRoot, sha256: target };
}

function recordPartsOrRig(
  dir: string, project: JsonObject, kind: 'parts' | 'rig', from: string, configArg: string, at: string,
  files: FileHash[], byPath: Map<string, string>, proposal?: { receipt: string; keypoints: string },
): RecordDetails {
  const root = outputRoot(kind);
  let hasBuildRun = false;
  let primaryRunRel = RUN_RECORD_NAME;
  let primaryRun: { record: JsonObject; outputs: Set<string> };
  let build: JsonObject | undefined;
  let checkRun: JsonObject | undefined;
  if (kind === 'parts') {
    primaryRun = runAt(dir, from, RUN_RECORD_NAME, 'rig-run/1', 'assemble', byPath, kind);
  } else {
    const hasRigRun = byPath.has(`${root}/${RUN_RECORD_NAME}`);
    hasBuildRun = byPath.has(`${root}/${BUILD_RUN_FILE}`);
    if (hasRigRun && hasBuildRun) {
      refuse('RECORD_RUN_INVALID', `${from}: holds both ${RUN_RECORD_NAME} and ${BUILD_RUN_FILE}; build into a clean folder and record again`);
    }
    primaryRunRel = hasBuildRun ? BUILD_RUN_FILE : RUN_RECORD_NAME;
    primaryRun = hasBuildRun
      ? runAt(dir, from, BUILD_RUN_FILE, ['rig-run/2', 'rig-run/3'], 'build', byPath, kind)
      : runAt(dir, from, RUN_RECORD_NAME, 'rig-run/1', 'rig', byPath, kind);
    build = runAt(dir, from, `${BUILD_DIR}/${RUN_RECORD_NAME}`, 'rigc-run/1', 'build', byPath, kind).record;

    if (byPath.has(`${root}/${CHECK_RUN_FILE}`)) {
      if (hasBuildRun) {
        refuse('RECORD_RUN_INVALID', `${from}: holds both ${BUILD_RUN_FILE} and ${CHECK_RUN_FILE}; run either rig-parts build or rig-parts rig + check into a clean folder and record again`);
      }
      checkRun = runAt(dir, from, CHECK_RUN_FILE, 'rig-run/2', 'check', byPath, kind).record;
    }
  }
  const run = primaryRun.record;
  const configRun = run.config as FileHash;
  const receipt = `${from}/${primaryRunRel}`;
  // The Parts producer reports the path relative to its output folder, before Create installs that folder.
  const config = kind === 'rig' ? posix.normalize(posix.join(posix.dirname(receipt), configRun.path)) : configArg;
  if (config !== configArg) {
    return refuse('RECORD_CONFIG_MISMATCH', `record rig --config ${configArg}: ${receipt}.config.path resolves to ${config}; pass that exact config inside the project or rebuild with the intended config`);
  }

  let configBytes: Buffer;
  try { configBytes = readFileSync(literalFile(dir, config)); }
  catch { return refuse('RECORD_CONFIG_MISMATCH', `record ${kind} --config ${config}: expected a regular file inside the project`); }
  const configDigest = sha256(configBytes);
  if (configDigest !== configRun.sha256) {
    refuse('RECORD_CONFIG_MISMATCH', `record ${kind} --config ${config}: its sha256 ${configDigest} differs from the config ${configRun.sha256} that ${receipt} names; pass the config the ${kind === 'parts' ? 'parts were assembled' : 'rig was built'} from`);
  }
  if (!builtFromNameAllowed(config)) {
    refuse('RECORD_BUILT_FROM_INVALID', `record ${kind} --config ${config}: a run record is provenance and never a built_from input; name the config file`);
  }
  const configBinding = { path: config, sha256: configRun.sha256 };
  const builtFrom: FileHash[] = [configBinding];
  const keypointsReceipt = proposal
    && bindRigKeypointsReceipt(dir, proposal.receipt, proposal.keypoints, configBinding);
  if (kind === 'rig' && !hasBuildRun) {
    const parts = bindRigPartsInput(dir, project, from, run, checkRun);
    if (parts) builtFrom.push(parts);
  }
  if (run.spec === 'rig-run/3') {
    recordRigBuildInputs(dir, from, root, run, builtFrom);
    const coverage = rigBuildWrapperPngCoverage(run, receipt, at);
    if (coverage?.refusal) refuse(coverage.finding.code, coverage.finding.message);
  }
  const configRefs: NonNullable<RecordDetails['config_refs']> = [];
  if (kind === 'rig') {
    const projectRoot = realpathSync(dir);
    try {
      for (const ref of configInputReferences(dir, JSON.parse(configBytes.toString('utf8')))) {
        const { path, sha256: digest, directory } = configInputBinding(dir, config, ref, false, projectRoot);
        const declared = relative(dir, resolve(dir, posix.dirname(config), ref.value)).split(sep).join('/');
        if ((directory ?? path) !== declared || digest === null) {
          throw new Error(`config.${ref.at}: expected ${declared} to name a literal project file or receipt directory`);
        }
        if (!builtFromNameAllowed(path) || ['scratch', root, `${root}.next`, from].some(output => isAtOrUnder(path, output))) {
          refuse('RECORD_BUILT_FROM_INVALID', `current.rig.built_from: ${config} config.${ref.at} names ${path}; keep config inputs in tracked project files outside rig output trees and record again`);
        }
        const existing = builtFrom.find(input => input.path === path);
        if (existing && existing.sha256 !== digest) throw new Error(`config.${ref.at}: ${path} differs from the input recorded by the run`);
        if (!existing) builtFrom.push({ path, sha256: digest });
        configRefs.push({ at: ref.at, path, sha256: digest });
      }
    } catch (error) {
      if (error instanceof Refusal && error.code === 'RECORD_BUILT_FROM_INVALID') throw error;
      refuse('RECORD_INPUT_CHANGED', `current.rig.built_from: ${config}: ${error instanceof Error ? error.message : String(error)}; restore the config-named inputs, rebuild and record again`);
    }
  }
  const renderRuns: { rel: string; record: JsonObject; outputs: Set<string> }[] = [];
  if (build) {
    bindRunInputs(dir, from, root, `${BUILD_DIR}/${RUN_RECORD_NAME}`, build.inputs as JsonObject[], byPath, builtFrom,
      `rebuild with rigc and run rig-parts check into ${from}, then record again`);
    // rig-parts build stamps nothing outside check/ but build-run.json (its rig stage writes no rig/run.json), so any other record mixes runs.
    for (const entry of files) {
      const rel = entry.path.slice(`${root}/`.length);
      if (rel === primaryRunRel || rel === `${CHECK_DIR}` || rel.startsWith(`${CHECK_DIR}/`) || !isRunRecordFile(rel)) continue;
      if (posix.basename(rel) !== RENDER_RUN_FILE) {
        refuse('RECORD_RUN_INVALID', `${from}/${rel}: unexpected run record outside ${CHECK_DIR}/; expected ${RENDER_RUN_FILE} (rigc-run/2)`);
      }
      const validatedRender = runAt(dir, from, rel, 'rigc-run/2', 'render', byPath, kind);
      bindRunInputs(dir, from, root, rel, validatedRender.record.inputs as JsonObject[], byPath, builtFrom,
        `re-render into ${from}/${posix.dirname(rel)} from the current build and record again`);
      renderRuns.push({ rel, record: validatedRender.record, outputs: validatedRender.outputs });
    }
  }

  let reportRel: string;
  let visibleSwayRequired: true | undefined;
  const extraBound: FileHash[] = keypointsReceipt ? [keypointsReceipt.receipt, keypointsReceipt.keypoints] : [];

  if (kind === 'parts') {
    recordPartsInputs(dir, from, root, run, builtFrom);
    reportRel = partsReportRel;
    readPartsCheck(dir, from);
  } else {
    reportRel = `${CHECK_DIR}/${RIG_CHECK_REPORT_FILE}`;
    const reportPath = `${from}/${reportRel}`;
    let report: JsonObject;
    let reportBytes: Buffer;
    try { reportBytes = readFileSync(literalFile(dir, reportPath)); report = parseRigCheckReport(reportBytes); }
    catch (error) { return refuse('RECORD_REPORT_INVALID', `${reportPath}: ${error instanceof Error ? error.message : String(error)}; run rig-parts check with --out ${from}/${CHECK_DIR} and record again`); }
    const model = byPath.get(`${root}/${MODEL_FILE}`);
    if (report.spec !== 'rig-parts-check/1' || !isObject(report.build) || report.build.model_sha256 !== model || model === undefined) {
      refuse('RECORD_REPORT_INVALID', `${reportPath}: expected a rig-parts-check/1 report whose build.model_sha256 equals ${from}/${MODEL_FILE}; run rig-parts check on this build and record again`);
    }
    const sway = readVisibleSway(report, `${reportPath}.visible_sway`, model);
    if (sway.finding) refuse(sway.finding.code, sway.finding.message);
    if (sway.reading) visibleSwayRequired = true;
    const reqFile = isObject(report.requirements) && isObject(report.requirements.file) ? report.requirements.file : undefined;
    if (reqFile && typeof reqFile.path === 'string' && typeof reqFile.sha256 === 'string' && /^[a-f0-9]{64}$/.test(reqFile.sha256)) {
      const resolvedReq = posix.normalize(posix.join(from, CHECK_DIR, reqFile.path));
      if (resolvedReq && resolvedReq !== '.' && !resolvedReq.startsWith('..') && !posix.isAbsolute(resolvedReq)
        && !isAtOrUnder(resolvedReq, from) && !isAtOrUnder(resolvedReq, root)) {
        let reqBytes: Buffer | undefined;
        try { reqBytes = readFileSync(literalFile(dir, resolvedReq)); } catch { reqBytes = undefined; }
        const actualReq = reqBytes && sha256(reqBytes);
        if (actualReq !== reqFile.sha256) {
          const detail = actualReq === undefined
            ? `${resolvedReq} is missing`
            : `${resolvedReq} has sha256 ${actualReq}, differing from ${reqFile.sha256} read by check`;
          refuse('RECORD_INPUT_CHANGED', `${reportPath}.requirements.file: ${detail}; re-run rig-parts check on the current requirements file and record again`);
        }
        const binding = { path: resolvedReq, sha256: reqFile.sha256 };
        if (builtFromNameAllowed(resolvedReq) && !/^[A-Za-z]:|\\\\/.test(resolvedReq) && !isAtOrUnder(resolvedReq, 'scratch')
          && !isAtOrUnder(resolvedReq, `${root}.next`) && !builtFrom.some(row => row.path === resolvedReq)) {
          builtFrom.push(binding);
        } else {
          extraBound.push(binding);
        }
      }
    }

    // The report's outcomes go through the registration reader as they are: a failed bar, unmet line or failed source
    // exposure refuses by that reader's code. record rig takes no owner acceptance, so none is passed.
    const outcome = checkRigReport({ at, check_report: { path: reportPath, spec: report.spec ?? null } }, `${reportPath}`, reportPath, model,
      () => reportBytes, [])[0];
    if (outcome) refuse(outcome.code, `${outcome.message}; record rig records a green check only`);
  }

  const allRuns = [run, ...(build ? [build] : []), ...(checkRun ? [checkRun] : []), ...renderRuns.map(r => r.record)];
  const builtWith = new Map<string, string>();
  for (const r of allRuns) {
    const pkg = r.package as JsonObject;
    const name = String(pkg.name);
    const version = String(pkg.version);
    const prior = builtWith.get(name);
    if (prior !== undefined && prior !== version) {
      refuse('RECORD_RUN_INVALID', `${from}: run records disagree on ${name} version (${prior} vs ${version}); rebuild with one installed toolchain and record again`);
    }
    builtWith.set(name, version);
  }

  const partsArgvEntry = hasBuildRun
    ? { rel: BUILD_RUN_FILE, spec: run.spec as RebuildRunSpec, argv: run.argv as string[] }
    : checkRun
      ? { rel: CHECK_RUN_FILE, spec: 'rig-run/2' as RebuildRunSpec, argv: checkRun.argv as string[] }
      : undefined;
  const coveredOutsideCheck = new Set<string>([...primaryRun.outputs]);
  for (const r of renderRuns) for (const outPath of r.outputs) coveredOutsideCheck.add(outPath);
  const hasUnrecordedExtraFiles = files.some(f => {
    if (isRunRecordFile(f.path)) return false;
    const rel = f.path.slice(`${root}/`.length);
    if (rel.startsWith(`${CHECK_DIR}/`)) return false;
    return !coveredOutsideCheck.has(f.path);
  });
  const rebuild: JsonObject | undefined = kind === 'parts' ? undefined : partsArgvEntry && !hasUnrecordedExtraFiles
    ? {
        recorded: true,
        runs: [
          partsArgvEntry,
          ...renderRuns.map(r => ({ rel: r.rel, spec: 'rigc-run/2' as RebuildRunSpec, argv: r.record.argv as string[] })),
        ]
          .map(entry => ({
            path: `${root}/${entry.rel}`,
            sha256: byPath.get(`${root}/${entry.rel}`)!,
            spec: entry.spec,
            argv: entry.argv,
          }))
          .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
      }
    : {
        recorded: false,
        note: partsArgvEntry ? UNRECORDED_RENDER_NOTE : REBUILD_NOTE,
      };

  return {
    built_with: Object.fromEntries(builtWith),
    built_from: builtFrom,
    ...(configRefs.length ? { config_refs: configRefs } : {}),
    ...(extraBound.length ? { extra_bound: extraBound } : {}),
    ...(keypointsReceipt ? { keypoints_receipt: keypointsReceipt } : {}),
    run: { path: `${root}/${primaryRunRel}`, sha256: byPath.get(`${root}/${primaryRunRel}`)! },
    report: { path: `${root}/${reportRel}`, sha256: byPath.get(`${root}/${reportRel}`)! },
    ...(visibleSwayRequired ? { visible_sway_required: visibleSwayRequired } : {}),
    ...(rebuild ? { rebuild } : {}),
  };
}

function recordMotion(dir: string, project: JsonObject, from: string, byPath: Map<string, string>, now: number): RecordDetails {
  const root = outputRoot('motion');
  const model = currentRigFileBinding(project, MODEL_FILE);
  if (!model) refuse('RECORD_MOTION_RIG_INVALID', 'current.rig.files: record the rig with its compiled model before recording motion');
  let modelBytes: Buffer;
  try { modelBytes = readFileSync(literalFile(dir, model.path)); }
  catch { return refuse('RECORD_MOTION_RIG_INVALID', `${model.path}: restore the compiled model or record the rig again before rendering`); }
  const actualModelSha = sha256(modelBytes);
  if (actualModelSha !== model.sha256) {
    refuse('RECORD_MOTION_RIG_INVALID', `${model.path}: sha256 ${actualModelSha} differs from current.rig (${model.sha256}); restore the bound model or record the rig again, then re-render`);
  }

  const framesPath = `${from}/frames.json`;
  const plan = motionPlanForRecording(project, now);
  const comparison = plan && compareMotionPlanFacts(dir, project, plan.facts, { path: framesPath, sha256: byPath.get(`${root}/frames.json`) });
  const planProblem = comparison && comparison.findings[0];
  if (planProblem) refuse(planProblem.code, planProblem.message);
  let frames: JsonObject;
  try { frames = JSON.parse(readFileSync(literalFile(dir, framesPath)).toString('utf8')) as JsonObject; }
  catch { return refuse('RECORD_MOTION_FRAMES_INVALID', `${framesPath}: expected rigc's frames.json; render into ${from} and record again`); }
  if (!isMotionFramesReport(frames)) {
    refuse('RECORD_MOTION_FRAMES_INVALID', `${framesPath}: expected rigc-frames/1 with at least one frame set; render into ${from} and record again`);
  }
  const { policy: seamPolicy, binding: seamBinding, finding: policyProblem } = readMotionLoopSeamPolicy(dir);
  if (policyProblem) refuse(policyProblem.code, policyProblem.message);
  const seamProblem = motionLoopSeamFindings(dir, seamPolicy, byPath, root, from)
    .find(finding => finding.code !== 'MOTION_LOOP_SEAM_UNJUDGED' || seamPolicy !== undefined);
  if (seamProblem) refuse(seamProblem.code, seamProblem.message);
  const runPath = `${root}/${RENDER_RUN_FILE}`;
  const runHash = byPath.get(runPath);
  const builtFrom: FileHash[] = [model];
  if (comparison?.periodBinding) builtFrom.push(comparison.periodBinding);
  const extraBound = seamBinding ? [seamBinding] : undefined;
  const motionPlan = plan ? { motion_plan: plan.reference } : {};
  if (runHash === undefined) {
    return {
      built_with: {},
      built_from: builtFrom,
      ...motionPlan,
      ...(extraBound ? { extra_bound: extraBound } : {}),
      rebuild: { recorded: false, note: MOTION_REBUILD_NOTE },
    };
  }

  const rendered = runAt(dir, from, RENDER_RUN_FILE, 'rigc-run/2', 'render', byPath, 'motion');
  if (!rendered.outputs.has(`${root}/frames.json`)) {
    refuse('RECORD_MOTION_FRAMES_INVALID', `${framesPath}: is not covered by ${from}/${RENDER_RUN_FILE}; re-render into a clean ${from} and record again`);
  }
  const inputs = rendered.record.inputs as JsonObject[];
  const skeleton = inputs.find(input => input.role === 'skeleton')!;
  const skeletonRelative = `${BUILD_DIR}/skeleton.json`;
  const binding = currentRigFileBinding(project, skeletonRelative);
  if (!binding || posix.normalize(posix.join(from, String(skeleton.path))) !== binding.path || skeleton.sha256 !== binding.sha256) {
    refuse('RECORD_MOTION_RIG_INVALID', `${from}/${RENDER_RUN_FILE}.inputs: render the skeleton bound in current.rig at ${binding?.path ?? `${outputRoot('rig')}/${skeletonRelative}`} and record again`);
  }
  for (const input of inputs.filter(input => input.role === 'atlas' || input.role === 'model')) {
    const relative = input.role === 'model' ? MODEL_FILE : `${BUILD_DIR}/skeleton.atlas`;
    const expected = currentRigFileBinding(project, relative);
    if (!expected || posix.normalize(posix.join(from, String(input.path))) !== expected.path || input.sha256 !== expected.sha256) {
      refuse('RECORD_MOTION_RIG_INVALID', `${from}/${RENDER_RUN_FILE}.inputs: use the ${String(input.role)} bound in current.rig at ${expected?.path ?? `${outputRoot('rig')}/${relative}`} and record again`);
    }
  }
  bindRunInputs(dir, from, root, RENDER_RUN_FILE, inputs, byPath, builtFrom, `re-render into a clean ${from} and record again`);
  const pkg = rendered.record.package as JsonObject;
  const run = { path: runPath, sha256: runHash };
  return {
    built_with: { [String(pkg.name)]: pkg.version! },
    built_from: builtFrom,
    ...motionPlan,
    ...(extraBound ? { extra_bound: extraBound } : {}),
    run,
    rebuild: { recorded: true, runs: [{ ...run, spec: 'rigc-run/2', argv: rendered.record.argv! }] },
  };
}

function requireProducerBarsForOutput(dir: string, candidate: JsonObject, kind: RecordableKind, now: number): void {
  const steps = asArray(isObject(candidate.plan) ? candidate.plan.steps : undefined).filter(isObject);
  for (const step of steps) {
    // A motion bar consumes the rig's reading when motion is recorded.
    if (derivedStepKind(candidate, step) !== kind) continue;
    const policy = producerBarFinding(dir, candidate, step, now);
    if (policy) refuse(policy.code, policy.message);
  }
}

function rigPhysicsStep(project: JsonObject): { record: JsonObject } | undefined {
  const rows = asArray(isObject(project.plan) ? project.plan.steps : undefined);
  const record = rows.find(row => isObject(row) && row.id === PHYSICS_PLAN_STEP && row.phase === 'rig');
  if (isObject(record) && typeof record.physics_required === 'boolean') return { record };
}

function validateCandidate(dir: string, project: JsonObject, kind: RecordableKind, node: JsonObject, now: number): JsonObject {
  const current = isObject(project.current) ? project.current : {};
  const candidate: JsonObject = { ...project, current: { ...current, [kind]: node } };
  const shape = currentShapeFindings(kind, node, candidate)[0];
  if (shape) refuse(shape.code, shape.message);
  requireProducerBarsForOutput(dir, candidate, kind, now);
  const baseline = baselineOf(checkProject(dir, undefined, { now }));
  const [fresh, ...more] = newFindings(baseline, checkProject(dir, candidate, { now }).refusals);
  if (fresh) refuse(fresh.code, [fresh.message, ...more.map(f => `${f.code}: ${f.message}`)].join('\n  '));
  return candidate;
}

function adoptedFileSize(dir: string, file: FileHash & { bytes?: number }, version: number, code: string): number {
  let bytes: Buffer;
  const remedy = `restore the exact output bound by versions[v${version}].outputs and retry --adopt`;
  try { bytes = readFileSync(literalFile(dir, file.path)); }
  catch { return refuse(code, `${file.path}: expected a readable regular file without symlinks; ${remedy}`); }
  if (sha256(bytes) !== file.sha256 || (file.bytes !== undefined && bytes.length !== file.bytes)) {
    refuse(code, `${file.path}: its SHA-256 or byte count differs from the legacy binding; ${remedy}`);
  }
  return bytes.length;
}

const ADOPT_DIRECTION_BOUNCED = 'RECORD_ADOPT_DIRECTION_BOUNCED';

function backfillMotionProvenance(dir: string, file: string, original: Buffer, project: JsonObject, now: number, json: boolean): CommandResult | undefined {
  const motion = isObject(project.current) ? project.current.motion : undefined;
  if (!isObject(motion)) return undefined;
  const provenance = verifiedLegacyMotionProvenance(dir, project);
  if (!provenance) return undefined;
  const node = { ...motion, provenance };
  const existing = Object.hasOwn(motion, 'provenance');
  if (!existing) {
    const candidate = validateCandidate(dir, project, 'motion', node, now);
    if (!verifiedLegacyMotionProvenance(dir, candidate)) {
      refuse('RECORD_SOURCE_CHANGED', 'current.motion.provenance: the numbered model or motion bytes changed while recording; restore them and retry --adopt');
    }
    writeRecord(file, original, candidate, 'record-motion-adopt', 'RECORD_SOURCE_CHANGED');
    commitToolWrite(dir, 'record motion adopt', ['project.json'], original,
      toolSubject('record motion adopt', `v${String(provenance.version)} provenance`));
  }
  return { stdout: json ? JSON.stringify(node, null, 2) : `record motion: v${String(provenance.version)} provenance ${existing ? 'already recorded' : 'recorded in place'}`, exit: 0 };
}

function recordAdoption(dir: string, file: string, original: Buffer, project: JsonObject, kind: RecordableKind, now: number, json: boolean): CommandResult {
  if (kind === 'motion') {
    const backfill = backfillMotionProvenance(dir, file, original, project, now, json);
    if (backfill) return backfill;
  }
  const source = resolveAdoptSource(project, kind);
  if (!source.ok) {
    const remedy = source.code === 'RECORD_ADOPT_CURRENT_EXISTS' ? 'use record --from to replace the current output'
      : 'restore the legacy binding or rebuild the output and record it with --from';
    return refuse(source.code, `${source.path}: ${source.why}; ${remedy}`);
  }
  const files = source.files.map(binding => ({ ...binding, bytes: adoptedFileSize(dir, binding, source.version, 'RECORD_ADOPT_SOURCE_INVALID') }));
  const node: JsonObject = {
    at: source.at,
    built_by: source.builtBy,
    built_with: source.builtWith,
    adopted: { version: source.version },
    files,
    files_sha256: outputSetHash(files),
    built_from: source.builtFrom,
    ...(source.run ? { run: source.run } : {}),
    ...(source.report ? { report: source.report } : {}),
    ...(kind === 'rig' || kind === 'motion' ? {
      rebuild: { recorded: false, note: `Adoption of legacy v${source.version} preserves the bound outputs without verifying rebuild arguments.` },
    } : {}),
  };
  if (kind === 'motion') {
    const current = isObject(project.current) ? project.current : {};
    const provenance = verifiedLegacyMotionProvenance(dir, { ...project, current: { ...current, motion: node } });
    if (provenance) node.provenance = provenance;
  }
  const candidate = validateCandidate(dir, project, kind, node, now);
  if (kind === 'rig') {
    // Numbered evidence need not contain the new attestation. A retained
    // report that explicitly counts zero still cannot fulfill a true declaration.
    const physics = plannedRigPhysicsFinding(dir, candidate, rigPhysicsStep(project), false);
    if (physics) refuse(physics.code, physics.message);
  }
  for (const binding of files) adoptedFileSize(dir, binding, source.version, 'RECORD_SOURCE_CHANGED');
  if (node.provenance !== undefined && !verifiedLegacyMotionProvenance(dir, candidate)) {
    refuse('RECORD_SOURCE_CHANGED', 'current.motion.provenance: the numbered model or motion bytes changed while recording; restore them and retry --adopt');
  }
  if (project.current === undefined) {
    process.stderr.write('Adopting this output will stop numbered verdict moves from being offered for this project. To sign off on an adopted output, rebuild it and use rig-create record <kind> --from <producer out>.\n');
  }
  writeRecord(file, original, candidate, `record-${kind}-adopt`, 'RECORD_SOURCE_CHANGED');
  commitToolWrite(dir, `record ${kind} adopt`, ['project.json'], original,
    toolSubject(`record ${kind} adopt`, `v${source.version}`));
  const stderr = source.bouncedDirectionVerdict === undefined ? undefined
    : `WARN [${ADOPT_DIRECTION_BOUNCED}]: current.direction adopted bounced v${source.version} in place (versions[v${source.version}].verdicts[${source.bouncedDirectionVerdict}]); run rig-create next to read the open direction feedback before rebuilding`;
  return { stdout: json ? JSON.stringify(node, null, 2) : `record ${kind}: adopted v${source.version} in place (${files.length} files)`, exit: 0, ...(stderr ? { stderr } : {}) };
}

function adoptedRigReplacementWarning(dir: string, project: JsonObject, config: string, details: RecordDetails, byPath: Map<string, string>): string | undefined {
  const current = isObject(project.current) ? project.current : {};
  const { rig, parts } = current;
  if (!isObject(rig) || !isObject(rig.adopted) || typeof rig.adopted.version !== 'number'
    || currentShapeFindings('rig', rig, project).length || !wasNumberedRigAccepted(project, rig.adopted.version)) return undefined;
  const model = currentRigFileBinding(project, MODEL_FILE);
  const differences = rigModelAtlasRelatives(dir, model).filter(relative => {
    const old = currentRigFileBinding(project, relative);
    return old !== undefined && old.sha256 !== byPath.get(`${outputRoot('rig')}/${relative}`);
  });
  if (!differences.length) return undefined;
  const oldInputs = new Map(asArray(rig.built_from).filter(isObject).map(input => [input.path, input.sha256]));
  const legacy = adoptedOutputBindings(project, 'rig', rig.adopted.version);
  const oldConfig = legacy.ok ? adoptedRigConfigBinding(legacy.source) : undefined;
  const retainedConfigRefs = legacy.ok && details.config_refs?.length
    ? retainedReviewConfigInputHashes(dir, legacy.source) : new Map<string, string>();
  const legacyParts = adoptedOutputBindings(project, 'parts', rig.adopted.version);
  const numberedParts = new Map(legacyParts.ok ? legacyParts.files.map(file => [file.path, file.sha256]) : []);
  const numberedRoot = `outputs/v${rig.adopted.version}`;
  const partsRoot = isObject(parts) && isObject(parts.adopted)
    ? `outputs/v${String(parts.adopted.version)}` : outputRoot('parts');
  const changedInputs: string[] = [];
  const uncoveredInputs: string[] = [];
  for (const { path, sha256 } of details.built_from) {
    let oldHash = oldInputs.get(path);
    let label = path;
    if (path === config) {
      // An adopted config may have moved from its retained numbered path to specs/rig/.
      oldHash = oldConfig?.sha256 ?? oldHash;
      if (oldConfig && oldConfig.path !== path) label = `${oldConfig.path} -> ${path}`;
    } else if (details.config_refs?.some(ref => ref.path === path)) {
      const retained = details.config_refs.filter(ref => ref.path === path)
        .map(ref => retainedConfigRefs.get(ref.at)).filter(hash => hash !== undefined);
      oldHash = retained.find(hash => hash !== sha256) ?? retained[0] ?? oldHash;
    } else if (path === outputRoot('parts') && isObject(parts) && parts.files_sha256 === sha256) {
      const previous = isObject(parts.replacement) ? parts.replacement.previous : undefined;
      if (isObject(previous) && isObject(previous.adopted) && previous.adopted.version === rig.adopted.version) {
        oldHash ??= typeof previous.files_sha256 === 'string' ? previous.files_sha256 : undefined;
      }
    } else {
      if (!path.startsWith(`${partsRoot}/`) || currentFileBinding(project, 'parts', path)?.sha256 !== sha256) continue;
      const relative = path.slice(partsRoot.length + 1);
      // The numbered registration packages rig-ready Parts under out/ and can also retain the assembly tree.
      oldHash ??= partsRoot === outputRoot('parts')
        ? numberedParts.get(`${numberedRoot}/out/${relative.replace(/^rig\//, '')}`)
          ?? numberedParts.get(`${numberedRoot}/plate-assemble/${relative}`)
        : numberedParts.get(`${numberedRoot}/${relative}`);
    }
    if (oldHash === undefined) uncoveredInputs.push(path);
    else if (sha256 !== oldHash) changedInputs.push(label);
  }
  const message = `current.rig.files: replacement of accepted v${rig.adopted.version} changes ${differences.join(', ')}`;
  const reasons = [
    changedInputs.length && `recorded inputs changed at ${changedInputs.sort().join(', ')}`,
    uncoveredInputs.length && `recorded inputs without a retained binding were used at ${uncoveredInputs.sort().join(', ')}`,
  ].filter(Boolean);
  if (!reasons.length) {
    refuse('RECORD_ADOPTED_RIG_OUTPUT_CHANGED', `${message} with no changed recorded input; keep the adopted rig or rebuild from the intended changed inputs`);
  }
  return `rig-create: WARN RECORD_ADOPTED_RIG_INPUT_CHANGED: ${message} after ${reasons.join(' and ')}; rebuild any stale downstream outputs`;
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
    const physicsStep = kind === 'rig' ? rigPhysicsStep(project) : undefined;
    const node: JsonObject = {
      at,
      built_by: options['--by'] ?? 'agent',
      built_with: details.built_with,
      files,
      files_sha256: outputSetHash(files),
      built_from: details.built_from.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
      ...(kind === 'rig' ? { parts_publication_required: true } : {}),
      ...(physicsStep ? { physics_constraint_count_required: true } : {}),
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
    if (kind === 'rig' && priorNode) {
      const unstamped = { ...node };
      const stamps = (['parts_publication_required', 'physics_constraint_count_required'] as const)
        .filter(stamp => !Object.hasOwn(priorNode, stamp));
      for (const stamp of stamps) delete unstamped[stamp];
      if (isDeepStrictEqual(unstamped, priorNode)) for (const stamp of stamps) delete node[stamp];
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
      // A previous rig's identical refusal must not let another bad rig through.
      const physics = physicsStep && plannedRigPhysicsFinding(dir, candidate, physicsStep, true, true);
      if (physics) refuse(physics.code, physics.message);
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
    const outputWarning = after.warnings.find(warning => kind === 'parts' ? warning.code === PARTS_WRAPPER_PNGS_UNBOUND
      : kind === 'rig' && warning.code === UNPLANNED_RIG_PHYSICS_PRESENT);
    const stderr = [notice, replacementWarning, migrationWarning, commitWarning,
      outputWarning && `rig-create: WARN ${outputWarning.code}: ${outputWarning.message}`].filter(Boolean).join('\n');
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
