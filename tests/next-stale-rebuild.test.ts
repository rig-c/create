import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { generateExampleParts } from '../scripts/generate-example-parts.ts';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { shellWord } from '../src/job-acts.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { obj } from './fixtures.ts';
import {
  CONFIG, MODEL, RIG_RUN, MOTION_RUN, BUILD_ARGS, put,
  binding, partsPackage, corePackage, staleFixture, readProject, readObject,
  replaceRig, next, stamp,
} from './next-stale-fixture.ts';

test('rig replay uses fresh sibling and nested directories, unchanged argv and producer-before-writer order', () => {
  const dir = staleFixture();
  const nested = "outputs/rig/actor's idle/render-run.json";
  const renderArgs = ['--candidate', '../check/build', '--animation', "idle's take", '--out=.'];
  put(dir, nested, { ...readObject(dir, MOTION_RUN), argv: renderArgs });
  replaceRig(dir, RIG_RUN, { recorded: true, runs: [
    { ...binding(dir, nested), spec: 'rigc-run/2', argv: renderArgs },
    { ...binding(dir, RIG_RUN), spec: 'rig-run/2', argv: BUILD_ARGS },
  ] });
  const project = readProject(dir);
  (project.current as { rig: JsonObject }).rig.built_from = [binding(dir, CONFIG)];
  put(dir, 'project.json', project);
  put(dir, CONFIG, { synthetic: 'updated config' });

  const bin = join(dir, 'node_modules/.bin');
  const trace = join(dir, 'replay.txt');
  mkdirSync(bin, { recursive: true });
  for (const executable of ['rig-parts', 'rigc', 'rig-create']) {
    writeFileSync(join(bin, executable), '#!/bin/sh\nprintf "%s\\n" "${0##*/}" "$PWD" "$@" >> "$REPLAY_TRACE"\n', { mode: 0o755 });
  }
  const report = next(dir);
  const command = report.moves.find(move => move.field === 'current.rig')?.command;
  if (typeof command !== 'string') throw new Error('next omitted the raw rig replay command');
  const versionWarnings = report.warnings?.filter(warning => warning.code === 'REBUILD_PRODUCER_VERSION_MISMATCH');
  expect(versionWarnings).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: 'current.rig.rebuild', message: expect.stringContaining(`${RIG_RUN} recorded @rig-c/parts ${partsPackage.version}`) }),
    expect.objectContaining({ path: 'current.rig.rebuild', message: expect.stringContaining(`${nested} recorded @rig-c/core ${corePackage.version}`) }),
  ]));
  const text = nextCommand([dir], testClock.now()).stdout;
  expect(text).toContain('WARN [REBUILD_PRODUCER_VERSION_MISMATCH]');
  const json = JSON.parse(nextCommand([dir, '--json'], testClock.now()).stdout) as NextReport;
  const move = json.moves.find(move => move.field === 'current.rig');
  expect(move?.command).toBe(command);
  const runnable = move!.runnable_command!;
  const launched = command
    .replace(' && rig-parts build ', ' && bun x --no-install rig-parts build ')
    .replace(' && rigc render ', ' && bun x --no-install rigc render ')
    .replace(' && rig-create record ', ' && bun x --no-install rig-create record ');
  expect(runnable).toBe(`(cd ${shellWord(realpathSync(dir))} && ${launched})`);
  expect(runnable).toContain(`test "$PWD" = ${shellWord(join(realpathSync(dir), 'outputs/rig.next'))}`);
  expect(runnable).not.toMatch(/export PATH=|node_modules\/\.bin/);
  expect(text).not.toMatch(/export PATH=|node_modules\/\.bin/);
  expect(text.split('\n').filter(line => line.endsWith(runnable))).toHaveLength(1);
  renameSync(join(bin, 'rigc'), join(bin, 'missing-rigc'));
  const partial = JSON.parse(nextCommand([dir, '--json'], testClock.now()).stdout) as NextReport;
  const partialMove = partial.moves.find(entry => entry.field === 'current.rig');
  if (!partialMove?.runnable_command) throw new Error('next omitted the partially qualified rig replay');
  expect(partialMove.command).toBe(command);
  const partialCommand = partialMove.runnable_command;
  expect(partialCommand).toContain(' && rigc render ');
  expect(partialCommand).toContain(' && bun x --no-install rig-parts build ');
  expect(partialCommand).not.toContain('bun x --no-install rigc');
  renameSync(join(bin, 'missing-rigc'), join(bin, 'rigc'));
  const run = () => Bun.spawnSync(['/bin/sh', '-c', runnable], { cwd: dirname(dir),
    env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}`, REPLAY_TRACE: trace }, stderr: 'pipe' });
  const output = join(dir, 'outputs');
  const redirected = join(dir, 'redirected-outputs');
  // Replace the parent after next has validated the run bytes, then try the printed command.
  renameSync(output, redirected);
  symlinkSync(redirected, output, 'dir');
  expect(run().exitCode).not.toBe(0);
  expect(existsSync(join(redirected, 'rig.next'))).toBe(false);
  expect(existsSync(trace)).toBe(false);
  rmSync(output);
  renameSync(redirected, output);
  const first = run();
  expect(first.stderr.toString()).toBe('');
  expect(first.exitCode).toBe(0);
  const lines = readFileSync(trace, 'utf8').trimEnd().split('\n');
  const root = realpathSync(dir);
  expect(lines).toEqual(['rig-parts', `${root}/outputs/rig.next`, ...BUILD_ARGS,
    'rigc', `${root}/outputs/rig.next/actor's idle`, 'render', ...renderArgs,
    'rig-create', root, 'record', 'rig', dir, '--from', 'outputs/rig.next', '--config', CONFIG]);
  expect(run().exitCode).not.toBe(0);
  expect(readFileSync(trace, 'utf8').trimEnd().split('\n')).toEqual(lines);
}, 30_000);

