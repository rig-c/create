/**
 * The project's fix ledger (create#285): the owner fixes every version inherits, and the producer
 * ledger reports a draft is recorded with. create never runs a ledger check. It binds the report a
 * project's own check script wrote by its sha256 and spec, and compares only the report's rows with
 * the ledger: coverage, build identity, the rows the predecessor draft passed, and what a draft fixes.
 */
import { createHash } from 'node:crypto';
import { JOB_PRIVATE_DIRECTORY, readFileSync, realpathSync, statSync } from './check-reads.ts';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { asArray, isObject, type Finding } from './check.ts';
import { currentPartsManifestHash } from './current.ts';
import { assertDraftHasRig, draftRigRequired, isAssembleOnlyDraft } from './draft-layout.ts';
import { readProject } from './feedback.ts';
import { IGNORED_DIRS } from './init.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { REOPEN_RESTART_OWNER_CHAT_SINCE, ownerChatAuthorityFinding } from './owner-chat.ts';
import { toolSubject } from './history-subjects.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { readVerbatim, writeRecord } from './record-input.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { newRefusals } from './refusal-baseline.ts';
import type { Json, JsonObject } from './templates.ts';

/** Drafts recorded from this date bind a ledger report whenever the ledger has a live row; earlier drafts WARN. */
export const FIX_LEDGER_SINCE = '2026-11-09T00:00:00Z';
/** Dates the current parts ledger report requirement by current.parts.at. */
export const CURRENT_PARTS_LEDGER_SINCE = '2026-11-26T00:00:00Z';
export const FIX_LEDGER_REPORT_SPEC = 'rig-create/fix-ledger-report@1';

const RESULTS = ['pass', 'fail', 'unmeasurable'] as const;
type LedgerResult = typeof RESULTS[number];
interface ReportRow { readonly result: LedgerResult; readonly measured?: Json }
const ROW_KEYS = ['id', 'note', 'at', 'by', 'check', 'bar', 'retired'];
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
/** A correction by id, or a verdict by version number and index, as the record paths name them. */
const NOTE_REF = /^(?:corrections\[([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})\]|versions\[v(\d+)\]\.verdicts\[(\d+)\])$/;
const hex = (v: Json | undefined): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const text = (v: Json | undefined): v is string => typeof v === 'string' && v.trim() !== '';
const time = (v: Json | undefined): number => typeof v === 'string' ? Date.parse(v) : NaN;
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const literal = (value: Json | undefined): value is string => typeof value === 'string' && value !== ''
  && !isAbsolute(value) && !value.includes('\\') && value.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..');
const finding = (code: string, path: string, message: string): Finding => ({ code, path, message: `${path}: ${message}` });

export interface LedgerRow { readonly id: string; readonly at: number; readonly retiredAt: number | null }

/** Rows a draft recorded at `at` must cover: written by then and not retired by then. */
export const liveRows = (rows: readonly LedgerRow[], at: number): LedgerRow[] => rows.filter(r => r.at <= at && (r.retiredAt === null || r.retiredAt > at));

/** The owner words the note's reference points at, or undefined when the record no longer holds it. */
function noteWords(project: JsonObject, ref: string): string | undefined {
  const match = NOTE_REF.exec(ref);
  if (!match) return undefined;
  if (match[1] !== undefined) {
    const correction = asArray(project.corrections).filter(isObject).find(c => c.id === match[1]);
    return typeof correction?.verbatim === 'string' ? correction.verbatim : undefined;
  }
  const version = asArray(project.versions).filter(isObject).find(v => v.n === Number(match[2]));
  const verdict = version === undefined ? undefined : asArray(version.verdicts)[Number(match[3])];
  return isObject(verdict) && typeof verdict.verbatim === 'string' ? verdict.verbatim : undefined;
}

/**
 * Validate `fix_ledger` rows; the ledger writer and check share this. Returns null when the ledger is absent.
 * The row being written (`writing`) must quote a note the record holds. Check does not re-read older rows'
 * notes: a restart retires the record they pointed into, and the row keeps the words it quoted.
 */
