import { expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join, posix } from 'node:path';
import { recordCommand } from '../src/record.ts';
import { Refusal } from '../src/refusal.ts';
import { type JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { treeDigest } from './helpers.ts';
import { NEXT, PAINTING, LAYERS_MANIFEST, CONFIG, sha, write, usePartsTemplate, producerOut, project, record, refused } from './record-parts-fixture.ts';

usePartsTemplate();

test.each([
  ['depth-1 non-sibling folder', 'parts.next'],
  ['depth-2 folder under another parent', 'derived/parts.next'],
  ['nested folder inside outputs/parts', 'outputs/parts/nested'],
] as const)('a non-sibling --from (%s) refuses RECORD_FROM_INVALID and leaves project.json and outputs/parts byte-identical', (_label, nonSibling) => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  if (nonSibling !== 'outputs/parts/nested') producerOut(dir, nonSibling);
  const recordBytes = readFileSync(join(dir, 'project.json'));
  const outputs = treeDigest(join(dir, 'outputs/parts'));
  refused(() => recordCommand(['parts', dir, '--from', nonSibling, '--config', CONFIG], testClock.now()), 'RECORD_FROM_INVALID');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(recordBytes);
  expect(treeDigest(join(dir, 'outputs/parts'))).toEqual(outputs);
});

test('RECORD_INPUT_CHANGED names both the --from candidate and the project-root candidate when neither matches', () => {
  const dir = project();
  const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as {
    inputs: { role: string; path: string; sha256: string }[];
  };
  run.inputs = [
    { role: 'source', path: posix.relative(NEXT, PAINTING), sha256: sha(readFileSync(join(dir, PAINTING))) },
    { role: 'full', path: posix.relative(NEXT, LAYERS_MANIFEST), sha256: sha(readFileSync(join(dir, LAYERS_MANIFEST))) },
  ];
  write(dir, `${NEXT}/run.json`, JSON.stringify(run));
  write(dir, PAINTING, 'changed painting bytes');

  let newConvErr: Refusal | undefined;
  try { record(dir); } catch (error) { if (error instanceof Refusal) newConvErr = error; else throw error; }
  expect(newConvErr?.code).toBe('RECORD_INPUT_CHANGED');
  expect(newConvErr?.message).toContain(PAINTING);
  expect(newConvErr?.message).toContain('../../inputs/painting.png');

  // Parts 2.57.0 records the See-through manifest relative to --out.
  const dir2 = project();
  write(dir2, LAYERS_MANIFEST, '{"changed":true}\n');
  let manifestErr: Refusal | undefined;
  try { record(dir2); } catch (error) { if (error instanceof Refusal) manifestErr = error; else throw error; }
  expect(manifestErr?.code).toBe('RECORD_INPUT_CHANGED');
  expect(manifestErr?.message).toContain(`neither ${LAYERS_MANIFEST} (from ${NEXT})`);
  expect(manifestErr?.message).toContain(`nor ${posix.relative(NEXT, LAYERS_MANIFEST)} (from project root)`);
});

