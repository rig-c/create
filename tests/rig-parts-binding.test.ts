import { expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { isObject } from '../src/check.ts';
import { recordCommand } from '../src/record.ts';
import { partsReplacementApi } from '../src/record-replacement.ts';
import { Refusal } from '../src/refusal.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { tempDir } from './helpers.ts';

const from = 'outputs/rig.next';
const config = 'specs/rig/config.json';

function project(): string {
  const dir = tempDir('rig-parts-input-');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  cpSync(join(dir, 'outputs/rig'), join(dir, from), { recursive: true });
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

test.skipIf(registryWithoutDigest)('producer Parts digests add a current parts edge to a new split rig', () => {
  const dir = project();
  const basis = partsReplacementApi().replacementTreeDigest(join(dir, 'outputs/parts/rig'));
  stamp(dir, basis, basis);
  const current = (JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as { current: { parts: JsonObject } }).current;
  const rig = record(dir);
  expect(rig.built_from).toContainEqual({ path: 'outputs/parts', sha256: current.parts.files_sha256 });
  expect(checkProject(dir).warnings.some(finding => finding.code === 'OUTPUT_STALE' && finding.path === 'current.rig')).toBe(false);
  writeFileSync(join(dir, 'outputs/parts/rig/parts.json'), '{}\n');
  expect(checkProject(dir).warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
});
