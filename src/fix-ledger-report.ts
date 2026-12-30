import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Json } from './templates.ts';
import { isObject, type LedgerFinding as Finding, hex, text, finding, idPattern } from './fix-ledger-rows.ts';

export const FIX_LEDGER_REPORT_SPEC = 'rig-create/fix-ledger-report@1';

const RESULTS = ['pass', 'fail', 'unmeasurable'] as const;
type LedgerResult = typeof RESULTS[number];
interface ReportRow { readonly result: LedgerResult; readonly measured?: Json }
export const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export const literal = (value: Json | undefined): value is string => typeof value === 'string' && value !== ''
  && !isAbsolute(value) && !value.includes('\\') && value.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..');
export type InvalidReport = (why: string) => Finding;
export interface LedgerReport { readonly manifest: string; readonly rows: Map<string, ReportRow> }

/** The report's own fields, read and never recomputed. */
export function decodeLedgerReport(bytes: Buffer, invalid: InvalidReport): LedgerReport | Finding {
  let report: Json;
  try { report = JSON.parse(bytes.toString('utf8')) as Json; } catch { return invalid('the report is not JSON'); }
  if (!isObject(report) || report.schema !== FIX_LEDGER_REPORT_SPEC) return invalid(`schema is not ${FIX_LEDGER_REPORT_SPEC}`);
  if (!isObject(report.build) || !hex(report.build.manifest_sha256)) return invalid('build.manifest_sha256 must be the sha256 of the build\'s parts.json');
  if (!hex(report.script_sha256)) return invalid('script_sha256 must be the sha256 of the check script');
  if (!Array.isArray(report.rows)) return invalid('rows must be a list');
  const rows = new Map<string, ReportRow>();
  for (const [index, row] of report.rows.entries()) {
    if (!isObject(row) || typeof row.id !== 'string' || !idPattern.test(row.id) || rows.has(row.id) || !RESULTS.includes(row.result as LedgerResult)) {
      return invalid(`rows[${index}] needs a unique id and a result of ${RESULTS.join(', ')}`);
    }
    rows.set(row.id, { result: row.result as LedgerResult, measured: row.measured });
  }
  return { manifest: report.build.manifest_sha256, rows };
}

export function decodeReport(bytes: Buffer, at: string): LedgerReport | Finding {
  return decodeLedgerReport(bytes, why => finding('DRAFT_LEDGER_REPORT_INVALID', at, `${why}; drafts[] is read-only — restore the ${FIX_LEDGER_REPORT_SPEC} JSON the project's check script wrote for this draft`));
}

export interface AcceptedFailure {
  readonly id: string;
  readonly result: 'fail';
  readonly measured?: Json;
  readonly reason: string;
}

// JSON.parse can yield an infinite number for a literal with an out-of-range exponent.
function finiteMeasurement(value: Json | undefined): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(finiteMeasurement);
  if (isObject(value)) return Object.values(value).every(finiteMeasurement);
  return true;
}

/** Use the same JSON representation as project.json, including its treatment of negative zero. */
export function reportMeasurement(value: Json | undefined): { measured?: Json } | null {
  if (value === undefined) return {};
  return finiteMeasurement(value) ? { measured: JSON.parse(JSON.stringify(value)) as Json } : null;
}

export function checkAcceptedFailures(raw: Json | undefined, report: LedgerReport | null, path: string, refusals: Finding[]): AcceptedFailure[] {
  if (raw === undefined) return [];
  const remedy = "drafts[] is read-only — restore the draft's recorded ledger_report and accepted_failures";
  const malformed = (at: string, why: string): void => {
    refusals.push(finding('DRAFT_ACCEPTED_FAIL_MALFORMED', at, `${why}; ${remedy}`));
  };
  if (report === null || !Array.isArray(raw) || raw.length === 0) {
    malformed(path, 'accepted_failures needs a bound ledger_report and a non-empty list');
    return [];
  }
  const accepted: AcceptedFailure[] = [];
  const ids = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    const at = `${path}[${index}]`;
    if (!isObject(entry) || typeof entry.id !== 'string' || !idPattern.test(entry.id) || ids.has(entry.id)
      || entry.result !== 'fail' || !text(entry.reason) || Object.keys(entry).some(key => !['id', 'result', 'measured', 'reason'].includes(key))) {
      malformed(at, 'expected { id, result: "fail", reason } with a unique row id and optional measured');
      continue;
    }
    ids.add(entry.id);
    const row = report.rows.get(entry.id);
    if (row?.result !== 'fail') {
      refusals.push(finding('DRAFT_ACCEPTED_FAIL_ROW', at, `row ${entry.id} is ${row?.result ?? 'absent'} in this draft's report; ${remedy}`));
      continue;
    }
    const measurement = reportMeasurement(row.measured);
    if (measurement === null || !isDeepStrictEqual(entry.measured, measurement.measured)) {
      refusals.push(finding('DRAFT_ACCEPTED_FAIL_MISMATCH', `${at}.measured`, `row ${entry.id} must carry the report's JSON measurement exactly, including its presence; retain a report with a representable JSON measurement and ${remedy}`));
    } else {
      accepted.push({ id: entry.id, result: 'fail', ...measurement, reason: entry.reason });
    }
  }
  return accepted;
}
