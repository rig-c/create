import { refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';
import { ledgerRows, type ReportReader } from './fix-ledger-input.ts';
import { hex, idPattern, time, finding, isObject, liveRows, type LedgerFinding as Finding, type LedgerRow } from './fix-ledger-rows.ts';
import { FIX_LEDGER_REPORT_SPEC, sha, literal, type LedgerReport, decodeLedgerReport } from './fix-ledger-report.ts';

/** Dates the current parts ledger report requirement by current.parts.at. */
export const CURRENT_PARTS_LEDGER_SINCE = '2026-11-26T00:00:00Z';

const CURRENT_LEDGER_PATH = 'current.parts.ledger';
const CURRENT_REPORT_PATH = `${CURRENT_LEDGER_PATH}.report`;
const RECORD_CURRENT_REPORT = 'retain a report for this build under the project and record it with record parts --ledger-report <file>';
const currentLedgerInvalid = (why: string, path = CURRENT_REPORT_PATH): Finding =>
  finding('CURRENT_PARTS_LEDGER_REPORT_INVALID', path, `${why}; ${RECORD_CURRENT_REPORT}`);

interface CurrentLedgerBinding { path: string; sha256: string; spec: typeof FIX_LEDGER_REPORT_SPEC }

function sortedRowIds(ids: Json[]): ids is string[] {
  let previous = '';
  for (const id of ids) {
    if (typeof id !== 'string' || !idPattern.test(id) || id <= previous) return false;
    previous = id;
  }
  return true;
}

interface CurrentLedgerInputs {
  readReportBytes: ReportReader;
  currentPartsManifestHash: typeof import('./current-assembly.ts').currentPartsManifestHash;
}

export function createCurrentLedger({ readReportBytes, currentPartsManifestHash }: CurrentLedgerInputs) {
  function currentReportBytes(dir: string, path: Json | undefined): Buffer | Finding {
    return readReportBytes(dir, path, currentLedgerInvalid);
  }

  /** A prior or candidate current report, verified against its own recorded output inventory. */
  function boundCurrentPartsLedger(dir: string, node: JsonObject): Finding | {
    binding: CurrentLedgerBinding; report: LedgerReport; replacedPassedRows: string[];
  } {
    const ledger = node.ledger;
    if (!isObject(ledger) || Object.keys(ledger).length !== 2 || !Array.isArray(ledger.replaced_passed_rows)) {
      return currentLedgerInvalid('expected { report, replaced_passed_rows }', CURRENT_LEDGER_PATH);
    }
    const ids = ledger.replaced_passed_rows;
    if (!sortedRowIds(ids)) {
      return currentLedgerInvalid('expected sorted, unique row ids', `${CURRENT_LEDGER_PATH}.replaced_passed_rows`);
    }
    const binding = ledger.report;
    if (!isObject(binding) || Object.keys(binding).length !== 3 || binding.spec !== FIX_LEDGER_REPORT_SPEC
      || !hex(binding.sha256) || !literal(binding.path)) {
      return currentLedgerInvalid(`expected { path, sha256, spec: ${FIX_LEDGER_REPORT_SPEC} }`);
    }
    const bytes = currentReportBytes(dir, binding.path);
    if (!Buffer.isBuffer(bytes)) return bytes;
    if (sha(bytes) !== binding.sha256) return currentLedgerInvalid(`${binding.path} differs from its recorded sha256; restore the bound bytes`);
    const report = decodeLedgerReport(bytes, currentLedgerInvalid);
    if ('code' in report) return report;
    const manifest = currentPartsManifestHash(node);
    if (report.manifest !== manifest) {
      return currentLedgerInvalid(`build.manifest_sha256 ${report.manifest} must match outputs/parts/rig/parts.json in files[] (${manifest ?? 'unbound'})`);
    }
    return { binding: { path: binding.path, sha256: binding.sha256, spec: binding.spec }, report, replacedPassedRows: ids };
  }

  function currentPartsLedgerFindings(dir: string, node: JsonObject, live: LedgerRow[], replacesLedger = false): Finding[] {
    if (node.ledger === undefined) {
      const why = live.length ? `the ledger has live rows (${live.map(row => row.id).join(', ')}) at current.parts.at`
        : replacesLedger ? 'the current parts being replaced bind a ledger report' : undefined;
      return why === undefined ? [] : [finding('CURRENT_PARTS_LEDGER_REPORT_MISSING', CURRENT_REPORT_PATH,
        `${why}; retain the project's producer fix-ledger check report (${FIX_LEDGER_REPORT_SPEC}) for this exact Parts build under the project and bind it with record parts --ledger-report <file>`)];
    }
    const checked = boundCurrentPartsLedger(dir, node);
    if ('code' in checked) return [checked];
    const { report, replacedPassedRows } = checked;
    const missing = live.filter(row => !report.rows.has(row.id)).map(row => row.id);
    const passed = new Set(replacedPassedRows);
    const regressed = live.filter(row => passed.has(row.id) && report.rows.get(row.id)?.result !== 'pass').map(row => row.id);
    const findings: Finding[] = [];
    if (missing.length) findings.push(finding('CURRENT_PARTS_LEDGER_INCOMPLETE', CURRENT_REPORT_PATH,
      `the report has no row for ${missing.join(', ')}; run the check script over every live fix_ledger row and record parts with that report`));
    if (regressed.length) findings.push(finding('CURRENT_PARTS_LEDGER_REGRESSION', CURRENT_REPORT_PATH,
      `${regressed.map(id => `${id} (${report.rows.get(id)?.result ?? 'absent'})`).join(', ')} passed in the replaced parts; fix these rows and record parts with a new report`));
    return findings;
  }

  /** Validate under the record lock even when a matching check refusal already exists. */
  function recordCurrentPartsLedger(dir: string, project: JsonObject, node: JsonObject, reportPath: string | undefined, now: number): (() => void) | undefined {
    const problems: Finding[] = [];
    const live = liveRows(ledgerRows(project, problems, now) ?? [], time(node.at));
    const [invalidRows] = problems;
    if (invalidRows) refuse(invalidRows.code, invalidRows.message);
    const current = isObject(project.current) ? project.current.parts : undefined;
    const previous = isObject(current) && current.adopted === undefined && current.ledger !== undefined ? current : undefined;
    if (reportPath === undefined) {
      const [missing] = currentPartsLedgerFindings(dir, node, live, previous !== undefined);
      if (missing) refuse(missing.code, missing.message);
      return;
    }
    const prior = previous === undefined ? undefined : boundCurrentPartsLedger(dir, previous);
    if (prior && 'code' in prior) refuse(prior.code, `previous report: ${prior.message}`);
    const replacedPassedRows = prior ? [...prior.report.rows].filter(([, row]) => row.result === 'pass').map(([id]) => id).sort() : [];
    const bytes = currentReportBytes(dir, reportPath);
    if (!Buffer.isBuffer(bytes)) refuse(bytes.code, bytes.message);
    const binding: CurrentLedgerBinding = { path: reportPath, sha256: sha(bytes), spec: FIX_LEDGER_REPORT_SPEC };
    const ledger = { report: { ...binding }, replaced_passed_rows: replacedPassedRows };
    const [first] = currentPartsLedgerFindings(dir, { ...node, ledger }, live);
    if (first) refuse(first.code, first.message);
    node.ledger = ledger;
    return () => {
      for (const snapshot of prior ? [prior.binding, binding] : [binding]) {
        const latest = currentReportBytes(dir, snapshot.path);
        if (!Buffer.isBuffer(latest) || sha(latest) !== snapshot.sha256) {
          refuse('RECORD_SOURCE_CHANGED', `${CURRENT_REPORT_PATH}: ${snapshot.path} changed while record parts was validating; restore the retained reports and record again`);
        }
      }
    };
  }

  return { currentPartsLedgerFindings, recordCurrentPartsLedger };
}
