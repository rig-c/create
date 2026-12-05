import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { outputSetHash, treeFiles } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { nextCommand, nextProject } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { Refusal } from '../src/refusal.ts';
import { currentComposeBuildMatches } from '../src/scene-stage-compose.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';

const build = 'derived/compose-character';
const source = 'specs/direction/compose-scene.json';
const now = EXAMPLE_ANCHOR + 60_000;
const stage = (dir: string) => sceneCommand(['stage-compose', dir, '--compose-scene', source]);
const read = (dir: string, path: string) => readFileSync(join(dir, path));

function useBuild(dir: string, path: string): void {
  const scene = obj(JSON.parse(read(dir, source).toString()));
  obj(arr(scene.characters)[0]).build = posix.relative(posix.dirname(source), path);
  writeFileSync(join(dir, source), JSON.stringify(scene));
}

function postFixture(): string {
  return fixture(project => {
    project.stage = 'post';
    project.advances = arr(project.advances).filter(move => !['direction-review', 'accepted'].includes(String(obj(move).stage)));
    project.signoffs = arr(project.signoffs).filter(signoff => obj(signoff).stage !== 'direction-review');
    delete obj(project.current).direction;
  }, 'example-current/project.json');
}

test('next offers the staging writer before compose and the writer copies the exact recorded files', () => {
  const dir = realpathSync(postFixture());
  const inventory = treeFiles(dir, build);
  const original = read(dir, 'project.json');
  renameSync(join(dir, build), join(dir, 'derived/prior'));
  const moves = () => nextProject(dir, now).moves.filter(move => move.field === 'current.direction');

  expect(moves()).toEqual([expect.objectContaining({
    command: `rig-create scene stage-compose ${dir} --compose-scene ${source}`,
    field: 'current.direction', role: 'agent',
  })]);
  expect(existsSync(join(dir, build))).toBe(false);
  const result = stage(dir);
  expect(result).toMatchObject({ exit: 0, stdout: expect.stringContaining(`${inventory.length} verified files`) });
  expect(stage(dir)).toEqual(result);
  expect(treeFiles(dir, build)).toEqual(inventory);
  expect(read(dir, 'project.json')).toEqual(original);
  expect(moves()).toEqual([expect.objectContaining({
    command: expect.stringContaining(`rig-parts compose --scene ${source} --out outputs/direction.next`),
    field: 'current.direction', role: 'producer',
  })]);
  const request = 'outputs/direction.next.motion-seams-request.json';
  const compose = moves()[0]?.command;
  expect(compose).toEndWith(` --motion-seams ${request}`
    + ` && (status=0; receipt=$(rig-parts compose --verify-motion-seams outputs/direction.next --motion-seams ${request} || { status=$?; printf .; exit "$status"; }; printf .) || status=$?; `
    + `receipt=\${receipt%.}; printf '%s' "$receipt"; `
    + `if [ "$status" -eq 1 ] && [ -n "$receipt" ] && [ "$receipt." = "$(printf '%s' "$receipt" | LC_ALL=C grep -E '^bound motion seams: SKIP — (NO_DECLARED_PAIRS|INCOMPLETE), [0-9]+ verified frame[(]s[)]; binding SHA-256 [a-f0-9]{64}$'; printf .)" ]; then exit 0; fi; exit "$status"))`);
  const bin = join(dir, 'node_modules/.bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'rig-parts'), '#!/bin/sh\nexit 97\n', { mode: 0o700 });
  const cli = nextCommand([dir, '--json'], now);
  expect(cli.exit, cli.stderr).toBe(0);
  const runnable = compose!.replaceAll('rig-parts compose ', 'bun x --no-install rig-parts compose ');
  expect(JSON.parse(cli.stdout).moves).toContainEqual(expect.objectContaining({
    field: 'current.direction', command: runnable, runnable_command: runnable,
  }));
  rmSync(join(bin, 'rig-parts'));
  cpSync(join(dir, 'outputs/direction'), join(dir, 'outputs/direction.next'), { recursive: true });
  rmSync(join(dir, build), { recursive: true });
  expect(moves()[0]?.command).toBe(`rig-create scene stage-compose ${dir} --compose-scene ${source}`);
  expect(stage(dir)).toEqual(result);
  const staged = 'outputs/direction.next';
  const evidence = join(dir, staged, 'motion-seams');
  const kept = join(dir, 'derived/prior-motion-seams');
  renameSync(evidence, kept);
  const incomplete = treeFiles(dir, staged);
  expect(moves()).toEqual([expect.objectContaining({
    command: null, role: 'producer', act: expect.stringContaining('DIRECTION_MOTION_SEAMS_MISSING'),
  })]);
  expect(moves()[0]?.act).toContain(`Preserve ${staged}`);
  expect(treeFiles(dir, staged)).toEqual(incomplete);
  expect(read(dir, 'project.json')).toEqual(original);
  renameSync(kept, evidence);
  expect(moves()[0]?.command).toBe(`rig-create record direction ${dir} --from ${staged} --direction specs/direction/direction.json`);
});

test('next and scene stage-compose accept the literal in-project build named by the scene', () => {
  const dir = postFixture();
  const destination = 'outputs/compose-character';
  const original = read(dir, 'project.json');
  useBuild(dir, destination);
  expect(sceneCommand(['write', dir, '--compose-scene', source], now).exit).toBe(0);
  expect(directionCommand(['write', dir, '--file', 'specs/direction/intent.json'], now).exit).toBe(0);
  const moves = () => nextProject(dir, now).moves.filter(move => move.field === 'current.direction');
  expect(moves()[0]?.command).toBe(`rig-create scene stage-compose ${dir} --compose-scene ${source}`);
  expect(stage(dir).exit).toBe(0);
  expect(treeFiles(dir, destination, build)).toEqual(treeFiles(dir, build));
  expect(moves()[0]?.command).toContain(`rig-parts compose --scene ${source}`);
  expect(read(dir, 'project.json')).toEqual(original);
});

test('scene stage-compose verifies an already combined outputs/rig in place', () => {
  const dir = postFixture();
  const destination = 'outputs/rig';
  cpSync(join(dir, build), join(dir, destination), { recursive: true });
  const files = treeFiles(dir, destination);
  const project = obj(JSON.parse(read(dir, 'project.json').toString()));
  const rig = obj(obj(project.current).rig);
  rig.files = files;
  rig.files_sha256 = outputSetHash(files);
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  const original = read(dir, 'project.json');
  useBuild(dir, destination);

  expect(stage(dir).exit).toBe(0);
  expect(treeFiles(dir, destination)).toEqual(files);
  expect(read(dir, 'project.json')).toEqual(original);
});

test('scene stage-compose copies adopted rig inputs to the literal in-project build', () => {
  const dir = tempDir();
  cpSync(join(import.meta.dir, '../templates/example-remesh'), dir, { recursive: true });
  const historical = obj(JSON.parse(read(dir, 'project.json').toString()));
  historical.amendments = [];
  historical.reopens = [];
  writeFileSync(join(dir, 'project.json'), JSON.stringify(historical));
  expect(recordCommand(['rig', dir, '--adopt'], now).exit).toBe(0);
  const original = read(dir, 'project.json');
  const project = obj(JSON.parse(original.toString()));
  const version = obj(obj(obj(project.current).rig).adopted).version;
  const folder = 'outputs/compose-character';
  writeFileSync(join(dir, 'compose-scene.json'), JSON.stringify({ spec: 'spine-parts-scene/1', characters: [{ build: folder }] }));

  expect(sceneCommand(['stage-compose', dir, '--compose-scene', 'compose-scene.json']).exit).toBe(0);
  expect(read(dir, `${folder}/rig/motion.json`)).toEqual(read(dir, `outputs/v${version}/out/rig/motion.json`));
  expect(read(dir, `${folder}/check/check.json`)).toEqual(read(dir, `evidence/v${version}/registration/check.json`));
  expect(read(dir, 'project.json')).toEqual(original);
});

test.each([
  ['.git/character', 'names protected repository or project metadata'],
  ['outputs/rig/new/character', 'overlaps the reserved producer tree outputs/rig'],
  ['outputs/direction.next/character', 'overlaps the reserved producer tree outputs/direction.next'],
  ['outputs/v3/out/character', 'names a numbered producer tree'],
])('SCENE_COMPOSE_STAGE_INVALID refuses to stage in %s', (path, reason) => {
  const dir = postFixture();
  useBuild(dir, path);
  expect(() => stage(dir)).toThrow(expect.objectContaining({
    code: 'SCENE_COMPOSE_STAGE_INVALID', message: expect.stringContaining(`${source}.characters[0].build: ${path} ${reason}`),
  }));
  expect(existsSync(join(dir, path))).toBe(false);
});

test.each([
  ['outputs/rig/rig.json'],
  ['outputs/rig/motion.json'],
  ['outputs/rig/check/check.json'],
  ['outputs/rig/images/torso.png'],
  ['outputs/parts/rig/parts.json'],
  ['outputs/parts/rig/parts/torso.png'],
  ['outputs/parts/rig/painting_in_rig.png'],
])('SCENE_COMPOSE_STAGE_INVALID leaves no build or record changes when %s differs', path => {
  const dir = fixture(undefined, 'example-current/project.json');
  rmSync(join(dir, build), { recursive: true });
  const original = read(dir, 'project.json');
  const changed = Buffer.concat([read(dir, path), Buffer.from('\n')]);
  writeFileSync(join(dir, path), changed);

  expect(() => stage(dir)).toThrow(expect.objectContaining({
    code: 'SCENE_COMPOSE_STAGE_INVALID', message: expect.stringContaining(`${path}: bytes differ from recorded SHA256`),
  }));
  expect(read(dir, 'project.json')).toEqual(original);
  expect(read(dir, path)).toEqual(changed);
  expect(existsSync(join(dir, build))).toBe(false);
});

test('SCENE_COMPOSE_STAGE_INVALID refuses an unbound required file even if the producer bytes exist', () => {
  const path = 'outputs/rig/motion.json';
  const dir = fixture(project => {
    const rig = obj(obj(project.current).rig);
    const files = arr(rig.files).map(obj).filter(file => file.path !== path);
    rig.files = files;
    rig.files_sha256 = outputSetHash(files.map(file => ({ path: String(file.path), sha256: String(file.sha256) })));
  }, 'example-current/project.json');
  rmSync(join(dir, build), { recursive: true });
  const original = read(dir, 'project.json');

  expect(existsSync(join(dir, path))).toBe(true);
  expect(() => stage(dir)).toThrow(expect.objectContaining({
    code: 'SCENE_COMPOSE_STAGE_INVALID', message: expect.stringContaining('current.rig.files: expected a recorded binding for rig/motion.json'),
  }));
  expect(read(dir, 'project.json')).toEqual(original);
  expect(existsSync(join(dir, build))).toBe(false);
});

function catchRefusal(run: () => unknown): { code: string; message: string; remedy: string } {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(Refusal);
    const refusal = error as Refusal;
    const parts = refusal.message.split('; ');
    expect(parts.length).toBe(2);
    return { code: refusal.code, message: refusal.message, remedy: parts[1]! };
  }
  throw new Error('expected stage-compose to throw a Refusal');
}

