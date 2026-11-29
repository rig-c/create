import { expect, test } from 'bun:test';
import { cpSync, existsSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { outputSetHash, treeFiles } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { nextProject } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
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
  const dir = postFixture();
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
  cpSync(join(dir, 'outputs/direction'), join(dir, 'outputs/direction.next'), { recursive: true });
  rmSync(join(dir, build), { recursive: true });
  expect(moves()[0]?.command).toBe(`rig-create scene stage-compose ${dir} --compose-scene ${source}`);
  expect(stage(dir)).toEqual(result);
  expect(moves()[0]?.command).toBe(`rig-create record direction ${dir} --from outputs/direction.next --direction specs/direction/direction.json`);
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

test('SCENE_COMPOSE_STAGE_INVALID preserves a different occupied build and refuses symlinked staging', () => {
  const dir = fixture(undefined, 'example-current/project.json');
  const original = read(dir, 'project.json');
  const staged = `${build}/rig/motion.json`;
  writeFileSync(join(dir, staged), 'preserved stale motion\n');
  const inventory = treeFiles(dir, build);

  expect(() => stage(dir)).toThrow(expect.objectContaining({
    code: 'SCENE_COMPOSE_STAGE_INVALID', message: expect.stringContaining(`${staged}: staged file differs`),
  }));
  expect(treeFiles(dir, build)).toEqual(inventory);

  renameSync(join(dir, build), join(dir, 'derived/prior'));
  symlinkSync('prior', join(dir, build));
  expect(() => stage(dir)).toThrow(expect.objectContaining({
    code: 'SCENE_COMPOSE_STAGE_INVALID', message: expect.stringContaining(`${build}: expected a real staging directory`),
  }));
  expect(treeFiles(dir, 'derived/prior', build)).toEqual(inventory);
  expect(read(dir, 'project.json')).toEqual(original);
});
