import { afterEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIX_LEDGER_REPORT_SPEC } from '../src/fix-ledger.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { checkProject, interviewCommand, testClock } from './clock.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { sha, load, save, step, words, refused, copyDraft, report, draftArgs, record } from './fix-ledger-fixture.ts';

afterEach(() => testClock.reset());

function acceptedFailFixture(): string {
  const dir = fixture(project => {
    delete project.fix_ledger;
    project.drafts = arr(project.drafts).slice(0, 1);
  }, 'example-numbered/example-project.json');
  copyDraft(dir, 'reviewed');
  return dir;
}

test('accepted failures show the current machine FAIL and review reasons with no ledger or predecessor report', () => {
  const dir = acceptedFailFixture();
  const before = load(dir);
  expect(before.fix_ledger).toBeUndefined();
  expect(obj(arr(before.drafts).at(-1)).ledger_report).toBeUndefined();
  const reason = 'The remaining flaw is visible but acceptable in this draft.';
  const note = words(dir, `${reason}\n`);
  const rows: (JsonObject & { id: string })[] = [
    { id: 'Q', result: 'fail', measured: 3 },
    { id: 'absent-value', result: 'fail' },
    { id: 'null-value', result: 'fail', measured: null },
    { id: 'compound', result: 'fail', measured: { count: 0, clear: false, angles: [2, 3] }, extra: true },
  ];
  const path = report(dir, 'reviewed', rows);
  const bytes = readFileSync(join(dir, path));
  const expected = rows.map(({ extra: _extra, ...row }) => ({ ...row, reason }));
  const draft = record(dir, 'reviewed', '--ledger-report', path, ...rows.flatMap(row => ['--accepted-fail', `${row.id}=${note}`]));
  expect(draft).toMatchObject({ ledger_report: { path, sha256: sha(bytes), spec: FIX_LEDGER_REPORT_SPEC }, fixes: [], fixes_against: 'example' });
  expect(draft.accepted_failures).toEqual(expected);
  expect(draft.known_regressions).toBeUndefined();
  expect(load(dir)).toEqual({ ...before, drafts: [...arr(before.drafts), draft] });
  expect(readFileSync(join(dir, path))).toEqual(bytes);
  const json = interviewCommand(['--check', dir, '--json']);
  expect(json.exit).toBe(0);
  expect(JSON.parse(json.stdout)).toMatchObject({ refusals: [], ledger: [{ draft: 'reviewed', fixes: [], known_regressions: [], accepted_failures: expected }] });
  const human = interviewCommand(['--check', dir]);
  expect(human.exit).toBe(0);
  expect(human.stdout).toContain(`Q FAIL (measured 3) (accepted failure): ${reason}`);
  expect(human.stdout).toContain(`absent-value FAIL (accepted failure): ${reason}`);
  expect(human.stdout).toContain(`null-value FAIL (measured null) (accepted failure): ${reason}`);
});

test.each(['pass', 'absent', 'unmeasurable'])('an accepted failure with report result %s is refused', result => {
  const dir = acceptedFailFixture();
  const path = report(dir, 'reviewed', result === 'absent' ? [] : [{ id: 'Q', result, measured: 3 }]);
  const error = refused(dir, 'DRAFT_ACCEPTED_FAIL_ROW', () => seedRetainedDraft(draftArgs(dir, 'reviewed', '--ledger-report', path, '--accepted-fail', `Q=${words(dir, 'Synthetic reason')}`), step()));
  expect(error.message).toContain(`row Q is ${result}`);
});

test('accepted-fail refuses a report for a different build or a measurement that cannot round-trip', () => {
  const dir = acceptedFailFixture();
  const rows = [{ id: 'Q', result: 'fail', measured: [3] }];
  const path = report(dir, 'reviewed', rows, 'a'.repeat(64));
  const args = draftArgs(dir, 'reviewed', '--ledger-report', path, '--accepted-fail', `Q=${words(dir, 'Synthetic reason')}`);
  refused(dir, 'DRAFT_LEDGER_BUILD_MISMATCH', () => seedRetainedDraft(args, step()));
  report(dir, 'reviewed', rows);
  const file = join(dir, path);
  writeFileSync(file, readFileSync(file, 'utf8').replace('"measured":[3]', '"measured":[1e400]'));
  refused(dir, 'DRAFT_ACCEPTED_FAIL_MISMATCH', () => seedRetainedDraft(args, step()));
});

