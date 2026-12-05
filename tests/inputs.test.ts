import { afterEach, expect, spyOn, test } from 'bun:test';
import { encodePng } from '@rig-c/core/plate';
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkInputs, INPUT_WRITER_SINCE } from '../src/inputs.ts';
import type { Ctx } from '../src/check.ts';
import { checkProject, inputCommand, testClock } from './clock.ts';
import { Refusal } from '../src/refusal.ts';
import { readTemplate, type Json, type JsonObject } from '../src/templates.ts';
import { cli, tempDir } from './helpers.ts';

const dirs: string[] = [];
const paintingPng = encodePng(1, 1, Uint8Array.of(220, 220, 220, 255));
afterEach(() => { testClock.reset(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function project(root = tempDir(), name = 'project'): string {
  dirs.push(root); const dir = join(root, name);
  mkdirSync(join(dir, 'inputs'), { recursive: true });
  writeFileSync(join(dir, 'project.json'), JSON.stringify(readTemplate('project.json')) + '\n');
  writeFileSync(join(dir, 'inputs/source.bin'), Buffer.from([0, 255, 239, 187, 191, 13, 10, 32]));
  return dir;
}
const load = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
function findings(dir: string, entries: Json): Pick<Ctx, 'dir' | 'project' | 'refusals' | 'warnings'> {
  const ctx: Pick<Ctx, 'dir' | 'project' | 'refusals' | 'warnings'> = { dir, project: { inputs: entries }, refusals: [], warnings: [] };
  checkInputs(ctx); return ctx;
}
function refused(dir: string, args: string[], code: string, exit = 1): string {
  const before = readFileSync(join(dir, 'project.json'));
  try { inputCommand(args); } catch (error) {
    expect(error).toBeInstanceOf(Refusal); expect((error as Refusal).code).toBe(code); expect((error as Refusal).exitCode).toBe(exit);
    expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
    return (error as Refusal).message;
  }
  throw new Error('expected refusal');
}
function register(dir: string): JsonObject {
  testClock.set(new Date(INPUT_WRITER_SINCE));
  return JSON.parse(inputCommand(['add', 'inputs/source.bin', dir, '--origin', '  synthetic raw bytes  ', '--json']).stdout) as JsonObject;
}

test('public CLI registers exact raw bytes, origin words and timestamp from the project cwd', () => {
  const dir = project(); const before = load(dir); const bytes = readFileSync(join(dir, 'inputs/source.bin'));
  const result = cli(['input', 'add', './inputs/source.bin', '--origin', '  synthetic raw bytes  ', '--json'], dir, process.env as Record<string, string>);
  expect(result.code).toBe(0); expect(result.stderr).toBe('');
  const entry = JSON.parse(result.stdout) as JsonObject;
  expect(entry).toEqual({ path: 'inputs/source.bin', sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, origin: '  synthetic raw bytes  ', at: expect.any(String) });
  expect(Number.isFinite(Date.parse(String(entry.at)))).toBe(true);
  const after = load(dir); expect(after.inputs).toEqual([entry]); delete after.inputs; delete before.inputs; expect(after).toEqual(before);
  expect(findings(dir, [entry]).refusals).toEqual([]); expect(findings(dir, [entry]).warnings).toEqual([]);
  expect(checkProject(dir).refusals.filter(finding => finding.code.startsWith('INPUT_'))).toEqual([]);
  expect(readFileSync(join(dir, 'inputs/source.bin'))).toEqual(bytes); expect(existsSync(join(dir, '.input.lock'))).toBe(false);
});

test('shared reader and writer refuse duplicate aliases and changed registered bytes atomically', () => {
  const dir = project(); const entry = register(dir);
  refused(dir, ['add', 'inputs/../inputs/source.bin', dir, '--origin', 'again'], 'INPUT_PATH_DUPLICATE');
  expect(findings(dir, [entry, { ...entry, path: './inputs/source.bin' }]).refusals.map(f => f.code)).toEqual(['INPUT_PATH_DUPLICATE']);
  writeFileSync(join(dir, 'inputs/source.bin'), 'changed');
  refused(dir, ['add', 'inputs/source.bin', dir, '--origin', 'again'], 'INPUT_FILE_CHANGED');
  expect(findings(dir, [entry]).refusals.map(f => f.code)).toEqual(['INPUT_FILE_CHANGED']);
  expect(checkProject(dir).refusals.map(f => f.code)).toContain('INPUT_FILE_CHANGED');
  writeFileSync(join(dir, 'inputs/replacement.bin'), 'changed');
  refused(dir, ['add', 'inputs/replacement.bin', dir, '--origin', 'replacement'], 'INPUT_FILE_CHANGED');
});

test('retaining the original permits changed content only at a new name', () => {
  const dir = project(); const original = readFileSync(join(dir, 'inputs/source.bin')); const entry = register(dir);
  writeFileSync(join(dir, 'inputs/replacement.bin'), 'new bytes');
  inputCommand(['add', 'inputs/replacement.bin', dir, '--origin', 'changed source under a new name']);
  expect((load(dir).inputs as Json[])[0]).toEqual(entry); expect(load(dir).inputs).toHaveLength(2);
  expect(readFileSync(join(dir, 'inputs/source.bin'))).toEqual(original);
});

for (const name of ['../outside.bin', '/outside.bin', 'project.json', '.', '.input.lock']) {
  test(`refuses invalid contained source name ${name} before writing`, () => {
    const dir = project(); refused(dir, ['add', name, dir, '--origin', 'synthetic'], 'INPUT_PATH_INVALID');
  });
}
test('refuses a directory before writing and names derived add for prepared layers', () => {
  const dir = project();
  const message = refused(dir, ['add', 'inputs', dir, '--origin', 'synthetic'], 'INPUT_FILE_UNREADABLE');
  expect(message).toContain("'inputs' is a directory");
  expect(message).toContain('use derived add for prepared layers');
});

test('refuses a missing source before writing and asks to restore the retained file', () => {
  const dir = project();
  const message = refused(dir, ['add', 'missing.bin', dir, '--origin', 'synthetic'], 'INPUT_FILE_UNREADABLE');
  expect(message).toContain('restore the retained file');
  expect(message).not.toContain('derived add');
});

test('escaping symlink and project.json aliases refuse through writer and checker', () => {
  const dir = project(); const outside = tempDir(); dirs.push(outside); writeFileSync(join(outside, 'source.bin'), 'outside');
  for (const [name, target] of [['escape.bin', join(outside, 'source.bin')], ['record.bin', join(dir, 'project.json')]]) {
    symlinkSync(target!, join(dir, name!));
    refused(dir, ['add', name!, dir, '--origin', 'synthetic'], 'INPUT_PATH_INVALID');
    const entry = { path: name!, sha256: '0'.repeat(64), bytes: 0, origin: 'synthetic', at: INPUT_WRITER_SINCE };
    expect(findings(dir, [entry]).refusals.map(f => f.code)).toEqual(['INPUT_PATH_INVALID']);
  }
});

test('missing retained file and byte-count-only drift are checked by the shared validator', () => {
  const dir = project(); const entry = register(dir);
  expect(findings(dir, [{ ...entry, bytes: Number(entry.bytes) + 1 }]).refusals.map(f => f.code)).toEqual(['INPUT_FILE_CHANGED']);
  rmSync(join(dir, 'inputs/source.bin'));
  expect(findings(dir, [entry]).refusals.map(f => f.code)).toEqual(['INPUT_FILE_UNREADABLE']);
});

for (const at of ['2026-11-07T23:59:59.999Z', null, 'unreadable']) {
  test(`legacy metadata omission WARNs with entry path and remedy, at ${at}`, () => {
    const dir = project(); const entry: JsonObject = { path: 'inputs/historical.bin', at };
    const report = findings(dir, [entry]); expect(report.refusals).toEqual([]);
    expect(report.warnings).toEqual([expect.objectContaining({ code: 'INPUT_WRITER_MISSING', path: 'inputs[0]', message: expect.stringContaining('input add --origin') })]);
    expect(report.project.inputs).toEqual([entry]);
  });
}

test('metadata at the cutoff refuses every incomplete field through the normal checker', () => {
  const dir = project(); const entry = register(dir);
  const edits: JsonObject[] = [{ path: '' }, { sha256: 'bad' }, { bytes: -1 }, { bytes: 0.5 }, { origin: ' ' }];
  for (const edit of edits) {
    const entries = [{ ...entry, ...edit }];
    expect(findings(dir, entries).refusals.map(f => f.code)).toEqual(['INPUT_WRITER_MISSING']);
    const candidate = load(dir); candidate.inputs = entries;
    expect(checkProject(dir, candidate).refusals.map(f => f.code)).toContain('INPUT_WRITER_MISSING');
  }
  const historical = { ...entry }; delete historical.at;
  expect(findings(dir, [historical]).warnings.map(f => f.code)).toEqual(['INPUT_WRITER_MISSING']);
});

test('invalid input array and a held writer lock preserve project bytes', () => {
  const dir = project(); const record = load(dir); record.inputs = {}; writeFileSync(join(dir, 'project.json'), JSON.stringify(record));
  expect(findings(dir, {}).refusals.map(f => f.code)).toEqual(['INPUTS_INVALID']);
  refused(dir, ['add', 'inputs/source.bin', dir, '--origin', 'synthetic'], 'INPUTS_INVALID');
  writeFileSync(join(dir, '.input.lock'), 'another writer');
  refused(dir, ['add', 'inputs/source.bin', dir, '--origin', 'synthetic'], 'INPUT_SOURCE_CHANGED');
  expect(readFileSync(join(dir, '.input.lock'), 'utf8')).toBe('another writer');
});

for (const args of [[], ['list'], ['add'], ['add', 'source.bin'], ['add', 'source.bin', '--origin'], ['add', 'source.bin', '--origin', ' '], ['add', 'source.bin', '--origin', 'words', '--projects-root'], ['add', 'source.bin', '--origin', 'words', '--same-artwork-reason'], ['add', 'a', 'b', 'c', '--origin', 'words'], ['add', 'a', '--origin', 'one', '--origin', 'two'], ['add', 'a', '--unknown'], ['add', 'a', '--origin', 'words', '--painting', '--painting'], ['add', 'a', '--origin', 'words', '--projects-root', 'root'], ['add', 'a', '--origin', 'words', '--same-artwork-reason', 'reason.txt'], ['painting'], ['painting', 'a', 'b', 'c'], ['painting', 'a', '--origin', 'words'], ['painting', 'a', '--painting'], ['painting', 'a', '--json', '--json']]) {
  test(`usage refusal is byte-identical for ${JSON.stringify(args)}`, () => { const dir = project(); refused(dir, args, 'INPUT_USAGE', 2); });
}


test('project hard links and aliases to the staging lock cannot become sources', () => {
  const dir = project();
  linkSync(join(dir, 'project.json'), join(dir, 'inputs/record.json'));
  symlinkSync(join(dir, '.input.lock'), join(dir, 'inputs/staged.json'));
  for (const name of ['inputs/record.json', 'inputs/staged.json']) {
    refused(dir, ['add', name, dir, '--origin', 'synthetic'], 'INPUT_PATH_INVALID');
  }
});

test('source drift during staging refuses before publishing and cleans its lock', () => {
  const dir = project(); const originalWrite = fs.writeFileSync;
  const staging = spyOn(fs, 'writeFileSync').mockImplementation((...args: Parameters<typeof fs.writeFileSync>) => {
    originalWrite(...args);
    if (typeof args[0] === 'number') originalWrite(join(dir, 'inputs/source.bin'), 'concurrent replacement');
  });
  try { refused(dir, ['add', 'inputs/source.bin', dir, '--origin', 'synthetic'], 'INPUT_SOURCE_CHANGED'); }
  finally { staging.mockRestore(); }
  expect(existsSync(join(dir, '.input.lock'))).toBe(false);
});

test('a failed staged write leaves the original project bytes intact', () => {
  const dir = project(); const originalWrite = fs.writeFileSync;
  const staging = spyOn(fs, 'writeFileSync').mockImplementation((...args: Parameters<typeof fs.writeFileSync>) => {
    if (typeof args[0] === 'number') throw new Error('synthetic storage failure');
    originalWrite(...args);
  });
  try { refused(dir, ['add', 'inputs/source.bin', dir, '--origin', 'synthetic'], 'INPUT_WRITE_FAILED'); }
  finally { staging.mockRestore(); }
  expect(existsSync(join(dir, '.input.lock'))).toBe(false);
});

test('atomic publication retains the original project permissions', () => {
  const dir = project(); chmodSync(join(dir, 'project.json'), 0o600);
  register(dir);
  expect(statSync(join(dir, 'project.json')).mode & 0o777).toBe(0o600);
});

test('painting declaration refuses duplicate artwork byte-identically and accepts a reason', () => {
  const root = tempDir();
  const first = project(root, 'first');
  const second = project(root, 'second');
  writeFileSync(join(first, 'inputs/source.bin'), paintingPng);
  writeFileSync(join(second, 'inputs/source.bin'), paintingPng);
  const entry = register(first);
  // A sibling's ordinary input also counts when declaring a painting.
  expect(load(first).painting).toBeUndefined();
  const args = ['add', 'inputs/source.bin', second, '--painting', '--origin', 'duplicate painting'];
  refused(second, args, 'INIT_ARTWORK_EXISTS');
  expect(load(second).painting).toBeUndefined();
  expect(load(second).same_artwork).toBeUndefined();
  const reason = join(root, 'reason.txt');
  writeFileSync(reason, 'A second rig kind for the same synthetic painting.\n');
  const empty = join(root, 'empty.txt');
  writeFileSync(empty, '  \n');
  refused(second, [...args, '--same-artwork-reason', empty], 'INIT_ARTWORK_USAGE', 2);
  const otherRoot = tempDir(); dirs.push(otherRoot);
  refused(second, [...args, '--projects-root', otherRoot, '--same-artwork-reason', reason], 'INIT_ARTWORK_USAGE', 2);
  testClock.set(new Date(INPUT_WRITER_SINCE));
  const accepted = JSON.parse(inputCommand([...args, '--same-artwork-reason', reason, '--json']).stdout) as JsonObject;
  expect(accepted).toEqual({ ...entry, origin: 'duplicate painting' });
  expect(load(second).inputs).toEqual([accepted]);
  expect(load(second).painting).toBe('inputs/source.bin');
  expect(load(second).same_artwork).toEqual({
    reason: 'A second rig kind for the same synthetic painting.',
    at: testClock.iso(),
    projects: ['first'],
  });
  writeFileSync(join(second, 'inputs/other.bin'), 'different bytes');
  refused(second, ['add', 'inputs/other.bin', second, '--painting', '--origin', 'other', '--same-artwork-reason', reason], 'INPUT_PAINTING_EXISTS');
  refused(second, args, 'INPUT_PAINTING_EXISTS');
  inputCommand(['add', 'inputs/other.bin', second, '--origin', 'ordinary source']);
  expect(load(second).same_artwork).toEqual({ reason: 'A second rig kind for the same synthetic painting.', at: testClock.iso(), projects: ['first'] });
});

test('identical ordinary inputs across sibling projects remain accepted without an inferred painting', () => {
  const root = tempDir();
  const first = project(root, 'first');
  const second = project(root, 'second');
  writeFileSync(join(first, 'inputs/source.bin'), paintingPng);
  writeFileSync(join(second, 'inputs/source.bin'), paintingPng);
  inputCommand(['add', 'inputs/source.bin', first, '--painting', '--origin', 'synthetic']);
  register(second);
  expect(load(first).painting).toBe('inputs/source.bin');
  expect(load(second).painting).toBeUndefined();
  expect(load(second).same_artwork).toBeUndefined();
  expect(checkProject(second).refusals.filter(f => f.code.startsWith('INPUT_'))).toEqual([]);
});

test('public input CLI declares a normalized path to PNG bytes with a .bin suffix', () => {
  const dir = project();
  writeFileSync(join(dir, 'inputs/source.bin'), paintingPng);
  const result = cli(['input', 'add', './inputs/source.bin', '--painting', '--origin', 'synthetic'], dir, process.env as Record<string, string>);
  expect(result.stderr).toBe(''); expect(result.code).toBe(0);
  expect(load(dir).painting).toBe('inputs/source.bin');
  expect(checkProject(dir).refusals.filter(f => f.code.startsWith('INPUT_'))).toEqual([]);
});

test('shared checker rejects malformed or unregistered painting declarations and keeps undeclared old records valid', () => {
  const dir = project(); register(dir);
  const old = load(dir);
  expect(checkProject(dir, old).refusals.filter(f => f.code.startsWith('INPUT_'))).toEqual([]);
  for (const painting of [null, '', [], {}, ['inputs/source.bin'], 'inputs/missing.png', './inputs/source.bin']) {
    const record = { ...old, painting };
    const ctx: Pick<Ctx, 'dir' | 'project' | 'refusals' | 'warnings'> = { dir, project: record, refusals: [], warnings: [] };
    checkInputs(ctx);
    expect(ctx.refusals.map(f => [f.code, f.path])).toEqual([['INPUT_PAINTING_INVALID', 'painting']]);
    expect(checkProject(dir, record).refusals.map(f => f.code)).toContain('INPUT_PAINTING_INVALID');
  }
  writeFileSync(join(dir, 'project.json'), JSON.stringify({ ...old, painting: 'missing.png' }));
  writeFileSync(join(dir, 'inputs/other.bin'), 'other');
  refused(dir, ['add', 'inputs/other.bin', dir, '--origin', 'synthetic'], 'INPUT_PAINTING_INVALID');
});

test('declaring a painting preserves a pre-existing artwork reason on an undeclared record', () => {
  const root = tempDir(); const first = project(root, 'first'); const second = project(root, 'second');
  writeFileSync(join(first, 'inputs/source.bin'), paintingPng);
  writeFileSync(join(second, 'inputs/source.bin'), paintingPng);
  register(first);
  const oldReason = { reason: 'A retained historical reason.', at: INPUT_WRITER_SINCE, projects: ['first'] };
  const record = load(second); record.same_artwork = oldReason;
  writeFileSync(join(second, 'project.json'), JSON.stringify(record));
  const reason = join(root, 'reason.txt'); writeFileSync(reason, 'A different reason.');
  inputCommand(['add', 'inputs/source.bin', second, '--painting', '--origin', 'synthetic', '--same-artwork-reason', reason]);
  expect(load(second).painting).toBe('inputs/source.bin');
  expect(load(second).same_artwork).toEqual(oldReason);
});

test('#404 input painting declares an already-registered later input and keeps its record', () => {
  const dir = project();
  const first = register(dir);
  writeFileSync(join(dir, 'inputs/painting.bin'), paintingPng);
  inputCommand(['add', 'inputs/painting.bin', dir, '--origin', 'synthetic painting']);
  const before = load(dir);
  // The old route meets a duplicate and now names the declaring writer.
  refused(dir, ['add', 'inputs/painting.bin', dir, '--painting', '--origin', 'again'], 'INPUT_PATH_DUPLICATE');
  refused(dir, ['painting', 'inputs/unknown.bin', dir], 'INPUT_PAINTING_UNREGISTERED');
  const result = cli(['input', 'painting', './inputs/painting.bin', '--json'], dir, process.env as Record<string, string>);
  expect(result.stderr).toBe(''); expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual((before.inputs as JsonObject[])[1]);
  const after = load(dir);
  expect(after.painting).toBe('inputs/painting.bin');
  expect(after.inputs).toEqual([first, (before.inputs as JsonObject[])[1]]);
  delete after.painting; expect(after).toEqual(before);
  expect(checkProject(dir).refusals.filter(f => f.code.startsWith('INPUT_'))).toEqual([]);
  refused(dir, ['painting', 'inputs/source.bin', dir], 'INPUT_PAINTING_EXISTS');
  refused(dir, ['painting', 'inputs/painting.bin', dir], 'INPUT_PAINTING_EXISTS');
});

test('#404 input painting refuses changed bytes, legacy records and duplicate artwork byte-identically', () => {
  const root = tempDir();
  const first = project(root, 'first');
  const second = project(root, 'second');
  writeFileSync(join(first, 'inputs/source.bin'), paintingPng);
  writeFileSync(join(second, 'inputs/source.bin'), paintingPng);
  register(first);
  const entry = register(second);
  refused(second, ['painting', 'inputs/source.bin', second], 'INIT_ARTWORK_EXISTS');
  const reason = join(root, 'reason.txt');
  writeFileSync(reason, 'A second rig kind for the same synthetic painting.\n');
  const otherRoot = tempDir(); dirs.push(otherRoot);
  refused(second, ['painting', 'inputs/source.bin', second, '--projects-root', otherRoot, '--same-artwork-reason', reason], 'INIT_ARTWORK_USAGE', 2);
  const bytes = readFileSync(join(second, 'inputs/source.bin'));
  writeFileSync(join(second, 'inputs/source.bin'), 'changed');
  refused(second, ['painting', 'inputs/source.bin', second, '--same-artwork-reason', reason], 'INPUT_FILE_CHANGED');
  writeFileSync(join(second, 'inputs/source.bin'), bytes);
  const legacy = load(second);
  writeFileSync(join(second, 'project.json'), JSON.stringify({ ...legacy, inputs: [{ path: 'inputs/source.bin' }] }));
  refused(second, ['painting', 'inputs/source.bin', second, '--same-artwork-reason', reason], 'INPUT_WRITER_MISSING');
  writeFileSync(join(second, 'project.json'), JSON.stringify({ ...legacy, inputs: {} }));
  refused(second, ['painting', 'inputs/source.bin', second], 'INPUTS_INVALID');
  writeFileSync(join(second, 'project.json'), JSON.stringify(legacy));
  inputCommand(['painting', 'inputs/source.bin', second, '--same-artwork-reason', reason]);
  const declared = load(second);
  expect(declared.painting).toBe('inputs/source.bin');
  expect(declared.inputs).toEqual([entry]);
  expect(declared.same_artwork).toEqual({ reason: 'A second rig kind for the same synthetic painting.', at: testClock.iso(), projects: ['first'] });
  expect(existsSync(join(second, '.input.lock'))).toBe(false);
});
