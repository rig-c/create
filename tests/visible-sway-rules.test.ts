import { expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { nextCommand } from '../src/next.ts';
import { effectiveBar, producerBarFinding } from '../src/plan-bar-amendments.ts';
import { planCommand } from '../src/plan-writers.ts';
import { stepStatusCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { stepHash } from '../src/step-hash.ts';
import { arr, obj } from './fixtures.ts';
import { rule, samples, project, write, record, copy, stageReport, motionStage, ruledMotion, LATER, recordMotionAt, motionStep, barAmend, activeReference, failingRule } from './visible-sway-fixture.ts';

test('typed bar replay is idempotent, conflicting replay refuses, and a revise carries the owner rule to the new generation', () => {
  const dir = copy();
  const recordPath = 'project.json';
  const draft = project(dir);
  draft.stage = 'motion';
  delete obj(draft.current).motion;
  delete obj(draft.current).direction;
  draft.advances = arr(draft.advances).filter(row => ['rigging', 'motion'].includes(String(obj(row).stage)));
  write(dir, recordPath, draft);
  for (const [name, text] of [['reason', 'Use a numeric producer bar.'], ['quote', 'Use two output pixels.'], ['bar', 'Measure the tip sway.']]) {
    writeFileSync(join(dir, name!), text!);
  }
  write(dir, 'rule.json', rule);
  const args = ['bar-amend', 'motion', dir, '--by', 'operator', '--reason-file', join(dir, 'reason'),
    '--quote-file', join(dir, 'quote'), '--bar-file', join(dir, 'bar'), '--rule-file', join(dir, 'rule.json'), '--json'];
  const result = planCommand(args, EXAMPLE_NOW);
  expect(result.exit).toBe(0);
  expect(JSON.parse(result.stdout).bar_amendments[0]).toMatchObject({ schema: 'rig-create/bar-amendment@2', rule, verbatim: 'Use two output pixels.' });
  const bytes = readFileSync(join(dir, recordPath));
  expect(planCommand(args, EXAMPLE_NOW).exit).toBe(0);
  expect(readFileSync(join(dir, recordPath))).toEqual(bytes);
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  expect(() => planCommand(args, EXAMPLE_NOW)).toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_CONFLICT' }));
  expect(readFileSync(join(dir, recordPath))).toEqual(bytes);
  cpSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'), { recursive: true });
  const recordMotion = () => recordCommand(['motion', dir, '--from', 'outputs/motion.next'], EXAMPLE_NOW);
  expect(recordMotion).toThrow(expect.objectContaining({ code: 'VISIBLE_SWAY_REQUIRED' }));
  expect(readFileSync(join(dir, recordPath))).toEqual(bytes);
  stageReport(dir, { ...samples, status: 'PASS', excursion_px: 2 });
  expect(record(dir).exit).toBe(0);
  expect(recordMotion().exit).toBe(0);
  const p = project(dir);
  const plan = obj(p.plan);
  const step = arr(plan.steps).map(obj).find(row => row.id === 'motion')!;
  expect(producerBarFinding(dir, p, step, EXAMPLE_NOW)).toBeUndefined();
  const amendment = obj(arr(plan.bar_amendments)[0]);
  obj(obj(amendment.rule).subject).slot = 'other';
  expect(producerBarFinding(dir, p, step, EXAMPLE_NOW)?.code).toBe('VISIBLE_SWAY_SUBJECT_MISMATCH');
  const revised = planCommand(['revise', 'motion', dir, '--by', 'agent', '--reason', 'Recheck the step against its answers.'], EXAMPLE_NOW);
  expect(revised.exit).toBe(0);
  expect(revised.stdout.split('\n')[1]).toStartWith("plan: carried the owner's rule on tip/tip/tip (threshold 2 output px");
  const carried = project(dir);
  const carriedPlan = obj(carried.plan);
  expect(arr(carriedPlan.bar_carries)).toEqual([{ step: 'motion', sha256: stepHash(step), generation: 1,
    carries: { step: 'motion', sha256: stepHash(step), generation: 0, at: new Date(EXAMPLE_NOW).toISOString() } }]);
  const revisedStep = arr(carriedPlan.steps).map(obj).find(row => row.id === 'motion')!;
  expect(producerBarFinding(dir, carried, revisedStep, EXAMPLE_NOW)).toBeUndefined();
  obj(obj(obj(arr(carriedPlan.bar_amendments)[0]).rule).subject).slot = 'other';
  expect(producerBarFinding(dir, carried, revisedStep, EXAMPLE_NOW)?.code).toBe('VISIBLE_SWAY_SUBJECT_MISMATCH');
});

test('a version-one bar amendment is not carried by a revise and its bytes stay as they were', () => {
  const dir = copy();
  motionStage(dir);
  const args = barAmend(dir, 'Use the sway wording.', []);
  expect(planCommand(args, EXAMPLE_NOW).exit).toBe(0);
  const before = project(dir);
  const entry = obj(arr(obj(before.plan).bar_amendments)[0]);
  expect(entry.schema).toBe('rig-create/bar-amendment@1');
  expect(effectiveBar(before, motionStep(dir), EXAMPLE_NOW)).toBe('Measure the tip sway.');
  const revised = planCommand(['revise', 'motion', dir, '--by', 'agent', '--reason', 'Recheck the step against its answers.'], EXAMPLE_NOW);
  expect(revised.exit).toBe(0);
  expect(revised.stdout.split('\n')).toHaveLength(1);
  const after = project(dir);
  expect(JSON.stringify(obj(after.plan).bar_amendments)).toBe(JSON.stringify(obj(before.plan).bar_amendments));
  expect(obj(after.plan).bar_carries).toBeUndefined();
  expect(effectiveBar(after, motionStep(dir), EXAMPLE_NOW)).toBe(String(motionStep(dir).bar));
});

test('withdrawing the owner rule with the owner\'s words clears it, and the output completes when nothing else blocks', () => {
  const dir = copy();
  failingRule(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(() => recordMotionAt(dir, LATER)).toThrow(expect.objectContaining({ code: 'VISIBLE_SWAY_FAILED' }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  const result = planCommand(barAmend(dir, 'Drop the sway bar.', ['--supersedes', activeReference(dir), '--withdraw']), LATER);
  expect(result.exit).toBe(0);
  const withdrawal = obj(arr(JSON.parse(result.stdout).bar_amendments).at(-1));
  expect(Object.keys(withdrawal)).toEqual(['schema', 'step', 'rule', 'supersedes', 'sha256', 'generation', 'amended_bar', 'by', 'at', 'reason', 'verbatim']);
  expect(withdrawal).toMatchObject({ schema: 'rig-create/bar-amendment@2', rule: null, verbatim: 'Drop the sway bar.' });
  expect(producerBarFinding(dir, project(dir), motionStep(dir), LATER)).toBeUndefined();
  expect(recordMotionAt(dir, LATER).exit).toBe(0);
  const checked = checkProject(dir, undefined, { now: LATER, readOnly: true });
  expect([...checked.refusals, ...checked.warnings].filter(finding => /^(VISIBLE_SWAY|BAR_AMENDMENT)_/.test(finding.code))).toEqual([]);
});

test('a withdrawal without the owner\'s quote file or without supersedes is refused before writing', () => {
  const dir = copy();
  failingRule(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  const withdraw = barAmend(dir, 'Drop the sway bar.', ['--supersedes', activeReference(dir), '--withdraw']);
  const unquoted = withdraw.filter((_value, index) => index !== withdraw.indexOf('--quote-file') && index !== withdraw.indexOf('--quote-file') + 1);
  expect(() => planCommand(unquoted, LATER)).toThrow(expect.objectContaining({ code: 'PLAN_OPTION_INVALID' }));
  const unnamed = withdraw.filter((_value, index) => index !== withdraw.indexOf('--supersedes') && index !== withdraw.indexOf('--supersedes') + 1);
  expect(() => planCommand(unnamed, LATER)).toThrow(expect.objectContaining({ code: 'PLAN_OPTION_INVALID' }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test('replacing the owner rule with the owner\'s words applies the new rule', () => {
  const dir = copy();
  ruledMotion(dir);
  stageReport(dir, { ...samples, status: 'PASS', excursion_px: 2 });
  expect(record(dir).exit).toBe(0);
  expect(producerBarFinding(dir, project(dir), motionStep(dir), LATER)).toBeUndefined();
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  const result = planCommand(barAmend(dir, 'Use three output pixels.', ['--rule-file', join(dir, 'rule.json'), '--supersedes', activeReference(dir)]), LATER);
  expect(result.exit).toBe(0);
  expect(producerBarFinding(dir, project(dir), motionStep(dir), LATER)?.code).toBe('VISIBLE_SWAY_THRESHOLD_MISMATCH');
  expect(checkProject(dir, undefined, { now: LATER, readOnly: true }).warnings).toContainEqual(
    expect.objectContaining({ code: 'VISIBLE_SWAY_THRESHOLD_MISMATCH', path: 'plan.steps[motion].rule' }));
});

test.each([
  ['a non-existent entry', () => `motion:${'0'.repeat(64)}:0:${new Date(EXAMPLE_NOW).toISOString()}`, 'BAR_AMENDMENT_SUPERSEDES_INVALID'],
  ['another step', (dir: string) => activeReference(dir).replace(/^motion:/, 'bones:'), 'BAR_AMENDMENT_SUPERSEDES_INVALID'],
] as const)('bar-amend --supersedes naming %s is refused before writing', (_name, reference, code) => {
  const dir = copy();
  failingRule(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(() => planCommand(barAmend(dir, 'Drop the sway bar.', ['--supersedes', reference(dir), '--withdraw']), LATER))
    .toThrow(expect.objectContaining({ code }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test('owner words recorded no later than the rule they withdraw are refused at the writer', () => {
  const dir = copy();
  failingRule(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(() => planCommand(barAmend(dir, 'Drop the sway bar.', ['--supersedes', activeReference(dir), '--withdraw']), EXAMPLE_NOW))
    .toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_CHRONOLOGY' }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test('an agent revise keeps a failing owner rule: the output stays refused with the same code and next keeps the remedy', () => {
  const dir = copy();
  failingRule(dir);
  const field = 'plan.steps[motion].rule';
  const remedies = () => arr(JSON.parse(nextCommand([dir, '--json'], LATER).stdout).moves).map(obj);
  expect(remedies().filter(move => move.field === field)).toHaveLength(1);
  expect(() => recordMotionAt(dir, LATER)).toThrow(expect.objectContaining({ code: 'VISIBLE_SWAY_FAILED' }));
  // A routine row's status is its recorded output, so step-status refuses it the same way before and after.
  const done = () => stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], LATER);
  expect(done).toThrow(expect.objectContaining({ code: 'STEP_STATUS_TRANSITION' }));
  const revised = planCommand(['revise', 'motion', dir, '--by', 'agent', '--reason', 'Recheck the step against its answers.'], LATER);
  expect(revised.exit).toBe(0);
  expect(revised.stdout).toContain("withdrawing or replacing it takes plan bar-amend motion --supersedes motion:");
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(producerBarFinding(dir, project(dir), motionStep(dir), LATER)?.code).toBe('VISIBLE_SWAY_FAILED');
  expect(() => recordMotionAt(dir, LATER)).toThrow(expect.objectContaining({ code: 'VISIBLE_SWAY_FAILED' }));
  expect(done).toThrow(expect.objectContaining({ code: 'STEP_STATUS_TRANSITION' }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  const moves = remedies();
  expect(moves.length).toBeGreaterThan(0);
  expect(moves.filter(move => move.field === field)).toHaveLength(1);
});

test('a plan remove that drops a step with an active owner rule is refused before writing', () => {
  const dir = copy();
  failingRule(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(() => planCommand(['remove', 'motion', dir, '--by', 'agent'], LATER)).toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_SUBJECT_GONE',
    message: expect.stringContaining("the owner's rule names tip/tip/tip on the rig output") }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});
