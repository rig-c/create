import { resolve } from 'node:path';
import type { JsonObject } from './templates.ts';
import { readProject } from './feedback-io.ts';
import { toolSubject } from './history-subjects.ts';
import { readVerbatim, writeRecord } from './record-input.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { ledgerJsonProblem, ledgerRows } from './fix-ledger-input.ts';
import { isObject, type LedgerFinding as Finding, idPattern, CORRECTION_NOTE_REF } from './fix-ledger-rows.ts';

export const LEDGER_HELP = `ledger:
  add <id> [<dir>] --by <who> --check <check id> --bar <text> --note <ref> --verbatim-file <file> [--json]
  retire <id> [<dir>] --by <who> --reason-file <file> [--json]
  Append a fix_ledger row { id, note { ref, verbatim }, at, by, check, bar }, or retire one with a reason.
  --note is corrections[<id>]; the words must be quoted from that correction.
  Every version inherits every row; record parts --ledger-report binds the project's own check report.`;

interface LedgerWriter {
  acquireBoundJobWrite: typeof import('./job-writer.ts').acquireBoundJobWrite;
  newRefusals: typeof import('./refusal-baseline.ts').newRefusals;
  assertCleanProjectStep: typeof import('./project-step-commit.ts').assertCleanProjectStep;
  commitToolWrite: typeof import('./project-step-commit.ts').commitToolWrite;
}

export function runLedgerCommand(args: string[], now: number, writer: LedgerWriter): { stdout: string; exit: number; stderr?: string } {
  const { acquireBoundJobWrite, newRefusals, assertCleanProjectStep, commitToolWrite } = writer;
  for (const arg of args) {
    if (typeof arg !== 'string') refuse('LEDGER_USAGE', LEDGER_HELP, USAGE_EXIT);
  }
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
  const ref = opts['--note'];
  if (ref !== undefined && !CORRECTION_NOTE_REF.test(ref)) {
    refuse('LEDGER_USAGE', `fix_ledger: --note ${ref} must name corrections[<id>]; quote the words from that correction`, USAGE_EXIT);
  }
  const dir = resolve(positional[1] ?? process.cwd());
  readProject(dir);
  const release = acquireBoundJobWrite(dir, undefined, true);
  try {
    const { file, project, bytes: original } = readProject(dir);
    const problem = ledgerJsonProblem(original, project);
    if (problem) refuse('PROJECT_JSON_INVALID', `project.json: ${problem}; restore the original JSON before editing the ledger`);
    const before = structuredClone(project);
    const rows = project.fix_ledger === undefined ? [] : project.fix_ledger;
    if (!Array.isArray(rows)) refuse('FIX_LEDGER_MALFORMED', 'fix_ledger: expected a list of rows; restore the rows written by ledger add');
    const stamp = new Date(now).toISOString();
    let index: number;
    let row: JsonObject;
    if (action === 'add') {
      row = { id, note: { ref: ref!, verbatim: readVerbatim(opts['--verbatim-file']!).trim() }, at: stamp, by: opts['--by']!, check: opts['--check']!, bar: opts['--bar']! };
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
