import { expect, test } from 'bun:test';
import { encodePng } from '@rig-c/core/plate';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { testClock } from './clock.ts';
import { cli, gitEnv, tempDir } from './helpers.ts';

const warning = 'INPUT_PAINTING_BORDER_TRANSPARENT';
const namedWarn = new RegExp(`\\bWARN\\s+\\[?${warning}\\b`);
const painting = 'inputs/painting.png';
const origin = 'Synthetic original painting';

function paintingPng(translucentPixel?: number): Buffer<ArrayBuffer> {
  const rgba = new Uint8Array(4 * 4 * 4).fill(255);
  if (translucentPixel !== undefined) rgba[translucentPixel * 4 + 3] = 254;
  return Buffer.from(encodePng(4, 4, rgba));
}

function inputEntry(bytes: Buffer) {
  return { path: painting, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length,
    origin, at: testClock.iso() };
}

const cases = [
  { label: 'one partially transparent non-corner border pixel', bytes: paintingPng(13), warns: true },
  { label: 'interior translucency only', bytes: paintingPng(5), warns: false },
  { label: 'fully opaque PNG', bytes: paintingPng(), warns: false },
  { label: 'unreadable PNG', bytes: paintingPng().subarray(0, 8), warns: false },
];

for (const { label, bytes, warns } of cases) {
  test(`#1356 init --painting preserves its output and record with ${label}`, () => {
    const root = tempDir();
    const dir = join(root, 'project');
    const incoming = join(root, 'painting.png');
    writeFileSync(incoming, bytes);
    const result = cli(['init', dir, '--no-install', '--painting', incoming, '--origin', origin], root, gitEnv());
    expect(result.code).toBe(0);
    if (warns) expect(result.stderr).toMatch(namedWarn);
    else expect(result.stderr).toBe('');
    expect(result.stdout).toContain(`${painting} is registered; start the parts stage:`);
    expect(result.stdout).not.toContain(warning);
    const record = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
    expect(record.painting).toBe(painting);
    expect(record.inputs).toEqual([inputEntry(bytes)]);
    expect(readFileSync(incoming)).toEqual(bytes);
    expect(readFileSync(join(dir, painting))).toEqual(bytes);
  });

  test(`#1356 input add --painting preserves its JSON and exit with ${label}`, () => {
    const root = tempDir();
    const dir = join(root, 'project');
    const env = gitEnv({ name: 'Test User', email: 'test@example.com' });
    expect(cli(['init', dir, '--no-install'], root, env).code).toBe(0);
    writeFileSync(join(dir, painting), bytes);
    const result = cli(['input', 'add', painting, '--painting', '--origin', origin, '--json'], dir, env);
    expect(result.code).toBe(0);
    if (warns) expect(result.stderr).toMatch(namedWarn);
    else expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual(inputEntry(bytes));
    const record = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
    expect(record.painting).toBe(painting);
    expect(record.inputs).toEqual([inputEntry(bytes)]);
    expect(readFileSync(join(dir, painting))).toEqual(bytes);
  });
}

test('#1356 input add --painting keeps the legacy plain success line', () => {
  const root = tempDir();
  const dir = join(root, 'project');
  const env = gitEnv({ name: 'Test User', email: 'test@example.com' });
  expect(cli(['init', dir, '--no-install'], root, env).code).toBe(0);
  const bytes = paintingPng(13);
  writeFileSync(join(dir, painting), bytes);
  const result = cli(['input', 'add', painting, '--painting', '--origin', origin], dir, env);
  expect(result).toEqual({ code: 0, stdout: `input: recorded '${painting}' (${bytes.length} bytes)\n`,
    stderr: expect.stringMatching(namedWarn) });
});

test('#1356 input painting warns on declaration and preserves the existing input row', () => {
  const root = tempDir();
  const dir = join(root, 'project');
  const env = gitEnv({ name: 'Test User', email: 'test@example.com' });
  expect(cli(['init', dir, '--no-install'], root, env).code).toBe(0);
  const bytes = paintingPng(13);
  writeFileSync(join(dir, painting), bytes);
  expect(cli(['input', 'add', painting, '--origin', origin, '--json'], dir, env))
    .toMatchObject({ code: 0, stderr: '' });
  const project = join(dir, 'project.json');
  const before = JSON.parse(readFileSync(project, 'utf8'));
  expect(before.painting).toBeUndefined();
  const result = cli(['input', 'painting', painting, '--json'], dir, env);
  expect(result.code).toBe(0);
  expect(result.stderr).toMatch(namedWarn);
  expect(JSON.parse(result.stdout)).toEqual(inputEntry(bytes));
  expect(JSON.parse(readFileSync(project, 'utf8'))).toEqual({ ...before, painting });
  expect(readFileSync(join(dir, painting))).toEqual(bytes);
});
