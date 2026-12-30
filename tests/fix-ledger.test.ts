import { afterEach, expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIX_LEDGER_REPORT_SPEC, FIX_LEDGER_SINCE, ledgerCommand } from '../src/fix-ledger.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { checkProject, testClock } from './clock.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { sha, load, save, step, words, refused, example, noteRef, noteQuote, exampleWithCorrection, manifest, copyDraft, report, draftArgs, record, addRow } from './fix-ledger-fixture.ts';

afterEach(() => testClock.reset());

test('the filled example carries a ledger row and a draft whose passing report fixes it', () => {
  const dir = example();
  const report = checkProject(dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toEqual([]);
  expect(report.ledger).toEqual([{ draft: 'lantern', fixes: ['T1'], known_regressions: [] }]);
  expect(obj(arr(load(dir).drafts)[1]).fixes_against).toBe('example');
});

test('ledger add quotes a recorded owner note; retire needs a reason; refusals leave project.json byte-identical', () => {
  const dir = exampleWithCorrection();
  const original = readFileSync(join(dir, 'project.json'));
  expect(() => addRow(dir, 'T2', 'versions[v3].verdicts[0]', 'The beam sweeps right at the start.'))
    .toThrow(expect.objectContaining({ code: 'LEDGER_USAGE', exitCode: 2 }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(original);
  refused(dir, 'FIX_LEDGER_NOTE_UNKNOWN', () => addRow(dir, 'T2', 'corrections[missing]'));
  refused(dir, 'FIX_LEDGER_NOTE_MISMATCH', () => addRow(dir, 'T2', noteRef, 'words the owner never said'));
  refused(dir, 'FIX_LEDGER_MALFORMED', () => addRow(dir, 'T1'));
  refused(dir, 'LEDGER_USAGE', () => ledgerCommand(['add', 'T2', dir, '--by', 'agent'], step()));
  addRow(dir, 'T2');
  const row = obj(arr(load(dir).fix_ledger)[1]);
  expect(row).toMatchObject({ id: 'T2', note: { ref: noteRef, verbatim: noteQuote }, by: 'agent', check: 'T2-check', bar: 'synthetic bar' });
  expect(arr(load(dir).fix_ledger)[0]).toEqual(arr((JSON.parse(original.toString()) as JsonObject).fix_ledger)[0]);
  refused(dir, 'LEDGER_ROW_UNKNOWN', () => ledgerCommand(['retire', 'T9', dir, '--by', 'owner', '--reason-file', words(dir, 'gone')], step()));
  refused(dir, 'LEDGER_USAGE', () => ledgerCommand(['retire', 'T2', dir, '--by', 'owner', '--reason-file', words(dir, '  \n')], step()));
  ledgerCommand(['retire', 'T2', dir, '--by', 'owner', '--reason-file', words(dir, 'The beam was cut from the take.')], step());
  expect(obj(obj(arr(load(dir).fix_ledger)[1]).retired)).toMatchObject({ by: 'owner', reason: 'The beam was cut from the take.' });
  refused(dir, 'LEDGER_ROW_RETIRED', () => ledgerCommand(['retire', 'T2', dir, '--by', 'owner', '--reason-file', words(dir, 'again')], step()));
  expect(checkProject(dir).refusals).toEqual([]);
});

test('a draft needs a report covering every live row, for its own build', () => {
  const dir = example(); copyDraft(dir, 'd3');
  const beforeSeed = readFileSync(join(dir, 'project.json'));
  seedRetainedDraft(draftArgs(dir, 'd3'), step());
  expect(checkProject(dir).refusals.map(f => f.code)).toContain('DRAFT_LEDGER_REPORT_MISSING');
  writeFileSync(join(dir, 'project.json'), beforeSeed);
  refused(dir, 'DRAFT_LEDGER_INCOMPLETE', () => seedRetainedDraft(draftArgs(dir, 'd3', '--ledger-report', report(dir, 'd3', { other: 'pass' })), step()));
  refused(dir, 'DRAFT_LEDGER_BUILD_MISMATCH', () => seedRetainedDraft(draftArgs(dir, 'd3', '--ledger-report', report(dir, 'd3', { T1: 'pass' }, 'a'.repeat(64))), step()));
  mkdirSync(join(dir, 'scratch'), { recursive: true }); cpSync(join(dir, report(dir, 'd3', { T1: 'pass' })), join(dir, 'scratch/d3.json'));
  refused(dir, 'DRAFT_LEDGER_REPORT_INVALID', () => seedRetainedDraft(draftArgs(dir, 'd3', '--ledger-report', 'scratch/d3.json'), step()));
  writeFileSync(join(dir, 'evidence/fix-ledger/bad.json'), JSON.stringify({ schema: FIX_LEDGER_REPORT_SPEC, build: { manifest_sha256: manifest(dir, 'd3') }, script_sha256: sha('x'), rows: [{ id: 'T1', result: 'ok' }] }));
  refused(dir, 'DRAFT_LEDGER_REPORT_INVALID', () => seedRetainedDraft(draftArgs(dir, 'd3', '--ledger-report', 'evidence/fix-ledger/bad.json'), step()));
  const recorded = record(dir, 'd3', '--ledger-report', report(dir, 'd3', { T1: 'pass' }));
  expect(recorded).toMatchObject({ ledger_report: { path: 'evidence/fix-ledger/d3.json', spec: FIX_LEDGER_REPORT_SPEC }, fixes_against: 'example', fixes: ['T1'] });
  expect(checkProject(dir).refusals).toEqual([]);
  writeFileSync(join(dir, 'evidence/fix-ledger/d3.json'), '{}');
  expect(checkProject(dir).refusals.map(f => [f.code, f.path])).toEqual([['DRAFT_LEDGER_REPORT_INVALID', 'drafts[2].ledger_report']]);
});

test.each(['fail', 'unmeasurable'])('a row the predecessor passed and the new report marks %s is a named regression unless recorded as known', result => {
  const dir = example(); copyDraft(dir, 'd3');
  const path = report(dir, 'd3', { T1: result });
  const refusal = refused(dir, 'DRAFT_LEDGER_REGRESSION', () => seedRetainedDraft(draftArgs(dir, 'd3', '--ledger-report', path), step()));
  expect(refusal.message).toContain(`T1 (${result}) passed in lantern`);
  const recorded = record(dir, 'd3', '--ledger-report', path, '--known-regression', `T1=${words(dir, 'The lantern rig is rebuilt next; the sway is off for this build.\n')}`);
  expect(recorded.known_regressions).toEqual([{ id: 'T1', reason: 'The lantern rig is rebuilt next; the sway is off for this build.' }]);
  expect(recorded.fixes).toEqual([]);
  const checked = checkProject(dir);
  expect(checked.refusals).toEqual([]);
  expect(checked.ledger).toContainEqual({ draft: 'd3', fixes: [], known_regressions: ['T1'] });
});

test('a known regression stays owed: the next draft passes the row or records it as a known regression again', () => {
  const dir = exampleWithCorrection(); addRow(dir, 'X');
  copyDraft(dir, 'd1'); record(dir, 'd1', '--ledger-report', report(dir, 'd1', { T1: 'pass', X: 'pass' }));
  copyDraft(dir, 'd2'); record(dir, 'd2', '--ledger-report', report(dir, 'd2', { T1: 'pass', X: 'fail' }), '--known-regression', `X=${words(dir, 'X is rebuilt in the next draft.')}`);
  copyDraft(dir, 'd3');
  const path = report(dir, 'd3', { T1: 'pass', X: 'fail' });
  const refusal = refused(dir, 'DRAFT_LEDGER_REGRESSION', () => seedRetainedDraft(draftArgs(dir, 'd3', '--ledger-report', path), step()));
  expect(refusal.message).toContain('X (fail) passed in d2, or are known regressions it still owes');
  refused(dir, 'DRAFT_LEDGER_REGRESSION', () => seedRetainedDraft(draftArgs(dir, 'd3', '--ledger-report', path, '--accepted-fail', `X=${words(dir, 'Still rebuilding X.')}`), step()));
  expect(record(dir, 'd3', '--ledger-report', path, '--known-regression', `X=${words(dir, 'Still rebuilding X.')}`).known_regressions).toEqual([{ id: 'X', reason: 'Still rebuilding X.' }]);
  copyDraft(dir, 'd4');
  // Passing it clears the debt; fixes count against `example`, the only draft with a parts-review receipt.
  const cleared = record(dir, 'd4', '--ledger-report', report(dir, 'd4', { T1: 'pass', X: 'pass' }));
  expect(cleared.known_regressions).toBeUndefined();
  expect(cleared.fixes).toEqual(['T1', 'X']);
  expect(checkProject(dir).refusals).toEqual([]);
});

test('a known regression must name a row that regressed', () => {
  const dir = example(); copyDraft(dir, 'd3');
  refused(dir, 'DRAFT_LEDGER_MALFORMED', () => seedRetainedDraft(draftArgs(dir, 'd3', '--ledger-report', report(dir, 'd3', { T1: 'pass' }), '--known-regression', `T1=${words(dir, 'not regressed')}`), step()));
});

test('fixes count against the last draft a person saw, and a retired row is not covered', () => {
  const dir = exampleWithCorrection(); addRow(dir, 'T2');
  copyDraft(dir, 'd3');
  expect(record(dir, 'd3', '--ledger-report', report(dir, 'd3', { T1: 'pass', T2: 'pass' }))).toMatchObject({ fixes_against: 'example', fixes: ['T1', 'T2'] });
  copyDraft(dir, 'd4');
  // d3 passed both; only `example` carries a parts-review receipt, so the fixes are counted against it again.
  expect(record(dir, 'd4', '--ledger-report', report(dir, 'd4', { T1: 'pass', T2: 'pass' }))).toMatchObject({ fixes_against: 'example', fixes: ['T1', 'T2'] });
  ledgerCommand(['retire', 'T2', dir, '--by', 'owner', '--reason-file', words(dir, 'The beam was cut.')], step());
  copyDraft(dir, 'd5');
  expect(record(dir, 'd5', '--ledger-report', report(dir, 'd5', { T1: 'pass' }))).toMatchObject({ fixes: ['T1'] });
  const project = load(dir);
  obj(arr(project.drafts)[4]).fixes = ['T2'];
  save(dir, project);
  expect(checkProject(dir).refusals.map(f => [f.code, f.path])).toEqual([['DRAFT_LEDGER_MALFORMED', 'drafts[4]']]);
});

test('legacy records WARN: no ledger beside drafts, and a draft recorded before the contract date without a report', () => {
  const dir = example();
  const project = load(dir);
  const ledger = project.fix_ledger;
  delete project.fix_ledger;
  save(dir, project);
  expect(checkProject(dir).warnings.map(f => [f.code, f.path])).toEqual([['FIX_LEDGER_MISSING', 'fix_ledger']]);
  project.fix_ledger = ledger!;
  const legacy = structuredClone(obj(arr(project.drafts)[1]));
  for (const key of ['ledger_report', 'fixes', 'fixes_against']) delete legacy[key];
  legacy.id = 'legacy';
  legacy.at = new Date(Date.parse(FIX_LEDGER_SINCE) - 1000).toISOString();
  obj(arr(project.fix_ledger)[0]).at = new Date(Date.parse(FIX_LEDGER_SINCE) - 2000).toISOString();
  project.drafts = [...arr(project.drafts), legacy];
  save(dir, project);
  const checked = checkProject(dir);
  expect(checked.warnings.map(f => [f.code, f.path])).toContainEqual(['DRAFT_LEDGER_REPORT_MISSING', 'drafts[2].ledger_report']);
  // The example's own drafts, recorded after the cut-off and now after an earlier-dated row, are refused; the legacy one WARNs.
  expect(checked.refusals.filter(f => f.path.startsWith('drafts[2]') && f.code.startsWith('DRAFT_LEDGER'))).toEqual([]);
  legacy.at = FIX_LEDGER_SINCE;
  save(dir, project);
  expect(checkProject(dir).refusals.map(f => [f.code, f.path])).toContainEqual(['DRAFT_LEDGER_REPORT_MISSING', 'drafts[2].ledger_report']);
});

test.each([
  ['duplicate', 'FIX_LEDGER_MALFORMED'],
  ['missing', 'LEDGER_ROW_UNKNOWN'],
] as const)('#1702 refuses a %s row without changing the populated ledger', (kind, code) => {
  const dir = exampleWithCorrection();
  addRow(dir, 'T2');
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const action = kind === 'duplicate'
    ? () => addRow(dir, 'T2')
    : () => ledgerCommand(['retire', 'T3', dir, '--by', 'owner', '--reason-file', words(dir, 'Removed.')], step());
  expect(action).toThrow(expect.objectContaining({ code }));
  expect(readFileSync(file)).toEqual(before);
});
