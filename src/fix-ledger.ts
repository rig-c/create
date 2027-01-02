/**
 * The project's fix ledger (create#285): the owner fixes every version inherits, and the producer
 * ledger reports a draft is recorded with. create never runs a ledger check. It binds the report a
 * project's own check script wrote by its sha256 and spec, and compares only the report's rows with
 * the ledger: coverage, build identity, the rows the predecessor draft passed, and what a draft fixes.
 */
import { currentPartsManifestHash } from './current-assembly.ts';
import { assertDraftHasRig, draftRigRequired, isAssembleOnlyDraft } from './draft-layout.ts';
import { IGNORED_DIRS } from './ignored-dirs.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { REOPEN_RESTART_OWNER_CHAT_SINCE, ownerChatAuthorityFinding } from './owner-chat.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { newRefusals } from './refusal-baseline.ts';
import type { JsonObject } from './templates.ts';
import { isObject, liveRows, time, type LedgerFinding as Finding } from './fix-ledger-rows.ts';
import { ledgerRows, readReportBytes, type ReportReader } from './fix-ledger-input.ts';
import { createCurrentLedger, CURRENT_PARTS_LEDGER_SINCE } from './fix-ledger-current.ts';
import { createDraftLedger } from './fix-ledger-drafts.ts';
import { checkDraftLedgers, type LedgerSummary } from './fix-ledger-check.ts';
import { checkRestarts } from './fix-ledger-restarts.ts';
import { runLedgerCommand } from './fix-ledger-command.ts';

export { FIX_LEDGER_REPORT_SPEC } from './fix-ledger-report.ts';
export { type LedgerRow, liveRows } from './fix-ledger-rows.ts';
export { ledgerRows } from './fix-ledger-input.ts';
export { CURRENT_PARTS_LEDGER_SINCE } from './fix-ledger-current.ts';
export { hasPartsReceipt } from './fix-ledger-drafts.ts';
export { FIX_LEDGER_SINCE, type LedgerSummary } from './fix-ledger-check.ts';
export { LEDGER_HELP } from './fix-ledger-command.ts';

// Resolve project policy when called, after the surrounding check and writer modules have initialized.
const readReport: ReportReader = (dir, path, invalid) => readReportBytes(IGNORED_DIRS, dir, path, invalid);
const { currentPartsLedgerFindings, recordCurrentPartsLedger } = createCurrentLedger({
  readReportBytes: readReport, currentPartsManifestHash,
});
const { draftReport, draftFixes, draftLedgerFields, fixesAgainst } = createDraftLedger({
  readReportBytes: readReport, assertDraftHasRig, isAssembleOnlyDraft: draft => isAssembleOnlyDraft(draft),
});
export { recordCurrentPartsLedger, draftFixes, draftLedgerFields, fixesAgainst };

/**
 * check and the writers: ledger rows, restarts[], and every draft's ledger binding. Returns the
 * per-draft fixes check reports.
 */
export function checkFixLedger(dir: string, project: JsonObject, refusals: Finding[], warnings: Finding[], now: number): LedgerSummary[] {
  checkRestarts(project, refusals, warnings, ownerChatAuthorityFinding, REOPEN_RESTART_OWNER_CHAT_SINCE);
  const rows = ledgerRows(project, refusals, now);
  const parts = isObject(project.current) ? project.current.parts : undefined;
  if (isObject(parts) && parts.adopted === undefined) {
    const at = time(parts.at);
    for (const entry of currentPartsLedgerFindings(dir, parts, liveRows(rows ?? [], at))) {
      (entry.code === 'CURRENT_PARTS_LEDGER_REPORT_MISSING' && at < Date.parse(CURRENT_PARTS_LEDGER_SINCE) ? warnings : refusals).push(entry);
    }
  }
  return checkDraftLedgers(dir, project, refusals, warnings, rows, {
    isAssembleOnlyDraft, draftRigRequired, draftReport, fixesAgainst,
  });
}

export function ledgerCommand(args: string[], now: number): { stdout: string; exit: number; stderr?: string } {
  return runLedgerCommand(args, now, { acquireBoundJobWrite, newRefusals, assertCleanProjectStep, commitToolWrite });
}