test.each([
  ['config differs from the run', (dir: string) => write(dir, CONFIG, '{"changed":true}\n'), 'RECORD_CONFIG_MISMATCH'],
  ['painting changed after assemble', (dir: string) => write(dir, PAINTING, 'changed painting bytes'), 'RECORD_INPUT_CHANGED'],
  ['See-through layers.json changed after assemble', (dir: string) => write(dir, LAYERS_MANIFEST, '{"changed":true}\n'), 'RECORD_INPUT_CHANGED'],
  ['wrapper PNG path traverses outside the manifest directory', (dir: string) => {
    const path = `${NEXT}/run.json`;
    const run = JSON.parse(readFileSync(join(dir, path), 'utf8')) as { wrapper_pngs: { path: string }[] };
    run.wrapper_pngs[0]!.path = '../background.png';
    write(dir, path, JSON.stringify(run));
  }, 'RECORD_RUN_INVALID'],
  ['assemble run input resolves outside the project', (dir: string) => {
    const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as { inputs: { role: string; path: string; sha256: string }[] };
    run.inputs[0]!.path = '../outside/painting.png';
    write(dir, `${NEXT}/run.json`, JSON.stringify(run));
  }, 'RECORD_INPUT_CHANGED'],
  ['assemble input names a run record', (dir: string) => {
    write(dir, 'specs/rig/extra-run.json', '{}\n');
    const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as { inputs: { role: string; path: string; sha256: string }[] };
    run.inputs[0] = { role: 'source', path: 'specs/rig/extra-run.json', sha256: sha('{}\n') };
    write(dir, `${NEXT}/run.json`, JSON.stringify(run));
  }, 'RECORD_BUILT_FROM_INVALID'],
  ['assemble input names a run record (--out-relative)', (dir: string) => {
    write(dir, 'specs/rig/extra-run.json', '{}\n');
    const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as { inputs: { role: string; path: string; sha256: string }[] };
    run.inputs[0] = { role: 'source', path: '../../specs/rig/extra-run.json', sha256: sha('{}\n') };
    write(dir, `${NEXT}/run.json`, JSON.stringify(run));
  }, 'RECORD_BUILT_FROM_INVALID'],
  ['assemble input lies inside the parts output', (dir: string) => {
    write(dir, `${NEXT}/inside.png`, readFileSync(join(dir, PAINTING)));
    const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as { inputs: { role: string; path: string; sha256: string }[] };
    run.inputs[0] = { role: 'source', path: `${NEXT}/inside.png`, sha256: sha(readFileSync(join(dir, PAINTING))) };
    write(dir, `${NEXT}/run.json`, JSON.stringify(run));
  }, 'RECORD_BUILT_FROM_INVALID'],
  ['assemble input lies inside the parts output (--out-relative)', (dir: string) => {
    write(dir, `${NEXT}/inside.png`, readFileSync(join(dir, PAINTING)));
    const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as { inputs: { role: string; path: string; sha256: string }[] };
    run.inputs[0] = { role: 'source', path: 'inside.png', sha256: sha(readFileSync(join(dir, PAINTING))) };
    write(dir, `${NEXT}/run.json`, JSON.stringify(run));
  }, 'RECORD_BUILT_FROM_INVALID'],
  ['assemble input lies inside the parts output, with a byte-identical copy at the project root', (dir: string) => {
    write(dir, `${NEXT}/inside.png`, readFileSync(join(dir, PAINTING)));
    write(dir, 'inside.png', readFileSync(join(dir, PAINTING)));
    const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as { inputs: { role: string; path: string; sha256: string }[] };
    run.inputs[0] = { role: 'source', path: 'inside.png', sha256: sha(readFileSync(join(dir, PAINTING))) };
    write(dir, `${NEXT}/run.json`, JSON.stringify(run));
  }, 'RECORD_BUILT_FROM_INVALID'],
  ['run record missing', (dir: string) => rmSync(join(dir, NEXT, 'run.json')), 'RECORD_RUN_INVALID'],
  ['run record command is rig instead of assemble', (dir: string) => {
    const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as JsonObject;
    delete run.inputs;
    delete run.wrapper_pngs;
    run.command = 'rig';
    write(dir, `${NEXT}/run.json`, JSON.stringify(run));
  }, 'RECORD_RUN_INVALID'],
  ['run record lacks assemble inputs', (dir: string) => {
    const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as JsonObject;
    delete run.inputs;
    delete run.wrapper_pngs;
    write(dir, `${NEXT}/run.json`, JSON.stringify(run));
  }, 'RECORD_RUN_INVALID'],
  ['output differs from the run', (dir: string) => write(dir, `${NEXT}/rig/parts.json`, '{}'), 'RECORD_RUN_INVALID'],
  ['check report missing', (dir: string) => rmSync(join(dir, NEXT, 'check/parts-check.json')), 'RECORD_REPORT_INVALID'],
  ['check report has wrong spec', (dir: string) => {
    const report = JSON.parse(readFileSync(join(dir, NEXT, 'check/parts-check.json'), 'utf8')) as JsonObject;
    report.spec = 'rig-parts-parts-check/0';
    write(dir, `${NEXT}/check/parts-check.json`, JSON.stringify(report));
  }, 'RECORD_REPORT_INVALID'],
  ['check report is malformed under rig-parts-parts-check/1', (dir: string) => {
    const report = JSON.parse(readFileSync(join(dir, NEXT, 'check/parts-check.json'), 'utf8')) as JsonObject;
    report.stage = 'rig';
    write(dir, `${NEXT}/check/parts-check.json`, JSON.stringify(report));
  }, 'PARTS_CHECK_INVALID'],
  ['check report is stale against reassembled parts', (dir: string) => {
    const support = 'rig/part_support_domains.json';
    const updated = `${readFileSync(join(dir, NEXT, support), 'utf8').trimEnd()}\n\n`;
    write(dir, `${NEXT}/${support}`, updated);
    const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as { outputs: { path: string; sha256: string }[] };
    run.outputs.find(o => o.path === support)!.sha256 = sha(updated);
    write(dir, `${NEXT}/run.json`, JSON.stringify(run));
  }, 'PARTS_CHECK_STALE'],
  ['red check report: non-zero exit_code and refusals', (dir: string) => {
    const report = JSON.parse(readFileSync(join(dir, NEXT, 'check/parts-check.json'), 'utf8')) as JsonObject;
    report.exit_code = 1;
    report.refusals = [{ code: 'PARTS_FILE_PRESENT', object: 'parts/face.png', found: null, required: 'file', detail: 'missing' }];
    write(dir, `${NEXT}/check/parts-check.json`, JSON.stringify(report));
  }, 'PARTS_CHECK_FAILED'],
  ['producer folder missing', (dir: string) => { rmSync(join(dir, NEXT), { recursive: true }); }, 'RECORD_FROM_INVALID'],
  ['producer folder holds a symlink', (dir: string) => { symlinkSync(join(dir, PAINTING), join(dir, NEXT, 'linked.png')); }, 'RECORD_FROM_INVALID'],
] as const)('a refused record leaves project.json and outputs/parts byte-identical: %s', (_name, plant, code) => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  producerOut(dir);
  plant(dir);
  const recordBytes = readFileSync(join(dir, 'project.json'));
  const outputs = treeDigest(join(dir, 'outputs/parts'));
  refused(() => record(dir), code);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(recordBytes);
  expect(treeDigest(join(dir, 'outputs/parts'))).toEqual(outputs);
});

