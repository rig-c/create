import { afterEach, expect, test } from 'bun:test';
import { encodePng } from '@rig-c/core/plate';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nextProject } from '../src/next.ts';
import { INPUT_PAINTING_BORDER_SINCE } from '../src/painting-opacity.ts';
import { checkProject, testClock } from './clock.ts';
import { dispatchCli } from './dispatch-cli.ts';
import { cli, gitEnv, tempDir } from './helpers.ts';

const warning = 'INPUT_PAINTING_BORDER_TRANSPARENT';
const refusal = 'INPUT_PAINTING_BORDER_NOT_OPAQUE';
const nonPngRefusal = 'INPUT_PAINTING_NOT_PNG';
const namedWarn = new RegExp(`\\bWARN\\s+\\[?${warning}\\b`);
const painting = 'inputs/painting.png';
const origin = 'Synthetic original painting';
const cutoff = Date.parse(INPUT_PAINTING_BORDER_SINCE);
const beforeCutoff = cutoff - 1;

afterEach(() => testClock.reset());

function paintingPng(translucentPixel?: number): Buffer<ArrayBuffer> {
  const rgba = new Uint8Array(4 * 4 * 4).fill(255);
  if (translucentPixel !== undefined) rgba[translucentPixel * 4 + 3] = 254;
  return Buffer.from(encodePng(4, 4, rgba));
}

function inputEntry(bytes: Buffer, path = painting) {
  return { path, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length,
    origin, at: testClock.iso() };
}

function expectBorderWarningOnRead(dir: string) {
  for (const report of [checkProject(dir), nextProject(dir, testClock.now())]) {
    expect(report.refusals).not.toContainEqual(expect.objectContaining({ path: 'painting' }));
    expect(report.warnings).toContainEqual(expect.objectContaining({ code: warning, path: 'painting' }));
  }
}

const cases = [
  { label: 'one partially transparent non-corner border pixel before the cutoff', bytes: paintingPng(13), warns: true },
  { label: 'interior translucency only', bytes: paintingPng(5), warns: false },
  { label: 'fully opaque PNG', bytes: paintingPng(), warns: false },
  { label: 'unreadable PNG', bytes: paintingPng().subarray(0, 8), warns: false },
  { label: '#1561 a PNG with no extension', bytes: paintingPng(), warns: false, name: 'flattened artwork' },
];

for (const { label, bytes, warns, name = 'painting.png' } of cases) {
  const path = `inputs/${name}`;
  test(`#1356 init --painting preserves its output and record with ${label}`, () => {
    testClock.set(warns ? beforeCutoff : cutoff);
    const root = tempDir();
    const dir = join(root, 'project');
    const incoming = join(root, name);
    writeFileSync(incoming, bytes);
    const result = cli(['init', dir, '--no-install', '--painting', incoming, '--origin', origin], root, gitEnv());
    expect(result.code).toBe(0);
    if (warns) expect(result.stderr).toMatch(namedWarn);
    else expect(result.stderr).toBe('');
    expect(result.stdout).toContain(`${path} is registered; start the parts stage:`);
    expect(result.stdout).not.toContain(warning);
    const record = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
    expect(record.painting).toBe(path);
    expect(record.inputs).toEqual([inputEntry(bytes, path)]);
    expect(readFileSync(incoming)).toEqual(bytes);
    expect(readFileSync(join(dir, path))).toEqual(bytes);
    if (warns) {
      testClock.set(cutoff);
      expectBorderWarningOnRead(dir);
    }
  });

  test(`#1356 input add --painting preserves its JSON and exit with ${label}`, () => {
    testClock.set(warns ? beforeCutoff : cutoff);
    const root = tempDir();
    const dir = join(root, 'project');
    const env = gitEnv({ name: 'Test User', email: 'test@example.com' });
    expect(dispatchCli(['init', dir, '--no-install'], root, testClock.now(), env).code).toBe(0);
    writeFileSync(join(dir, path), bytes);
    const result = cli(['input', 'add', path, '--painting', '--origin', origin, '--json'], dir, env);
    expect(result.code).toBe(0);
    if (warns) expect(result.stderr).toMatch(namedWarn);
    else expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual(inputEntry(bytes, path));
    const record = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
    expect(record.painting).toBe(path);
    expect(record.inputs).toEqual([inputEntry(bytes, path)]);
    expect(readFileSync(join(dir, path))).toEqual(bytes);
    if (warns) {
      testClock.set(cutoff);
      expectBorderWarningOnRead(dir);
    }
  });
}

