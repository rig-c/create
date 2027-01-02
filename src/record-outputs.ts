import { readFileSync } from './check-reads.ts';
import { literalFile } from './choices.ts';
import { outputRoot, rigBuildWrapperPngCoverage, sha256 } from './current.ts';
import { bindBuildAndRenders, producerRuns, rigRebuild, toolVersions } from './output-runs.ts';
import { PARTS_CHECK_FILE, PARTS_CHECK_SPEC, PARTS_CHECK_SPEC_V2, partsCheckFindings, partsCheckRecord } from './parts-check.ts';
import { CHECK_DIR, type FileHash, type RecordDetails, recordPartsInputs, recordRigBuildInputs } from './record-inputs.ts';
import {
  bindConfigReferences, bindRigPartsInput, bindRigReport, requireInventoried, rigReportRel, verifiedConfig,
} from './record-outputs-rig.ts';
import { refuse } from './refusal.ts';
import { bindRigKeypointsReceipt } from './rig-keypoints-receipt.ts';
import type { JsonObject } from './templates.ts';

export { recordMotion } from './record-outputs-motion.ts';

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
