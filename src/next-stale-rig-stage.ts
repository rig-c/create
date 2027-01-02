// Inspect an occupied rig stage before offering a check or record command.

import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { lstatSync, readFileSync, realpathSync, withExternalCheckRead } from './check-reads.ts';
import { asArray, isObject } from './check-context.ts';
import { literalFile } from './choices.ts';
import {
  RUN_RECORD_NAME,
  builtFromNameAllowed,
  currentHash,
  currentRigConfigBinding,
  currentRigRun,
  matchesCurrentPartsAssembly,
  sha256,
} from './current.ts';
import type { NextMove } from './next-report.ts';
import { partsReplacementApi } from './record-replacement.ts';
import { checkRigReport, parseRigCheckReport, RIG_CHECK_REPORT_FILE, RIG_CHECK_REPORT_SPEC } from './rig-check-report.ts';
import { RunRecordError, validateRunRecord } from './run-record.ts';
import type { JsonObject } from './templates.ts';
import {
  type ShellWord,
  RIG_ROOT,
  RIG_STAGE,
  PARTS_ROOT,
  RIG_PARTS,
  CHECK_RUN,
  currentOutputMove,
  inDirectory,
  within,
  receiptInputPath,
} from './next-stale-output.ts';
import { rebuildCheckArgs, boundSplitCheck } from './next-stale-rig-check.ts';
import { verifiedRigConfig } from './next-stale-config.ts';
import { literalRecoveryTree, matchesRecoveryFile, requireRecoveryRun } from './next-stale-receipts.ts';

