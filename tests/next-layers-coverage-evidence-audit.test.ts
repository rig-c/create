import { expect, test } from 'bun:test';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { currentBuildMove } from '../src/next-layers-parts.ts';
import { currentPartsAdvanceMove, partsDraftEvidenceMoves, retouchPathExists } from '../src/next-parts-evidence.ts';
import { plannedRigPhysicsFinding } from '../src/current-coverage.ts';
import { outputSetHash, treeFiles } from '../src/current.ts';
import { obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { explicitProject, read, reportPath, reportWithCount, unavailable } from './planned-rig-physics-fixture.ts';

for (const kind of ['directory', 'escape', 'dangling']) {
  test(`assembly does not recommend a ${kind} layers manifest`, () => {
    const dir = tempDir();
    const path = join(dir, 'inputs/layers/layers.json');
    mkdirSync(join(dir, 'inputs/layers'), { recursive: true });
    if (kind === 'directory') mkdirSync(path);
    else {
      const outside = join(tempDir(), 'layers.json');
      if (kind === 'escape') writeFileSync(outside, '{}');
      symlinkSync(outside, path);
    }
    const move = currentBuildMove(dir, {}, 'parts', 0);
    expect(move.command).toBeNull();
    expect(move.act).toContain('DERIVED_LAYERS_SOURCE_MISMATCH');
  });
}

test('missing layers still offer preparation and occupied staging stays protected', () => {
  const dir = tempDir();
  expect(currentBuildMove(dir, {}, 'parts', 0).command).toContain('<full-layers>');
  mkdirSync(join(dir, 'outputs'));
  symlinkSync('gone', join(dir, 'outputs/parts.next'));
  expect(retouchPathExists(dir, 'outputs/parts.next')).toBe(true);
  expect(currentBuildMove(dir, {}, 'parts', 0).command).toBeNull();
});

test('a dangling report link is not a fresh diff destination', () => {
  const dir = tempDir();
  mkdirSync(join(dir, 'evidence'));
  const path = 'evidence/diff-components.json';
  symlinkSync(join(tempDir(), 'missing'), join(dir, path));
  const { moves } = partsDraftEvidenceMoves(dir, {
    drafts: [{ id: 'one', parts: { path: 'parts' } }], inputs: [{ path: 'painting.png' }],
  }, 'parts', 0);
  const move = moves.find(row => row.awaits === path);
  expect(move?.command).toBeNull();
  expect(move?.act).toContain('DIFF_MAP_REPORT');
});

test('a non-directory evidence root stops destination selection', () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'evidence'), '');
  const result = Bun.spawnSync([process.execPath, '-e',
    `import {currentPartsAdvanceMove} from './src/next-parts-evidence.ts'; console.log(JSON.stringify(currentPartsAdvanceMove(${JSON.stringify(dir)}, {}, 0)))`],
    { timeout: 3000 });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain('PARTS_CHECK_UNREAD');
  expect(currentPartsAdvanceMove(tempDir(), {}, 0)?.command).toContain('check-parts');
});

function physics(bytes: Buffer, dir: string) {
  writeFileSync(join(dir, reportPath), bytes);
  const project = read(dir);
  const rig = obj(obj(project.current).rig);
  const files = treeFiles(dir, 'outputs/rig');
  rig.files = files;
  rig.files_sha256 = outputSetHash(files);
  return plannedRigPhysicsFinding(dir, project, { record: { physics_required: true } }, true);
}

test('packed count rejects nested escaped duplicate keys', () => {
  const dir = explicitProject(() => {});
  const good = reportWithCount(dir, 2);
  expect(physics(Buffer.from(good), dir)).toBeUndefined();
  const duplicate = good.replace('"physicsConstraints":2', '"physics\\u0043onstraints":0,"physicsConstraints":2');
  expect(physics(Buffer.from(duplicate), dir)?.code).toBe(unavailable);
});

test('packed count rejects malformed UTF-8 in a report path', () => {
  const dir = explicitProject(() => {});
  const good = reportWithCount(dir, 2);
  const bytes = Buffer.concat([Buffer.from('{"path":"'), Buffer.from([255]), Buffer.from('",' + good.slice(1))]);
  expect(physics(bytes, dir)?.code).toBe(unavailable);
});

test('packed count requires an integer even with shadowed object keys', () => {
  const dir = explicitProject(() => {});
  const good = reportWithCount(dir, 2);
  const shadow = '{"__proto__":{},"constructor":0,"toString":null,' + good.slice(1);
  expect(physics(Buffer.from(shadow), dir)).toBeUndefined();
  for (const token of ['NaN', '1e999', '-1e999', '[2]', '"2"', '""', '" "', 'null', '{}']) {
    const bad = shadow.replace('"physicsConstraints":2', '"physicsConstraints":' + token);
    expect(physics(Buffer.from(bad), dir)?.code).toBe(unavailable);
  }
});
