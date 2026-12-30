import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject, type CheckReport } from '../src/check.ts';
import { interviewCommand } from '../src/interview.ts';
import { planCommand } from '../src/plan-writers.ts';
import { stepHash } from '../src/step-hash.ts';
import { TEST_NOW } from './clock.ts';
import { arr, obj, step } from './fixtures.ts';
import { code, undeclared, unavailable, path, reportPath, legacyHash, read, check, next, revise, explicitProject, motionProject, reportWithCount, bindReport, expectRefusedWrite, status, advance, useOldDirectionMoves, runShownWriter } from './planned-rig-physics-fixture.ts';

test('legacy constraints warn and a new completion requires a declaration and its evidence', () => {
  const dir = motionProject();
  expect(check(dir).refusals).toEqual([]);
  expect(check(dir).warnings).toContainEqual(expect.objectContaining({ code: undeclared, path }));
  const advice = next(dir);
  expect(advice.moves.filter(move => move.field === path)).toEqual([]);
  expect(advice.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(true);
  expect(advance(motionProject()).exit).toBe(0);
  expect(planCommand(['revise', 'motion', dir, '--by', 'agent', '--reason', 'Review the same motion definition.'], TEST_NOW).exit).toBe(0);
  expect(status(dir, 'constraints', 'in-progress', TEST_NOW + 1).exit).toBe(0);
  expectRefusedWrite(dir, undeclared, () => status(dir, 'constraints', 'done', TEST_NOW + 1));

  runShownWriter(dir, 'rig-create plan revise constraints', TEST_NOW + 1, '--physics-required');
  expect(check(dir).refusals).toEqual([]);
  expect(check(dir).warnings).toContainEqual(expect.objectContaining({ code, path }));
  expectRefusedWrite(dir, code, () => status(dir, 'constraints', 'done', TEST_NOW + 2));

  revise(dir, ['--no-physics-required'], TEST_NOW + 2);
  expect(status(dir, 'constraints', 'done', TEST_NOW + 3).exit).toBe(0);
  expect(arr(step(read(dir), 'constraints').status_history).at(-1)).toMatchObject({ physics_declaration_required: true });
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
  const dir = explicitProject(project => {
    if (stage === 'direction') project.advances = arr(project.advances).filter(move => obj(move).stage !== 'accepted');
    if (stage === 'accepted') {
      // A retained current rig can belong to a walk with the old stage names.
      useOldDirectionMoves(project);
    }
    project.stage = stage;
    const row = step(project, 'constraints');
    if (value === undefined) {
      delete row.physics_required;
      obj(arr(row.status_history).at(-1)).physics_declaration_required = true;
    }
    else row.physics_required = value;
  });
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

test.each([true, false])('the optional declaration clears the legacy constraints warning for physics_required=%s', required => {
  const dir = motionProject();
  if (required) bindReport(dir, reportWithCount(dir, 2));
  const flag = required ? '--physics-required' : '--no-physics-required';
  const legacy = check(dir);
  expect(legacy.refusals).toEqual([]);
  expect(legacy.warnings).toContainEqual(expect.objectContaining({ code: undeclared, path,
    message: expect.stringContaining(`rig-create plan revise constraints ${flag} --by agent`) }));
  const completion = step(read(dir), 'constraints').status_history;
  revise(dir, [flag]);
  expect(step(read(dir), 'constraints')).toMatchObject({ status: 'done', status_history: completion!, physics_required: required });
  const checked = check(dir);
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings.map(finding => finding.code)).not.toContain(undeclared);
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
  // The changed report is also a recorded rig file (#1489).
  expect(check(dir).refusals.map(finding => finding.code)).toEqual(['CURRENT_RIG_FILES_CHANGED', unavailable]);
  // The writer throws the first refusal; the zero-physics refusal stays in the check above.
  expectRefusedWrite(dir, 'CURRENT_RIG_FILES_CHANGED', () => advance(dir));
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

test.each([-1, 0.5])('#1684 a bound count of %s cannot satisfy required physics', count => {
  const dir = motionProject();
  expect(status(dir, 'constraints', 'in-progress').exit).toBe(0);
  bindReport(dir, reportWithCount(dir, count));
  revise(dir, ['--physics-required']);
  expectRefusedWrite(dir, unavailable, () => status(dir, 'constraints', 'done', TEST_NOW + 1));
});
