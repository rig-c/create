import { expect, test } from 'bun:test';
import { existsSync, readFileSync, symlinkSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { checkProject as checkProjectAt } from '../src/check.ts';
import { RIG_BUILD_WRAPPER_PNGS_SINCE } from '../src/current.ts';
import { recordCommand } from '../src/record.ts';
import { type JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { tempDir, treeDigest } from './helpers.ts';
import {
  configBindings, NEXT, CONFIG, sha, read, rig,
  codes, write, producerOut, project, args, record,
  refused, plantDownstream, PAINTING, ENVIRONMENT, ALT_FULL, ALT_HEAD,
  buildLayoutV3Out, stampBuildWrapperPngs,
} from './record-rig-fixture.ts';

test('record rig binds reported PNGs relative to each manifest and detects an alternate leaf edit', () => {
  const dir = project();
  const { pngs } = stampBuildWrapperPngs(dir);
  expect(record(dir).exit).toBe(0);
  expect(rig(dir).built_from).toEqual(expect.arrayContaining(pngs));
  expect(codes(checkProject(dir).warnings, 'OUTPUT_STALE')).toBe(0);
  const leaf = pngs[2]!.path;
  const manifest = readFileSync(join(dir, ALT_HEAD));
  write(dir, leaf, 'changed after recording');
  expect(checkProject(dir).warnings.filter(f => f.code === 'OUTPUT_STALE')).toEqual([
    expect.objectContaining({ path: 'current.rig', message: expect.stringContaining(leaf) }),
  ]);
  expect(readFileSync(join(dir, ALT_HEAD))).toEqual(manifest);
});

test.each([
  ['changed PNG', 'RECORD_INPUT_CHANGED'],
  ['misordered roles', 'RECORD_RUN_INVALID'],
  ['PNG in the rig staging tree', 'RECORD_BUILT_FROM_INVALID'],
] as const)('record rig refuses %s before writing', (plant, code) => {
  const dir = project();
  const { path, stamped, pngs } = stampBuildWrapperPngs(dir);
  if (plant === 'changed PNG') {
    write(dir, pngs[0]!.path, 'changed since the build');
  } else if (plant === 'misordered roles') {
    stamped.wrapper_pngs.reverse();
  } else {
    const manifest = 'outputs/layers.json';
    const manifestBytes = '{}';
    write(dir, manifest, manifestBytes);
    const full = stamped.inputs.find(row => row.role === 'full')!;
    full.path = '../layers.json';
    full.sha256 = sha(manifestBytes);
    const staged = 'parts/face.png';
    stamped.wrapper_pngs[0]!.path = `rig.next/${staged}`;
    stamped.wrapper_pngs[0]!.sha256 = sha(readFileSync(join(dir, NEXT, staged)));
  }
  write(dir, path, JSON.stringify(stamped));
  const before = readFileSync(join(dir, 'project.json'));
  const staged = treeDigest(join(dir, NEXT));
  refused(() => record(dir), code);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  expect(treeDigest(join(dir, NEXT))).toEqual(staged);
  expect(existsSync(join(dir, 'outputs/rig'))).toBe(false);
});

test('record rig binds /3 build inputs and argv, and main, auxiliary, and alternate edits make dependents stale', () => {
  const dir = project();
  const { bindings, buildArgv } = buildLayoutV3Out(dir);
  expect(recordCommand(args(dir), Date.parse(RIG_BUILD_WRAPPER_PNGS_SINCE) - 1).exit).toBe(0);
  const node = rig(dir);
  expect(node.built_from).toEqual([
    ...bindings.map(({ path, sha256 }) => ({ path, sha256 })),
    ...configBindings(dir),
  ].sort((a, b) => a.path < b.path ? -1 : 1));
  const runPath = 'outputs/rig/build-run.json';
  const runSha = sha(readFileSync(join(dir, runPath)));
  expect(node.run).toEqual({ path: runPath, sha256: runSha });
  expect(node.rebuild).toEqual({ recorded: true, runs: [{ path: runPath, sha256: runSha, spec: 'rig-run/3', argv: buildArgv }] });

  plantDownstream(dir);
  const before = checkProject(dir);
  expect(codes(before.refusals, 'CURRENT_MALFORMED')).toBe(0);
  expect(codes(before.warnings, 'REBUILD_ARGS_UNRECORDED')).toBe(0);
  expect(codes(before.warnings, 'OUTPUT_STALE')).toBe(0);
  const installed = treeDigest(join(dir, 'outputs/rig'));
  for (const file of [PAINTING, ENVIRONMENT, ALT_FULL]) {
    const original = readFileSync(join(dir, file));
    write(dir, file, 'changed input');
    expect(checkProject(dir).warnings.filter(f => f.code === 'OUTPUT_STALE').map(f => f.path)).toEqual([
      'current.rig', 'current.motion', 'current.direction',
    ]);
    write(dir, file, original);
    expect(codes(checkProject(dir).warnings, 'OUTPUT_STALE')).toBe(0);
  }
  expect(treeDigest(join(dir, 'outputs/rig'))).toEqual(installed);
});

test('record rig refuses a new unstamped wrapper build even when the installed rig has the same refusal', () => {
  const dir = project();
  const cutoff = Date.parse(RIG_BUILD_WRAPPER_PNGS_SINCE);
  const now = cutoff + 1;
  const code = 'RIG_BUILD_WRAPPER_PNGS_UNBOUND';
  buildLayoutV3Out(dir);
  expect(recordCommand(args(dir), cutoff - 1).exit).toBe(0);

  // Date the disposable installed record at the cutoff to exercise a carried refusal.
  const planted = read(dir);
  ((planted.current as JsonObject).rig as JsonObject).at = new Date(cutoff).toISOString();
  write(dir, 'project.json', JSON.stringify(planted));
  const gate = expect.objectContaining({ code, path: 'current.rig.run' });
  expect(checkProjectAt(dir, undefined, { now }).refusals).toContainEqual(gate);

  producerOut(dir);
  buildLayoutV3Out(dir);
  const projectBytes = readFileSync(join(dir, 'project.json'));
  const installed = treeDigest(join(dir, 'outputs/rig'));
  const staged = treeDigest(join(dir, NEXT));
  refused(() => recordCommand(args(dir), now), code);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(projectBytes);
  expect(treeDigest(join(dir, 'outputs/rig'))).toEqual(installed);
  expect(treeDigest(join(dir, NEXT))).toEqual(staged);
});

test.each([
  ['project escape', undefined, 'RECORD_INPUT_CHANGED'],
  ['installed rig output', '../rig/rig.json', 'RECORD_BUILT_FROM_INVALID'],
  ['reserved rig.next output', '../rig.next/rig/rig.json', 'RECORD_BUILT_FROM_INVALID'],
  ['staging tree being renamed', 'rig/rig.json', 'RECORD_BUILT_FROM_INVALID'],
  ['See-through directory', '../parts/sources/full', 'RECORD_INPUT_CHANGED'],
  ['symlinked input', '../../inputs/painting-link.png', 'RECORD_INPUT_CHANGED'],
  ['painting changed after build', `../../${PAINTING}`, 'RECORD_INPUT_CHANGED'],
  ['environment changed after build', undefined, 'RECORD_INPUT_CHANGED'],
] as const)('record rig refuses a /3 input naming %s before any rename', (label, inputPath, code) => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  const alternate = 'outputs/rig.work';
  producerOut(dir);
  producerOut(dir, alternate);
  const { run, path } = buildLayoutV3Out(dir, alternate);
  const input = label === 'See-through directory' ? run.inputs[1]! : run.inputs[0]!;
  if (inputPath !== undefined) input.path = inputPath;
  switch (label) {
    case 'project escape': {
      const outside = tempDir('rig-create-escape-');
      write(outside, 'outside.png', readFileSync(join(dir, PAINTING)));
      input.path = relative(join(dir, alternate), join(outside, 'outside.png')).split(sep).join('/');
      break;
    }
    case 'installed rig output':
      input.sha256 = sha(readFileSync(join(dir, 'outputs/rig/rig.json')));
      break;
    case 'reserved rig.next output':
      write(dir, `${NEXT}/rig/rig.json`, readFileSync(join(dir, alternate, 'rig/rig.json')));
      input.sha256 = sha(readFileSync(join(dir, NEXT, 'rig/rig.json')));
      break;
    case 'staging tree being renamed':
      input.sha256 = sha(readFileSync(join(dir, alternate, 'rig/rig.json')));
      break;
    case 'symlinked input':
      symlinkSync('painting.png', join(dir, 'inputs/painting-link.png'));
      break;
    case 'painting changed after build':
      write(dir, PAINTING, 'repainted');
      break;
    case 'environment changed after build':
      write(dir, ENVIRONMENT, '{}\n');
      break;
  }
  write(dir, path, JSON.stringify(run));
  const recordBytes = readFileSync(join(dir, 'project.json'));
  const installed = treeDigest(join(dir, 'outputs/rig'));
  const staged = treeDigest(join(dir, alternate));
  refused(() => recordCommand(['rig', dir, '--from', alternate, '--config', CONFIG], testClock.now()), code);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(recordBytes);
  expect(treeDigest(join(dir, 'outputs/rig'))).toEqual(installed);
  expect(treeDigest(join(dir, alternate))).toEqual(staged);
});