test('SCENE_COMPOSE_STAGE_INVALID preserves a different occupied build and refuses symlinked staging', () => {
  const dir = fixture(undefined, 'example-current/project.json');
  const original = read(dir, 'project.json');
  const staged = `${build}/rig/motion.json`;
  writeFileSync(join(dir, staged), 'preserved stale motion\n');
  const inventory = treeFiles(dir, build);

  const stale = catchRefusal(() => stage(dir));
  expect(stale.code).toBe('SCENE_COMPOSE_STAGE_INVALID');
  expect(stale.message).toContain(`${build}: staged bytes differ from the record (first differing file ${staged})`);
  expect(stale.remedy).toContain(`move ${build} to an unused path to preserve it`);
  expect(stale.remedy).toContain(`rig-create scene stage-compose --compose-scene ${source}`);
  expect(stale.message).not.toContain('restore the recorded inputs');
  expect(treeFiles(dir, build)).toEqual(inventory);

  renameSync(join(dir, build), join(dir, 'derived/prior'));
  symlinkSync('prior', join(dir, build));
  expect(() => stage(dir)).toThrow(expect.objectContaining({
    code: 'SCENE_COMPOSE_STAGE_INVALID', message: expect.stringContaining(`${build}: expected a real staging directory`),
  }));
  expect(treeFiles(dir, 'derived/prior', build)).toEqual(inventory);
  expect(read(dir, 'project.json')).toEqual(original);
});

