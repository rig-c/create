import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { testClock } from './clock.ts';
import { arr, obj, step } from './fixtures.ts';
import { draft, fields } from './plan-writers-fixture.ts';
import { partsProject, read } from './progress-writers-fixture.ts';
import { barAmend, copy, motionStage, rule } from './visible-sway-fixture.ts';

const LEGACY_NOW = Date.parse('2026-11-20T00:00:00Z');
const RULE_REFUSAL = {
  code: 'BAR_AMENDMENT_RULE_INVALID',
  message: 'plan.bar_amendments.rule: supply a supported Parts visible sway rule with an exact subject and threshold via --rule-file',
  exitCode: 1,
};

function expectUnchanged(dir: string, finding: { code: string; message: string; exitCode: number }, write: () => unknown): void {
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  expect(write).toThrow(expect.objectContaining(finding));
  expect(readFileSync(file)).toEqual(before);
}

test.each([
  ['duplicate threshold', '"threshold_px":3,"threshold_px":2', '"threshold_px":2'],
  ['escaped duplicate subject key', '"part":"other","par\\u0074":"tip"', '"part":"tip"'],
  ['unsafe integer threshold', '"threshold_px":9007199254740993', '"threshold_px":2'],
] as const)('#1740 writers bar-amend refuses %s before journaling the rule', (_case, bad, original) => {
  const dir = copy();
  motionStage(dir);
  const path = join(dir, 'rule.json');
  const args = barAmend(dir, 'Measure two output pixels.', ['--rule-file', path]);
  const valid = JSON.stringify(rule);
  const invalid = valid.replace(original, bad);
  expect(invalid).not.toBe(valid);
  writeFileSync(path, invalid);
  expectUnchanged(dir, RULE_REFUSAL, () => planCommand(args, EXAMPLE_NOW));

  // One escaped spelling, without a duplicate, decodes to the exact expected subject key.
  writeFileSync(path, valid.replace('"part"', '"par\\u0074"'));
  const result = planCommand(args, EXAMPLE_NOW);
  expect(result.exit).toBe(0);
  expect(obj(arr(obj(read(dir).plan).bar_amendments).at(-1)).rule).toEqual(rule);
});

test('#1740 writers plan order refuses an integer that would round before record write', () => {
  const dir = draft();
  testClock.reset();
  const args = ['add', 'camera', dir, '--by', 'agent', '--phase', 'post', '--does', 'Frame the approved rig.',
    '--produces', 'A camera track.', '--rests-on', 'bones', '--bar', 'The frame retains every approved part.', '--order'];
  expectUnchanged(dir, { code: 'PLAN_OPTION_INVALID',
    message: 'plan.steps: --order needs a safe integer or a finite fractional number; see plan help', exitCode: 2 },
    () => planCommand([...args, '9007199254740993'], LEGACY_NOW));

  expect(planCommand([...args, '1.5'], LEGACY_NOW).exit).toBe(0);
  expect(step(read(dir), 'camera').order).toBe(1.5);
});

test('#1740 writers step-status refuses --json in place of the actor', () => {
  const dir = partsProject('parts');
  const args = ['seethrough', 'in-progress', dir, '--by'];
  expectUnchanged(dir, { code: 'PROGRESS_OPTION_INVALID', message: 'step-status: --by needs one value; see help', exitCode: 2 },
    () => stepStatusCommand([...args, '--json'], LEGACY_NOW));

  const result = stepStatusCommand([...args, 'agent', '--json'], LEGACY_NOW);
  expect(result.exit).toBe(0);
  const entry = obj(arr(step(read(dir), 'seethrough').status_history).at(-1));
  expect(entry).toMatchObject({ by: 'agent', status: 'in-progress' });
  expect(JSON.parse(result.stdout)).toEqual(entry);
});

test('#1740 writers advance refuses --json in place of the source', () => {
  const dir = partsProject('plan-approved');
  const args = ['parts', dir, '--source'];
  expectUnchanged(dir, { code: 'PROGRESS_OPTION_INVALID', message: 'advance: --source needs one value; see help', exitCode: 2 },
    () => advanceCommand([...args, '--json'], LEGACY_NOW));

  const result = advanceCommand([...args, 'synthetic source', '--json'], LEGACY_NOW);
  expect(result.exit).toBe(0);
  const entry = obj(arr(read(dir).advances).at(-1));
  expect(entry).toMatchObject({ stage: 'parts', source: 'synthetic source' });
  expect(JSON.parse(result.stdout)).toEqual(entry);
});

test('#1740 writers plan add refuses a null record before sorting the candidate', () => {
  const dir = draft();
  testClock.reset();
  const project = read(dir);
  obj(project.plan).steps = [null];
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  expectUnchanged(dir, { code: 'STEP_MALFORMED', message: 'plan.steps[0]: a step is an object with a string id', exitCode: 1 },
    () => planCommand(['add', 'camera', dir, '--by', 'agent', ...fields], LEGACY_NOW));
});
