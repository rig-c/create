import { expect, test } from 'bun:test';
import { readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRunRecordFile, outputSetHash } from '../src/current.ts';
import { type JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { fixture } from './fixtures.ts';
import { cli, gitEnv, run, tempDir, treeDigest } from './helpers.ts';
import { args, NEXT, CONFIG, sha, read, rig, codes, write, producerOut, project, record, refused, plantDownstream } from './record-rig-fixture.ts';

test('#1029 rig migrates the ignore pattern and lists only newly stale downstream kinds', () => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  plantDownstream(dir);
  const p = read(dir);
  const direction = (p.current as JsonObject).direction as JsonObject;
  (direction.built_from as JsonObject[]).push({ path: 'missing-source.json', sha256: sha('old') });
  write(dir, 'project.json', JSON.stringify(p));
  expect(checkProject(dir).warnings.filter(f => f.code === 'OUTPUT_STALE').map(f => f.path)).toEqual(['current.direction']);

  write(dir, '.gitignore', '# custom\n/outputs/');
  const env = gitEnv({ name: 'Synthetic Test', email: 'synthetic@example.com' });
  const git = (...args: string[]): string => {
    const result = run(['git', ...args], dir, env);
    if (result.code !== 0) throw new Error(result.stderr);
    return result.stdout;
  };
  git('init', '-q');
  git('add', '--', '.gitignore', 'project.json');
  git('commit', '-qm', 'Seed synthetic project');
  producerOut(dir);
  const modelPath = `${NEXT}/check/build/skeleton.model.json`;
  const model = `${readFileSync(join(dir, modelPath), 'utf8')} \n`;
  write(dir, modelPath, model);
  const runPath = `${NEXT}/check/build/run.json`;
  const build = JSON.parse(readFileSync(join(dir, runPath), 'utf8')) as { outputs: { path: string; sha256: string }[] };
  build.outputs.find(out => out.path === 'skeleton.model.json')!.sha256 = sha(model);
  write(dir, runPath, JSON.stringify(build));
  write(dir, `${NEXT}/check/check.json`, JSON.stringify({ spec: 'rig-parts-check/1', bar_outcomes: {},
    build: { model_sha256: sha(model) }, PASS: true }));

  const result = cli(['record', ...args(dir)], dir, env);
  const migration = 'gitignore: /outputs/ -> /outputs/* !/outputs/parts/';
  expect(result.code).toBe(0);
  expect(result.stderr.trim()).toBe(migration);
  expect(result.stdout).not.toContain(migration);
  expect(git('show', 'HEAD:.gitignore')).toBe('# custom\n/outputs/*\n!/outputs/parts/');
  const migratedHead = git('rev-parse', 'HEAD').trim();
  const body = git('log', '-1', '--format=%b').split('\n');
  expect(body.filter(line => line === migration)).toHaveLength(1);
  expect(body).toContain('stale: motion');
  const history = cli(['history', dir, '--json'], dir, env);
  expect(history.code).toBe(0);
  expect(JSON.parse(history.stdout)).toContainEqual(expect.objectContaining({ sha: migratedHead }));
  expect(checkProject(dir).warnings.filter(f => f.code === 'OUTPUT_STALE').map(f => f.path)).toEqual(['current.motion', 'current.direction']);

  const repeat = cli(['record', 'rig', dir, '--from', 'outputs/rig', '--config', CONFIG, '--by', 'another-builder'], dir, env);
  expect(repeat.code).toBe(0);
  expect(repeat.stderr).toBe('');
  expect(repeat.stdout).not.toContain(migration);
  expect(git('rev-parse', 'HEAD').trim()).not.toBe(migratedHead);
  expect(git('log', '-1', '--format=%b')).not.toContain(migration);
});

test.each(['outputs/rig/retained.bin', '.gitignore'])('#1029 a new check refusal on %s restores the output trees and ignore file', registered => {
  const dir = project();
  const legacy = '/outputs/\n';
  write(dir, '.gitignore', legacy);
  const retained = registered === '.gitignore' ? legacy : 'retained synthetic input';
  if (registered !== '.gitignore') {
    write(dir, registered, retained);
    write(dir, `${NEXT}/retained.bin`, 'replaced synthetic input');
  }
  const p = read(dir);
  p.inputs = [...(p.inputs as JsonObject[] ?? []), {
    path: registered, bytes: Buffer.byteLength(retained), sha256: sha(retained), origin: 'synthetic', at: testClock.iso(),
  }];
  write(dir, 'project.json', JSON.stringify(p));
  const env = gitEnv({ name: 'Synthetic Test', email: 'synthetic@example.com' });
  expect(run(['git', 'init', '-q'], dir, env).code).toBe(0);
  expect(run(['git', 'add', '--', 'project.json', '.gitignore'], dir, env).code).toBe(0);
  expect(run(['git', 'commit', '-qm', 'Seed synthetic project'], dir, env).code).toBe(0);
  const before = checkProject(dir);
  expect(before.refusals.map(f => f.code)).not.toContain('INPUT_FILE_CHANGED');
  const recordBytes = readFileSync(join(dir, 'project.json'));
  const outputs = treeDigest(join(dir, 'outputs'));
  refused(() => record(dir), 'INPUT_FILE_CHANGED');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(recordBytes);
  expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe(legacy);
  expect(treeDigest(join(dir, 'outputs'))).toEqual(outputs);
  expect(run(['git', 'log', '--format=%s', '--all'], dir, env).stdout).toBe('Seed synthetic project\n');
  expect(run(['git', 'diff', '--cached', '--name-only'], dir, env).stdout).toBe('');
});

