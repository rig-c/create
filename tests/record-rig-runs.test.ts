import { expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRunRecordFile, treeFiles } from '../src/current.ts';
import { type JsonObject } from '../src/templates.ts';
import { checkProject } from './clock.ts';
import { treeDigest } from './helpers.ts';
import {
  PRODUCER, NEXT, CONFIG, sha, rig, codes,
  write, producerOut, project, record, configBindings, refused,
  plantV2RunRecords, buildLayoutOut,
} from './record-rig-fixture.ts';

test('record rig reads rig-run/2 and rigc-run/2 argv, binds each run by sha256, and retires REBUILD_ARGS_UNRECORDED', () => {
  const dir = project();
  write(dir, 'specs/rig/wind.json', '{"steps":[{"t":0,"wind":[1,0]}]}\n');
  const { checkArgv, renderArgv } = plantV2RunRecords(dir, { envPath: 'specs/rig/wind.json' });
  expect(record(dir).exit).toBe(0);

  const node = rig(dir);
  const checkRunSha = sha(readFileSync(join(dir, 'outputs/rig/check/check-run.json')));
  const renderRunSha = sha(readFileSync(join(dir, 'outputs/rig/idle/render-run.json')));
  expect(node.rebuild).toEqual({
    recorded: true,
    runs: [
      { path: 'outputs/rig/check/check-run.json', sha256: checkRunSha, spec: 'rig-run/2', argv: checkArgv },
      { path: 'outputs/rig/idle/render-run.json', sha256: renderRunSha, spec: 'rigc-run/2', argv: renderArgv },
    ],
  });
  expect(node.built_from).toEqual([
    ...configBindings(dir),
    { path: 'specs/rig/wind.json', sha256: sha(readFileSync(join(dir, 'specs/rig/wind.json'))) },
  ]);

  const report = checkProject(dir);
  expect(codes(report.refusals, 'CURRENT_MALFORMED')).toBe(0);
  expect(codes(report.warnings, 'REBUILD_ARGS_UNRECORDED')).toBe(0);
  expect(codes(report.warnings, 'OUTPUT_STALE')).toBe(0);

  // Changing the render's external environment schedule marks current.rig stale.
  write(dir, 'specs/rig/wind.json', '{"steps":[{"t":0,"wind":[2,0]}]}\n');
  expect(checkProject(dir).warnings.filter(f => f.code === 'OUTPUT_STALE').map(f => f.path)).toEqual(['current.rig']);
});

test('record rig accepts build-run.json (rig-run/2 build) as the primary Parts run record', () => {
  const dir = project();
  rmSync(join(dir, NEXT, 'run.json'));
  const allOutputs = treeFiles(dir, NEXT, '')
    .map(f => ({ path: f.path.slice(1), sha256: f.sha256 }))
    .filter(f => !isRunRecordFile(f.path));
  const buildArgv = ['build', '--config', `../../${CONFIG}`, '--source', '../../inputs/painting.png', '--full', '../../layers/full', '--out', '.'];
  write(dir, `${NEXT}/build-run.json`, `${JSON.stringify({
    spec: 'rig-run/2',
    package: { name: '@rig-c/parts', version: '2.56.0' },
    command: 'build',
    started_at: '2026-11-25T00:00:00.000Z',
    finished_at: '2026-11-25T00:00:02.000Z',
    config: { path: `../../${CONFIG}`, sha256: sha(readFileSync(join(dir, CONFIG))) },
    outputs: allOutputs,
    argv: buildArgv,
  }, null, 1)}\n`);

  expect(record(dir).exit).toBe(0);
  const node = rig(dir);
  const buildRunSha = sha(readFileSync(join(dir, 'outputs/rig/build-run.json')));
  expect(node.run).toEqual({ path: 'outputs/rig/build-run.json', sha256: buildRunSha });
  expect(node.rebuild).toEqual({
    recorded: true,
    runs: [{ path: 'outputs/rig/build-run.json', sha256: buildRunSha, spec: 'rig-run/2', argv: buildArgv }],
  });
  const after = checkProject(dir);
  expect(codes(after.refusals, 'CURRENT_MALFORMED')).toBe(0);
  expect(codes(after.warnings, 'REBUILD_ARGS_UNRECORDED')).toBe(0);
});

test('record rig records a rig-parts build output: build-run.json at the top, rig/ without run.json, run records under check/', () => {
  const dir = project();
  const { buildArgv } = buildLayoutOut(dir);
  expect(record(dir).exit).toBe(0);
  const node = rig(dir);
  const buildRunSha = sha(readFileSync(join(dir, 'outputs/rig/build-run.json')));
  expect(node.run).toEqual({ path: 'outputs/rig/build-run.json', sha256: buildRunSha });
  expect(node.rebuild).toEqual({
    recorded: true,
    runs: [{ path: 'outputs/rig/build-run.json', sha256: buildRunSha, spec: 'rig-run/2', argv: buildArgv }],
  });
  expect(node.built_from).toEqual(configBindings(dir));
  const after = checkProject(dir);
  expect(codes(after.refusals, 'CURRENT_MALFORMED')).toBe(0);
  expect(codes(after.warnings, 'REBUILD_ARGS_UNRECORDED')).toBe(0);
});