test('editing only animations_from stales current.rig and next replays the recorded rig-run/3 build', () => {
  const dir = staleFixture();
  const project = readProject(dir);
  delete project.current;
  put(dir, 'project.json', project);
  rmSync(join(dir, 'outputs/rig'), { recursive: true });
  const plate = join(dir, 'inputs/build');
  generateExampleParts(plate);
  const exampleSpecs = join(TEMPLATES_DIR, 'example-current/specs/rig');
  for (const name of ['config.json', 'interview-requirements.json']) {
    cpSync(join(exampleSpecs, name), join(dir, 'specs/rig', name));
  }
  const config = readObject(dir, CONFIG);
  const animations = 'specs/rig/animations.json';
  Object.assign(config.motion as JsonObject, { animations_from: 'animations.json' });
  put(dir, CONFIG, config);
  const writeAnimation = (angle: number) => put(dir, animations, {
    spec: 'rigc-motion/1', animations: { turn: { duration: 2, tracks: [
      { bone: 'body', property: 'rotate', keys: [{ t: 0, v: [0] }, { t: 2, v: [angle] }] },
    ] } },
  });
  writeAnimation(3);

  const bin = join(import.meta.dir, '../node_modules/.bin');
  const createBin = join(dir, 'bin');
  mkdirSync(createBin);
  symlinkSync(join(import.meta.dir, '../src/cli.ts'), join(createBin, 'rig-create'));
  const env = { ...process.env, PATH: [createBin, bin, process.env.PATH].join(delimiter), SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH };
  const producer = Bun.spawnSync(['rig-parts', 'build', '--config', CONFIG, '--source', 'inputs/build/painting.png',
    '--full', 'inputs/build/layers', '--requirements', 'specs/rig/interview-requirements.json', '--out', 'outputs/rig.next',
    '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes'], { cwd: dir, env, stderr: 'pipe' });
  expect(producer.exitCode, `${producer.stdout}\n${producer.stderr}`).toBe(0);
  expect(recordCommand(['rig', dir, '--from', 'outputs/rig.next', '--config', CONFIG], testClock.now()).exit).toBe(0);
  const { spec, argv, inputs } = readObject(dir, RIG_RUN);
  expect(spec).toBe('rig-run/3');
  expect(inputs).not.toContainEqual(expect.objectContaining({ path: expect.stringContaining('animations.json') }));
  expect(obj(obj(readProject(dir).current).rig).built_from).toContainEqual(binding(dir, animations));

  writeAnimation(1);
  const stale = expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig', message: expect.stringContaining(animations) });
  expect(checkProject(dir, undefined, { now: testClock.now() }).warnings).toContainEqual(stale);
  const report = next(dir);
  expect(report.warnings).toContainEqual(stale);
  expect(report.warnings?.filter(warning => warning.code === 'REBUILD_PRODUCER_VERSION_MISMATCH')).toEqual([]);
  const command = report.moves.find(move => move.field === 'current.rig')?.command;
  expect(command).toBeString();
  const replay = Bun.spawnSync(['/bin/sh', '-c', command!], { cwd: dir, env, stderr: 'pipe' });
  expect(replay.exitCode, `${replay.stdout}\n${replay.stderr}`).toBe(0);
  expect(readObject(dir, RIG_RUN).argv).toEqual(argv);
  expect(obj(obj(readProject(dir).current).rig).built_from).toContainEqual(binding(dir, animations));
  expect(next(dir).warnings?.filter(warning => warning.code === 'OUTPUT_STALE' && warning.path === 'current.rig') ?? []).toEqual([]);
}, 120_000);

