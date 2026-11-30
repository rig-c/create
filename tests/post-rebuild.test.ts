import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { nextProject } from '../src/next.ts';
import { composeRebuildCommand } from '../src/post-rebuild-compose.ts';
import { recordCommand } from '../src/record.ts';
import { stageCompose } from '../src/scene-stage-compose.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, fixture, obj } from './fixtures.ts';

const scenePath = 'specs/direction/compose-scene.json';
const directionPath = 'specs/direction/direction.json';
const intentPath = 'specs/direction/intent.json';
const motionPath = 'outputs/rig/motion.json';
const choicePath = 'evidence/interview/post_composition.json';
const build = 'derived/compose-character';
const partsCli = Bun.fileURLToPath(import.meta.resolve('@rig-c/parts/cli.ts'));

function setup(change: 'strength' | 'period' | 'removed' | 'added' | 'camera' | 'idle' | 'derived' | 'untiled') {
  const dir = fixture(project => {
    if (change === 'strength') return; // Also exercise a stale direction on an accepted project.
    project.stage = 'post';
    project.advances = arr(project.advances).filter(move => !['direction-review', 'accepted'].includes(String(obj(move).stage)));
    project.signoffs = arr(project.signoffs).filter(signoff => obj(signoff).stage !== 'direction-review');
  }, 'example-current/project.json');
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const write = (path: string, document: JsonObject) => {
    const bytes = `${JSON.stringify(document, null, 2)}\n`;
    writeFileSync(join(dir, path), bytes);
    return { path, sha256: sha256(Buffer.from(bytes)) };
  };
  const project = read('project.json');
  const rig = read('outputs/rig/rig.json');
  arr(rig.bones).map(obj).find(bone => bone.name === 'body')!.length = 48;
  rig.constraints = [{ type: 'physics', name: 'body_wind', bone: 'body', rotate: 1, inertia: 0 }];
  write('outputs/rig/rig.json', rig);
  const motion = read(motionPath);
  const clip = (duration: number, force: number): JsonObject => ({ duration, loop: true,
    tracks: [{ physics: 'body_wind', property: 'wind', keys: [{ t: 0, v: [0] }, { t: duration / 2, v: [force] }, { t: duration, v: [0] }] }] });
  const animations = obj(motion.animations);
  animations.wind = clip(2, 1);
  if (change === 'derived') obj(animations.idle).duration = 5;
  write(motionPath, motion);
  const originalMotion = read(motionPath);

  const composition = arr(obj(obj(project.interview).post).items).map(obj).find(item => item.id === 'post_composition')!;
  const guide = obj(composition.guide);
  const value = obj(guide.value);
  const compose = obj(value.compose);
  obj(compose.character).with_idle = { wind: change === 'untiled' ? false : 2 };
  compose.idle = { duration: 4 };
  const scene = read(scenePath);
  Object.assign(obj(arr(scene.characters)[0]), obj(compose.character));
  if (change === 'untiled') obj(arr(scene.characters)[0]).canvas_clip = true;
  obj(obj(scene.animations).idle).duration = 4;
  if (change === 'camera') scene.camera = { tracks: { idle: [{ t: 0, zoom: 1 }] } };
  const sceneBinding = write(scenePath, scene);
  if (change === 'camera') compose.camera_scene = sceneBinding;
  const set = read(choicePath);
  const [selected] = arr(obj(arr(set.asks)[0]).options).map(obj);
  selected!.fragment = value;
  selected!.reason = 'The take lasts 4 seconds.';
  obj(guide.choice).set = write(choicePath, set);
  const signoff = arr(project.signoffs).map(obj).find(row => row.stage === 'post-interview')!;
  signoff.answer_hashes = selectAnswerHashes(dir, project, signoff)!;

  const direction = read(directionPath);
  const current = obj(project.current);
  const priorDirection = obj(current.direction);
  if (change === 'derived') {
    obj(direction.citations).timing = { derived_from: 'composition', seconds: 5, loop: true };
    const binding = write(directionPath, direction);
    arr(priorDirection.built_from).map(obj).find(row => row.path === directionPath)!.sha256 = binding.sha256;
  }
  write(intentPath, { take: { duration: 4, loop: true }, citations: direction.citations! });

  switch (change) {
    case 'period': animations.wind = clip(3, 1); break;
    case 'removed': delete animations.wind; break;
    case 'added': animations.gust = clip(2, 1); break;
    case 'idle': obj(animations.idle).duration = 5; break;
    default: animations.wind = clip(2, 2); break;
  }
  write(motionPath, motion);
  const rigNode = obj(current.rig);
  const files = treeFiles(dir, 'outputs/rig');
  rigNode.files = files;
  rigNode.files_sha256 = outputSetHash(files);
  rigNode.at = new Date(EXAMPLE_NOW - 60_000).toISOString();
  write('project.json', project);
  if (change === 'camera') appendFileSync(join(dir, scenePath), ' ');
  return { dir, read, originalMotion, project };
}

