import { refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';
import { ledgerRows, type ReportReader } from './fix-ledger-input.ts';
import { isObject, type LedgerFinding as Finding, hex, time, finding, liveRows, type LedgerRow } from './fix-ledger-rows.ts';
import { FIX_LEDGER_REPORT_SPEC, sha, literal, type LedgerReport, decodeReport, reportMeasurement } from './fix-ledger-report.ts';

export const draftList = (project: JsonObject): Json[] => Array.isArray(project.drafts) ? project.drafts : [];

export const hasPartsReceipt = (project: JsonObject, id: string): boolean => Array.isArray(project.review_acts) && project.review_acts
  .some(entry => isObject(entry) && entry.kind === 'parts-verdict' && entry.draft_id === id);

/** Live rows the report passes that the reference draft's report did not pass, in ledger order. */
export const fixedRows = (live: LedgerRow[], report: LedgerReport, reference: LedgerReport | null): string[] =>
  live.filter(r => report.rows.get(r.id)?.result === 'pass' && reference?.rows.get(r.id)?.result !== 'pass').map(r => r.id);

interface DraftLedgerInputs {
  readReportBytes: ReportReader;
  assertDraftHasRig: typeof import('./draft-layout.ts').assertDraftHasRig;
  isAssembleOnlyDraft: typeof import('./draft-layout.ts').isAssembleOnlyDraft;
}

export function createDraftLedger({ readReportBytes, assertDraftHasRig, isAssembleOnlyDraft }: DraftLedgerInputs) {
  function reportBytes(dir: string, path: Json | undefined, at: string): Buffer | Finding {
    return readReportBytes(dir, path, why => finding('DRAFT_LEDGER_REPORT_INVALID', at, `${why}; drafts[] is read-only — restore the retained report under the project (for example evidence/), or bind a current report with rig-create record parts --from <producer out> --config <rig config> --ledger-report <file>`));
  }

  /** The report a draft binds, checked against its binding; null when the draft binds none. */
  function draftReport(dir: string, draft: JsonObject, path: string): LedgerReport | Finding | null {
    const binding = draft.ledger_report;
    if (binding === undefined) return null;
    const at = `${path}.ledger_report`;
    if (!isObject(binding) || binding.spec !== FIX_LEDGER_REPORT_SPEC || !hex(binding.sha256) || !literal(binding.path)) {
      return finding('DRAFT_LEDGER_REPORT_INVALID', at, `needs { path, sha256, spec: ${FIX_LEDGER_REPORT_SPEC} }; drafts[] is read-only — restore the recorded ledger_report binding, or bind a current report with rig-create record parts --from <producer out> --config <rig config> --ledger-report <file>`);
    }
    const bytes = reportBytes(dir, binding.path, at);
    if (!Buffer.isBuffer(bytes)) return bytes;
    if (sha(bytes) !== binding.sha256) return finding('DRAFT_LEDGER_REPORT_INVALID', at, `${binding.path} differs from its recorded sha256; restore the report the draft was recorded with`);
    return decodeReport(bytes, at);
  }

  /**
   * "The last draft a person accepted or saw" for drafts[index]: the latest earlier draft with a recorded
   * parts-review receipt (any verdict), else the previous draft, else none.
   */
  function fixesAgainst(project: JsonObject, index: number): string | null {
    const earlier = draftList(project).slice(0, index).filter(isObject).filter(draft => !isAssembleOnlyDraft(draft));
    const seen = [...earlier].reverse().find(d => typeof d.id === 'string' && hasPartsReceipt(project, d.id));
    const chosen = seen ?? earlier.at(-1);
    return typeof chosen?.id === 'string' ? chosen.id : null;
  }

  /** The fixes the writer records for drafts[index] against the named reference; reports are read, never produced. */
  function draftFixes(dir: string, project: JsonObject, index: number, against: string | null, now: number): string[] {
    const rows = ledgerRows(project, [], now) ?? [];
    const drafts = draftList(project);
    const draft = drafts[index] as JsonObject;
    assertDraftHasRig(draft, `drafts[${index}].ledger_report`);
    const report = draftReport(dir, draft, `drafts[${index}]`);
    if (report === null || 'code' in report) return [];
    const refIndex = drafts.findIndex(d => isObject(d) && d.id === against);
    const reference = refIndex < 0 ? null : draftReport(dir, drafts[refIndex] as JsonObject, `drafts[${refIndex}]`);
    return fixedRows(liveRows(rows, time(draft.at)), report, reference === null || 'code' in reference ? null : reference);
  }

  /** The draft-rig fields for a ledger report, read from the report and the earlier drafts' reports. */
  function draftLedgerFields(dir: string, project: JsonObject, index: number, reportPath: string,
    notes: { known: [string, string][]; accepted: [string, string][] }, now: number): JsonObject {
    const at = `drafts[${index}].ledger_report`;
    const draft = draftList(project)[index];
    assertDraftHasRig(isObject(draft) ? draft : undefined, at);
    const bytes = reportBytes(dir, reportPath, at);
    if (!Buffer.isBuffer(bytes)) refuse(bytes.code, bytes.message);
    const fields: JsonObject = { ledger_report: { path: reportPath, sha256: sha(bytes), spec: FIX_LEDGER_REPORT_SPEC } };
    if (notes.known.length) fields.known_regressions = notes.known.map(([id, reason]) => ({ id, reason }));
    if (notes.accepted.length) {
      const report = decodeReport(bytes, at);
      if ('code' in report) refuse(report.code, report.message);
      // checkFixLedger verifies the binding and every entry before the writer commits.
      fields.accepted_failures = notes.accepted.map(([id, reason]) => {
        const row = report.rows.get(id);
        return { id, result: 'fail', ...reportMeasurement(row?.measured), reason };
      });
    }
    const candidate = structuredClone(project);
    const drafts = draftList(candidate);
    Object.assign(drafts[index] as JsonObject, fields);
    const against = fixesAgainst(candidate, index);
    fields.fixes_against = against;
    fields.fixes = draftFixes(dir, candidate, index, against, now);
    return fields;
  }

  return { draftReport, draftFixes, draftLedgerFields, fixesAgainst };
}
