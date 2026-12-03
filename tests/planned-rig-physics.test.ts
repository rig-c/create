import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject, type CheckReport } from '../src/check.ts';
import { outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { interviewCommand } from '../src/interview.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { derivedCommand } from '../src/prepared-inputs.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { stepHash } from '../src/step-hash.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { arr, byId, fixture, obj, step } from './fixtures.ts';

const code = 'PLANNED_RIG_PHYSICS_MISSING';
const undeclared = 'PLANNED_RIG_PHYSICS_UNDECLARED';
const unavailable = 'PLANNED_RIG_PHYSICS_UNAVAILABLE';
const missingMotion = 'PLANNED_MOTION_RENDER_MISSING';
const missingLayers = 'PLANNED_SEETHROUGH_LAYERS_MISSING';
const path = 'plan.steps[constraints].physics_required';
const reportPath = 'outputs/rig/check/build-report.json';
const checkRunPath = 'outputs/rig/check/check-run.json';
const legacyHash = '0f184dc72a194b2ab6f1c8bb8c7b4c0a504fa026b699506f9e407e40dad4b173';

const read = (dir: string, file = 'project.json'): JsonObject => JSON.parse(readFileSync(join(dir, file), 'utf8')) as JsonObject;
const write = (dir: string, file: string, record: JsonObject): void => writeFileSync(join(dir, file), JSON.stringify(record));
const check = (dir: string): CheckReport => checkProject(dir, undefined, { now: TEST_NOW, readOnly: true });
const next = (dir: string): NextReport => JSON.parse(nextCommand([dir, '--json'], TEST_NOW).stdout) as NextReport;
const revise = (dir: string, args: string[], now = TEST_NOW): void => {
  expect(planCommand(['revise', 'constraints', dir, '--by', 'agent', ...args], now).exit).toBe(0);
};

function motionProject(mutate: (project: JsonObject) => void = () => {}): string {
  return fixture(project => {
    project.stage = 'motion';
    const arrivals = arr(project.advances).map(obj);
    project.advances = arrivals.slice(0, arrivals.findIndex(move => move.stage === 'motion') + 1);
    project.signoffs = arr(project.signoffs).filter(entry => obj(entry).stage === 'parts-review');
    const interview = obj(project.interview);
    byId(arr(obj(interview.post).items), 'post_composition').guide = null;
    interview.step_plans = arr(interview.step_plans).filter(entry => obj(entry).step !== 'direction');
    const plan = obj(project.plan);
    plan.steps = arr(plan.steps).filter(entry => obj(entry).phase === 'rig');
    delete obj(project.current).direction;
    delete step(project, 'constraints').physics_required;
    mutate(project);
  }, 'example-current/project.json');
}

function reportWithCount(dir: string, count: Json | undefined): string {
  const report = read(dir, reportPath);
  const packed = arr(report.gates).map(obj).find(gate => gate.atlas === 'packed');
  const stats = obj(packed?.stats);
  if (count === undefined) delete stats.physicsConstraints;
  else stats.physicsConstraints = count;
  return JSON.stringify(report);
}

/** Change the synthetic producer report and keep its Parts receipt and Create inventory consistent. */
function bindReport(dir: string, bytes: string): void {
  writeFileSync(join(dir, reportPath), bytes);
  const receipt = read(dir, checkRunPath);
  const output = arr(receipt.outputs).map(obj).find(file => file.path === 'build-report.json')!;
  output.sha256 = sha256(bytes);
  write(dir, checkRunPath, receipt);

  const project = read(dir);
  const rig = obj(obj(project.current).rig);
  const files = treeFiles(dir, 'outputs/rig');
  rig.files = files;
  rig.files_sha256 = outputSetHash(files);
  const rebuiltCheck = arr(obj(rig.rebuild).runs).map(obj).find(run => run.path === checkRunPath)!;
  rebuiltCheck.sha256 = files.find(file => file.path === checkRunPath)!.sha256;
  write(dir, 'project.json', project);
}

function expectRefusedWrite(dir: string, finding: string, run: () => unknown): void {
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  expect(run).toThrow(expect.objectContaining({ code: finding }));
  expect(readFileSync(file)).toEqual(before);
}

const status = (dir: string, id: string, value: string, now = TEST_NOW) => stepStatusCommand([id, value, dir, '--by', 'agent'], now);
const advance = (dir: string, target = 'direction') => advanceCommand([target, dir], TEST_NOW + 100);

test('completed current constraints need a boolean and a bound packed zero refuses an opted-in advance', () => {
  const dir = motionProject();
  expect(check(dir).refusals).toContainEqual(expect.objectContaining({ code: undeclared, path }));
  const advice = next(dir);
  expect(advice.refusals).toContainEqual(expect.objectContaining({ code: undeclared, field: path }));
  expect(advice.moves.filter(move => move.field === path).map(move => move.command?.split(' ').at(-1)))
    .toEqual(['--physics-required', '--no-physics-required']);
  expect(advice.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(false);
  expect(planCommand(['revise', 'motion', dir, '--by', 'agent', '--reason', 'Review the same motion definition.'], TEST_NOW).exit).toBe(0);
  expectRefusedWrite(dir, undeclared, () => advance(dir));
  expect(status(dir, 'constraints', 'in-progress').exit).toBe(0);
  expectRefusedWrite(dir, undeclared, () => status(dir, 'constraints', 'done', TEST_NOW + 1));

  revise(dir, ['--physics-required'], TEST_NOW + 1);
  expect(check(dir).refusals).toEqual([]);
  expect(check(dir).warnings).toContainEqual(expect.objectContaining({ code, path }));
  expectRefusedWrite(dir, code, () => status(dir, 'constraints', 'done', TEST_NOW + 2));

  revise(dir, ['--no-physics-required'], TEST_NOW + 2);
  expect(status(dir, 'constraints', 'done', TEST_NOW + 3).exit).toBe(0);
  expect(next(dir).moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(true);
  expect(advance(dir).exit).toBe(0);
  expect(read(dir).stage).toBe('direction');
});

test.each([
  ['direction', 'true', undeclared],
  ['accepted', undefined, undeclared],
  ['accepted', true, code],
  ['motion', true, code],
] as const)('read-only check and next expose the retained %s boundary with physics_required=%s', (stage, value, finding) => {
  const dir = fixture(project => {
    if (stage === 'direction') project.advances = arr(project.advances).filter(move => obj(move).stage !== 'accepted');
    if (stage === 'accepted') {
      // A retained current rig can belong to a walk with the old stage names.
      const advance = arr(project.advances).map(obj).find(move => move.stage === 'direction')!;
      advance.from_stage = 'rig-review';
      advance.stage = 'post-interview';
      delete advance.order;
    }
    project.stage = stage;
    const row = step(project, 'constraints');
    if (value === undefined) delete row.physics_required;
    else row.physics_required = value;
  }, 'example-current/project.json');
  const before = readFileSync(join(dir, 'project.json'));
  const interview = interviewCommand(['--check', dir, '--json'], TEST_NOW);
  expect(interview.exit).toBe(1);
  expect((JSON.parse(interview.stdout) as CheckReport).refusals).toContainEqual(expect.objectContaining({ code: finding, path }));
  const advice = next(dir);
  expect(advice.refusals).toContainEqual(expect.objectContaining({ code: finding, field: path }));
  expect(advice.moves.some(move => move.command?.includes('plan revise constraints') && move.command.endsWith('--no-physics-required'))).toBe(true);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
});

test('next offers both honest authoring choices before a current rig is built', () => {
  const dir = motionProject(project => {
    project.stage = 'rigging';
    project.advances = arr(project.advances).filter(move => obj(move).stage !== 'motion');
    for (const kind of ['rig', 'motion']) delete obj(project.current)[kind];
    for (const id of ['constraints', 'motion']) {
      const row = step(project, id);
      row.status = 'pending';
      delete row.status_history;
    }
  });
  expect(check(dir).refusals).toEqual([]);
  expect(check(dir).warnings.map(finding => finding.code)).not.toContain(undeclared);
  const flagsFor = (action: string) => next(dir).moves.flatMap(move => move.command?.startsWith(`rig-create plan ${action} constraints `)
    ? [move.command.split(' ').at(-1)] : []);
  expect(flagsFor('revise')).toEqual(['--physics-required', '--no-physics-required']);
  expect(planCommand(['remove', 'constraints', dir, '--by', 'agent'], TEST_NOW).exit).toBe(0);
  expect(flagsFor('add')).toEqual(['--physics-required', '--no-physics-required']);
});

test('a bound positive count allows done and advance', () => {
  const dir = motionProject();
  bindReport(dir, reportWithCount(dir, 2));
  expect(status(dir, 'constraints', 'in-progress').exit).toBe(0);
  revise(dir, ['--physics-required']);
  expect(status(dir, 'constraints', 'done', TEST_NOW + 1).exit).toBe(0);
  expect(advance(dir).exit).toBe(0);
});

test.each([undefined, '0'] as const)('an unusable count %s refuses done separately from zero', count => {
  const dir = motionProject();
  expect(status(dir, 'constraints', 'in-progress').exit).toBe(0);
  bindReport(dir, reportWithCount(dir, count));
  revise(dir, ['--physics-required']);
  expectRefusedWrite(dir, unavailable, () => status(dir, 'constraints', 'done', TEST_NOW + 1));
  expect(next(dir).warnings).toContainEqual(expect.objectContaining({ code: unavailable, path }));
  expect(next(dir).moves.some(move => move.command?.includes('rig-parts rig '))).toBe(true);
});

test('an unreadable bound report and changed report bytes cannot attest zero physics', () => {
  const dir = motionProject(project => { step(project, 'constraints').physics_required = true; });
  const zero = readFileSync(join(dir, reportPath));
  bindReport(dir, '{');
  expect(check(dir).refusals.map(finding => finding.code)).toEqual([unavailable]);

  writeFileSync(join(dir, reportPath), zero);
  expect(check(dir).refusals.map(finding => finding.code)).toEqual([unavailable]);
  expectRefusedWrite(dir, unavailable, () => advance(dir));
});

test('the plan writer binds explicit booleans and preserves undeclared hashes and history', () => {
  const dir = motionProject();
  revise(dir, ['--reason', 'The current definition still fits.']);
  const original = step(read(dir), 'constraints');
  expect(original.physics_required).toBeUndefined();
  expect(stepHash(original)).toBe(legacyHash);

  bindReport(dir, reportWithCount(dir, 2));
  revise(dir, ['--physics-required'], TEST_NOW + 1);
  const optedIn = step(read(dir), 'constraints');
  expect(optedIn.physics_required).toBe(true);
  expect(stepHash(optedIn)).not.toBe(legacyHash);
  revise(dir, ['--no-physics-required'], TEST_NOW + 2);
  const cleared = read(dir);
  const current = step(cleared, 'constraints');
  expect(current.physics_required).toBe(false);
  expect(stepHash(current)).not.toBe(legacyHash);
  expect(stepHash(current)).not.toBe(stepHash(optedIn));
  expect(arr(obj(cleared.plan).replaced).at(-1)).toMatchObject({ step: optedIn, sha256: stepHash(optedIn) });
  expect(checkProject(dir, undefined, { now: TEST_NOW + 2, readOnly: true }).warnings.map(finding => finding.code)).not.toContain(code);
});

test.each(['direction', 'accepted'])('a retained missing render blocks advance to %s and next offers render before done', target => {
  const dir = motionProject(project => {
    step(project, 'constraints').physics_required = false;
    delete obj(project.current).motion;
    if (target === 'accepted') {
      byId(arr(obj(obj(project.interview).post).items), 'post_composition').guide = { not_applicable: true,
        because: 'No direction take is required.', by: 'owner', at: new Date(TEST_NOW - 1000).toISOString() };
    }
  });
  expect(check(dir).refusals.map(finding => finding.code)).toEqual([missingMotion]);
  expectRefusedWrite(dir, missingMotion, () => advance(dir, target));
  expect(next(dir).moves.some(move => move.command?.includes('rigc render '))).toBe(true);
  expect(status(dir, 'motion', 'in-progress').exit).toBe(0);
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
    project.derived = [];
  });
  writeFileSync(join(dir, 'outputs/motion/frames.json'), '{}');
  expect(check(dir).refusals).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: missingMotion, path: 'plan.steps[motion]' }),
    expect.objectContaining({ code: missingLayers, path: 'plan.steps[seethrough]' }),
  ]));
});