const warning = (next: ReturnType<typeof nextProject>) => next.warnings?.find(row => row.code === 'POST_REBUILD_ANSWERS_CARRIED')?.message;
const reasks = (next: ReturnType<typeof nextProject>) => next.moves.filter(move => move.command?.startsWith('rig-create interview-options '));

function prepare(dir: string) {
  const scene = sceneCommand(['write', dir, '--compose-scene', scenePath], EXAMPLE_NOW);
  expect(scene.exit, scene.stderr).toBe(0);
  const direction = directionCommand(['write', dir, '--file', intentPath], EXAMPLE_NOW);
  expect(direction.exit, direction.stderr).toBe(0);
  const next = nextProject(dir, EXAMPLE_NOW);
  expect(next.refusals).toEqual([]);
  expect(next.moves).toContainEqual(expect.objectContaining({ command: `rig-create scene stage-compose ${dir} --compose-scene ${scenePath}` }));
  rmSync(join(dir, build), { recursive: true });
  const stage = stageCompose([dir, '--compose-scene', scenePath]);
  expect(stage.exit, stage.stderr).toBe(0);
  const ready = nextProject(dir, EXAMPLE_NOW);
  expect(ready.refusals).toEqual([]);
  const command = ready.moves.find(move => move.command?.startsWith('rig-create scene compose-rebuild '))?.command;
  const from = /--out (outputs\/direction\.next-[a-f0-9]{64})$/.exec(command ?? '')?.[1];
  expect(from, JSON.stringify(ready.moves)).toBeDefined();
  expect(command).toBe(`rig-create scene compose-rebuild ${dir} --out ${from}`);
  return from!;
}

const produce = (dir: string, from: string) => Bun.spawnSync([process.execPath, join(import.meta.dir, 'cli-at.ts'),
  new Date(EXAMPLE_NOW).toISOString(), 'scene', 'compose-rebuild', dir, '--out', from],
{ cwd: dir, stdout: 'pipe', stderr: 'pipe' });