// A one-pixel RGB PSD with no layer and mask section and raw planar pixels.
const psd = Buffer.from([
  '38425053', '0001', '000000000000', '0003', '00000001', '00000001', '0008', '0003',
  '00000000', '00000000', '00000000', '0000', 'ff0000',
].join(''), 'hex');

test.each([
  ['PSD with a PSD suffix', 'authored.psd', psd],
  ['PSD with a PNG suffix', 'painting.png', psd],
  ['unrecognized bytes with a PNG suffix', 'painting.png', Buffer.from('synthetic painting')],
] as const)('#1561 init --painting refuses %s before creating the target', (_label, name, bytes) => {
  testClock.set(cutoff);
  const root = tempDir();
  const dir = join(root, 'project');
  const incoming = join(root, name);
  writeFileSync(incoming, bytes);
  const result = cli(['init', dir, '--no-install', '--painting', incoming, '--origin', origin], root, gitEnv());
  expect(result).toMatchObject({ code: 1, stdout: '' });
  expect(result.stderr).toContain(`${nonPngRefusal}: painting:`);
  expect(result.stderr).toMatch(/register a flattened PNG as the painting.*register the PSD as the layered input/i);
  expect(existsSync(dir)).toBe(false);
  expect(readFileSync(incoming)).toEqual(bytes);
});

test('#1561 the painting writers refuse PSD bytes that ordinary input add registers', () => {
  testClock.set(cutoff);
  const root = tempDir();
  const dir = join(root, 'project');
  const env = gitEnv();
  const path = 'inputs/authored.psd';
  expect(dispatchCli(['init', dir, '--no-install'], root, testClock.now(), env).code).toBe(0);
  writeFileSync(join(dir, path), psd);
  const project = join(dir, 'project.json');
  const expectRefusal = (args: string[], before: Buffer<ArrayBuffer>): void => {
    const result = cli(['input', ...args, '--json'], dir, env);
    expect(result).toMatchObject({ code: 1, stdout: '' });
    expect(result.stderr).toContain(`${nonPngRefusal}: painting:`);
    expect(result.stderr).toMatch(/register a flattened PNG as the painting.*register the PSD as the layered input/i);
    expect(readFileSync(project)).toEqual(before);
    expect(readFileSync(join(dir, path))).toEqual(psd);
    expect(existsSync(join(dir, '.input.lock'))).toBe(false);
    expect(existsSync(join(dir, '.rig-create-job-write.lock'))).toBe(false);
  };

  expectRefusal(['add', path, '--painting', '--origin', origin], readFileSync(project));
  const entry = inputEntry(psd, path);
  const added = cli(['input', 'add', path, '--origin', origin, '--json'], dir, env);
  expect(added).toMatchObject({ code: 0, stderr: '' });
  expect(JSON.parse(added.stdout)).toEqual(entry);
  const registered = readFileSync(project);
  const record = JSON.parse(registered.toString('utf8'));
  expect(record.inputs).toEqual([entry]);
  expect(record.painting).toBeUndefined();
  expectRefusal(['painting', path], registered);
});

test('#1389 init --painting refuses at the cutoff before creating the target', () => {
  testClock.set(cutoff);
  const root = tempDir();
  const dir = join(root, 'project');
  const incoming = join(root, 'painting.png');
  const bytes = paintingPng(13);
  writeFileSync(incoming, bytes);
  const result = cli(['init', dir, '--no-install', '--painting', incoming, '--origin', origin], root, gitEnv());
  expect(result).toMatchObject({ code: 1, stdout: '' });
  expect(result.stderr).toContain(`${refusal}: painting:`);
  expect(result.stderr).toMatch(/flatten a copy onto a plain light background.*then register/i);
  expect(existsSync(dir)).toBe(false);
  expect(readFileSync(incoming)).toEqual(bytes);
});

test('#1389 input add --painting refuses at the cutoff without changing project.json', () => {
  testClock.set(beforeCutoff);
  const root = tempDir();
  const dir = join(root, 'project');
  const env = gitEnv();
  expect(dispatchCli(['init', dir, '--no-install'], root, testClock.now(), env).code).toBe(0);
  const bytes = paintingPng(13);
  writeFileSync(join(dir, painting), bytes);
  const project = join(dir, 'project.json');
  const before = readFileSync(project);
  testClock.set(cutoff);
  const result = cli(['input', 'add', painting, '--painting', '--origin', origin, '--json'], dir, env);
  expect(result).toMatchObject({ code: 1, stdout: '' });
  expect(result.stderr).toContain(`${refusal}: painting:`);
  expect(result.stderr).toMatch(/flatten a copy onto a plain light background.*then register/i);
  expect(readFileSync(project)).toEqual(before);
  expect(readFileSync(join(dir, painting))).toEqual(bytes);
  expect(existsSync(join(dir, '.input.lock'))).toBe(false);
});