test('#1261 SCENE_COMPOSE_STAGE_INVALID names the stale staging folder and move remedy, distinct from the source restore remedy', () => {
  const staleCases: ReadonlyArray<{
    name: string;
    file: string;
    expectedDetail: string;
    mutate: (dir: string) => void;
  }> = [
    {
      name: 'modified',
      file: `${build}/rig/motion.json`,
      expectedDetail: `first differing file ${build}/rig/motion.json`,
      mutate: dir => writeFileSync(join(dir, `${build}/rig/motion.json`), 'stale hand-staged motion\n'),
    },
    {
      name: 'extra',
      file: `${build}/extra.txt`,
      expectedDetail: `extra staged file ${build}/extra.txt`,
      mutate: dir => writeFileSync(join(dir, `${build}/extra.txt`), 'extra staged file\n'),
    },
    {
      name: 'missing',
      file: `${build}/rig/motion.json`,
      expectedDetail: `missing staged file ${build}/rig/motion.json`,
      mutate: dir => rmSync(join(dir, `${build}/rig/motion.json`)),
    },
  ];

  let staleRemedy = '';
  for (const scenario of staleCases) {
    const dir = postFixture();
    const recordedInventory = treeFiles(dir, build);
    const originalProject = read(dir, 'project.json');
    const parsedProject = obj(JSON.parse(originalProject.toString()));

    scenario.mutate(dir);
    const staleInventory = treeFiles(dir, build);
    expect(currentComposeBuildMatches(dir, parsedProject, build)).toBe(false);

    const refusal = catchRefusal(() => stage(dir));
    expect(refusal.code).toBe('SCENE_COMPOSE_STAGE_INVALID');
    expect(refusal.message.startsWith(`${build}: `)).toBe(true);
    expect(refusal.message).toContain('staged bytes differ from the record');
    expect(refusal.message).toContain(scenario.file);
    expect(refusal.message).toContain(scenario.expectedDetail);
    expect(refusal.remedy).toContain(build);
    expect(refusal.remedy).toContain('move');
    expect(refusal.remedy).toContain('preserve');
    expect(refusal.remedy).toContain('unused path');
    expect(refusal.remedy).toContain(`rig-create scene stage-compose --compose-scene ${source}`);
    expect(refusal.message).not.toContain('restore the recorded inputs');
    expect(read(dir, 'project.json')).toEqual(originalProject);
    expect(treeFiles(dir, build)).toEqual(staleInventory);
    staleRemedy = refusal.remedy;

    const preserved = `derived/prior-${scenario.name}`;
    renameSync(join(dir, build), join(dir, preserved));
    expect(stage(dir)).toMatchObject({
      exit: 0,
      stdout: expect.stringContaining(`staged compose build at ${build} (${recordedInventory.length} verified files)`),
    });
    expect(currentComposeBuildMatches(dir, parsedProject, build)).toBe(true);
    expect(treeFiles(dir, build)).toEqual(recordedInventory);
    expect(treeFiles(dir, preserved, build)).toEqual(staleInventory);
    expect(read(dir, 'project.json')).toEqual(originalProject);
  }

  const changedDir = postFixture();
  rmSync(join(changedDir, build), { recursive: true });
  const changedProject = read(changedDir, 'project.json');
  const sourceInput = 'outputs/rig/motion.json';
  writeFileSync(join(changedDir, sourceInput), Buffer.concat([read(changedDir, sourceInput), Buffer.from('\n')]));
  const changedRefusal = catchRefusal(() => stage(changedDir));
  expect(changedRefusal.code).toBe('SCENE_COMPOSE_STAGE_INVALID');
  expect(changedRefusal.message.startsWith(`${sourceInput}: `)).toBe(true);
  expect(changedRefusal.remedy).toContain('restore the recorded inputs');
  expect(changedRefusal.remedy).not.toBe(staleRemedy);
  expect(read(changedDir, 'project.json')).toEqual(changedProject);

  const missingDir = postFixture();
  rmSync(join(missingDir, build), { recursive: true });
  const missingProject = read(missingDir, 'project.json');
  rmSync(join(missingDir, sourceInput));
  const missingRefusal = catchRefusal(() => stage(missingDir));
  expect(missingRefusal.code).toBe('SCENE_COMPOSE_STAGE_INVALID');
  expect(missingRefusal.message.startsWith(`${sourceInput}: `)).toBe(true);
  expect(missingRefusal.remedy).toContain('restore the recorded inputs');
  expect(missingRefusal.remedy).not.toBe(staleRemedy);
  expect(read(missingDir, 'project.json')).toEqual(missingProject);
});
