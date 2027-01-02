/** Rig config, Parts input, requirements, and check-report bindings for `record parts|rig`. */
import { join, posix, relative, resolve, sep } from 'node:path';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { isObject } from './check.ts';
import { literalFile } from './choices.ts';
import { configInputBinding, configInputReferences } from './config-inputs.ts';
import {
  RUN_RECORD_NAME, builtFromNameAllowed, currentHash, currentShapeFindings, outputRoot, sha256,
} from './current.ts';
import {
  CHECK_DIR, CHECK_RUN_FILE, MODEL_FILE, type FileHash, type RecordDetails, isAtOrUnder,
} from './record-inputs.ts';
import { decodeRecordJson } from './record-json.ts';

function producerJson(bytes: Buffer) {
  try { return decodeRecordJson(bytes); }
  catch (error) {
    if (error instanceof Refusal) throw new Error('duplicate JSON keys');
    throw error;
  }
}
import { partsReplacementApi } from './record-replacement.ts';
import { Refusal, refuse } from './refusal.ts';
import { RIG_CHECK_REPORT_FILE, SOURCE_EXPOSURE_ID, checkRigReport } from './rig-check-report.ts';
import type { JsonObject } from './templates.ts';
import { readVisibleSway } from './visible-sway.ts';

export const rigReportRel = `${CHECK_DIR}/${RIG_CHECK_REPORT_FILE}`;

export function requireInventoried(path: string, digest: string, expected: string | undefined): void {
  if (digest !== expected) {
    refuse('RECORD_SOURCE_CHANGED', `${path}: changed after the output inventory was read; let the producer finish and record again`);
  }
}

export function bindRigPartsInput(
  dir: string, project: JsonObject, from: string, rig: JsonObject, check: JsonObject | undefined,
): FileHash | undefined {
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
    if (first.path === '.' || first.path === '..' || first.path.startsWith('../') || realpathSync(path) !== path || !lstatSync(path).isDirectory()) {
      throw Error('the input must be a literal Parts directory inside the project');
    }
    actual = partsReplacementApi().replacementTreeDigest(path);
  } catch (error) { return invalid(first.receipt, String(error)); }
  if (actual !== first.sha256) return invalid(first.receipt, `the Parts tree now hashes to ${actual}, expected ${first.sha256}`);
  if (!canonical || !isObject(rig.parts_input)) return;
  const target = currentHash(dir, partsRoot);
  if (currentShapeFindings('parts', current, project).length || target === undefined || current.files_sha256 !== target) {
    return invalid(first.receipt, 'the current Parts output differs from its recorded inventory');
  }
  return { path: partsRoot, sha256: target };
}

export function verifiedConfig(dir: string, kind: 'parts' | 'rig', receipt: string, configRun: FileHash, configArg: string) {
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
  return { configBytes, configBinding: { path: config, sha256: configRun.sha256 } };
}

export function bindConfigReferences(dir: string, from: string, config: string, configBytes: Buffer, builtFrom: FileHash[]) {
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

export function bindRigReport(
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
  const exposure = report[SOURCE_EXPOSURE_ID];
  if (isObject(exposure) && Array.isArray(exposure.status)) {
    refuse('RECORD_REPORT_INVALID', `${reportPath}.${SOURCE_EXPOSURE_ID}.status: expected a string; run rig-parts check with --out ${from}/${CHECK_DIR} and record again`);
  }
  const outcome = checkRigReport({ at, check_report: { path: reportPath, spec: report.spec ?? null } }, `${reportPath}`, reportPath, model,
    () => reportBytes, [])[0];
  if (outcome) refuse(outcome.code, `${outcome.message}; record rig records a green check only`);
  return sway.reading ? true : undefined;
}
