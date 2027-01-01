import type { Json, JsonObject } from './templates.ts';
import { text, time, finding, liveRows, isObject, type LedgerFinding as Finding, type LedgerRow } from './fix-ledger-rows.ts';
import { checkAcceptedFailures, type AcceptedFailure, type LedgerReport } from './fix-ledger-report.ts';
import { draftList, fixedRows, hasPartsReceipt, type createDraftLedger } from './fix-ledger-drafts.ts';

/** Drafts recorded from this date bind a ledger report whenever the ledger has a live row; earlier drafts WARN. */
export const FIX_LEDGER_SINCE = '2026-11-09T00:00:00Z';

const manifestOf = (draft: JsonObject): string | undefined => {
  const parts = isObject(draft.parts) ? draft.parts : {};
  if (typeof parts.path !== 'string' || !Array.isArray(parts.files)) return undefined;
  const entry = parts.files.filter(isObject).find(f => f.path === `${parts.path}/parts.json`);
  return typeof entry?.sha256 === 'string' ? entry.sha256 : undefined;
};

function knownRegressionIds(known: Json | undefined): string[] | null {
  if (known === undefined) return [];
  if (!Array.isArray(known) || known.length === 0) return null;
  const ids = new Set<string>();
  for (const entry of known) {
    if (!isObject(entry) || typeof entry.id !== 'string' || !text(entry.reason) || ids.has(entry.id)) return null;
    ids.add(entry.id);
  }
  return [...ids];
}

export interface LedgerSummary {
  readonly draft: string;
  readonly fixes: string[];
  readonly known_regressions: string[];
  readonly accepted_failures?: AcceptedFailure[];
}

type DraftChecks = Pick<ReturnType<typeof createDraftLedger>, 'draftReport' | 'fixesAgainst'> & {
  isAssembleOnlyDraft: typeof import('./draft-layout.ts').isAssembleOnlyDraft;
  draftRigRequired: typeof import('./draft-layout.ts').draftRigRequired;
};

