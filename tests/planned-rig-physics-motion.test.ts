import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng, encodePng } from '@rig-c/core/plate';
import { checkProject, PLANNED_STEP_OUTPUTS_SINCE } from '../src/check.ts';
import { sha256 } from '../src/current.ts';
import { planCommand } from '../src/plan-writers.ts';
import { derivedCommand } from '../src/prepared-inputs.ts';
import { recordCommand } from '../src/record.ts';
import { TEST_NOW } from './clock.ts';
import { arr, fixture, obj, retimeFixture, step } from './fixtures.ts';
import { code, undeclared, missingMotion, missingLayers, path, read, write, check, next, motionProject, expectRefusedWrite, status, advance, incomplete, cutoff, dateCompletion, stampLayers, waiveDirection, runShownWriter } from './planned-rig-physics-fixture.ts';

test.each(['direction', 'accepted'])('a retained missing render blocks advance to %s and next offers render before done', target => {
  const dir = motionProject(project => {
    step(project, 'constraints').physics_required = false;
    delete obj(project.current).motion;
    if (target === 'accepted') waiveDirection(project);
  });
  expect(check(dir).refusals.map(finding => finding.code)).toEqual([missingMotion]);
  expectRefusedWrite(dir, missingMotion, () => advance(dir, target));
  expect(next(dir).moves.some(move => move.command?.includes('rigc render '))).toBe(true);
  expect(status(dir, 'motion', 'in-progress').exit).toBe(0);
  expectRefusedWrite(dir, incomplete, () => advance(dir, target));
  expectRefusedWrite(dir, missingMotion, () => status(dir, 'motion', 'done', TEST_NOW + 1));
  expect(next(dir).moves.some(move => move.command?.startsWith('rig-create step-status motion done '))).toBe(false);

  cpSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'), { recursive: true });
  expect(next(dir).moves.some(move => move.command?.startsWith('rig-create record motion '))).toBe(true);
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], TEST_NOW + 2).exit).toBe(0);
  expect(next(dir).moves.some(move => move.command?.startsWith('rig-create step-status motion done '))).toBe(true);
  expect(status(dir, 'motion', 'done', TEST_NOW + 3).exit).toBe(0);
  expect(advance(dir, target).exit).toBe(0);
});

test('a recorded motion digest mismatch and an unbound layer run are both durable refusals', () => {
  const dir = motionProject(project => {
    step(project, 'constraints').physics_required = false;
    stampLayers(project);
    project.derived = [];
  });
  writeFileSync(join(dir, 'outputs/motion/frames.json'), '{}');
  expect(check(dir).refusals).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: missingMotion, path: 'plan.steps[motion]' }),
    expect.objectContaining({ code: missingLayers, path: 'plan.steps[seethrough]' }),
  ]));
});

test.each([-1, 0, 1])('only the motion output finding uses the completion timestamp at cutoff offset %i ms', offset => {
  const dir = motionProject(project => {
    step(project, 'constraints').physics_required = true;
    project.derived = [];
    delete obj(project.current).motion;
    for (const id of ['seethrough', 'constraints', 'motion']) dateCompletion(step(project, id), cutoff + offset);
  });
  const report = check(dir);
  const advice = next(dir);
  const layers = expect.objectContaining({ code: missingLayers, path: 'plan.steps[seethrough]' });
  expect(report.warnings).toContainEqual(layers);
  expect(report.refusals).not.toContainEqual(layers);
  expect(report.refusals).toContainEqual(expect.objectContaining({ code, path }));
  expect(advice.refusals).toContainEqual(expect.objectContaining({ code, field: path }));
  const motion = { code: missingMotion, path: 'plan.steps[motion]' };
  expect(report[offset < 0 ? 'warnings' : 'refusals']).toContainEqual(expect.objectContaining(motion));
  expect(report[offset < 0 ? 'refusals' : 'warnings']).not.toContainEqual(expect.objectContaining(motion));
  expect(advice[offset < 0 ? 'warnings' : 'refusals']).toContainEqual(expect.objectContaining(
    offset < 0 ? motion : { code: motion.code, field: motion.path }));
});

test.each([false, true])('historical numbered steps keep their output semantics after adoption=%s', adopted => {
  const dir = fixture(project => {
    project.derived = [];
    if (adopted) project.current = {};
  }, 'example-numbered/example-project.json');
  const report = check(dir);
  const codes = [...report.refusals, ...report.warnings].map(finding => finding.code);
  expect(codes).not.toContain(missingLayers);
  expect(codes).not.toContain(missingMotion);
  expect(codes).not.toContain(undeclared);
});

function partsProject(): string {
  return motionProject(project => {
    project.stage = 'parts';
    delete project.current;
    project.advances = [];
    project.signoffs = [];
    project.derived = [];
    obj(project.plan).steps = arr(obj(project.plan).steps).filter(record => ['assemble', 'seethrough'].includes(String(obj(record).id)));
  });
}

