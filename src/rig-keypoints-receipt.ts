/** Verify the bindings in a Parts propose/write-config receipt without reinterpreting keypoints. */
import { posix } from 'node:path';
import { readFileSync } from './check-reads.ts';
import { isObject, type Finding } from './check.ts';
import { literalFile } from './choices.ts';
import { sha256 } from './current.ts';
import { decodeRecordJson } from './record-json.ts';
import { refuse } from './refusal.ts';
import { boundPathExclusion } from './structure-bound-paths.ts';
import type { Json, JsonObject } from './templates.ts';
import { isEligibleBoundPath } from './writer-commit-paths.ts';

const SPEC = 'rig-parts-propose-write-config/1';
const PATH = 'current.rig.keypoints_receipt';
const REMEDY = 'Restore the retained Parts receipt, keypoints and rig config, or rerun rig-parts propose --keypoints with --write-config, rebuild and record the rig with --keypoints-receipt and --keypoints';
const invalid = (path: string, reason: string): Finding => ({
  code: 'RIG_KEYPOINTS_RECEIPT_INVALID', path, message: `${path}: ${reason}. ${REMEDY}`,
});
const mismatch = (path: string, reason: string): Finding => ({
  code: 'RIG_KEYPOINTS_RECEIPT_DIGEST_MISMATCH', path, message: `${path}: ${reason}. ${REMEDY}`,
});

type Binding = { path: string; sha256: string };
type ReceiptBinding = { receipt: Binding; keypoints: Binding };

function digest(value: Json | undefined): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function retainedPath(value: Json | undefined): value is string {
  return typeof value === 'string' && isEligibleBoundPath(value) && !value.includes(':')
    && !/^(derived|outputs)\//.test(value);
}

function binding(value: Json | undefined): value is Binding {
  return isObject(value) && retainedPath(value.path) && digest(value.sha256);
}

function producerPair(value: Json | undefined): value is { file: string; sha256: string } {
  return isObject(value) && typeof value.file === 'string' && value.file.length > 0
    && value.file !== '.' && value.file !== '..' && !/[\/\\:\0]/.test(value.file) && digest(value.sha256);
}

function bytesAt(dir: string, path: string): Buffer | undefined {
  try { return readFileSync(literalFile(dir, path)); }
  catch { return undefined; }
}

function validate(dir: string, receiptPath: string, keypointsPath: string, config: Binding,
  recorded?: ReceiptBinding): ReceiptBinding | Finding {
  if (!retainedPath(receiptPath) || !retainedPath(keypointsPath)
    || new Set([receiptPath, keypointsPath, config.path]).size !== 3) {
    return invalid(PATH, 'expected distinct retained project files for the receipt, keypoints and config');
  }
  const bytes = bytesAt(dir, receiptPath);
  const receiptSha = bytes && sha256(bytes);
  if (!bytes || !receiptSha || (recorded && recorded.receipt.sha256 !== receiptSha)) {
    return mismatch(`${PATH}.receipt`, `${receiptPath} is missing, unreadable or differs from the recorded receipt SHA-256`);
  }
  let report: Json;
  try { report = decodeRecordJson(bytes); }
  catch { return invalid(`${PATH}.receipt`, `${receiptPath} is not valid JSON`); }
  if (!isObject(report) || typeof report.spec !== 'string') {
    return invalid(`${PATH}.receipt`, `${receiptPath} has no string spec`);
  }
  if (report.spec !== SPEC) {
    const path = `${PATH}.receipt`;
    return { code: 'RIG_KEYPOINTS_RECEIPT_SPEC_UNKNOWN', path,
      message: `${path}: ${receiptPath} declares ${JSON.stringify(report.spec)}. Use a Create version that supports this spec or restore a bound ${SPEC} receipt` };
  }
  if (report.operation !== 'propose --write-config' || !producerPair(report.keypoints) || !producerPair(report.config)) {
    return invalid(`${PATH}.receipt`, `${receiptPath} must declare propose --write-config and the keypoints and config basename/SHA-256 pairs`);
  }

  const keypoints = { path: keypointsPath, sha256: report.keypoints.sha256 };
  for (const [role, expected, pair] of [['keypoints', keypoints, report.keypoints], ['config', config, report.config]] as const) {
    const path = `${PATH}.${role}`;
    if (posix.basename(expected.path) !== pair.file) {
      return invalid(path, `${receiptPath} names ${JSON.stringify(pair.file)} instead of the basename of ${expected.path}`);
    }
    const input = bytesAt(dir, expected.path);
    if (expected.sha256 !== pair.sha256 || !input || sha256(input) !== pair.sha256
      || (role === 'keypoints' && recorded && recorded.keypoints.sha256 !== pair.sha256)) {
      return mismatch(path, `${expected.path} is missing, unreadable or differs from the SHA-256 bound by the rig record and ${receiptPath}`);
    }
  }
  return { receipt: { path: receiptPath, sha256: receiptSha }, keypoints };
}

export function bindRigKeypointsReceipt(dir: string, receipt: string, keypoints: string, config: Binding): ReceiptBinding {
  for (const path of [receipt, keypoints]) {
    const exclusion = boundPathExclusion(dir, path);
    if (exclusion) {
      const finding = invalid(PATH, `${path} cannot be retained (${exclusion})`);
      refuse(finding.code, finding.message);
    }
  }
  const result = validate(dir, receipt, keypoints, config);
  if ('code' in result) refuse(result.code, result.message);
  return result;
}

export function rigKeypointsReceiptFinding(dir: string, rig: JsonObject, readConfig: () => Binding | undefined): Finding | undefined {
  const required = rig.keypoints_receipt_required;
  const recorded = rig.keypoints_receipt;
  if (required !== undefined && required !== true) return invalid(`${PATH}_required`, 'expected the writer stamp true');
  if (recorded === undefined) {
    if (required === true) return { code: 'RIG_KEYPOINTS_RECEIPT_REQUIRED', path: PATH,
      message: `${PATH}: the rig writer stamped this proposal as receipt-backed but the binding is missing. ${REMEDY}` };
    return;
  }
  if (!isObject(recorded) || !binding(recorded.receipt) || !binding(recorded.keypoints)) {
    return invalid(PATH, 'expected retained receipt and keypoints path/SHA-256 bindings');
  }
  const config = readConfig();
  if (!config) return invalid(`${PATH}.config`, 'the rig run does not identify one recorded config binding');
  const result = validate(dir, recorded.receipt.path, recorded.keypoints.path, config,
    { receipt: recorded.receipt, keypoints: recorded.keypoints });
  if ('code' in result) return result;
}