test('a strength-only rebuild carries timing, verifies the pair through real Parts compose, then records direction', () => {
  const { dir, read, originalMotion } = setup('strength');
  expect(read(motionPath)).toEqual({
    ...originalMotion, animations: { ...obj(originalMotion.animations), wind: expect.objectContaining({
      ...obj(obj(originalMotion.animations).wind), tracks: [{ physics: 'body_wind', property: 'wind',
        keys: [{ t: 0, v: [0] }, { t: 1, v: [2] }, { t: 2, v: [0] }] }],
    }) },
  });
  const pending = nextProject(dir, EXAMPLE_NOW);
  expect(pending.refusals).toEqual([]);
  expect(pending.accepted).toBe(false);
  expect(reasks(pending)).toEqual([]);
  expect(warning(pending)).toContain('post_timing carried (its looping period matches');
  expect(warning(pending)).toContain('camera_depth carried pending compose');
  expect(warning(pending)).toContain('post_composition carried pending compose');
  const from = prepare(dir);

  // Copied pre-rebuild output cannot verify the replaced source.
  cpSync(join(dir, 'outputs/direction'), join(dir, from), { recursive: true });
  const stale = nextProject(dir, EXAMPLE_NOW);
  expect(warning(stale)).toContain('post_composition carried pending compose');
  expect(stale.moves.some(move => move.command?.startsWith('rig-create record direction '))).toBe(false);
  expect(stale.moves.find(move => move.field === 'current.direction')?.act).toMatch(/DIRECTION_COMPOSE_RUN_(SCENE|RIG)/);
  rmSync(join(dir, from), { recursive: true });

  const result = produce(dir, from);
  expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(0);
  const green = nextProject(dir, EXAMPLE_NOW);
  expect(reasks(green)).toEqual([]);
  expect(warning(green)).toContain('camera_depth carried (');
  expect(warning(green)).toContain('post_composition carried (');
  expect(warning(green)).not.toContain('pending compose');
  expect(green.moves).toContainEqual(expect.objectContaining({
    command: `rig-create record direction ${dir} --from ${from} --direction ${directionPath}`,
  }));
  const before = read('project.json').interview;
  const recorded = recordCommand(['direction', dir, '--from', from, '--direction', directionPath], EXAMPLE_NOW);
  expect(recorded.exit, recorded.stderr).toBe(0);
  expect(read('project.json').interview).toEqual(before);
}, 60_000);

test('a duration-only RED re-asks both against exact Parts evidence and rejects copied or stale evidence', () => {
  const { dir } = setup('period');
  const from = prepare(dir);
  const result = produce(dir, from);
  expect(result.exitCode).toBe(1);
  expect(result.stdout.toString()).toContain('FAIL  SCENE_WITH_IDLE_DURATION:');
  expect(existsSync(join(dir, from, 'compose-run.json'))).toBe(false);
  expect(existsSync(join(dir, from, 'check/check.json'))).toBe(false);
  expect(readFileSync(join(dir, from, 'compose.stdout'))).toEqual(Buffer.from(result.stdout));
  expect(readFileSync(join(dir, from, 'compose.stderr'))).toEqual(Buffer.from(result.stderr));
  const red = nextProject(dir, EXAMPLE_NOW);
  expect(reasks(red).map(({ field, act }) => [field, act])).toEqual([
    ['interview.post.items[camera_depth].guide', expect.stringContaining('SCENE_WITH_IDLE_DURATION: Parts refused the bound compose attempt for camera_depth and post_composition.')],
    ['interview.post.items[post_composition].guide', expect.stringContaining('SCENE_WITH_IDLE_DURATION: Parts refused the bound compose attempt for camera_depth and post_composition.')],
  ]);
  expect(warning(red)).toContain('post_timing carried');
  expect(warning(red)).not.toContain('pending compose');
  const archived = `${from}-archived`;
  renameSync(join(dir, from), join(dir, archived));
  cpSync(join(dir, archived), join(dir, from), { recursive: true });
  expect(reasks(nextProject(dir, EXAMPLE_NOW))).toEqual([]);
  rmSync(join(dir, from), { recursive: true });
  renameSync(join(dir, archived), join(dir, from));
  appendFileSync(join(dir, intentPath), ' ');
  expect(reasks(nextProject(dir, EXAMPLE_NOW))).toEqual([]);
}, 25_000);

test('a real non-numeric Parts refusal binds the staged input and re-asks both', () => {
  const { dir } = setup('untiled');
  const from = prepare(dir);
  const result = produce(dir, from);
  expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(1);
  expect(result.stdout.toString()).toContain('FAIL  SCENE_CHARACTER_CLIP_UNUSED:');
  const moves = reasks(nextProject(dir, EXAMPLE_NOW));
  expect(moves.map(move => move.act)).toEqual([
    expect.stringContaining('SCENE_CHARACTER_CLIP_UNUSED:'),
    expect.stringContaining('SCENE_CHARACTER_CLIP_UNUSED:'),
  ]);
  appendFileSync(join(dir, build, 'rig/motion.json'), ' ');
  expect(reasks(nextProject(dir, EXAMPLE_NOW))).toEqual([]);
}, 25_000);