export function ledgerRows(project: JsonObject, refusals: Finding[], now: number, writing?: number): LedgerRow[] | null {
  if (project.fix_ledger === undefined) return null;
  if (!Array.isArray(project.fix_ledger)) { refusals.push(finding('FIX_LEDGER_MALFORMED', 'fix_ledger', 'expected a list of rows; restore the rows written by ledger add')); return []; }
  const rows: LedgerRow[] = [];
  const ids = new Set<string>();
  project.fix_ledger.forEach((raw, index) => {
    const path = `fix_ledger[${index}]`;
    const bad = (why: string): void => { refusals.push(finding('FIX_LEDGER_MALFORMED', path, `${why}; restore the row ledger add wrote, or retire it with ledger retire`)); };
    if (!isObject(raw) || Object.keys(raw).some(key => !ROW_KEYS.includes(key))) return bad(`expected only ${ROW_KEYS.join(', ')}`);
    if (typeof raw.id !== 'string' || !idPattern.test(raw.id) || ids.has(raw.id)) return bad('needs a unique id');
    ids.add(raw.id);
    const at = time(raw.at);
    if (!Number.isFinite(at) || at > now) return bad('needs an at that is not in the future');
    if (!text(raw.by) || !text(raw.check) || !text(raw.bar)) return bad('needs by, check and bar text');
    const note = raw.note;
    if (!isObject(note) || typeof note.ref !== 'string' || !NOTE_REF.test(note.ref) || !text(note.verbatim)) {
      return bad('needs note { ref: corrections[<id>] or versions[v<n>].verdicts[<i>], verbatim }');
    }
    let retiredAt: number | null = null;
    if (raw.retired !== undefined) {
      const retired = raw.retired;
      retiredAt = isObject(retired) ? time(retired.at) : NaN;
      if (!isObject(retired) || !Number.isFinite(retiredAt) || retiredAt < at || retiredAt > now || !text(retired.by) || !text(retired.reason)) {
        return bad('retired needs { at, by, reason } dated after the row and not in the future');
      }
    }
    if (index === writing) {
      const words = noteWords(project, note.ref);
      if (words === undefined) refusals.push(finding('FIX_LEDGER_NOTE_UNKNOWN', `${path}.note.ref`, `${note.ref} names no recorded correction or verdict; quote an owner note the record holds`));
      else if (!words.includes(note.verbatim)) refusals.push(finding('FIX_LEDGER_NOTE_MISMATCH', `${path}.note.verbatim`, `the words are not in ${note.ref}; quote the owner's words verbatim`));
    }
    rows.push({ id: raw.id, at, retiredAt });
  });
  return rows;
}

const ignoredReportRoot = (path: string): boolean => [...IGNORED_DIRS, 'node_modules', '.git'].includes(path.split('/')[0]!);
type InvalidReport = (why: string) => Finding;

/** The report bytes at a project-relative path outside ignored roots. */
function readReportBytes(dir: string, path: Json | undefined, invalid: InvalidReport, currentParts = false): Buffer | Finding {
  if (!literal(path)) return invalid('the report needs a literal project-relative path');
  const ignored = (rel: string): boolean => ignoredReportRoot(rel) || (currentParts && rel.split('/')[0] === JOB_PRIVATE_DIRECTORY);
  if (ignored(path)) return invalid(`${path} is under an ignored root and would not survive a clone`);
  try {
    const root = realpathSync(dir);
    const file = realpathSync(resolve(dir, path));
    const rel = relative(root, file);
    const escapes = currentParts ? rel === '..' || rel.startsWith(`..${sep}`) : rel.startsWith('..');
    if (rel === '' || escapes || isAbsolute(rel)) return invalid(`${path} leaves the project through a link`);
    if (currentParts && ignored(rel.split(sep).join('/'))) return invalid(`${path} resolves under an ignored root and would not survive a clone`);
    if (!statSync(file).isFile()) return invalid(`${path} is not a regular file`);
    return readFileSync(file);
  } catch { return invalid(`${path} is not there or cannot be read`); }
}