test('current parts needs the layer folder bound to its painting before seethrough is done', () => {
  const dir = motionProject(project => {
    project.stage = 'parts';
    delete project.current;
    project.advances = [];
    project.signoffs = [];
    project.derived = [];
    obj(project.plan).steps = arr(obj(project.plan).steps).filter(record => ['assemble', 'seethrough'].includes(String(obj(record).id)));
  });
  const refuseLayers = expect.objectContaining({ code: missingLayers, path: 'plan.steps[seethrough]' });
  expect(check(dir).refusals).toContainEqual(refuseLayers);
  expectRefusedWrite(dir, missingLayers, () => advance(dir, 'rigging'));
  expect(status(dir, 'seethrough', 'in-progress').exit).toBe(0);
  expectRefusedWrite(dir, missingLayers, () => status(dir, 'seethrough', 'done', TEST_NOW + 1));
  expect(next(dir).moves.some(move => move.command?.includes('rig-create derived add '))).toBe(true);
  mkdirSync(join(dir, 'derived/incomplete-layers'));
  write(dir, 'derived/incomplete-layers/layers.json', { width: 1, height: 1, layers: [{ name: 'face', filename: 'absent.png' }] });
  expect(derivedCommand(['add', dir, '--source', 'inputs/painting.png', '--file', 'derived/incomplete-layers'], TEST_NOW + 1).exit).toBe(0);
  expectRefusedWrite(dir, missingLayers, () => status(dir, 'seethrough', 'done', TEST_NOW + 2));
  expect(derivedCommand(['add', dir, '--source', 'inputs/painting.png', '--file', 'derived/layers'], TEST_NOW + 2).exit).toBe(0);
  expect(next(dir).moves.some(move => move.command?.startsWith('rig-create step-status seethrough done '))).toBe(true);
  expect(status(dir, 'seethrough', 'done', TEST_NOW + 3).exit).toBe(0);
  expect(check(dir).refusals).not.toContainEqual(refuseLayers);
  rmSync(join(dir, 'derived/layers/layers.json'));
  expect(check(dir).refusals).toContainEqual(refuseLayers);
});