test('a producer refusal concurrent with an intent edit keeps diagnostics without re-asking', () => {
  const { dir } = setup('period');
  const from = prepare(dir);
  expect(() => composeRebuildCommand([dir, '--out', from], EXAMPLE_NOW, (cwd, args) => {
    const result = spawnSync(process.execPath, [partsCli, ...args], { cwd });
    expect(result.stdout.toString()).toContain('FAIL  SCENE_WITH_IDLE_DURATION:');
    appendFileSync(join(dir, intentPath), ' ');
    return result;
  })).toThrow(expect.objectContaining({ code: 'POST_REBUILD_COMPOSE_INVALID' }));
  expect(readFileSync(join(dir, from, 'compose.stdout'), 'utf8')).toContain('FAIL  SCENE_WITH_IDLE_DURATION:');
  expect(reasks(nextProject(dir, EXAMPLE_NOW))).toEqual([]);
}, 25_000);

test.each(['usage', 'signal'] as const)('a %s exit cannot promote even a complete Parts refusal transcript', mode => {
  const { dir, read } = setup('period');
  const from = prepare(dir);
  const run = (cwd: string, args: string[]) => {
    const result = spawnSync(process.execPath, [partsCli, ...args], { cwd });
    expect(result.stdout.toString()).toContain('FAIL  SCENE_WITH_IDLE_DURATION:');
    return mode === 'usage' ? { ...result, status: 2 } : { ...result, status: null, signal: 'SIGTERM' as const };
  };
  const wrapper = () => composeRebuildCommand([dir, '--out', from], EXAMPLE_NOW, run);
  if (mode === 'usage') expect(wrapper()).toBe(2);
  else expect(wrapper).toThrow(expect.objectContaining({ code: 'POST_REBUILD_COMPOSE_INVALID' }));
  expect(read(`${from}/compose-attempt.json`)).toMatchObject(mode === 'usage' ? { exit: 2, signal: null } : { exit: null, signal: 'SIGTERM' });
  expect(reasks(nextProject(dir, EXAMPLE_NOW))).toEqual([]);
}, 25_000);

test.each([['removed', 'extra ["wind"]'], ['added', 'missing ["gust"]']] as const)(
  'a %s physics clip re-asks composition before starting Parts', (change, diagnostic) => {
    const { dir } = setup(change);
    const next = nextProject(dir, EXAMPLE_NOW);
    expect(reasks(next).map(({ act }) => act)).toEqual([expect.stringContaining('COMPOSE_WIND_DECLARATION:')]);
    expect(reasks(next)[0]!.act).toContain(diagnostic);
    expect(next.moves.some(move => move.command?.includes('compose-rebuild'))).toBe(false);
  });

test('changed selected camera scene bytes re-ask camera and the composition that owns the binding', () => {
  const { dir } = setup('camera');
  const next = nextProject(dir, EXAMPLE_NOW);
  expect(reasks(next).map(({ field, act }) => [field, act])).toEqual([
    ['interview.post.items[camera_depth].guide', expect.stringContaining('INTERVIEW_CAMERA_SCENE_INVALID:')],
    ['interview.post.items[post_composition].guide', expect.stringContaining('INTERVIEW_CAMERA_SCENE_INVALID:')],
  ]);
  expect(next.moves.some(move => move.command?.includes('compose-rebuild'))).toBe(false);
});

test('an idle period change re-asks timing while a bound matching derived citation carries it', () => {
  const changed = nextProject(setup('idle').dir, EXAMPLE_NOW);
  expect(reasks(changed).map(({ act }) => act)).toEqual([expect.stringContaining('POST_TIMING_TILED_MISMATCH:')]);
  const derived = nextProject(setup('derived').dir, EXAMPLE_NOW);
  expect(reasks(derived)).toEqual([]);
  expect(warning(derived)).toContain('post_timing carried (its derived citation matches');
});
