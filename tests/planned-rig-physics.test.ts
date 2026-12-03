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

function motionProject(): string {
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

test('a packed zero warns only after opt-in and the project can advance to direction', () => {
  const dir = motionProject();
  expect(check(dir).warnings.map(finding => finding.code)).not.toContain(code);
  expect((next(dir).warnings ?? []).map(finding => finding.code)).not.toContain(code);

  revise(dir, ['--physics-required']);
  const report = check(dir);
  expect(report.refusals).toEqual([]);
  const warning = expect.objectContaining({ code, path });
  expect(report.warnings).toContainEqual(warning);
  const interview = interviewCommand(['--check', dir, '--json'], TEST_NOW);
  expect(interview.exit).toBe(0);
  expect((JSON.parse(interview.stdout) as CheckReport).warnings).toContainEqual(warning);
  const advice = next(dir);
  expect(advice.warnings).toContainEqual(warning);
  expect(advice.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(true);
  expect(advanceCommand(['direction', dir], TEST_NOW + 1).exit).toBe(0);
  expect(read(dir).stage).toBe('direction');
});

test.each([
  ['positive', 2],
  ['missing', undefined],
  ['a numeric string', '0'],
] as const)('the opted-in warning is silent when the packed count is %s', (_label, count) => {
  const dir = motionProject();
  bindReport(dir, reportWithCount(dir, count));
  revise(dir, ['--physics-required']);
  const report = check(dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings.map(finding => finding.code)).not.toContain(code);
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

test('the plan writer binds only the opted-in field and preserves legacy hashes and history', () => {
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
  expect(current.physics_required).toBeUndefined();
  expect(stepHash(current)).toBe(legacyHash);
  expect(arr(obj(cleared.plan).replaced).at(-1)).toMatchObject({ step: optedIn, sha256: stepHash(optedIn) });
  expect(checkProject(dir, undefined, { now: TEST_NOW + 2, readOnly: true }).warnings.map(finding => finding.code)).not.toContain(code);
});