test('#1356 input add --painting keeps the legacy plain success line', () => {
  testClock.set(beforeCutoff);
  const root = tempDir();
  const dir = join(root, 'project');
  const env = gitEnv({ name: 'Test User', email: 'test@example.com' });
  expect(dispatchCli(['init', dir, '--no-install'], root, testClock.now(), env).code).toBe(0);
  const bytes = paintingPng(13);
  writeFileSync(join(dir, painting), bytes);
  const result = cli(['input', 'add', painting, '--painting', '--origin', origin], dir, env);
  expect(result).toEqual({ code: 0, stdout: `input: recorded '${painting}' (${bytes.length} bytes)\n`,
    stderr: expect.stringMatching(namedWarn) });
});

for (const { label, at } of [
  { label: 'registration at the cutoff', at: new Date(cutoff).toISOString() },
  { label: 'missing registration date', at: undefined },
  { label: 'unreadable registration date', at: 'not a date' },
]) {
  test(`#1389 input painting refuses at the cutoff with ${label} while readers still warn on a stored declaration`, () => {
    testClock.set(cutoff);
    const root = tempDir();
    const dir = join(root, 'project');
    const env = gitEnv({ name: 'Test User', email: 'test@example.com' });
    expect(dispatchCli(['init', dir, '--no-install'], root, testClock.now(), env).code).toBe(0);
    const bytes = paintingPng(13);
    const source = join(dir, painting);
    writeFileSync(source, bytes);
    const added = dispatchCli(['input', 'add', painting, '--origin', origin, '--json'], dir, testClock.now(), env);
    expect(added).toMatchObject({ code: 0, stderr: '' });
    const entry = inputEntry(bytes);
    expect(JSON.parse(added.stdout)).toEqual(entry);
    const project = join(dir, 'project.json');
    const record = JSON.parse(readFileSync(project, 'utf8'));
    expect(record.painting).toBeUndefined();
    expect(record.inputs).toEqual([entry]);
    if (at !== entry.at) writeFileSync(project, JSON.stringify({ ...record, inputs: [{ ...entry, at }] }));
    const before = readFileSync(project);

    const result = cli(['input', 'painting', painting, '--json'], dir, env);
    expect(result).toMatchObject({ code: 1, stdout: '' });
    expect(result.stderr).toContain(`${refusal}: painting:`);
    expect(result.stderr).toMatch(/flatten a copy onto a plain light background.*then register/i);
    expect(result.stderr).not.toContain('input painting');
    expect(readFileSync(project)).toEqual(before);
    expect(readFileSync(source)).toEqual(bytes);
    expect(existsSync(join(dir, '.input.lock'))).toBe(false);
    expect(existsSync(join(dir, '.rig-create-job-write.lock'))).toBe(false);

    // Seed a stored declaration from before the writer rule changed.
    writeFileSync(project, JSON.stringify({ ...record, inputs: [{ ...entry, at }], painting }));
    expectBorderWarningOnRead(dir);
  });
}

for (const { label, declaredAt } of [
  { label: 'before the cutoff', declaredAt: beforeCutoff },
  { label: 'after the cutoff', declaredAt: cutoff + 1 },
]) {
  test(`#1389 input painting keeps the warning for a pre-cutoff registration declared ${label}`, () => {
    testClock.set(beforeCutoff);
    const root = tempDir();
    const dir = join(root, 'project');
    const env = gitEnv({ name: 'Test User', email: 'test@example.com' });
    expect(dispatchCli(['init', dir, '--no-install'], root, testClock.now(), env).code).toBe(0);
    const bytes = paintingPng(13);
    writeFileSync(join(dir, painting), bytes);
    expect(dispatchCli(['input', 'add', painting, '--origin', origin, '--json'], dir, testClock.now(), env))
      .toMatchObject({ code: 0, stderr: '' });
    const project = join(dir, 'project.json');
    const before = JSON.parse(readFileSync(project, 'utf8'));
    expect(before.painting).toBeUndefined();
    const entry = inputEntry(bytes);

    testClock.set(declaredAt);
    const result = cli(['input', 'painting', painting, '--json'], dir, env);
    expect(result.code).toBe(0);
    expect(result.stderr).toMatch(namedWarn);
    expect(JSON.parse(result.stdout)).toEqual(entry);
    expect(JSON.parse(readFileSync(project, 'utf8'))).toEqual({ ...before, painting });
    expect(readFileSync(join(dir, painting))).toEqual(bytes);
    expectBorderWarningOnRead(dir);
  });
}
