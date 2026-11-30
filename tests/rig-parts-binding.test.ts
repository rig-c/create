import { expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { isObject } from '../src/check.ts';
import { recordCommand } from '../src/record.ts';
import { partsReplacementApi } from '../src/record-replacement.ts';
import { Refusal } from '../src/refusal.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { tempDir, unstampPartsInput } from './helpers.ts';

const from = 'outputs/rig.next';
const config = 'specs/rig/config.json';
const partsDir = 'outputs/parts/rig';
const requirements = 'specs/rig/interview-requirements.json';

function project({ staged = true } = {}): string {
  const dir = tempDir('rig-parts-input-');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  if (staged) cpSync(join(dir, 'outputs/rig'), join(dir, from), { recursive: true });
  // The example's rig carries a Parts 2.69.0 stamp; each test adds the stamp it needs.
  if (staged) unstampPartsInput(join(dir, from));
  return dir;
}

function stamp(dir: string, rig: string, check: string): void {
  for (const { receipt, path, sha256 } of [
    { receipt: 'run.json', path: '../parts/rig', sha256: rig },
    { receipt: 'check/check-run.json', path: '../../parts/rig', sha256: check },
  ]) {
    const file = join(dir, from, receipt);
    const raw = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
    writeFileSync(file, JSON.stringify({ ...raw, parts_input: { path, sha256 } }));
  }
}

function record(dir: string): JsonObject {
  return JSON.parse(recordCommand(['rig', dir, '--from', from, '--config', config, '--json'], testClock.now()).stdout) as JsonObject;
}

test('a legacy split rig receipt without parts_input remains recordable', () => {
  const dir = project();
  const before = checkProject(dir);
  expect(record(dir).built_from).toEqual([
    { path: config, sha256: expect.any(String) },
    { path: 'specs/rig/interview-requirements.json', sha256: expect.any(String) },
  ]);
  expect(checkProject(dir).refusals).toEqual(before.refusals);
});

test('split rig and check stamps for different Parts inputs refuse before writing', () => {
  const dir = project();
  const before = readFileSync(join(dir, 'project.json'));
  stamp(dir, '1'.repeat(64), '2'.repeat(64));
  try {
    record(dir);
    throw new Error('expected record rig to refuse');
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    expect(error.code).toBe('RECORD_INPUT_CHANGED');
  }
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
});

const load = createRequire(import.meta.url);
const partsPackage = JSON.parse(readFileSync(load.resolve('@rig-c/parts/package.json'), 'utf8')) as JsonObject;
const registryWithoutDigest = partsPackage.version === '2.68.0'
  && !(isObject(partsPackage.exports) && Object.hasOwn(partsPackage.exports, './replace-parts'));

function produceSplitRig(dir: string): string {
  const source = 'inputs/painting.png';
  const basis = partsReplacementApi().replacementTreeDigest(join(dir, partsDir));
  for (const args of [
    ['rig', '--config', config, '--parts', partsDir, '--out', from],
    ['check', '--rig', from, '--parts', partsDir, '--source', source, '--requirements', requirements,
      '--out', `${from}/check`, '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes'],
  ]) {
    const result = Bun.spawnSync([process.execPath, load.resolve('@rig-c/parts/cli.ts'), ...args], {
      cwd: dir, env: { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH }, stdout: 'pipe', stderr: 'pipe',
    });
    expect(result.exitCode, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`).toBe(0);
  }
  for (const [file, spec, path] of [
    ['run.json', 'rig-run/1', '../parts/rig'],
    ['check/check-run.json', 'rig-run/2', '../../parts/rig'],
  ]) {
    const stamp = JSON.parse(readFileSync(join(dir, from, file!), 'utf8')) as JsonObject;
    expect(stamp).toMatchObject({ spec, parts_input: { path, sha256: basis } });
  }
  return basis;
}

test.skipIf(registryWithoutDigest)('producer Parts digests add a current parts edge to a new split rig', () => {
  const dir = project({ staged: false });
  produceSplitRig(dir);
  const current = (JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as { current: { parts: JsonObject } }).current;
  const rig = record(dir);
  expect(rig.built_from).toContainEqual({ path: 'outputs/parts', sha256: current.parts.files_sha256 });
  expect(checkProject(dir).warnings.some(finding => finding.code === 'OUTPUT_STALE' && finding.path === 'current.rig')).toBe(false);
  writeFileSync(join(dir, 'outputs/parts/rig/parts.json'), '{}\n');
  expect(checkProject(dir).warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
}, 30_000);

test.skipIf(registryWithoutDigest)('matching producer stamps refuse when the recorded Parts tree digest has changed', () => {
  const dir = project({ staged: false });
  const basis = produceSplitRig(dir);
  const projectFile = join(dir, 'project.json');
  const before = readFileSync(projectFile);
  writeFileSync(join(dir, partsDir, 'changed-after-check.txt'), 'Changed after the producer stamps.\n');
  const changed = partsReplacementApi().replacementTreeDigest(join(dir, partsDir));
  expect(changed).not.toBe(basis);
  expect(() => record(dir)).toThrow(expect.objectContaining({
    code: 'RECORD_INPUT_CHANGED',
    message: expect.stringContaining(`the Parts tree now hashes to ${changed}, expected ${basis}`),
  }));
  expect(readFileSync(projectFile)).toEqual(before);
}, 30_000);
