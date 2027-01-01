import { expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { correctionCommand } from '../src/correction-writers.ts';
import { tempDir } from './helpers.ts';

const now = Date.parse('2026-11-26T09:10:00Z');

function direction() {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, 'fixtures/correction-current-direction'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const record = (words = join(dir, 'words.txt')) => correctionCommand(['record', dir, '--id', 'edge',
    '--path', 'described', '--stage', 'direction-review', '--by', 'owner', '--verbatim-file', words], now);
  return { dir, file, record, raw: readFileSync(file, 'utf8') };
}

function unchanged(file: string, code: string, attempt: () => unknown): void {
  const before = readFileSync(file);
  expect(attempt).toThrow(expect.objectContaining({ code }));
  expect(readFileSync(file)).toEqual(before);
}

test('correction capture cannot round a nested integer in unrelated project state', () => {
  const { file, raw, record } = direction();
  writeFileSync(file, '{"extra":[9007199254740993],' + raw.slice(1));
  unchanged(file, 'PROJECT_JSON_INVALID', record);
});

test('correction capture preserves quoted integers, finite exponents and shadowing keys', () => {
  const { file, raw, record } = direction();
  const extra = '{"__proto__":"9007199254740993","constructor":[1e308,1.25,9007199254740991]}';
  writeFileSync(file, '{"extra":' + extra + ',' + raw.slice(1));
  expect(record().exit).toBe(0);
  expect(JSON.parse(readFileSync(file, 'utf8')).extra).toEqual(JSON.parse(extra));
});

test('adoption cannot erase an explicit null correction list', () => {
  const { dir, file, raw } = direction();
  const project = JSON.parse(raw);
  delete project.corrections_contract;
  project.corrections = null;
  writeFileSync(file, JSON.stringify(project));
  unchanged(file, 'CORRECTION_MALFORMED', () => correctionCommand(['--adopt', dir], now));
});

test.each(['missing', 'object'])('capture cannot replace the correction list (%s) after adoption', kind => {
  const { file, raw, record } = direction();
  const project = JSON.parse(raw);
  if (kind === 'missing') delete project.corrections;
  else project.corrections = project.corrections[0];
  writeFileSync(file, JSON.stringify(project));
  unchanged(file, 'CORRECTION_MALFORMED', record);
});

test('correction paths cannot alias a different verbatim file through UTF-8 replacement', () => {
  const { dir, file, record } = direction();
  writeFileSync(join(dir, '\uFFFD.txt'), 'Words from a different file.');
  unchanged(file, 'CORRECTION_USAGE', () => record(`${dir}/${String.fromCharCode(0xD800)}.txt`));
});

test('a NUL in the project directory is a named usage refusal', () => {
  const { dir, file } = direction();
  unchanged(file, 'CORRECTION_USAGE', () => correctionCommand(['--adopt', dir + '\0'], now));
});