test('a recorded rig check survives as a partial step when the preceding rig build arguments are absent', () => {
  const dir = staleFixture();
  const legacy = 'outputs/rig/run.json';
  const check = 'outputs/rig/check/check-run.json';
  const checkArgs = ['check', '--rig', '..', '--out', '.'];
  const { argv: _argv, ...build } = readObject(dir, RIG_RUN);
  put(dir, legacy, { ...build, spec: 'rig-run/1', command: 'rig' });
  rmSync(join(dir, RIG_RUN));
  put(dir, check, { spec: 'rig-run/2', package: partsPackage, command: 'check', ...stamp,
    outputs: [{ ...binding(dir, MODEL), path: 'build/skeleton.model.json' }], argv: checkArgs });
  replaceRig(dir, legacy, { recorded: true, runs: [{ ...binding(dir, check), spec: 'rig-run/2', argv: checkArgs }] });
  const move = next(dir).moves[0];
  expect(move?.command).toBeNull();
  expect(move?.act).toContain('Obtain the missing rig build arguments from the operator');
  expect(move?.runnable_command).toContain('/outputs/rig.next/check');
  expect(move?.runnable_command).toContain('rig-parts check --rig .. --out .');
  expect(move?.runnable_command).toContain(`rig-create record rig ${dir} --from outputs/rig.next --config ${CONFIG}`);
});

test('next refuses a changed recorded rig run before offering rebuild work', () => {
  const dir = staleFixture();
  const v2 = readObject(dir, RIG_RUN);
  put(dir, RIG_RUN, { ...v2, argv: [...BUILD_ARGS.slice(0, -1), '../rig'] });
  // The run is a recorded rig file, so check refuses it before any rebuild move (#1489).
  const report = next(dir);
  expect(report.refusals).toContainEqual(expect.objectContaining({
    code: 'CURRENT_RIG_FILES_CHANGED', field: 'current.rig.files', message: expect.stringContaining(`${RIG_RUN} is missing or differs`),
  }));
  expect(report.moves.some(move => move.command?.includes('rig-parts build --'))).toBe(false);
});

test.each([
  ['mismatched mirror', 'disagrees with the recorded rebuild spec or argv'],
  ['unsafe out', 'has no single effective --out . for safe staged replay'],
  ['Parts equals spelling', 'has no single effective --out . for safe staged replay'],
  ['duplicate out', 'has no single effective --out . for safe staged replay'],
  ['out consumed as a value', 'has no single effective --out . for safe staged replay'],
] as const)('next requires operator work for %s', (mode, reason) => {
  const dir = staleFixture();
  const v2 = readObject(dir, RIG_RUN);
  const unsafe = mode === 'Parts equals spelling' ? [...BUILD_ARGS.slice(0, -2), '--out=.']
    : mode === 'duplicate out' ? [...BUILD_ARGS, '--out', '../rig']
      : mode === 'out consumed as a value' ? [...BUILD_ARGS.slice(0, -2), '--head', '--out', '.']
        : [...BUILD_ARGS.slice(0, -1), '../rig'];
  if (mode !== 'mismatched mirror') put(dir, RIG_RUN, { ...v2, argv: unsafe });
  replaceRig(dir, RIG_RUN, { recorded: true, runs: [{ ...binding(dir, RIG_RUN), spec: 'rig-run/2', argv: unsafe }] });
  const move = next(dir).moves[0];
  expect(move?.command).toBeNull();
  expect(move?.act).toContain(reason);
  expect(move?.act).not.toContain('rig-parts build --');
});
