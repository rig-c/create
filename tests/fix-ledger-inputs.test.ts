import { afterEach, expect, test } from 'bun:test';
import { encodePng } from '@rig-c/core/plate';
import { cpSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { optionContext } from '../src/choices.ts';
import { checkProject as rawCheckProject } from '../src/check.ts';
import { nextCommand } from '../src/next.ts';
import { restartCommand } from '../src/restart.ts';
import { arr, obj } from './fixtures.ts';
import { checkProject, inputCommand, testClock } from './clock.ts';
import { cli, gitEnv, tempDir } from './helpers.ts';
import { sha, load, save, step, refused, commit, restartArgs, example } from './fix-ledger-fixture.ts';

afterEach(() => testClock.reset());

test('init with a painting registers it, and refuses a second project for the same artwork unless a reason is given', () => {
  const root = tempDir(); const env = gitEnv();
  const paintingBytes = encodePng(1, 1, Uint8Array.of(220, 220, 220, 255));
  const painting = join(tempDir(), 'painting.png'); writeFileSync(painting, paintingBytes);
  const first = cli(['init', join(root, 'first'), '--no-install', '--painting', painting, '--origin', 'synthetic painting'], root, env);
  expect(first.stderr).toBe(''); expect(first.code).toBe(0);
  expect(load(join(root, 'first')).painting).toBe('inputs/painting.png');
  expect(checkProject(join(root, 'first')).refusals.filter(f => f.code.startsWith('INPUT_'))).toEqual([]);
  expect(arr(load(join(root, 'first')).inputs)).toEqual([{ path: 'inputs/painting.png', sha256: sha(paintingBytes), bytes: paintingBytes.length, origin: 'synthetic painting', at: testClock.iso() }]);
  expect(checkProject(join(root, 'first')).refusals.filter(f => f.code.startsWith('INPUT'))).toEqual([]);
  const second = cli(['init', join(root, 'second'), '--no-install', '--painting', painting, '--origin', 'synthetic painting'], root, env);
  expect(second.code).toBe(1);
  expect(second.stderr).toContain('INIT_ARTWORK_EXISTS');
  expect(existsSync(join(root, 'second'))).toBe(false);
  expect(cli(['init', join(root, 'second'), '--no-install', '--painting', painting, '--origin', 'x', '--projects-root', tempDir()], root, env).code).toBe(0);
  const reason = join(tempDir(), 'reason.txt'); writeFileSync(reason, 'A full-screen scene rig of the same painting.\n');
  const third = cli(['init', join(root, 'third'), '--no-install', '--painting', painting, '--origin', 'x', '--same-artwork-reason', reason], root, env);
  expect(third.code).toBe(0);
  expect(load(join(root, 'third')).same_artwork).toEqual({ reason: 'A full-screen scene rig of the same painting.', at: testClock.iso(), projects: ['first', 'second'] });
  expect(cli(['init', join(root, 'fourth'), '--no-install', '--projects-root', root], root, env).stderr).toContain('INIT_ARTWORK_USAGE');
  const other = join(tempDir(), 'other.png'); writeFileSync(other, encodePng(1, 1, Uint8Array.of(30, 30, 30, 255)));
  const unmatched = cli(['init', join(root, 'fourth'), '--no-install', '--painting', other, '--origin', 'x', '--same-artwork-reason', reason], root, env);
  expect(unmatched.stderr).toContain('INIT_ARTWORK_USAGE');
  expect(existsSync(join(root, 'fourth'))).toBe(false);
});

test('restart validates the declared painting before writing', () => {
  const dir = example(); const project = load(dir);
  project.painting = 'inputs/missing.png'; save(dir, project); commit(dir);
  const error = refused(dir, 'RESTART_INPUT_INVALID', () => restartCommand(restartArgs(dir), step()));
  expect(error.message).toContain('INPUT_PAINTING_INVALID');
});

test('restart leaves out legacy INPUT_WRITER_MISSING entries after re-registration, names them, and next names interview', () => {
  const dir = example(); const project = load(dir);
  delete obj(arr(project.inputs)[0]).at;
  save(dir, project); commit(dir);
  cpSync(join(dir, 'inputs/preparation-source.svg'), join(dir, 'inputs/preparation-source-registered.svg'));
  step(); inputCommand(['add', 'inputs/preparation-source-registered.svg', dir, '--origin', 'registered again for restart']);
  commit(dir);
  const result = restartCommand(restartArgs(dir), step());
  expect(result.exit).toBe(0);
  expect(result.stdout).toContain('left out legacy input(s) inputs[0] (inputs/preparation-source.svg)');
  expect(arr(load(dir).inputs).map(entry => obj(entry).path)).toEqual([
    'inputs/painting.png',
    'evidence/scene-background.png',
    'inputs/preparation-source-registered.svg',
  ]);
  expect(checkProject(dir).warnings).toEqual([]);
  const next = nextCommand([dir], testClock.now());
  expect(next.exit).toBe(0);
  expect(next.stdout).toContain('stage: parts');
  expect(next.stdout).toContain('rig-create plan propose parts ');
  expect(rawCheckProject(dir, undefined, { now: testClock.now(), rawStageReport: true }).effective_stage).toBe('interview');
});

test('#949: source options put a painting re-added after restart ahead of retained inputs', () => {
  const dir = example();
  const project = load(dir);
  delete project.painting;
  for (const input of arr(project.inputs).map(obj)) {
    if (input.path !== 'evidence/scene-background.png') delete input.at;
  }
  save(dir, project);
  commit(dir);
  restartCommand(restartArgs(dir), step());
  const plate = 'evidence/scene-background.png';
  expect(arr(load(dir).inputs).map(entry => obj(entry).path)).toEqual([plate]);

  const reference = 'inputs/preparation-source.svg';
  const painting = 'inputs/painting.png';
  step(); inputCommand(['add', reference, dir, '--origin', 'synthetic reference']);
  step(); inputCommand(['add', painting, dir, '--origin', 're-added synthetic painting', '--painting']);
  const restarted = load(dir);
  const inputs = arr(restarted.inputs).map(obj);
  expect(inputs.map(input => input.path)).toEqual([plate, reference, painting]);
  expect(restarted.painting).toBe(painting);
  expect(optionContext(restarted, 'interview', testClock.now(), dir)).toEqual({ kind: 'inputs',
    files: [inputs[2]!, inputs[0]!, inputs[1]!].map(({ path, sha256 }) => ({ path, sha256 })),
  });
  expect(load(dir).inputs).toEqual(inputs);
});

test('restart leaves out an untwinned legacy entry, refuses when a left-out legacy entry is the painting without a twin, and keeps the painting when re-registered', () => {
  const dir = example(); const project = load(dir);
  delete obj(arr(project.inputs)[0]).at;
  save(dir, project); commit(dir);
  const untwinned = restartCommand(restartArgs(dir), step());
  expect(untwinned.exit).toBe(0);
  expect(untwinned.stdout).toContain('left out legacy input(s) inputs[0] (inputs/preparation-source.svg)');
  expect(arr(load(dir).inputs).map(entry => obj(entry).path)).toEqual(['inputs/painting.png', 'evidence/scene-background.png']);

  const painted = example(); const paintedRecord = load(painted);
  delete obj(arr(paintedRecord.inputs)[1]).at;
  paintedRecord.painting = 'inputs/painting.png';
  save(painted, paintedRecord); commit(painted);
  const paintingRefusal = refused(painted, 'RESTART_INPUT_INVALID', () => restartCommand(restartArgs(painted), step()));
  expect(paintingRefusal.message).toContain('INPUT_PAINTING_INVALID');

  writeFileSync(join(painted, 'inputs/other-bytes.png'), 'different synthetic bytes');
  step(); inputCommand(['add', 'inputs/other-bytes.png', painted, '--origin', 'different bytes']);
  commit(painted);
  refused(painted, 'RESTART_INPUT_INVALID', () => restartCommand(restartArgs(painted), step()));

  cpSync(join(painted, 'inputs/painting.png'), join(painted, 'inputs/painting-source.png'));
  step(); inputCommand(['add', 'inputs/painting-source.png', painted, '--origin', 'registered painting twin']);
  commit(painted);
  writeFileSync(join(painted, 'evidence/scene-background.png'), 'changed writer-valid bytes');
  const changedRefusal = refused(painted, 'RESTART_INPUT_INVALID', () => restartCommand(restartArgs(painted), step()));
  expect(changedRefusal.message).toContain('INPUT_FILE_CHANGED');
  cpSync(join(dir, 'evidence/scene-background.png'), join(painted, 'evidence/scene-background.png'));
  expect(restartCommand(restartArgs(painted), step()).exit).toBe(0);
  expect(load(painted).painting).toBe('inputs/painting-source.png');

  const undeclared = example(); const undeclaredRecord = load(undeclared);
  delete undeclaredRecord.painting;
  for (const raw of arr(undeclaredRecord.inputs)) delete obj(raw).at;
  save(undeclared, undeclaredRecord); commit(undeclared);
  cpSync(join(undeclared, 'inputs/painting.png'), join(undeclared, 'inputs/painting-source.png'));
  step(); inputCommand(['add', 'inputs/painting-source.png', undeclared, '--painting', '--origin', 'registered painting again']);
  commit(undeclared);
  const restarted = restartCommand(restartArgs(undeclared), step());
  expect(restarted.exit).toBe(0);
  expect(restarted.stdout).toContain('inputs[0] (inputs/preparation-source.svg), inputs[1] (inputs/painting.png), inputs[2] (evidence/scene-background.png)');
  expect(load(undeclared).painting).toBe('inputs/painting-source.png');
  expect(arr(load(undeclared).inputs).map(entry => obj(entry).path)).toEqual(['inputs/painting-source.png']);
});