test('current parts needs the layer folder bound to its painting before seethrough is done', () => {
  const dir = partsProject();
  const project = read(dir);
  stampLayers(project);
  write(dir, 'project.json', project);
  const refuseLayers = expect.objectContaining({ code: missingLayers, path: 'plan.steps[seethrough]' });
  expect(check(dir).refusals).toContainEqual(refuseLayers);
  expectRefusedWrite(dir, missingLayers, () => advance(dir, 'rigging'));
  expect(status(dir, 'seethrough', 'in-progress').exit).toBe(0);
  expectRefusedWrite(dir, incomplete, () => advance(dir, 'rigging'));
  expectRefusedWrite(dir, missingLayers, () => status(dir, 'seethrough', 'done', TEST_NOW + 1));
  expect(next(dir).moves.some(move => move.command?.includes('rig-create derived add '))).toBe(true);
  mkdirSync(join(dir, 'derived/incomplete-layers'));
  write(dir, 'derived/incomplete-layers/layers.json', { width: 1, height: 1, layers: [{ name: 'face', filename: 'absent.png' }] });
  expect(derivedCommand(['add', dir, '--source', 'inputs/painting.png', '--file', 'derived/incomplete-layers'], TEST_NOW + 1).exit).toBe(0);
  expectRefusedWrite(dir, missingLayers, () => status(dir, 'seethrough', 'done', TEST_NOW + 2));
  expect(derivedCommand(['add', dir, '--source', 'inputs/painting.png', '--file', 'derived/layers'], TEST_NOW + 2).exit).toBe(0);
  expect(next(dir).moves.some(move => move.command?.startsWith('rig-create step-status seethrough done '))).toBe(true);
  expect(status(dir, 'seethrough', 'done', TEST_NOW + 3).exit).toBe(0);
  expect(arr(step(read(dir), 'seethrough').status_history).at(-1)).toMatchObject({ bound_layers_required: true });
  expect(check(dir).refusals).not.toContainEqual(refuseLayers);
  rmSync(join(dir, 'derived/layers/layers.json'));
  expect(check(dir).refusals).toContainEqual(refuseLayers);
});

test.each(['verified', 'unrecorded', 'edited', 'unrelated', 'mixed sources', 'original'] as const)(
  'seethrough checks the actual source of a Layers run (%s)', variant => {
    const dir = partsProject();
    const painting = 'inputs/painting.png';
    const workingCopy = 'inputs/painting-opaque.png';
    const unrelated = 'inputs/unrelated.png';
    const folder = 'inputs/layers';
    const opaque = readFileSync(join(dir, painting));
    const { width, height, data } = decodePng(opaque);
    data[3] = 0;
    const original = Buffer.from(encodePng(width, height, data));
    writeFileSync(join(dir, painting), original);
    const project = read(dir);
    Object.assign(arr(project.inputs).map(obj).find(input => input.path === painting)!,
      { sha256: sha256(original), bytes: original.length });
    write(dir, 'project.json', project);
    writeFileSync(join(dir, workingCopy), opaque);
    writeFileSync(join(dir, unrelated), opaque);

    expect(status(dir, 'seethrough', 'in-progress').exit).toBe(0);
    if (variant !== 'unrecorded') {
      expect(derivedCommand(['add', dir, '--source', painting, '--file', workingCopy, '--operation', 'flatten-painting'], TEST_NOW + 1).exit).toBe(0);
    }
    if (variant === 'edited') {
      // Bind the run after editing so its own source hash is intact. Only the
      // flatten-painting binding should reject these otherwise opaque bytes.
      const edited = decodePng(opaque);
      edited.data[0] = (edited.data[0]! + 1) % 256;
      writeFileSync(join(dir, workingCopy), encodePng(width, height, edited.data));
    }
    const sources = variant === 'mixed sources' ? [painting, unrelated]
      : [variant === 'original' ? painting : variant === 'unrelated' ? unrelated : workingCopy];
    expect(derivedCommand(['add', dir, ...sources.flatMap(source => ['--source', source]), '--file', folder], TEST_NOW + 2).exit).toBe(0);
    const report = check(dir);
    if (variant === 'verified' || variant === 'original') {
      expect(report.bound_layers).toBe(folder);
      expect(status(dir, 'seethrough', 'done', TEST_NOW + 3).exit).toBe(0);
      expect(check(dir).refusals).toEqual([]);
      if (variant === 'verified') {
        rmSync(join(dir, folder, 'layers.json'));
        expect(check(dir).refusals).toContainEqual(expect.objectContaining({ code: missingLayers }));
        expect(next(dir).moves.find(move => move.field === 'plan.steps[seethrough]')).toMatchObject({
          command: null, act: expect.stringContaining('Restore the recorded bytes'),
        });
      }
    } else {
      expect(report.bound_layers).toBeUndefined();
      if (variant === 'edited') {
        expect(report.refusals.map(finding => [finding.code, finding.path])).toEqual([
          ['DERIVED_FILE_CHANGED', 'derived[0].sha256'],
        ]);
      }
      expectRefusedWrite(dir, missingLayers, () => status(dir, 'seethrough', 'done', TEST_NOW + 3));
      const repair = next(dir).moves.find(move => move.field === 'plan.steps[seethrough]');
      expect(repair?.command).toContain("rig-parts layers --export '<new-layer-folder>'");
    }
    expect(read(dir).painting).toBe(painting);
    expect(readFileSync(join(dir, painting))).toEqual(original);
  },
);