export function checkDraftLedgers(dir: string, project: JsonObject, refusals: Finding[], warnings: Finding[],
  rows: LedgerRow[] | null, checks: DraftChecks): LedgerSummary[] {
  const { isAssembleOnlyDraft, draftRigRequired, draftReport, fixesAgainst } = checks;
  const drafts = draftList(project);
  if (rows === null && drafts.some(draft => !isObject(draft) || !isAssembleOnlyDraft(draft))) {
    warnings.push(finding('FIX_LEDGER_MISSING', 'fix_ledger', 'the project has drafts but no fix ledger, so no draft is checked against earlier accepted fixes; record each accepted owner fix with ledger add'));
  }
  const reports: (LedgerReport | null)[] = [];
  const owed: string[][] = [];
  const summaries: LedgerSummary[] = [];
  let previousRig = -1;
  drafts.forEach((raw, index) => {
    const path = `drafts[${index}]`;
    reports[index] = null;
    if (isObject(raw) && isAssembleOnlyDraft(raw)) {
      if (['ledger_report', 'fixes', 'fixes_against', 'known_regressions', 'accepted_failures'].some(key => raw[key] !== undefined)) {
        refusals.push(draftRigRequired(`${path}.ledger_report`, raw.id));
      }
      return;
    }
    const previousIndex = previousRig;
    previousRig = index;
    if (!isObject(raw) || typeof raw.id !== 'string') return; // DRAFT_RIG_MALFORMED reports it.
    const at = time(raw.at);
    const live = liveRows(rows ?? [], at);
    const malformed = (why: string): void => { refusals.push(finding('DRAFT_LEDGER_MALFORMED', path, `${why}; drafts[] is read-only — restore the recorded draft ledger fields, or record current parts with rig-create record parts --from <producer out> --config <rig config> --ledger-report <file>`)); };
    const report = draftReport(dir, raw, path);
    if (report === null) {
      checkAcceptedFailures(raw.accepted_failures, null, `${path}.accepted_failures`, refusals);
      if (raw.fixes !== undefined || raw.fixes_against !== undefined || raw.known_regressions !== undefined) malformed('fixes, fixes_against and known_regressions need a ledger_report');
      if (live.length > 0) {
        const legacy = !Number.isFinite(at) || at < Date.parse(FIX_LEDGER_SINCE);
        (legacy ? warnings : refusals).push(finding('DRAFT_LEDGER_REPORT_MISSING', `${path}.ledger_report`, `the ledger had ${live.length} live row(s) (${live.map(r => r.id).join(', ')}) when the draft was recorded, and it binds no ledger report${legacy ? '; legacy record kept' : ''}; drafts[] is read-only — restore the recorded ledger_report on this draft, or run the project's check script on a current parts build and bind the report with rig-create record parts --from <producer out> --config <rig config> --ledger-report <file>`));
      }
      return;
    }
    if ('code' in report) { refusals.push(report); return; }
    reports[index] = report;
    const manifest = manifestOf(raw);
    if (manifest !== report.manifest) {
      refusals.push(finding('DRAFT_LEDGER_BUILD_MISMATCH', `${path}.ledger_report`, `the report's build.manifest_sha256 ${report.manifest} is not the draft's parts.json (${manifest ?? 'unbound'}); drafts[] is read-only — restore the report matching this draft's parts.json, or bind a current build's report with rig-create record parts --from <producer out> --config <rig config> --ledger-report <file>`));
    }
    const accepted = manifest === report.manifest
      ? checkAcceptedFailures(raw.accepted_failures, report, `${path}.accepted_failures`, refusals)
      : [];
    const missing = live.filter(r => !report.rows.has(r.id)).map(r => r.id);
    if (missing.length) {
      refusals.push(finding('DRAFT_LEDGER_INCOMPLETE', `${path}.ledger_report`, `the report has no row for ${missing.join(', ')}; drafts[] is read-only — restore the complete report recorded for this draft, or run the check script over every non-retired fix_ledger row and bind it with rig-create record parts --from <producer out> --config <rig config> --ledger-report <file>`));
    }
    const knownIds = knownRegressionIds(raw.known_regressions);
    if (!knownIds) {
      malformed('known_regressions needs a list of { id, reason } with unique ids');
      return;
    }
    owed[index] = knownIds;
    // The predecessor is the previous recorded draft; a restart clears drafts, so its first draft has none.
    // What it owes is every row it passed and every row it recorded as a known regression: a known regression stays owed.
    const predecessor = reports[previousIndex];
    const debt = new Set(owed[previousIndex] ?? []);
    const regressed = predecessor ? live.filter(r => (predecessor.rows.get(r.id)?.result === 'pass' || debt.has(r.id)) && report.rows.get(r.id)?.result !== 'pass').map(r => r.id) : [];
    const unnamed = regressed.filter(id => !knownIds.includes(id));
    if (unnamed.length) {
      refusals.push(finding('DRAFT_LEDGER_REGRESSION', `${path}.ledger_report`, `${unnamed.map(id => `${id} (${report.rows.get(id)?.result ?? 'absent'})`).join(', ')} passed in ${String((drafts[previousIndex] as JsonObject).id)}, or are known regressions it still owes, and do not pass here; drafts[] is read-only — restore the recorded draft and known_regressions, or fix the build and bind the passing report with rig-create record parts --from <producer out> --config <rig config> --ledger-report <file>`));
    }
    const stray = knownIds.filter(id => !regressed.includes(id));
    if (stray.length) malformed(`known_regressions names ${stray.join(', ')}, which the predecessor draft neither passed nor owed`);
    // The writer chose the reference when it recorded the draft; a receipt recorded later for another draft does not move it.
    const against = raw.fixes_against;
    const previous = isObject(drafts[previousIndex]) ? (drafts[previousIndex] as JsonObject).id : undefined;
    const allowed = previousIndex < 0 ? against === null : typeof against === 'string' && (against === previous
      || drafts.slice(0, index).some(d => isObject(d) && !isAssembleOnlyDraft(d) && d.id === against && hasPartsReceipt(project, against)));
    if (!allowed) {
      malformed(`fixes_against must name an earlier draft with a parts-review receipt, or the previous draft (${fixesAgainst(project, index) ?? 'none'})`);
      return;
    }
    const refIndex = drafts.findIndex(d => isObject(d) && d.id === against);
    const reference = refIndex >= 0 && refIndex < index ? reports[refIndex] ?? null : null;
    const fixes = fixedRows(live, report, reference);
    if (!Array.isArray(raw.fixes) || JSON.stringify(raw.fixes) !== JSON.stringify(fixes)) malformed(`fixes must be [${fixes.join(', ')}], the live rows this report passes that ${against ?? 'no earlier draft'} did not`);
    summaries.push({ draft: raw.id, fixes, known_regressions: knownIds, ...(accepted.length ? { accepted_failures: accepted } : {}) });
  });
  return summaries;
}
