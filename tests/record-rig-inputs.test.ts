import { expect, test } from 'bun:test';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { currentRigConfigBinding, outputSetHash, treeFiles } from '../src/current.ts';
import { nextProject } from '../src/next.ts';
import { PINNED_PACKAGES } from '../src/pins.ts';
import { recordCommand } from '../src/record.ts';
import { handoff } from '../src/review-handoff.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { tempDir, treeDigest } from './helpers.ts';
import {
  NEXT, CONFIG, CONFIG_REQUIREMENTS, sha, read, rig,
  codes, write, producerOut, redReport, project, record,
  configBindings, refused,
} from './record-rig-fixture.ts';

test('record rig writes current.rig with the §1.3 shape and renames the producer output into outputs/rig', () => {
  const dir = project();
  const before = checkProject(dir);
  const producerBytes = treeDigest(join(dir, NEXT));
  expect(record(dir).exit).toBe(0);
  expect(existsSync(join(dir, NEXT))).toBe(false);
  expect(treeDigest(join(dir, 'outputs/rig'))).toEqual(producerBytes);
  const node = rig(dir);
  expect(Object.keys(node)).toEqual(['at', 'built_by', 'built_with', 'files', 'files_sha256', 'built_from', 'parts_publication_required', 'run', 'report', 'rebuild']);
  expect(node.built_with).toEqual({ '@rig-c/parts': PINNED_PACKAGES['@rig-c/parts'], '@rig-c/core': PINNED_PACKAGES['@rig-c/core'] });
  expect(node.built_from).toEqual(configBindings(dir));
  expect(node.run).toEqual({ path: 'outputs/rig/run.json', sha256: sha(readFileSync(join(dir, 'outputs/rig/run.json'))) });
  expect((node.report as JsonObject).path).toBe('outputs/rig/check/check.json');
  expect(node.rebuild).toEqual({ recorded: false, note: expect.any(String) });
  // The output-set hash leaves out every run.json; files[] still lists them.
  const files = node.files as { path: string; sha256: string }[];
  expect(files.some(f => f.path === 'outputs/rig/check/build/run.json')).toBe(true);
  expect(node.files_sha256).toBe(outputSetHash(files.filter(f => !f.path.endsWith('/run.json'))));
  const after = checkProject(dir);
  expect(after.refusals).toEqual(before.refusals);
  expect(codes(after.warnings, 'REBUILD_ARGS_UNRECORDED')).toBe(1);
  expect(codes(after.warnings, 'OUTPUT_STALE')).toBe(0);
});