function reportBytes(dir: string, path: Json | undefined, at: string): Buffer | Finding {
  return readReportBytes(dir, path, why => finding('DRAFT_LEDGER_REPORT_INVALID', at, `${why}; drafts[] is read-only — restore the retained report under the project (for example evidence/), or bind a current report with rig-create record parts --from <producer out> --config <rig config> --ledger-report <file>`));
}

interface LedgerReport { readonly manifest: string; readonly rows: Map<string, ReportRow> }

/** The report's own fields, read and never recomputed. */
function decodeLedgerReport(bytes: Buffer, invalid: InvalidReport): LedgerReport | Finding {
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

function decodeReport(bytes: Buffer, at: string): LedgerReport | Finding {
  return decodeLedgerReport(bytes, why => finding('DRAFT_LEDGER_REPORT_INVALID', at, `${why}; drafts[] is read-only — restore the ${FIX_LEDGER_REPORT_SPEC} JSON the project's check script wrote for this draft`));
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

const manifestOf = (draft: JsonObject): string | undefined => {
  const parts = isObject(draft.parts) ? draft.parts : {};
  const entry = asArray(parts.files).filter(isObject).find(f => f.path === `${String(parts.path)}/parts.json`);
  return typeof entry?.sha256 === 'string' ? entry.sha256 : undefined;
};

const CURRENT_LEDGER_PATH = 'current.parts.ledger';
const CURRENT_REPORT_PATH = `${CURRENT_LEDGER_PATH}.report`;
const RECORD_CURRENT_REPORT = 'retain a report for this build under the project and record it with record parts --ledger-report <file>';
const currentLedgerInvalid = (why: string, path = CURRENT_REPORT_PATH): Finding =>
  finding('CURRENT_PARTS_LEDGER_REPORT_INVALID', path, `${why}; ${RECORD_CURRENT_REPORT}`);

interface CurrentLedgerBinding { path: string; sha256: string; spec: typeof FIX_LEDGER_REPORT_SPEC }

function currentReportBytes(dir: string, path: Json | undefined): Buffer | Finding {
  return readReportBytes(dir, path, currentLedgerInvalid, true);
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
  if (!ids.every((id, index): id is string => typeof id === 'string' && idPattern.test(id)
    && (index === 0 || String(ids[index - 1]) < id))) {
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
export function recordCurrentPartsLedger(dir: string, project: JsonObject, node: JsonObject, reportPath: string | undefined, now: number): (() => void) | undefined {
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
  node.ledger = { report: { ...binding }, replaced_passed_rows: replacedPassedRows };
  const [first] = currentPartsLedgerFindings(dir, node, live);
  if (first) refuse(first.code, first.message);
  return () => {
    for (const snapshot of prior ? [prior.binding, binding] : [binding]) {
      const latest = currentReportBytes(dir, snapshot.path);
      if (!Buffer.isBuffer(latest) || sha(latest) !== snapshot.sha256) {
        refuse('RECORD_SOURCE_CHANGED', `${CURRENT_REPORT_PATH}: ${snapshot.path} changed while record parts was validating; restore the retained reports and record again`);
      }
    }
  };
}

interface AcceptedFailure {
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
function reportMeasurement(value: Json | undefined): { measured?: Json } | null {
  if (value === undefined) return {};
  return finiteMeasurement(value) ? { measured: JSON.parse(JSON.stringify(value)) as Json } : null;
}

function checkAcceptedFailures(raw: Json | undefined, report: LedgerReport | null, path: string, refusals: Finding[]): AcceptedFailure[] {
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

export const hasPartsReceipt = (project: JsonObject, id: string): boolean => asArray(project.review_acts)
  .some(entry => isObject(entry) && entry.kind === 'parts-verdict' && entry.draft_id === id);

/**
 * "The last draft a person accepted or saw" for drafts[index]: the latest earlier draft with a recorded
 * parts-review receipt (any verdict), else the previous draft, else none.
 */
export function fixesAgainst(project: JsonObject, index: number): string | null {
  const earlier = asArray(project.drafts).slice(0, index).filter(isObject).filter(draft => !isAssembleOnlyDraft(draft));
  const seen = [...earlier].reverse().find(d => typeof d.id === 'string' && hasPartsReceipt(project, d.id));
  const chosen = seen ?? earlier.at(-1);
  return typeof chosen?.id === 'string' ? chosen.id : null;
}

/** Live rows the report passes that the reference draft's report did not pass, in ledger order. */
const fixedRows = (live: LedgerRow[], report: LedgerReport, reference: LedgerReport | null): string[] =>
  live.filter(r => report.rows.get(r.id)?.result === 'pass' && reference?.rows.get(r.id)?.result !== 'pass').map(r => r.id);

/** The fixes the writer records for drafts[index] against the named reference; reports are read, never produced. */
export function draftFixes(dir: string, project: JsonObject, index: number, against: string | null, now: number): string[] {
  const rows = ledgerRows(project, [], now) ?? [];
  const drafts = asArray(project.drafts);
  const draft = drafts[index] as JsonObject;
  assertDraftHasRig(draft, `drafts[${index}].ledger_report`);
  const report = draftReport(dir, draft, `drafts[${index}]`);
  if (report === null || 'code' in report) return [];
  const refIndex = drafts.findIndex(d => isObject(d) && d.id === against);
  const reference = refIndex < 0 ? null : draftReport(dir, drafts[refIndex] as JsonObject, `drafts[${refIndex}]`);
  return fixedRows(liveRows(rows, time(draft.at)), report, reference === null || 'code' in reference ? null : reference);
}

export interface LedgerSummary {
  readonly draft: string;
  readonly fixes: string[];
  readonly known_regressions: string[];
  readonly accepted_failures?: AcceptedFailure[];
}

/**
 * check and the writers: ledger rows, restarts[], and every draft's ledger binding. Returns the
 * per-draft fixes check reports.
 */
export function checkFixLedger(dir: string, project: JsonObject, refusals: Finding[], warnings: Finding[], now: number): LedgerSummary[] {
  checkRestarts(project, refusals, warnings);
  const rows = ledgerRows(project, refusals, now);
  const parts = isObject(project.current) ? project.current.parts : undefined;
  if (isObject(parts) && parts.adopted === undefined) {
    const at = time(parts.at);
    for (const entry of currentPartsLedgerFindings(dir, parts, liveRows(rows ?? [], at))) {
      (entry.code === 'CURRENT_PARTS_LEDGER_REPORT_MISSING' && at < Date.parse(CURRENT_PARTS_LEDGER_SINCE) ? warnings : refusals).push(entry);
    }
  }
  const drafts = asArray(project.drafts);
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
    const known = asArray(raw.known_regressions);
    if (raw.known_regressions !== undefined && (!Array.isArray(raw.known_regressions) || known.length === 0
      || known.some(k => !isObject(k) || typeof k.id !== 'string' || !text(k.reason)) || new Set(known.map(k => (k as JsonObject).id)).size !== known.length)) {
      malformed('known_regressions needs a list of { id, reason } with unique ids');
      return;
    }
    const knownIds = known.map(k => String((k as JsonObject).id));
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

const DROPPED_ADDITION_KEYS = ['item', 'path', 'source', 'by', 'at', 'review_act', 'verbatim_sha256'];
const DROPPED_ADDITION_PATH = /^interview\.(?:framing\[(.+)\]\.(?:answer|history\[\d+\])|(?:waypoints|post\.items)\[(.+)\]\.(?:guide|history\[\d+\]))\.additions\[\d+\]$/;

function checkDroppedAdditions(value: Json, path: string, refusals: Finding[]): void {
  if (!Array.isArray(value)) {
    refusals.push(finding('RESTART_MALFORMED', path, 'expected a list of dropped additions; restore the entry restart wrote'));
    return;
  }
  value.forEach((row, index) => {
    const location = isObject(row) && typeof row.path === 'string' ? DROPPED_ADDITION_PATH.exec(row.path) : null;
    if (!isObject(row) || !text(row.item) || !location || (location[1] ?? location[2]) !== row.item
      || !(row.source === null || text(row.source)) || !(row.by === null || text(row.by))
      || !(row.at === null || Number.isFinite(time(row.at))) || !hex(row.verbatim_sha256)
      || (row.review_act !== undefined && !text(row.review_act))
      || Object.keys(row).some(key => !DROPPED_ADDITION_KEYS.includes(key))) {
      refusals.push(finding('RESTART_MALFORMED', `${path}[${index}]`,
        'expected item, answer addition path, source, by, at and verbatim_sha256 with an optional review_act; restore the entry restart wrote'));
    }
  });
}

function checkRestarts(project: JsonObject, refusals: Finding[], warnings: Finding[]): void {
  if (project.restarts === undefined) return;
  if (!Array.isArray(project.restarts)) { refusals.push(finding('RESTART_MALFORMED', 'restarts', 'expected a list written by restart')); return; }
  project.restarts.forEach((raw, index) => {
    const path = `restarts[${index}]`;
    if (isObject(raw) && typeof raw.by === 'string' && raw.by.trim().toLowerCase() === 'agent') {
      refusals.push(finding('SIGNOFF_NOT_HUMAN', `${path}.by`, 'signed by agent; record the human who ordered the restart'));
      return;
    }
    if (!isObject(raw) || !Number.isFinite(time(raw.at)) || !text(raw.by) || !text(raw.reason) || !hex(raw.previous_record_sha256)) {
      refusals.push(finding('RESTART_MALFORMED', path, 'needs { at, by, reason, previous_record_sha256 }; restore the entry restart wrote'));
      return;
    }
    const authority = ownerChatAuthorityFinding(raw, path, raw.reason);
    if (authority) {
      (authority.code === 'OWNER_CHAT_REQUIRED' && time(raw.at) < Date.parse(REOPEN_RESTART_OWNER_CHAT_SINCE) ? warnings : refusals).push(authority);
    }
    if (raw.dropped_additions !== undefined) checkDroppedAdditions(raw.dropped_additions, `${path}.dropped_additions`, refusals);
  });
}

/** The draft-rig fields for a ledger report, read from the report and the earlier drafts' reports. */
export function draftLedgerFields(dir: string, project: JsonObject, index: number, reportPath: string,
  notes: { known: [string, string][]; accepted: [string, string][] }, now: number): JsonObject {
  const at = `drafts[${index}].ledger_report`;
  const draft = asArray(project.drafts)[index];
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
  const drafts = asArray(candidate.drafts);
  Object.assign(drafts[index] as JsonObject, fields);
  const against = fixesAgainst(candidate, index);
  fields.fixes_against = against;
  fields.fixes = draftFixes(dir, candidate, index, against, now);
  return fields;
}

export const LEDGER_HELP = `ledger:
  add <id> [<dir>] --by <who> --check <check id> --bar <text> --note <ref> --verbatim-file <file> [--json]
  retire <id> [<dir>] --by <who> --reason-file <file> [--json]
  Append a fix_ledger row { id, note { ref, verbatim }, at, by, check, bar }, or retire one with a reason.
  --note is corrections[<id>] or versions[v<n>].verdicts[<i>]; the words must be quoted from that note.
  Every version inherits every row; record parts --ledger-report binds the project's own check report.`;

export function ledgerCommand(args: string[], now: number): { stdout: string; exit: number; stderr?: string } {
  const action = args[0];
  if (action !== 'add' && action !== 'retire') refuse('LEDGER_USAGE', LEDGER_HELP, USAGE_EXIT);
  const allowed = action === 'add' ? ['--by', '--check', '--bar', '--note', '--verbatim-file'] : ['--by', '--reason-file'];
  const opts: Record<string, string> = {};
  const positional: string[] = [];
  let json = false;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--json') json = true;
    else if (allowed.includes(arg)) {
      const value = args[++i];
      if (value === undefined || value.startsWith('--') || value.trim() === '' || opts[arg] !== undefined) refuse('LEDGER_USAGE', `ledger ${action}: ${arg} needs one value; see ledger help`, USAGE_EXIT);
      opts[arg] = value;
    } else if (arg.startsWith('-')) refuse('LEDGER_USAGE', `ledger ${action}: unsupported ${arg}; see ledger help`, USAGE_EXIT);
    else positional.push(arg);
  }
  const id = positional[0];
  if (!id || !idPattern.test(id) || positional.length > 2 || allowed.some(flag => opts[flag] === undefined)) refuse('LEDGER_USAGE', LEDGER_HELP, USAGE_EXIT);
  const dir = resolve(positional[1] ?? process.cwd());
  readProject(dir);
  const release = acquireBoundJobWrite(dir, undefined, true);
  try {
    const { file, project } = readProject(dir);
    const original = readFileSync(file);
    const before = structuredClone(project);
    const rows = project.fix_ledger === undefined ? [] : project.fix_ledger;
    if (!Array.isArray(rows)) refuse('FIX_LEDGER_MALFORMED', 'fix_ledger: expected a list of rows; restore the rows written by ledger add');
    const stamp = new Date(now).toISOString();
    let index: number;
    let row: JsonObject;
    if (action === 'add') {
      const ref = opts['--note']!;
      if (!NOTE_REF.test(ref)) refuse('LEDGER_USAGE', `fix_ledger: --note ${ref} must be corrections[<id>] or versions[v<n>].verdicts[<i>]`, USAGE_EXIT);
      row = { id, note: { ref, verbatim: readVerbatim(opts['--verbatim-file']!).trim() }, at: stamp, by: opts['--by']!, check: opts['--check']!, bar: opts['--bar']! };
      index = rows.length;
      project.fix_ledger = [...rows, row];
    } else {
      index = rows.findIndex(r => isObject(r) && r.id === id);
      if (index < 0) refuse('LEDGER_ROW_UNKNOWN', `fix_ledger: no row has id ${id}; name a row ledger add wrote`);
      const current = rows[index] as JsonObject;
      if (current.retired !== undefined) refuse('LEDGER_ROW_RETIRED', `fix_ledger[${index}]: ${id} is already retired; the retirement is kept`);
      const reason = readVerbatim(opts['--reason-file']!).trim();
      if (!reason) refuse('LEDGER_USAGE', `fix_ledger[${index}].retired.reason: the reason file is empty; say why the fix no longer applies`, USAGE_EXIT);
      row = { ...current, retired: { at: stamp, by: opts['--by']!, reason } };
      project.fix_ledger = rows.map((r, i) => i === index ? row : r);
    }
    const errors: Finding[] = [];
    ledgerRows(project, errors, now, action === 'add' ? index : undefined);
    const own = errors.find(f => f.path.startsWith(`fix_ledger[${index}]`)) ?? errors.find(f => f.path === 'fix_ledger');
    if (own !== undefined) refuse(own.code, own.message);
    const rejected = newRefusals(dir, before, project, { now })[0];
    if (rejected !== undefined) refuse(rejected.code, rejected.message);
    assertCleanProjectStep(dir, ['project.json']);
    writeRecord(file, original, project, 'ledger', 'LEDGER_SOURCE_CHANGED');
    const subject = action === 'add'
      ? toolSubject('ledger add', `${id} (${opts['--check']!})`)
      : toolSubject('ledger retire', id);
    commitToolWrite(dir, `ledger ${action}`, ['project.json'], original, subject);
    return { stdout: json ? JSON.stringify(row, null, 2) : `ledger: ${action === 'add' ? 'added' : 'retired'} ${id}`, exit: 0 };
  } finally { release(); }
}
