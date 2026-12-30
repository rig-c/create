import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { outputSetHash, treeFiles } from '../src/current.ts';
import { COMPOSE_CHECK_PATH, CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { MOTION_LOOP_SEAM_POLICY_PATH } from '../src/motion-loop-seam.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { arr, obj } from './fixtures.ts';
import { run, treeDigest } from './helpers.ts';
import { manualScene, manualIntent, example, atCli, fixture } from './composition-writer-fixture.ts';

test('next uses Parts placement before composing and preserves occupied staging after a real refusal', () => {
  const f = fixture();
  f.repick('alternative', 'Use the take with clipping.\n');
  for (const path of [manualScene, manualIntent]) rmSync(join(f.dir, path));
  expect(f.next().moves.find(entry => entry.field === CURRENT_SCENE_PATH)?.command)
    .toEndWith('--from-composition --canvas-clip');
  expect(f.seal().exit).toBe(0);
  const scene = String(f.source().path);
  const from = 'outputs/direction.next';
  expect(f.cli('scene', 'stage-compose', f.dir, '--compose-scene', scene).code).toBe(0);
  const partsCli = Bun.fileURLToPath(import.meta.resolve('@rig-c/parts/bin/rig-parts.cjs'));
  const red = run([process.execPath, partsCli, 'compose', '--scene', scene, '--out', from], f.dir, {
    PATH: [dirname(process.execPath), process.env.PATH].join(delimiter), TMPDIR: tmpdir(),
  });
  expect(red.code).toBe(1);
  expect(red.stdout + red.stderr).toContain('SCENE_CHARACTER_INSIDE_CANVAS');

  const occupied = () => {
    const move = f.next().moves.find(entry => entry.field === 'current.direction');
    expect(move).toMatchObject({ command: null });
    expect(move?.act).toContain('If Parts reports SCENE_CHARACTER_INSIDE_CANVAS');
    expect(move?.act).toContain('--from-composition --canvas-clip');
    return move;
  };
  if (existsSync(join(f.dir, from))) {
    const refused = treeDigest(f.dir);
    expect(occupied()?.act).toContain(`Preserve ${from}`);
    expect(treeDigest(f.dir)).toEqual(refused);
    renameSync(join(f.dir, from), join(f.dir, 'outputs/direction.refused'));
  }
  const unoccupied = f.next();
  expect(unoccupied.moves.find(entry => entry.field === CURRENT_SCENE_PATH)?.command)
    .toEndWith('--from-composition --canvas-clip');
  expect(unoccupied.moves.some(entry => entry.command?.includes('rig-parts compose --scene'))).toBe(false);
  mkdirSync(join(f.dir, from), { recursive: true });
  writeFileSync(join(f.dir, from, 'prior-output'), 'retain this output\n');
  const before = treeDigest(f.dir);
  expect(occupied()?.act).toContain(`Preserve ${from}`);
  expect(treeDigest(f.dir)).toEqual(before);
  expect(f.seal('--canvas-clip').exit).toBe(0);
  expect(obj(arr(f.read(String(f.source().path)).characters)[0]).canvas_clip).toBe(true);
  expect(f.next().moves.find(entry => entry.field === 'current.direction')?.act).not.toContain('--canvas-clip');
});

test('next prints a runnable scene write for a generated scene after a rig rebuild', () => {
  const f = fixture();
  rmSync(join(f.dir, manualScene));
  rmSync(join(f.dir, manualIntent));
  expect(f.next().moves.find(move => move.field === CURRENT_SCENE_PATH)?.command).toEndWith('--from-composition');
  expect(f.seal('--canvas-clip').exit).toBe(0);
  const prior = String(f.source().path);
  const priorBytes = readFileSync(join(f.dir, prior));

  const project = f.read('project.json');
  const current = obj(project.current);
  const rig = obj(current.rig);
  // Isolate the new model binding without changing the geometry or animation.
  const model = 'outputs/rig/check/build/skeleton.model.json';
  writeFileSync(join(f.dir, model), `${readFileSync(join(f.dir, model), 'utf8')}\n`);
  const files = treeFiles(f.dir, 'outputs/rig');
  rig.files = files;
  rig.files_sha256 = outputSetHash(files);
  rig.at = new Date(f.now - 20_000).toISOString();
  const motion = obj(current.motion);
  obj(arr(motion.built_from).find(input => obj(input).path === model)).sha256 = files.find(file => file.path === model)!.sha256;
  motion.at = new Date(f.now - 19_000).toISOString();
  f.put('project.json', project);

  const next = f.next();
  const move = next.moves.find(entry => entry.field === CURRENT_SCENE_PATH);
  expect(move?.command, JSON.stringify({ moves: next.moves, refusals: next.refusals })).toBeString();
  const bin = join(f.dir, 'rig-create');
  writeFileSync(bin, '#!/bin/sh\nexec "$CREATE_TEST_BUN" "$CREATE_TEST_CLI" "$CREATE_TEST_AT" "$@"\n', { mode: 0o700 });
  const result = run(['sh', '-c', move!.command!], f.dir, {
    CREATE_TEST_BUN: process.execPath, CREATE_TEST_CLI: atCli, CREATE_TEST_AT: new Date(f.now).toISOString(),
    PATH: `${f.dir}:${process.env.PATH ?? ''}`,
  });
  expect(result.code, `${move!.command}\n${move!.act}\n${result.stdout}${result.stderr}`).toBe(0);
  expect(move?.command).toEndWith('--from-composition --canvas-clip');
  expect(f.source().path).not.toBe(prior);
  expect(readFileSync(join(f.dir, prior))).toEqual(priorBytes);
  expect(existsSync(join(f.dir, manualScene))).toBe(false);
  expect(existsSync(join(f.dir, manualIntent))).toBe(false);
});

test('next offers clipped resealing in a composition-only rebuild and preserves occupied staging', () => {
  const f = fixture();
  f.repick('alternative', 'Use the take with clipping.\n');
  expect(f.seal().exit).toBe(0);
  const project = f.read('project.json');
  // Re-recording the same rig bytes changes the option context, but leaves the derived scene identical.
  obj(obj(project.current).rig).at = new Date(f.now - 20_000).toISOString();
  // Keep the unchanged motion fresh against the re-recorded rig to isolate the direction retry.
  obj(obj(project.current).motion).at = new Date(f.now - 19_000).toISOString();
  f.put('project.json', project);
  const next = f.next();
  expect(next.moves.find(entry => entry.field === CURRENT_SCENE_PATH)?.command)
    .toEndWith('--from-composition --canvas-clip');
  expect(next.moves.some(entry => entry.command?.includes('rig-parts compose --scene'))).toBe(false);
  expect(f.seal('--canvas-clip').exit).toBe(0);
  const compose = f.next().moves.find(entry => entry.field === 'current.direction');
  const from = /--out (outputs\/direction\.next-[a-f0-9]{64})/.exec(compose?.command ?? '')?.[1];
  expect(from, JSON.stringify(next)).toBeDefined();
  expect(f.seal().exit).toBe(0);
  mkdirSync(join(f.dir, from!), { recursive: true });
  writeFileSync(join(f.dir, from!, 'prior-output'), 'retain this output\n');
  const before = treeDigest(f.dir);
  const after = f.next();
  const occupied = after.moves.find(entry => entry.field === 'current.direction');
  expect(occupied, JSON.stringify({ moves: after.moves, refusals: after.refusals })).toBeDefined();
  expect(occupied?.command).toBeNull();
  expect(occupied?.act).toContain('DIRECTION_COMPOSE_RUN');
  expect(occupied?.act).toContain(`Preserve ${from}`);
  expect(occupied?.act).toContain('--from-composition --canvas-clip');
  expect(treeDigest(f.dir)).toEqual(before);
});

test('public next commands seal the pick, stage and compose with Parts, then record direction', () => {
  const f = fixture(EXAMPLE_NOW);
  for (const path of [manualScene, manualIntent]) rmSync(join(f.dir, path));
  const bin = join(f.dir, 'scratch/bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'rig-create'), '#!/bin/sh\nexec "$CREATE_TEST_BUN" "$CREATE_TEST_CLI" "$CREATE_TEST_AT" "$@"\n', { mode: 0o700 });
  const env = {
    CREATE_TEST_BUN: process.execPath, CREATE_TEST_CLI: atCli, CREATE_TEST_AT: new Date(f.now).toISOString(),
    TMPDIR: tmpdir(), PATH: `${bin}:${resolve(import.meta.dir, '../node_modules/.bin')}:${process.env.PATH ?? ''}`,
  };
  const next = () => {
    const result = f.cli('next', f.dir, '--json');
    // The walk runs on the generated worked example, so next names its seeded publications.
    expect({ exit: result.code, stderr: result.stderr }).toEqual({ exit: 0, stderr: 'generated example: publications are seeded\n' });
    return (JSON.parse(result.stdout) as { moves: { field: string; act: string; command: string | null; runnable_command?: string }[] }).moves;
  };
  const execute = (fragment: string, expectedSkip = false) => {
    const move = next().find(entry => entry.command?.includes(fragment));
    expect(move).toBeDefined();
    const command = move!.runnable_command ?? move!.command!;
    const result = run(['sh', '-c', command], f.dir, env);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    if (expectedSkip) expect(result.stdout).toMatch(/^bound motion seams: SKIP — (?:NO_DECLARED_PAIRS|INCOMPLETE), \d+ verified frame\(s\); binding SHA-256 [a-f0-9]{64}$/m);
    return command;
  };
  execute('--from-composition');
  expect(next().some(move => move.command?.includes('scene stage-compose') && move.command.includes(' && rig-parts compose '))).toBe(true);
  // An occupied staging slot from an older pick is never the current record move.
  const staged = join(f.dir, 'outputs/direction.next');
  cpSync(join(example, 'outputs/direction'), staged, { recursive: true });
  const stale = treeDigest(staged);
  expect(next().some(move => move.command?.includes('rig-create record direction '))).toBe(false);
  expect(treeDigest(staged)).toEqual(stale);
  rmSync(staged, { recursive: true });
  const compose = execute('rig-parts compose ', true);
  const bundle = join(staged, 'motion-seams');
  const heldBundle = join(f.dir, 'scratch/motion-seams');
  renameSync(bundle, heldBundle);
  const unattested = treeDigest(staged);
  const guard = compose.indexOf(' && (status=0; receipt=$(');
  expect(guard).toBeGreaterThan(0);
  const refused = run(['sh', '-ec', compose.slice(guard + ' && '.length, -1)], f.dir, env);
  expect(refused).toMatchObject({ code: 1, stdout: expect.stringContaining('COMPOSE_MOTION_SEAMS_BINDING'), stderr: '' });
  const holds = next().filter(move => move.command === null).map(move => move.act);
  expect(holds).toContainEqual(expect.stringMatching(/DIRECTION_MOTION_SEAMS_MISSING:.*Preserve outputs\/direction\.next/));
  expect(treeDigest(staged)).toEqual(unattested);
  renameSync(heldBundle, bundle);
  expect(next().some(move => move.command?.includes('rig-create record direction '))).toBe(true);
  const sealed = f.read(CURRENT_DIRECTION_PATH);
  const generated = String(f.source().path);
  const original = readFileSync(join(f.dir, generated));
  const manual = f.read(generated);
  obj(arr(manual.plates)[0]).provenance = 'generated';
  f.put(manualScene, manual);
  f.put(manualIntent, {
    take: sealed.take!,
    citations: { composition: { guide: 'post_composition', asks: ['post_composition'], quote: f.answer.verbatim! } },
  });
  expect(sceneCommand(['write', f.dir, '--compose-scene', manualScene], f.now).exit).toBe(0);
  expect(directionCommand(['write', f.dir, '--file', manualIntent], f.now).exit).toBe(0);
  const previousOutput = treeDigest(staged);
  const move = f.next().moves.find(entry => entry.field === 'current.direction');
  expect(move).toMatchObject({ command: null, act: expect.stringContaining('DIRECTION_COMPOSE_RUN_SCENE') });
  expect(treeDigest(staged)).toEqual(previousOutput);
  expect(readFileSync(join(f.dir, generated))).toEqual(original);

  // The prior run still identifies generated staging if its check report is missing and no seam policy applies.
  const stagedCheck = join(staged, COMPOSE_CHECK_PATH);
  const savedCheck = join(f.dir, 'scratch/prior-check.json');
  const seamPolicy = join(f.dir, MOTION_LOOP_SEAM_POLICY_PATH);
  const savedPolicy = join(f.dir, 'scratch/seam-policy.json');
  renameSync(stagedCheck, savedCheck);
  renameSync(seamPolicy, savedPolicy);
  const incomplete = treeDigest(staged);
  expect(f.next().moves.find(entry => entry.field === 'current.direction')).toMatchObject({
    command: null, act: expect.stringContaining('Preserve outputs/direction.next'),
  });
  expect(treeDigest(staged)).toEqual(incomplete);
  renameSync(savedCheck, stagedCheck);
  renameSync(savedPolicy, seamPolicy);
  expect(f.seal().exit).toBe(0);
  execute('rig-create record direction ');
  const project = f.read('project.json');
  expect(obj(project.current).direction).toBeDefined();
  expect(checkProject(f.dir, project, { now: f.now }).refusals).toEqual([]);
}, 60_000);
