import { join, posix, relative, resolve, sep } from 'node:path';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { isObject } from './check.ts';
import { literalFile } from './choices.ts';
import { configInputBinding, configInputReferences } from './config-inputs.ts';
import { readVisibleSway } from './visible-sway.ts';
import {
  builtFromNameAllowed, currentHash, currentRigFileBinding, currentShapeFindings, isMotionFramesReport,
  outputRoot, rigBuildWrapperPngCoverage, RUN_RECORD_NAME, sha256,
} from './current.ts';
import { motionLoopSeamFindings, readMotionLoopSeamPolicy } from './motion-loop-seam.ts';
import { compareMotionPlanFacts, motionPlanForRecording } from './motion-plan.ts';
import { PARTS_CHECK_FILE, PARTS_CHECK_SPEC, PARTS_CHECK_SPEC_V2, partsCheckFindings, partsCheckRecord } from './parts-check.ts';
import { partsReplacementApi } from './record-replacement.ts';
import { Refusal, refuse } from './refusal.ts';
import { checkRigReport, SOURCE_EXPOSURE_ID, RIG_CHECK_REPORT_FILE } from './rig-check-report.ts';
import { bindRigKeypointsReceipt } from './rig-keypoints-receipt.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { bindBuildAndRenders, producerRuns, rigRebuild, toolVersions } from './output-runs.ts';
import type { Json, JsonObject } from './templates.ts';
import { literal } from './current-inventory.ts';
import {
  type FileHash, CHECK_DIR, CHECK_RUN_FILE, RENDER_RUN_FILE, BUILD_DIR, MODEL_FILE,
  MOTION_REBUILD_NOTE, isAtOrUnder, runAt, recordRigBuildInputs, bindRunInputs,
  recordPartsInputs, type RecordDetails,
} from './record-inputs.ts';

export const partsReportRel = `${CHECK_DIR}/${PARTS_CHECK_FILE}`;

