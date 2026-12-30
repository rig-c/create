import type { Json, JsonObject } from './templates.ts';

export interface LedgerFinding { readonly code: string; readonly path: string; readonly message: string }

export const isObject = (v: Json | undefined): v is JsonObject => v !== null && typeof v === 'object' && !Array.isArray(v);
const asArray = (v: Json | undefined): Json[] => Array.isArray(v) ? v : [];

const ROW_KEYS = ['id', 'note', 'at', 'by', 'check', 'bar', 'retired'];
export const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const CORRECTION_NOTE_REF = /^corrections\[([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})\]$/;
const NUMBERED_NOTE_REF = /^versions\[v\d+\]\.verdicts\[\d+\]$/;
export const hex = (v: Json | undefined): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export const text = (v: Json | undefined): v is string => typeof v === 'string' && v.trim() !== '';
export const time = (v: Json | undefined): number => typeof v === 'string' ? Date.parse(v) : NaN;
export const finding = (code: string, path: string, message: string): LedgerFinding => ({ code, path, message: `${path}: ${message}` });

export interface LedgerRow { readonly id: string; readonly at: number; readonly retiredAt: number | null }

/** Rows a draft recorded at `at` must cover: written by then and not retired by then. */
export const liveRows = (rows: readonly LedgerRow[], at: number): LedgerRow[] => rows.filter(r => r.at <= at && (r.retiredAt === null || r.retiredAt > at));

/** The owner words the note's reference points at, or undefined when the record no longer holds it. */
function noteWords(project: JsonObject, ref: string): string | undefined {
  const match = CORRECTION_NOTE_REF.exec(ref);
  if (!match) return undefined;
  const correction = asArray(project.corrections).filter(isObject).find(c => c.id === match[1]);
  return typeof correction?.verbatim === 'string' ? correction.verbatim : undefined;
}

/**
 * Validate `fix_ledger` rows; the ledger writer and check share this. Returns null when the ledger is absent.
 * The row being written (`writing`) must quote a note the record holds. Check does not re-read older rows'
 * notes: a restart retires the record they pointed into, and the row keeps the words it quoted.
 */
export function ledgerRows(project: JsonObject, refusals: LedgerFinding[], now: number, writing?: number): LedgerRow[] | null {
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
    if (!isObject(note) || typeof note.ref !== 'string' || !(CORRECTION_NOTE_REF.test(note.ref) || NUMBERED_NOTE_REF.test(note.ref)) || !text(note.verbatim)) {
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
      if (words === undefined) refusals.push(finding('FIX_LEDGER_NOTE_UNKNOWN', `${path}.note.ref`, `${note.ref} names no recorded correction with owner words; quote a correction the record holds`));
      else if (!words.includes(note.verbatim)) refusals.push(finding('FIX_LEDGER_NOTE_MISMATCH', `${path}.note.verbatim`, `the words are not in ${note.ref}; quote the owner's words verbatim`));
    }
    rows.push({ id: raw.id, at, retiredAt });
  });
  return rows;
}