test.each([
  // A build clears rig/ before its rig stage and never stamps it, so rig/run.json means a later `rig-parts rig` mixed in.
  ['a rig-run/1 stamp beside rig/rig.json', 'rig/run.json'],
  ['an unknown *-run.json at the top', 'extra-run.json'],
] as const)('record rig refuses a build output holding an unexpected run record outside check/: %s', (_label, planted) => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  producerOut(dir);
  buildLayoutOut(dir);
  write(dir, `${NEXT}/${planted}`, readFileSync(join(PRODUCER, 'out/run.json')));
  const recordBytes = readFileSync(join(dir, 'project.json'));
  const outputs = treeDigest(join(dir, 'outputs/rig'));
  refused(() => record(dir), 'RECORD_RUN_INVALID');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(recordBytes);
  expect(treeDigest(join(dir, 'outputs/rig'))).toEqual(outputs);
});

test('REBUILD_ARGS_UNRECORDED still fires when check-run.json exists alongside an unrecorded idle folder', () => {
  const dir = project();
  plantV2RunRecords(dir);
  rmSync(join(dir, NEXT, 'idle/render-run.json'));
  expect(record(dir).exit).toBe(0);
  expect(rig(dir).rebuild).toEqual({ recorded: false, note: expect.any(String) });
  expect(codes(checkProject(dir).warnings, 'REBUILD_ARGS_UNRECORDED')).toBe(1);
});

test.each([
  ['partial check-run.json left by a killed check', (dir: string) => {
    plantV2RunRecords(dir);
    write(dir, `${NEXT}/check/check-run.json`, '{"spec":"rig-run/2"');
  }, 'RECORD_RUN_INVALID'],
  ['render-run.json output differs from disk', (dir: string) => {
    plantV2RunRecords(dir);
    write(dir, `${NEXT}/idle/frames.json`, '{"tampered":true}\n');
  }, 'RECORD_RUN_INVALID'],
  ['render-run.json read an older build skeleton (mixed tree)', (dir: string) => {
    plantV2RunRecords(dir);
    const bad = JSON.parse(readFileSync(join(dir, NEXT, 'idle/render-run.json'), 'utf8')) as { inputs: { sha256: string }[] };
    bad.inputs[0]!.sha256 = '0'.repeat(64);
    write(dir, `${NEXT}/idle/render-run.json`, JSON.stringify(bad));
  }, 'RECORD_INPUT_CHANGED'],
  ['both run.json and build-run.json present in one folder', (dir: string) => {
    plantV2RunRecords(dir);
    write(dir, `${NEXT}/build-run.json`, '{}');
  }, 'RECORD_RUN_INVALID'],
  ['disagreeing @rig-c/parts versions across run.json and check-run.json', (dir: string) => {
    plantV2RunRecords(dir);
    const bad = JSON.parse(readFileSync(join(dir, NEXT, 'check/check-run.json'), 'utf8')) as { package: { version: string } };
    bad.package.version = '2.99.0';
    write(dir, `${NEXT}/check/check-run.json`, JSON.stringify(bad));
  }, 'RECORD_RUN_INVALID'],
] as const)('record rig refuses invalid /2 producer tree before any rename: %s', (_label, plant, code) => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  producerOut(dir);
  plant(dir);
  const recordBytes = readFileSync(join(dir, 'project.json'));
  const outputs = treeDigest(join(dir, 'outputs/rig'));
  refused(() => record(dir), code);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(recordBytes);
  expect(treeDigest(join(dir, 'outputs/rig'))).toEqual(outputs);
});

test('check refuses malformed recorded current.rig.rebuild shapes with CURRENT_MALFORMED', () => {
  const dir = project();
  plantV2RunRecords(dir);
  expect(record(dir).exit).toBe(0);
  const original = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;

  for (const mutate of [
    (r: JsonObject) => { r.runs = []; },
    (r: JsonObject) => { (r.runs as JsonObject[]).reverse(); },
    (r: JsonObject) => { ((r.runs as JsonObject[])[0] as JsonObject).sha256 = '0'.repeat(64); },
    (r: JsonObject) => { ((r.runs as JsonObject[])[0] as JsonObject).spec = 'rig-run/1'; },
    (r: JsonObject) => { ((r.runs as JsonObject[])[0] as JsonObject).argv = ['check', '--rig', '/abs/rig']; },
    (r: JsonObject) => { r.runs = [(r.runs as JsonObject[])[1]!]; },
  ]) {
    const copy = structuredClone(original);
    mutate(((copy.current as JsonObject).rig as JsonObject).rebuild as JsonObject);
    writeFileSync(join(dir, 'project.json'), `${JSON.stringify(copy, null, 2)}\n`);
    expect(codes(checkProject(dir).refusals, 'CURRENT_MALFORMED')).toBeGreaterThan(0);
  }
});