test('check refuses accepted-fail record and report tampering before surfacing a note', () => {
  const dir = acceptedFailFixture();
  const path = report(dir, 'reviewed', [{ id: 'Q', result: 'fail', measured: { count: 3, bands: [0, 1] } }]);
  record(dir, 'reviewed', '--ledger-report', path, '--accepted-fail', `Q=${words(dir, 'Synthetic reason')}`);
  const original = load(dir);
  const draft = obj(arr(original.drafts)[1]);
  const entry = obj(arr(draft.accepted_failures)[0]);
  const checkTamper = (changes: JsonObject, code: string, findingPath: string): void => {
    save(dir, { ...original, drafts: [arr(original.drafts)[0]!, { ...draft, ...changes }] });
    const checked = checkProject(dir);
    expect(checked.refusals.map(f => [f.code, f.path])).toEqual([[code, findingPath]]);
    expect(checked.ledger?.[0]?.accepted_failures).toBeUndefined();
  };
  const listPath = 'drafts[1].accepted_failures';
  const entryPath = `${listPath}[0]`;
  for (const malformed of [null, [], [{ ...entry, result: 'pass' }], [{ ...entry, reason: ' ' }], [{ ...entry, verdict: 'accept' }]]) {
    const at = Array.isArray(malformed) && malformed.length ? entryPath : listPath;
    checkTamper({ accepted_failures: malformed }, 'DRAFT_ACCEPTED_FAIL_MALFORMED', at);
  }
  const { ledger_report: _report, fixes: _fixes, fixes_against: _against, ...unboundDraft } = draft;
  save(dir, { ...original, drafts: [arr(original.drafts)[0]!, unboundDraft] });
  expect(checkProject(dir).refusals.map(f => [f.code, f.path])).toEqual([['DRAFT_ACCEPTED_FAIL_MALFORMED', listPath]]);
  checkTamper({ accepted_failures: [{ ...entry, id: 'absent' }] }, 'DRAFT_ACCEPTED_FAIL_ROW', entryPath);
  checkTamper({ accepted_failures: [{ ...entry, measured: { count: '3', bands: [0, 1] } }] }, 'DRAFT_ACCEPTED_FAIL_MISMATCH', `${entryPath}.measured`);
  const { measured: _measured, ...missingValue } = entry;
  checkTamper({ accepted_failures: [missingValue] }, 'DRAFT_ACCEPTED_FAIL_MISMATCH', `${entryPath}.measured`);
  save(dir, { ...original, drafts: [arr(original.drafts)[0]!, { ...draft, accepted_failures: [entry, entry] }] });
  expect(checkProject(dir).refusals.map(f => [f.code, f.path])).toEqual([['DRAFT_ACCEPTED_FAIL_MALFORMED', `${listPath}[1]`]]);

  save(dir, original);
  report(dir, 'reviewed', [{ id: 'Q', result: 'pass', measured: entry.measured! }]);
  expect(checkProject(dir).refusals.map(f => f.code)).toEqual(['DRAFT_LEDGER_REPORT_INVALID']);
  checkTamper({ ledger_report: { ...obj(draft.ledger_report), sha256: sha(readFileSync(join(dir, path))) } }, 'DRAFT_ACCEPTED_FAIL_ROW', entryPath);
  report(dir, 'reviewed', [{ id: 'Q', result: 'fail' }]);
  checkTamper({ ledger_report: { ...obj(draft.ledger_report), sha256: sha(readFileSync(join(dir, path))) },
    accepted_failures: [{ ...entry, measured: null }] }, 'DRAFT_ACCEPTED_FAIL_MISMATCH', `${entryPath}.measured`);
});