test('record parts refuses invalid flags or paths outside the project before reading anything', () => {
  const dir = project();
  const recordBytes = readFileSync(join(dir, 'project.json'));
  refused(() => recordCommand(['parts', dir, '--from', '../elsewhere', '--config', CONFIG], testClock.now()), 'RECORD_FROM_INVALID');
  refused(() => recordCommand(['parts', dir, '--from', NEXT, '--config', '../elsewhere'], testClock.now()), 'RECORD_CONFIG_MISMATCH');
  refused(() => recordCommand(['parts', dir, '--from', NEXT, '--config', `${NEXT}/config.json`], testClock.now()), 'RECORD_CONFIG_MISMATCH');
  refused(() => recordCommand(['parts', dir, '--from', NEXT], testClock.now()), 'RECORD_USAGE');
  refused(() => recordCommand(['parts', dir], testClock.now()), 'RECORD_USAGE');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(recordBytes);
  expect(existsSync(join(dir, NEXT))).toBe(true);
});

test.each(['parts.json', 'part_support_domains.json'])('#1699 refuses a stale check input digest for %s', path => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  producerOut(dir);
  const reportPath = `${NEXT}/check/parts-check.json`;
  const report = JSON.parse(readFileSync(join(dir, reportPath), 'utf8')) as { inputs: { path: string; sha256: string }[] };
  report.inputs.find(input => input.path === path)!.sha256 = '0'.repeat(64);
  write(dir, reportPath, JSON.stringify(report));
  const before = readFileSync(join(dir, 'project.json'));
  const outputs = treeDigest(join(dir, 'outputs/parts'));
  const candidate = treeDigest(join(dir, NEXT));
  refused(() => record(dir), 'PARTS_CHECK_STALE');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  expect(treeDigest(join(dir, 'outputs/parts'))).toEqual(outputs);
  expect(treeDigest(join(dir, NEXT))).toEqual(candidate);
});
