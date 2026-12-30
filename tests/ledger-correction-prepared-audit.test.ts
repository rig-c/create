import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from '../src/check.ts';
import { correctionCommand } from '../src/correction-writers.ts';
import { sha256 } from '../src/current.ts';
import { checkFixLedger, FIX_LEDGER_REPORT_SPEC, ledgerCommand, ledgerRows } from '../src/fix-ledger.ts';
import { checkPreparedInputs, hashRunFolder } from '../src/prepared-inputs.ts';
import type { JsonObject } from '../src/templates.ts';
import { gitEnv, run, tempDir } from './helpers.ts';

const now = Date.parse('2026-11-26T09:10:00Z');

function unchanged(dir: string, code: string, attempt: () => unknown): void {
  const file = join(dir, 'project.json');
  const bytes = readFileSync(file);
  const names = readdirSync(dir).sort();
  expect(attempt).toThrow(expect.objectContaining({ code }));
  expect(readFileSync(file)).toEqual(bytes);
  expect(readdirSync(dir).sort()).toEqual(names);
}

test('ledger ids are unique literal strings, including constructor', () => {
  const row = { id: 'constructor', at: new Date(now).toISOString(), by: 'owner', check: 'bounds', bar: 'inside',
    note: { ref: 'corrections[edge]', verbatim: 'keep inside' } };
  const refusals: Finding[] = [];
  const rows = ledgerRows({ fix_ledger: [row, row, null, { ...row, id: '__proto__' }] }, refusals, now);
  expect(rows).toEqual([{ id: 'constructor', at: now, retiredAt: null }]);
  expect(refusals.map(f => [f.code, f.path])).toEqual([1, 2, 3].map(i => ['FIX_LEDGER_MALFORMED', `fix_ledger[${i}]`]));
});

test('retiring an absent constructor cannot select an inherited property', () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'project.json'), '{"fix_ledger":[]}');
  unchanged(dir, 'LEDGER_ROW_UNKNOWN', () => ledgerCommand(['retire', 'constructor', dir, '--by', 'owner', '--reason-file', 'unused'], now));
});

test('a matching byte digest cannot validate a truncated ledger report', () => {
  const dir = tempDir();
  const bytes = Buffer.from('{"rows":[');
  const binding = { path: 'report.json', spec: FIX_LEDGER_REPORT_SPEC, sha256: sha256(bytes) };
  writeFileSync(join(dir, binding.path), bytes);
  const refusals: Finding[] = [];
  checkFixLedger(dir, { fix_ledger: [], drafts: [{ id: 'draft', ledger_report: binding }] }, refusals, [], now);
  expect(refusals).toContainEqual(expect.objectContaining({ code: 'DRAFT_LEDGER_REPORT_INVALID', path: 'drafts[0].ledger_report' }));
});

function direction() {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, 'fixtures/correction-current-direction'), dir, { recursive: true });
  const words = join(dir, 'words.txt');
  const record = () => correctionCommand(['record', dir, '--id', 'edge', '--path', 'described',
    '--stage', 'direction-review', '--by', 'owner', '--verbatim-file', words], now);
  return { dir, words, record };
}

test('correction refuses blank words and invalid UTF-8 without rewriting', () => {
  const { dir, words, record } = direction();
  writeFileSync(words, ' \t\n');
  unchanged(dir, 'CORRECTION_MALFORMED', record);
  writeFileSync(words, Buffer.from([0xc3, 0x28]));
  unchanged(dir, 'VERBATIM_INVALID_UTF8', record);
});

test('correction closure requires the right id and changed direction', () => {
  const { dir, record } = direction();
  expect(record().exit).toBe(0);
  const resolve = (id: string) => correctionCommand(['resolve', id, dir, '--by', 'agent',
    '--reasoning-file', join(dir, 'reasoning.txt')], now + 1000);
  unchanged(dir, 'CORRECTION_SOURCE', () => resolve('absent'));
  unchanged(dir, 'CORRECTION_OUTCOME', () => resolve('edge'));
});

test('adoption cannot overwrite an invalid correction timestamp', () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'project.json'), JSON.stringify({
    corrections_contract: { schema: 'rig-create/corrections@1', adopted_at: 'invalid' }, corrections: [],
  }));
  unchanged(dir, 'CORRECTION_CONTRACT_INVALID', () => correctionCommand(['--adopt', dir], now));
});

test('correction rolls back the record when Git cannot commit the write', () => {
  const { dir, record } = direction();
  const env = gitEnv({ name: 'Test', email: 'test@example.org' });
  for (const args of [['init'], ['add', 'project.json'], ['commit', '-m', 'baseline']]) {
    expect(run(['git', ...args], dir, env).code).toBe(0);
  }
  writeFileSync(join(dir, '.git/index.lock'), 'locked');
  unchanged(dir, 'PROJECT_COMMIT_FAILED', record);
});

function prepared() {
  const dir = tempDir();
  const source = Buffer.from('painting');
  writeFileSync(join(dir, 'source.png'), source);
  mkdirSync(join(dir, 'run'));
  const manifest = join(dir, 'run/layers.json');
  writeFileSync(manifest, '{}');
  const entry = { kind: 'run', path: 'run', source: { path: 'source.png', sha256: sha256(source) }, ...hashRunFolder(dir, 'run') };
  function check(changes: JsonObject = {}) {
    const refusals: Finding[] = [];
    const project = { derived: [{ ...entry, ...changes }] };
    checkPreparedInputs({ dir, project, refusals, warnings: [] }, true);
    return refusals.map(f => f.code);
  }
  expect(check()).toEqual([]);
  return { dir, manifest, check };
}

test('prepared run requires a manifest and binds member and folder digests', () => {
  const { manifest, check } = prepared();
  expect(check({ members: [] })).toEqual(['DERIVED_RUN_MISSING_LAYERS']);
  expect(check({ sha256: '0'.repeat(64) })).toEqual(['DERIVED_FILE_CHANGED']);
  writeFileSync(manifest, '{');
  expect(check()).toEqual(['DERIVED_FILE_CHANGED']);
});

test('prepared runs refuse escaping paths and symbolic links', () => {
  const { dir, check } = prepared();
  expect(check({ path: '../run' })).toEqual(['DERIVED_MALFORMED']);
  expect(check({ members: [{ path: '../layers.json', sha256: '0'.repeat(64) }] })).toEqual(['DERIVED_MALFORMED']);
  symlinkSync('../source.png', join(dir, 'run/link'));
  expect(check()).toEqual(['DERIVED_FILE_UNREADABLE']);
});
