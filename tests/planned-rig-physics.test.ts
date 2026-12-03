import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject, type CheckReport } from '../src/check.ts';
import { outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { interviewCommand } from '../src/interview.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { stepHash } from '../src/step-hash.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { arr, byId, fixture, obj, step } from './fixtures.ts';

const code = 'PLANNED_RIG_PHYSICS_MISSING';
const undeclared = 'PLANNED_RIG_PHYSICS_UNDECLARED';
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

function expectRefusedAdvance(dir: string, finding: string): void {
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  expect(() => advanceCommand(['direction', dir], TEST_NOW + 1)).toThrow(expect.objectContaining({ code: finding }));
  expect(readFileSync(file)).toEqual(before);
}

test('completed current constraints need a boolean and a bound packed zero refuses an opted-in advance', () => {
  const dir = motionProject();
  const warning = (finding: string) => expect.objectContaining({ code: finding, path });
  expect(check(dir).warnings).toContainEqual(warning(undeclared));
  const advice = next(dir);
  expect(advice.warnings).toContainEqual(warning(undeclared));
  expect(advice.moves.filter(move => move.field === path).map(move => move.command?.split(' ').at(-1)))
    .toEqual(['--physics-required', '--no-physics-required']);
  expect(advice.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(false);
  expectRefusedAdvance(dir, undeclared);

  // Planning and recording at motion stay open while the readiness finding is a warning.
  revise(dir, ['--physics-required']);
  expect(check(dir).refusals).toEqual([]);
  expect(check(dir).warnings).toContainEqual(warning(code));
  expect(next(dir).warnings).toContainEqual(warning(code));
  expectRefusedAdvance(dir, code);

  revise(dir, ['--no-physics-required'], TEST_NOW + 1);
  expect(next(dir).moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(true);
  expect(advanceCommand(['direction', dir], TEST_NOW + 2).exit).toBe(0);
  expect(read(dir).stage).toBe('direction');
});

test.each([
  ['direction', 'true', undeclared],
  ['accepted', undefined, undeclared],
  ['accepted', true, code],
] as const)('read-only check and next expose the retained %s boundary with physics_required=%s', (stage, value, finding) => {
  const dir = fixture(project => {
    if (stage === 'direction') project.advances = arr(project.advances).filter(move => obj(move).stage !== 'accepted');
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
    const row = step(project, 'constraints');
    row.status = 'pending';
    delete row.status_history;
  });
  expect(check(dir).refusals).toEqual([]);
  expect(check(dir).warnings.map(finding => finding.code)).not.toContain(undeclared);
  const flagsFor = (action: string) => next(dir).moves.flatMap(move => move.command?.startsWith(`rig-create plan ${action} constraints `)
    ? [move.command.split(' ').at(-1)] : []);
  expect(flagsFor('revise')).toEqual(['--physics-required', '--no-physics-required']);
  expect(planCommand(['remove', 'constraints', dir, '--by', 'agent'], TEST_NOW).exit).toBe(0);
  expect(flagsFor('add')).toEqual(['--physics-required', '--no-physics-required']);
});

test.each([
  ['positive', 2],
  ['missing', undefined],
  ['a numeric string', '0'],
] as const)('the opted-in advance is allowed when the packed count is %s', (_label, count) => {
  const dir = motionProject();
  bindReport(dir, reportWithCount(dir, count));
  revise(dir, ['--physics-required']);
  const report = check(dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings.map(finding => finding.code)).not.toContain(code);
  expect(advanceCommand(['direction', dir], TEST_NOW + 1).exit).toBe(0);
});

test('an unreadable bound report and changed report bytes cannot attest zero physics', () => {
  const dir = motionProject();
  const zero = readFileSync(join(dir, reportPath));
  bindReport(dir, '{');
  revise(dir, ['--physics-required']);
  expect(check(dir).warnings.map(finding => finding.code)).not.toContain(code);

  writeFileSync(join(dir, reportPath), zero);
  expect(check(dir).warnings.map(finding => finding.code)).not.toContain(code);
  expect(() => advanceCommand(['direction', dir], TEST_NOW + 1)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
});

test('the plan writer binds explicit booleans and preserves undeclared hashes and history', () => {
  const dir = motionProject();
  revise(dir, ['--reason', 'The current definition still fits.']);
  const original = step(read(dir), 'constraints');
  expect(original.physics_required).toBeUndefined();
  expect(stepHash(original)).toBe(legacyHash);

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
