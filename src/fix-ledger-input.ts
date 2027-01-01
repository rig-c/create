import { isAbsolute, relative, resolve, sep } from 'node:path';
import { JOB_PRIVATE_DIRECTORY, lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { literal, type InvalidReport } from './fix-ledger-report.ts';
import { ledgerRows as validateRows, type LedgerFinding as Finding, type LedgerRow } from './fix-ledger-rows.ts';
import type { Json, JsonObject } from './templates.ts';

/** The row validator uses forEach. Materialize holes so it reports the same bad positions as a JSON round trip. */
export function ledgerRows(project: JsonObject, refusals: Finding[], now: number, writing?: number): LedgerRow[] | null {
  const rows = project.fix_ledger;
  return validateRows(Array.isArray(rows) ? { ...project, fix_ledger: [...rows] } : project, refusals, now, writing);
}

/** JSON.parse alone silently takes the last spelling of a repeated key. Scan only syntactically valid JSON. */
export function ledgerJsonProblem(bytes: Buffer, project?: JsonObject): string | undefined {
  let source: string;
  try { source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return 'invalid UTF-8'; }
  if (!project) {
    try { JSON.parse(source); } catch { return 'invalid JSON'; }
  }
  try { checkNoDuplicateKeys(source); } catch { return 'ambiguous JSON object keys'; }
  if (project && !finiteNumbers(project)) return 'a number would be written back as null';
}

function finiteNumbers(value: Json): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  if (value === null || typeof value !== 'object') return true;
  return Object.values(value).every(finiteNumbers);
}

export type ReportReader = (dir: string, path: Json | undefined, invalid: InvalidReport) => Buffer | Finding;

/** The report bytes at a project-relative path outside ignored roots. */
export function readReportBytes(ignoredDirs: readonly string[], dir: string, path: Json | undefined, invalid: InvalidReport): Buffer | Finding {
  const ignoredReportRoot = (rel: string): boolean =>
    [...ignoredDirs, 'node_modules', '.git', JOB_PRIVATE_DIRECTORY].includes(rel.split('/')[0]!);
  if (!literal(path) || path.includes('\0') || Buffer.from(path).toString('utf8') !== path) {
    return invalid('the report needs a literal project-relative path');
  }
  if (ignoredReportRoot(path)) return invalid(`${path} is under an ignored root and would not survive a clone`);
  try {
    const root = realpathSync(dir);
    const file = realpathSync(resolve(dir, path));
    const rel = relative(root, file);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return invalid(`${path} leaves the project through a link`);
    if (ignoredReportRoot(rel.split(sep).join('/'))) return invalid(`${path} resolves under an ignored root and would not survive a clone`);
    if (!lstatSync(file).isFile()) return invalid(`${path} is not a regular file`);
    const bytes = readFileSync(file);
    const problem = ledgerJsonProblem(bytes);
    return problem ? invalid(`${path}: ${problem}`) : bytes;
  } catch { return invalid(`${path} is not there or cannot be read`); }
}
