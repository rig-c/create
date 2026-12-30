import { expect, test } from 'bun:test';
import { cpSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { asArray, checkProject } from '../src/check.ts';
import { CURRENT_SCENE_PATH, CURRENT_SCENE_SPEC } from '../src/scene.ts';
import { nextCommand } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { type JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { tempDir } from './helpers.ts';
import {
  RENDER_ARGS, readObject, CONFIG, MODEL, FRAMES, MOTION_RUN,
  put, binding, currentNode, staleFixture, readProject, next,
  motionReplayCommand, directionWriters, stageCompose,
} from './next-stale-fixture.ts';

test('next offers the stale cascade after parts is replaced, while check still warns and the stage stays accepted', () => {
  const dir = staleFixture();
  const report = checkProject(dir, undefined, { now: testClock.now(), readOnly: true });
  const fields = ['current.rig', 'current.motion', 'current.direction'];
  expect(report.refusals).toEqual([]);
  expect(report.warnings.filter(f => f.code === 'OUTPUT_STALE').map(f => f.path)).toEqual(fields);
  const result = next(dir);
  expect(result).toMatchObject({ stage: 'accepted', accepted: true, refusals: [], awaits: fields });
  expect(result.moves.map(move => move.field)).toEqual(fields);
  const [rig, motion, direction] = result.moves;
  expect(rig?.command).toBeNull();
  expect(rig?.act).toContain('Have the operator incorporate the current parts into the assembly inputs');
  expect(rig?.act).toContain('rig-parts build ');
  expect(rig?.act).toContain(`After rebuilding, run rig-create record rig ${dir} --from outputs/rig.next --config ${CONFIG}`);
  expect(motion).toEqual({
    role: 'producer', field: 'current.motion', awaits: 'current.motion', command: motionReplayCommand(dir),
    act: 'current.motion: stale, upstream rig is stale. Use the current upstream inputs. Rebuild in outputs/motion.next, then record the green output.',
  });
  expect(direction?.command).toBeNull();
  const directionSteps = 'Record the current rig and motion first. Resolve characters[0].build relative to the Parts scene referenced by specs/direction/scene.json (for example, to derived/compose-character). '
    + stageCompose(dir, "'<Parts scene file>'")
    + directionWriters(dir, "'<Parts scene file>'");
  expect(direction?.act).toBe(`current.direction: stale, upstream motion is stale. ${directionSteps}`);
  const human = nextCommand([dir], testClock.now());
  expect(human.exit).toBe(0);
  expect(human.stdout).toContain(motionReplayCommand(dir));
  expect(human.stdout).toContain(directionSteps);
  expect(human.stdout).not.toContain('when the installed version provides it');
});

test.each([['derived/compose-input'], ['outputs/rig']])('stale direction follows the Parts scene character build at %s', build => {
  const dir = staleFixture();
  const scene = 'specs/custom/shot.json';
  put(dir, scene, { spec: 'spine-parts-scene/1', characters: [{ id: 'actor', build: `../../${build}` }] });
  put(dir, CURRENT_SCENE_PATH, { schema: CURRENT_SCENE_SPEC, compose: binding(dir, scene) });

  const report = next(dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.direction' }));
  const move = report.moves.find(move => move.field === 'current.direction');
  expect(move).toMatchObject({ role: 'agent', awaits: 'current.direction', command: null });
  const direct = build === 'outputs/rig';
  const hint = direct ? 'Use outputs/rig directly if it already supplies the Parts compose layout (characters[0].build in specs/custom/shot.json). For split outputs, point characters[0].build at a separate in-project staging folder. ' : '';
  expect(move?.act).toBe(`current.direction: stale, upstream motion is stale. Record the current rig and motion first. ${hint}${stageCompose(dir, scene, direct ? undefined : build)}${directionWriters(dir, scene)}`);
  expect(move?.act).not.toContain('derived/compose-character');
});

test('stale motion with an unsafe output argument gives a manual recording move', () => {
  const dir = staleFixture();
  put(dir, MOTION_RUN, { ...readObject(dir, MOTION_RUN), argv: [...RENDER_ARGS.slice(0, -1), '--out=../motion'] });
  const project = readProject(dir);
  (project.current as JsonObject).motion = currentNode(dir, 'motion', MOTION_RUN, FRAMES, [MODEL]);
  put(dir, 'project.json', project);

  const move = next(dir).moves.find(move => move.field === 'current.motion');
  expect(move).toEqual({
    role: 'agent', field: 'current.motion', awaits: 'current.motion', command: null,
    act: 'current.motion: stale, upstream rig is stale. '
      + `Rebuild arguments need operator review (${MOTION_RUN} has no single effective --out . for safe staged replay). `
      + 'Obtain the render arguments from the operator and render into a fresh outputs/motion.next. '
      + `After rebuilding, run rig-create record motion ${dir} --from outputs/motion.next.`,
  });
});

test('parts appears first when its config changes, with operator work for the legacy assemble receipt', () => {
  const dir = staleFixture();
  put(dir, CONFIG, { synthetic: 'updated config' });
  const moves = next(dir).moves;
  expect(moves.map(move => move.field)).toEqual(['current.parts', 'current.rig', 'current.motion', 'current.direction']);
  expect(moves[0]?.command).toBeNull();
  expect(moves[0]?.act).toContain('Obtain the assemble and parts-check arguments from the operator');
  expect(moves[0]?.act).toContain(`rig-create record parts ${dir} --from outputs/parts.next --config ${CONFIG}`);
});

test('#1111 a changed input preserves the adopted rig and names the missing rebuild recipe', () => {
  const dir = join(tempDir('next-stale-adopted-'), 'project');
  cpSync(join(import.meta.dir, '../templates/example-chain'), dir, { recursive: true });
  expect(recordCommand(['rig', dir, '--adopt'], testClock.now()).exit).toBe(0);
  const project = readProject(dir);
  const rig = (project.current as { rig: JsonObject }).rig;
  const config = 'specs/rig/rebuild-input.json';
  put(dir, config, { synthetic: 'original input' });
  rig.built_from = [...asArray(rig.built_from), binding(dir, config)];
  put(dir, 'project.json', project);

  const retained = 'outputs/v1/out/check/build/skeleton.model.json';
  const projectBytes = readFileSync(join(dir, 'project.json'));
  const modelBytes = readFileSync(join(dir, retained));
  const fresh = next(dir);
  expect(fresh.moves.filter(move => move.field === 'current.rig')).toEqual([
    expect.objectContaining({ command: `rig-create handoff ${dir} --json` }),
  ]);

  put(dir, config, { synthetic: 'changed input' });
  const changed = next(dir);
  expect(changed.refusals).toEqual([]);
  expect(changed.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig',
    message: expect.stringContaining(config) }));
  const repair = changed.moves.find(move => move.field === 'current.rig');
  expect(repair).toMatchObject({ role: 'agent', command: null, awaits: 'current.rig' });
  expect(repair?.act).toContain('Retain the previous rig at outputs/v1/out');
  expect(repair?.act).toContain('REBUILD_ARGS_UNRECORDED: current.rig.rebuild');
  expect(repair?.act).toContain('the retained output can be reused for its recorded inputs');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(projectBytes);
  expect(readFileSync(join(dir, retained))).toEqual(modelBytes);
});

test.each(['missing', 'changed'])('#1688 a %s rig model blocks replay and preserves downstream stale warnings', fault => {
  const dir = staleFixture();
  if (fault === 'missing') renameSync(join(dir, MODEL), join(dir, 'saved-model.json'));
  else put(dir, MODEL, { synthetic: 'changed model' });
  const original = readFileSync(join(dir, 'project.json'));
  const report = next(dir);
  expect(report.refusals).toContainEqual(expect.objectContaining({
    code: 'CURRENT_RIG_FILES_CHANGED', field: 'current.rig.files',
  }));
  expect(report.moves.some(move => move.command?.includes('rig-parts build'))).toBe(false);
  const checked = checkProject(dir, undefined, { now: testClock.now(), readOnly: true });
  expect(checked.warnings.filter(f => f.code === 'OUTPUT_STALE').map(f => f.path))
    .toEqual(['current.rig', 'current.motion', 'current.direction']);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(original);
});