test('a changed requirements file cited only by the rig check makes the recorded rig stale', () => {
  const dir = project();
  const requirements = 'specs/rig/check-requirements.json';
  const bytes = '{}\n';
  write(dir, requirements, bytes);
  const path = `${NEXT}/check/check.json`;
  const report = JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  report.requirements = {
    file: { path: relative(join(dir, NEXT, 'check'), join(dir, requirements)).split(sep).join('/'), sha256: sha(bytes) },
    lines: {},
  };
  write(dir, path, JSON.stringify(report));
  expect(record(dir).exit).toBe(0);
  expect(rig(dir).built_from).toContainEqual({ path: requirements, sha256: sha(bytes) });
  write(dir, requirements, '{"changed":true}\n');
  expect(checkProject(dir).warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
});

test('#1306 a digest tie cannot substitute an alias for the producer config', () => {
  const dir = join(tempDir('rig-create-test-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  const installed = join(dir, 'outputs/rig');
  const staged = join(dir, NEXT);
  cpSync(installed, staged, { recursive: true });
  const configBytes = readFileSync(join(dir, CONFIG));
  const alias = 'specs/rig/config-alias.json';
  const tiedCopy = 'specs/rig/config-copy.json';
  write(dir, alias, configBytes);
  write(dir, tiedCopy, configBytes);

  // Synthetic check report and its covering receipt: check read the tied copy.
  const reportPath = `${NEXT}/check/check.json`;
  const report = JSON.parse(readFileSync(join(dir, reportPath), 'utf8')) as {
    requirements: { file: { path: string; sha256: string } };
  };
  Object.assign(report.requirements.file, { path: `../../../${tiedCopy}`, sha256: sha(configBytes) });
  const reportBytes = JSON.stringify(report);
  write(dir, reportPath, reportBytes);
  const stampPath = `${NEXT}/check/check-run.json`;
  const stamp = JSON.parse(readFileSync(join(dir, stampPath), 'utf8')) as { outputs: { path: string; sha256: string }[] };
  stamp.outputs.find(file => file.path === 'check.json')!.sha256 = sha(reportBytes);
  write(dir, stampPath, JSON.stringify(stamp));

  const before = readFileSync(join(dir, 'project.json'));
  const installedBefore = treeDigest(installed);
  const stagedBefore = treeDigest(staged);
  refused(() => recordCommand(['rig', dir, '--from', NEXT, '--config', alias], testClock.now()), 'RECORD_CONFIG_MISMATCH');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  expect(treeDigest(installed)).toEqual(installedBefore);
  expect(treeDigest(staged)).toEqual(stagedBefore);

  expect(record(dir).exit).toBe(0);
  const project = read(dir);
  expect(rig(dir).built_from).toEqual(expect.arrayContaining([CONFIG, tiedCopy].map(path => ({ path, sha256: sha(configBytes) }))));
  expect(currentRigConfigBinding(dir, project)).toBeUndefined();
  expect(checkProject(dir).warnings).toContainEqual(expect.objectContaining({ code: 'CURRENT_RIG_CONFIG_AMBIGUOUS' }));
  const now = testClock.now();
  expect(handoff(dir, null, now).ok).toBe(true);
  write(dir, CONFIG, Buffer.concat([configBytes, Buffer.from('\n')]));
  expect(checkProject(dir).warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
  expect(nextProject(dir, now).moves.some(move => move.command?.startsWith('rig-create handoff '))).toBe(false);
  refused(() => handoff(dir, null, now), 'OUTPUT_STALE');
});

test('a second record replaces outputs/rig and deletes the old tree, leaving no copy beside it', () => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  producerOut(dir);
  write(dir, `${NEXT}/mesh_report.json`, '{"changed":true}\n');
  // The run's own inventory now disagrees with the tree, so the producer must re-run; plant the matching run.json.
  const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as { outputs: { path: string; sha256: string }[] };
  run.outputs.find(o => o.path === 'mesh_report.json')!.sha256 = sha('{"changed":true}\n');
  write(dir, `${NEXT}/run.json`, JSON.stringify(run));
  expect(record(dir).exit).toBe(0);
  expect(readFileSync(join(dir, 'outputs/rig/mesh_report.json'), 'utf8')).toBe('{"changed":true}\n');
  expect(readdirSync(join(dir, 'outputs')).filter(name => name.startsWith('rig')).sort()).toEqual(['rig']);
});

test.each([
  ['config differs from the run', (dir: string) => write(dir, CONFIG, '{"changed":true}\n'), 'RECORD_CONFIG_MISMATCH'],
  ['config-named file missing', (dir: string) => rmSync(join(dir, CONFIG_REQUIREMENTS)), 'RECORD_INPUT_CHANGED'],
  ['run record missing', (dir: string) => rmSync(join(dir, NEXT, 'run.json')), 'RECORD_RUN_INVALID'],
  ['output differs from the run', (dir: string) => write(dir, `${NEXT}/rig.json`, '{}'), 'RECORD_RUN_INVALID'],
  ['report names another model', (dir: string) => write(dir, `${NEXT}/check/check.json`, JSON.stringify({ spec: 'rig-parts-check/1', bar_outcomes: {}, build: { model_sha256: '0'.repeat(64) } })), 'RECORD_REPORT_INVALID'],
  ['Parts rerun into the folder without rebuilding Core (mixed tree)', (dir: string) => {
    write(dir, `${NEXT}/rig.json`, '{"rerun":true}\n');
    const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as { outputs: { path: string; sha256: string }[] };
    run.outputs.find(o => o.path === 'rig.json')!.sha256 = sha('{"rerun":true}\n');
    write(dir, `${NEXT}/run.json`, JSON.stringify(run));
  }, 'RECORD_INPUT_CHANGED'],
  ['red check report: a failed bar', (dir: string) => redReport(dir, { bar_outcomes: { SEAM: { status: 'FAIL' } } }), 'RIG_CHECK_BAR_FAILED'],
  ['red check report: an unmet requirement', (dir: string) => redReport(dir, { requirements: { lines: { BREATH: { status: 'NOT MEASURABLE' } } } }), 'RIG_CHECK_LINE_UNMET'],
  ['red check report: failed source exposure', (dir: string) => redReport(dir, { SOURCE_EXPOSURE: { status: 'FAIL' } }), 'RIG_CHECK_LINE_UNMET'],
  ['producer folder missing', (dir: string) => { rmSync(join(dir, NEXT), { recursive: true }); }, 'RECORD_FROM_INVALID'],
] as const)('a refused record leaves project.json and outputs/rig byte-identical: %s', (_name, plant, code) => {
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

test('record rig refuses a --from outside the project or not beside outputs/rig before reading anything', () => {
  const dir = project();
  const recordBytes = readFileSync(join(dir, 'project.json'));
  refused(() => recordCommand(['rig', dir, '--from', '../elsewhere', '--config', CONFIG], testClock.now()), 'RECORD_FROM_INVALID');
  refused(() => recordCommand(['rig', dir, '--from', 'rig.next', '--config', CONFIG], testClock.now()), 'RECORD_FROM_INVALID');
  refused(() => recordCommand(['rig', dir, '--from', 'derived/rig.next', '--config', CONFIG], testClock.now()), 'RECORD_FROM_INVALID');
  refused(() => recordCommand(['rig', dir, '--from', NEXT], testClock.now()), 'RECORD_USAGE');
  refused(() => recordCommand(['scene', dir, '--from', NEXT], testClock.now()), 'RECORD_USAGE');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(recordBytes);
  expect(existsSync(join(dir, NEXT))).toBe(true);
});

test.each([
  ['duplicate source', ['--from', NEXT, '--from', NEXT, '--config', CONFIG], 'RECORD_USAGE'],
  ['config traversal', ['--from', NEXT, '--config', '../config.json'], 'RECORD_CONFIG_MISMATCH'],
] as const)('#1688 rig rejects %s before installing staged files', (_label, flags, code) => {
  const dir = project();
  const original = readFileSync(join(dir, 'project.json'));
  const staged = treeFiles(dir, NEXT);
  refused(() => recordCommand(['rig', dir, ...flags], testClock.now()), code);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(original);
  expect(treeFiles(dir, NEXT)).toEqual(staged);
  expect(existsSync(join(dir, 'outputs/rig'))).toBe(false);
});