test('step-status requires Layers for a rerun of a historical completion at any date', () => {
  const dir = partsProject();
  const project = read(dir);
  retimeFixture(project, cutoff - 5_000, false);
  dateCompletion(step(project, 'seethrough'), cutoff - 4);
  write(dir, 'project.json', project);
  expect(check(dir).warnings).toContainEqual(expect.objectContaining({ code: missingLayers }));
  expect(status(dir, 'seethrough', 'in-progress', cutoff - 2).exit).toBe(0);
  const offered = (now: number) => next(dir, now).moves.some(move =>
    move.command?.startsWith('rig-create step-status seethrough done '));
  expect(offered(cutoff - 1)).toBe(false);
  expect(offered(cutoff)).toBe(false);
  expectRefusedWrite(dir, missingLayers, () => status(dir, 'seethrough', 'done', cutoff));
  expectRefusedWrite(dir, missingLayers, () => status(dir, 'seethrough', 'done', cutoff + 1));
  expectRefusedWrite(dir, missingLayers, () => status(dir, 'seethrough', 'done', cutoff - 1));
});

test('advance dates the candidate and rechecks pre-cutoff motion at direct acceptance', () => {
  const dir = motionProject(project => {
    step(project, 'constraints').physics_required = false;
    delete obj(project.current).motion;
    project.signoffs = [];
    for (const entry of arr(project.advances).map(obj)) {
      entry.signoff = null;
      entry.signoffs_before = [];
    }
    retimeFixture(project, cutoff - 5_000, false);
    waiveDirection(project, cutoff);
  });
  expect(check(dir).warnings).toContainEqual(expect.objectContaining({ code: missingMotion }));
  expectRefusedWrite(dir, missingMotion, () => advance(dir, 'accepted', cutoff));
  expectRefusedWrite(dir, missingMotion, () => advance(dir, 'accepted', cutoff + 1));
  const after = next(dir, cutoff);
  expect(after.moves.some(move => move.command?.startsWith('rig-create advance accepted '))).toBe(false);
  expect(after.moves.some(move => move.command?.includes('rigc render ')), JSON.stringify(after)).toBe(true);
  expect(advance(dir, 'accepted', cutoff - 1).exit).toBe(0);
  expect(check(dir).warnings).toContainEqual(expect.objectContaining({ code: missingMotion }));

  const candidate = read(dir);
  const move = obj(arr(candidate.advances).at(-1));
  expect(checkProject(dir, candidate, { now: TEST_NOW, forwardWrite: true, readOnly: true }).refusals).toEqual([]);
  move.at = PLANNED_STEP_OUTPUTS_SINCE;
  expect(checkProject(dir, candidate, { now: cutoff - 1, forwardWrite: true, readOnly: true }).refusals)
    .toContainEqual(expect.objectContaining({ code: missingMotion }));
});

test.each(['reopening', 'replacing'])('%s a done motion row does not bypass the direct acceptance boundary', action => {
  const dir = motionProject(project => {
    step(project, 'constraints').physics_required = false;
    waiveDirection(project);
  });
  if (action === 'reopening') {
    expect(status(dir, 'motion', 'in-progress').exit).toBe(0);
  } else {
    const previous = step(read(dir), 'motion');
    expect(planCommand(['replace', 'motion', dir, '--by', 'agent', '--phase', 'rig', '--order', String(previous.order),
      '--does', String(previous.does), '--produces', String(previous.produces), '--rests-on', 'motion', '--bar', String(previous.bar)], TEST_NOW).exit).toBe(0);
    expectRefusedWrite(dir, incomplete, () => advance(dir, 'accepted'));
    runShownWriter(dir, 'rig-create step-status motion in-progress', TEST_NOW + 1);
  }
  expectRefusedWrite(dir, incomplete, () => advance(dir, 'accepted'));
  runShownWriter(dir, 'rig-create step-status motion done', TEST_NOW + 2);
  runShownWriter(dir, 'rig-create advance accepted', TEST_NOW + 3);
});

test('direct acceptance needs a fresh render for completed motion', () => {
  const dir = motionProject(project => {
    step(project, 'constraints').physics_required = false;
    waiveDirection(project);
  });
  const config = join(dir, 'specs/rig/config.json');
  writeFileSync(config, `${readFileSync(config, 'utf8')}\n`);
  expect(check(dir).refusals).toEqual([]);
  expectRefusedWrite(dir, missingMotion, () => advance(dir, 'accepted'));
  expect(next(dir).moves.some(move => move.command?.startsWith('rig-create advance accepted '))).toBe(false);
});