export function stagedEditedRigMove(dir: string, project: JsonObject, rigNode: JsonObject, partsNode: JsonObject,
  quote: ShellWord, now: number, allowUneditedConfig = false): NextMove | undefined {
  if (partsNode.adopted !== undefined) return;
  const recorded = currentRigConfigBinding(dir, project);
  if (!recorded) return;
  const config = verifiedRigConfig(dir, recorded, true);
  if (!config || !builtFromNameAllowed(config.path)) return;
  const configHash = sha256(config.bytes);
  if (!allowUneditedConfig && configHash === recorded.sha256) return;

  const move = currentOutputMove(dir, 'rig', quote, config.path);
  const pending = (detail: string): NextMove => ({ ...move, command: null, runnable_command: move.command!,
    act: `Inspect and preserve the occupied ${RIG_STAGE}. ${detail} Use record rig to verify staging and record it if the writer accepts it.` });
  const root = realpathSync(dir);
  try { lstatSync(join(root, RIG_STAGE)); }
  catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : pending(`Cannot read ${RIG_STAGE}: ${String(error)}.`);
  }

  try {
    const inputs = asArray(rigNode.built_from).filter(isObject);
    if (currentHash(root, PARTS_ROOT) !== partsNode.files_sha256
      || !inputs.some(input => input.path === PARTS_ROOT && input.sha256 === partsNode.files_sha256)) {
      return pending(`${PARTS_ROOT} does not match the recorded Parts binding for the rig.`);
    }
    const changed = inputs.find(input => input.path !== config.path && currentHash(root, String(input.path)) !== input.sha256);
    if (changed) return pending(`The rig input ${String(changed.path)} differs from its recorded SHA-256.`);
    if (!matchesCurrentPartsAssembly(root, partsNode, config.path)) {
      return pending(`${config.path} does not match the recorded Parts assembly settings.`);
    }

    const stage = literalRecoveryTree(root, RIG_STAGE);
    const checkDir = `${RIG_STAGE}/check`;
    const stageCheck = stage.filter(file => within(file.path, checkDir));
    const { record: rig } = requireRecoveryRun(root, RIG_STAGE, stage.filter(file => !within(file.path, checkDir)),
      RUN_RECORD_NAME, 'rig-run/1', []);
    if (rig.command !== 'rig' || !isObject(rig.config) || rig.config.sha256 !== configHash
      || receiptInputPath(RIG_STAGE, String(rig.config.path)) !== config.path) {
      return pending(`${RIG_STAGE}/${RUN_RECORD_NAME} must be a rig receipt for the current bytes of ${config.path}.`);
    }

    const buildDir = `${checkDir}/build`;
    const buildRun = `${buildDir}/${RUN_RECORD_NAME}`;
    const checkPath = `${RIG_STAGE}/${CHECK_RUN}`;
    const check = lstatSync(join(root, checkPath), { throwIfNoEntry: false }) === undefined ? undefined
      : requireRecoveryRun(root, checkDir, stageCheck, posix.basename(CHECK_RUN), 'rig-run/2',
        [buildRun, `${checkDir}/idle_frames/render-run.json`]).record;
    const partsDigest = withExternalCheckRead(() => partsReplacementApi().replacementTreeDigest(join(root, RIG_PARTS)));
    const matchesParts = (run: JsonObject, base: string) => isObject(run.parts_input)
      && run.parts_input.sha256 === partsDigest && receiptInputPath(base, String(run.parts_input.path)) === RIG_PARTS;
    if (!matchesParts(rig, RIG_STAGE)
      || (check && (check.command !== 'check' || !isDeepStrictEqual(check.package, rig.package) || !matchesParts(check, checkDir)))) {
      return pending(`The rig and check receipts must name commands rig and check, agree on the Parts package, and bind the current ${RIG_PARTS}.`);
    }
    if (!check) {
      try {
        const primary = currentRigRun(root, project);
        if (primary?.path !== `${RIG_ROOT}/${RUN_RECORD_NAME}`) throw new Error('the recorded rig is not a split rig');
        const { receipt, check: priorCheck } = boundSplitCheck(root, rigNode, primary.record);
        const args = rebuildCheckArgs(root, RIG_ROOT, receipt, priorCheck);
        const command = inDirectory(root, ['rig-parts', ...args].map(quote).join(' '), quote);
        return { ...move, role: 'producer', command,
          act: `Check the staged rig in ${RIG_STAGE} using the recorded arguments from ${receipt}.` };
      } catch {
        return { ...move, command: null,
          act: `Inspect and preserve the occupied ${RIG_STAGE}. ${checkPath} is missing. Run rig-parts check with the original check arguments, --rig ${RIG_STAGE} and --out ${checkDir}.` };
      }
    }

    const { record: build } = validateRunRecord(readFileSync(literalFile(root, buildRun)), buildRun, { specs: ['rigc-run/1'] });
    const stagedHashes = new Map(stage.map(file => [file.path, file.sha256]));
    const buildInputs = asArray(build.inputs).filter(isObject);
    if (!buildInputs.some(input => input.role === 'rig' && receiptInputPath(buildDir, String(input.path)) === `${RIG_STAGE}/rig.json`)
      || [...buildInputs, ...asArray(build.outputs).filter(isObject)].some(file =>
        stagedHashes.get(receiptInputPath(buildDir, String(file.path))) !== file.sha256)) {
      return pending(`${buildRun} does not bind the staged rig and build files by path and SHA-256.`);
    }

    const reportPath = `${checkDir}/${RIG_CHECK_REPORT_FILE}`;
    const bytes = readFileSync(literalFile(root, reportPath));
    const report = parseRigCheckReport(bytes);
    const requirements = isObject(report.requirements) ? report.requirements.file : undefined;
    const modelHash = stagedHashes.get(`${buildDir}/skeleton.model.json`);
    if (sha256(bytes) !== stagedHashes.get(reportPath) || report.spec !== RIG_CHECK_REPORT_SPEC || report.PASS !== true || !modelHash) {
      return pending(`${reportPath} must be a green ${RIG_CHECK_REPORT_SPEC} report for the staged model.`);
    }
    if (isObject(requirements) && !matchesRecoveryFile(root, receiptInputPath(checkDir, String(requirements.path)), requirements.sha256)) {
      return pending(`${reportPath} names requirements whose bytes no longer match the check.`);
    }
    const finding = checkRigReport({ at: new Date(now).toISOString(), check_report: { path: reportPath, spec: report.spec } },
      reportPath, reportPath, modelHash, () => bytes, [])[0];
    if (finding) return pending(`[${finding.code}] ${finding.message}`);

    return { ...move, act: `Record the checked rig in ${RIG_STAGE} using the config bound by its producer receipt.` };
  } catch (error) {
    const detail = error instanceof RunRecordError ? `${error.path}: ${error.why}` : String(error);
    return pending(detail);
  }
}