test.each(['custom', 'symlink'])('#1029 rig keeps a %s ignore file and succeeds with a named warning', kind => {
  const dir = project();
  const gitignore = join(dir, '.gitignore');
  const custom = '# /outputs/\r\n/outputs/ \r\n/outputs/rig/\r\n';
  const outside = join(tempDir(), 'external-ignore');
  if (kind === 'symlink') {
    writeFileSync(outside, '/outputs/\n');
    symlinkSync(outside, gitignore);
  } else writeFileSync(gitignore, custom);
  const result = record(dir, ['--json']);
  expect(result.exit).toBe(0);
  expect(result.stderr).toContain('GITIGNORE_PATTERN_ABSENT');
  expect(result.stderr).toContain('PROJECT_NOT_IN_GIT');
  expect(JSON.parse(result.stdout)).toEqual(rig(dir));
  if (kind === 'symlink') {
    expect(readlinkSync(gitignore)).toBe(outside);
    expect(readFileSync(outside, 'utf8')).toBe('/outputs/\n');
  } else expect(readFileSync(gitignore, 'utf8')).toBe(custom);
});

test('planted: a timestamp-only change inside run.json or render-run.json marks nothing downstream stale', () => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  plantDownstream(dir);
  expect(codes(checkProject(dir).warnings, 'OUTPUT_STALE')).toBe(0);
  for (const path of ['outputs/rig/run.json', 'outputs/rig/check/build/run.json', 'outputs/motion/render-run.json']) {
    const before = readFileSync(join(dir, path), 'utf8');
    const text = before.replace(/"(started_at|finished_at)": ?"[^"]+"/g, '"$1":"2099-01-01T09:30:00.000Z"');
    expect(text).not.toBe(before);
    writeFileSync(join(dir, path), text);
  }
  const report = checkProject(dir);
  expect(report.warnings.filter(f => f.code === 'OUTPUT_STALE')).toEqual([]);
  expect(codes(report.refusals, 'CURRENT_MALFORMED')).toBe(0);
});

test('planted: a product-byte change in a rig output file marks its dependents stale, transitively', () => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  plantDownstream(dir);
  const model = join(dir, 'outputs/rig/check/build/skeleton.model.json');
  writeFileSync(model, `${readFileSync(model, 'utf8')} `);
  const stale = checkProject(dir).warnings.filter(f => f.code === 'OUTPUT_STALE').map(f => f.path);
  expect(stale).toEqual(['current.motion', 'current.direction']);
});

test('isRunRecordFile is the producers\' rule: run.json or any *-run.json', () => {
  expect(['outputs/rig/run.json', 'outputs/rig/check/build/run.json', 'outputs/motion/render-run.json',
    'outputs/rig/check/check-run.json', 'outputs/rig/check/build/build-run.json'].map(isRunRecordFile)).toEqual([true, true, true, true, true]);
  expect(['outputs/rig/rig.json', 'outputs/motion/frames.json', 'outputs/rig/check/check.json', 'outputs/rig/rerun.json']
    .map(isRunRecordFile)).toEqual([false, false, false, false]);
});

test('check-run.json and build-run.json are left out of output identity', () => {
  const product = { path: 'outputs/rig/check/build/skeleton.model.json', sha256: 'a'.repeat(64) };
  const records = (stamp: string) => ['outputs/rig/check/check-run.json', 'outputs/rig/check/build/build-run.json']
    .map(path => ({ path, sha256: sha(`${path}${stamp}`) }));
  expect(outputSetHash([product, ...records('2026-11-24')])).toBe(outputSetHash([product, ...records('2026-11-25')]));
  expect(outputSetHash([product, ...records('2026-11-24')])).toBe(outputSetHash([product]));
  expect(outputSetHash([{ ...product, sha256: 'b'.repeat(64) }])).not.toBe(outputSetHash([product]));
});

test('check refuses a built_from that names a run record', () => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  plantDownstream(dir);
  const p = read(dir);
  const motion = (p.current as JsonObject).motion as JsonObject;
  (motion.built_from as JsonObject[]).push({ path: 'outputs/rig/run.json', sha256: String(rig(dir).run && (rig(dir).run as JsonObject).sha256) });
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(p, null, 2)}\n`);
  const report = checkProject(dir);
  expect(report.refusals.filter(f => f.code === 'CURRENT_MALFORMED').map(f => f.path)).toEqual(['current.motion.built_from[2]']);
});

test('REBUILD_ARGS_UNRECORDED warns while current.rig.rebuild says the arguments are not recorded', () => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  const warning = checkProject(dir).warnings.find(f => f.code === 'REBUILD_ARGS_UNRECORDED');
  expect(warning?.path).toBe('current.rig.rebuild');
  const p = read(dir);
  ((p.current as JsonObject).rig as JsonObject).rebuild = { recorded: false, note: '' };
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(p, null, 2)}\n`);
  expect(checkProject(dir).refusals.filter(f => f.code === 'CURRENT_MALFORMED').map(f => f.path)).toEqual(['current.rig.rebuild']);
});

test('an old-process project with versions[] and no current gets no current finding', () => {
  const dir = fixture();
  const report = checkProject(dir);
  for (const code of ['CURRENT_MALFORMED', 'OUTPUT_STALE', 'REBUILD_ARGS_UNRECORDED']) {
    expect(codes([...report.refusals, ...report.warnings], code)).toBe(0);
  }
  expect(Array.isArray(read(dir).versions)).toBe(true);
});