export function readPartsCheck(dir: string, from: string): string {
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

function verifiedConfig(dir: string, kind: 'parts' | 'rig', receipt: string, configRun: FileHash, configArg: string) {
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
  return { configBytes, configBinding };
}

// Validate the original text before trusting a last-key-wins interpretation of producer evidence.
function producerJson(bytes: Buffer): Json {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const value = JSON.parse(text) as Json;
  try { checkNoDuplicateKeys(text); }
  catch (error) {
    if (error instanceof Refusal) throw new Error('duplicate JSON keys');
    throw error;
  }
  return value;
}

function bindConfigReferences(dir: string, from: string, config: string, configBytes: Buffer, builtFrom: FileHash[]) {
  const root = outputRoot('rig');
  const configRefs: NonNullable<RecordDetails['config_refs']> = [];
  const projectRoot = realpathSync(dir);
  try {
    for (const ref of configInputReferences(dir, producerJson(configBytes))) {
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
  return configRefs;
}

function bindCheckRequirements(
  dir: string, from: string, report: JsonObject, reportPath: string, builtFrom: FileHash[], extraBound: FileHash[],
) {
  const root = outputRoot('rig');
  const reqFile = isObject(report.requirements) && isObject(report.requirements.file) ? report.requirements.file : undefined;
  if (!reqFile || typeof reqFile.path !== 'string' || typeof reqFile.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(reqFile.sha256)) return;
  const resolvedReq = posix.join(from, CHECK_DIR, reqFile.path);
  if (resolvedReq === '.' || isAtOrUnder(resolvedReq, '..') || posix.isAbsolute(resolvedReq)
    || isAtOrUnder(resolvedReq, from) || isAtOrUnder(resolvedReq, root)) return;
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

function requireInventoried(path: string, digest: string, expected: string | undefined): void {
  if (digest !== expected) {
    refuse('RECORD_SOURCE_CHANGED', `${path}: changed after the output inventory was read; let the producer finish and record again`);
  }
}

const rigReportRel = `${CHECK_DIR}/${RIG_CHECK_REPORT_FILE}`;

function bindRigReport(
  dir: string, from: string, at: string, byPath: Map<string, string>, builtFrom: FileHash[], extraBound: FileHash[],
): true | undefined {
  const root = outputRoot('rig');
  const reportPath = `${from}/${rigReportRel}`;
  let report: JsonObject;
  let reportBytes: Buffer;
  try {
    reportBytes = readFileSync(literalFile(dir, reportPath));
    const value = producerJson(reportBytes);
    if (!isObject(value)) throw Error('expected a Parts check report object');
    report = value;
  } catch (error) { return refuse('RECORD_REPORT_INVALID', `${reportPath}: ${error instanceof Error ? error.message : String(error)}; run rig-parts check with --out ${from}/${CHECK_DIR} and record again`); }
  requireInventoried(reportPath, sha256(reportBytes), byPath.get(`${root}/${rigReportRel}`));
  const model = byPath.get(`${root}/${MODEL_FILE}`);
  if (report.spec !== 'rig-parts-check/1' || !isObject(report.build) || report.build.model_sha256 !== model || model === undefined) {
    refuse('RECORD_REPORT_INVALID', `${reportPath}: expected a rig-parts-check/1 report whose build.model_sha256 equals ${from}/${MODEL_FILE}; run rig-parts check on this build and record again`);
  }
  const sway = readVisibleSway(report, `${reportPath}.visible_sway`, model);
  if (sway.finding) refuse(sway.finding.code, sway.finding.message);
  bindCheckRequirements(dir, from, report, reportPath, builtFrom, extraBound);
  // The registration reader coerces status to a string. A singleton array can otherwise mask FAIL.
  const exposure = report[SOURCE_EXPOSURE_ID];
  if (isObject(exposure) && Array.isArray(exposure.status)) {
    refuse('RECORD_REPORT_INVALID', `${reportPath}.${SOURCE_EXPOSURE_ID}.status: expected a string; run rig-parts check with --out ${from}/${CHECK_DIR} and record again`);
  }

  // The report's outcomes go through the registration reader as they are: a failed bar, unmet line or failed source
  // exposure refuses by that reader's code. record rig takes no owner acceptance, so none is passed.
  const outcome = checkRigReport({ at, check_report: { path: reportPath, spec: report.spec ?? null } }, `${reportPath}`, reportPath, model,
    () => reportBytes, [])[0];
  if (outcome) refuse(outcome.code, `${outcome.message}; record rig records a green check only`);
  return sway.reading ? true : undefined;
}

export function recordPartsOrRig(
  dir: string, project: JsonObject, kind: 'parts' | 'rig', from: string, configArg: string, at: string,
  files: FileHash[], byPath: Map<string, string>, proposal?: { receipt: string; keypoints: string },
): RecordDetails {
  const root = outputRoot(kind);
  const runs = producerRuns(dir, from, kind, byPath);
  const { primaryRun, primaryRunRel, hasBuildRun, build, checkRun } = runs;
  const run = primaryRun.record;
  const configRun = run.config as FileHash;
  const receipt = `${from}/${primaryRunRel}`;
  const { configBytes, configBinding } = verifiedConfig(dir, kind, receipt, configRun, configArg);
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
  const configRefs = kind === 'rig' ? bindConfigReferences(dir, from, configArg, configBytes, builtFrom) : [];
  const renderRuns = build ? bindBuildAndRenders(dir, from, primaryRunRel, build, files, byPath, builtFrom) : [];
  const reportRel = kind === 'parts' ? partsReportRel : rigReportRel;
  let visibleSwayRequired: true | undefined;
  const extraBound: FileHash[] = keypointsReceipt ? [keypointsReceipt.receipt, keypointsReceipt.keypoints] : [];

  if (kind === 'parts') {
    recordPartsInputs(dir, from, root, run, builtFrom);
    requireInventoried(`${from}/${reportRel}`, readPartsCheck(dir, from), byPath.get(`${root}/${reportRel}`));
  } else {
    visibleSwayRequired = bindRigReport(dir, from, at, byPath, builtFrom, extraBound);
  }

  const allRuns = [run, ...(build ? [build] : []), ...(checkRun ? [checkRun] : []), ...renderRuns.map(r => r.record)];
  const builtWith = toolVersions(from, allRuns);
  const rebuild = kind === 'rig' ? rigRebuild(runs, renderRuns, files, byPath) : undefined;

  return {
    built_with: builtWith,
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

// Older sidecars can omit measurements. Validate the identities and counts they actually declare.
function validFrameSet(set: Json): boolean {
  if (!isObject(set)) return false;
  const text = (s: string) => !s.includes('\0') && Buffer.from(s).toString('utf8') === s;
  return (set.dir === undefined || (literal(set.dir) && text(set.dir)))
    && (set.animation === undefined || set.animation === null || (typeof set.animation === 'string' && text(set.animation)))
    && (set.fps === undefined || (typeof set.fps === 'number' && Number.isFinite(set.fps) && set.fps > 0))
    && (set.duration === undefined || (typeof set.duration === 'number' && Number.isFinite(set.duration) && set.duration >= 0))
    && [set.written, set.sampled, set.stride].every(n => n === undefined || (typeof n === 'number' && Number.isSafeInteger(n) && n > 0));
}

function verifyFrames(dir: string, from: string, framesPath: string, expected: string | undefined) {
  let bytes: Buffer;
  let frames: Json;
  try {
    bytes = readFileSync(literalFile(dir, framesPath));
    frames = producerJson(bytes);
  } catch { return refuse('RECORD_MOTION_FRAMES_INVALID', `${framesPath}: expected rigc's frames.json; render into ${from} and record again`); }
  requireInventoried(framesPath, sha256(bytes), expected);
  if (!isObject(frames) || !isMotionFramesReport(frames) || !Array.isArray(frames.sets) || !frames.sets.every(validFrameSet)) {
    refuse('RECORD_MOTION_FRAMES_INVALID', `${framesPath}: expected rigc-frames/1 with at least one frame set; render into ${from} and record again`);
  }
}

export function recordMotion(dir: string, project: JsonObject, from: string, byPath: Map<string, string>, now: number): RecordDetails {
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
  verifyFrames(dir, from, framesPath, byPath.get(`${root}/frames.json`));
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
