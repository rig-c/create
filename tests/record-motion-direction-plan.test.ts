import { afterEach, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CURRENT_RIG_MODEL, outputSetHash, treeFiles } from '../src/current.ts';
import { MOTION_PLAN_FACTS_SINCE } from '../src/motion-plan.ts';
import type { JsonObject } from '../src/templates.ts';
import { planCommand, testClock } from './clock.ts';
import { sceneFixture } from './scene-fixture.ts';
import { motionFrom, motionRoot, write, raw, binding, recordMotion, check, currentRig, render } from './record-motion-direction-fixture.ts';

afterEach(() => testClock.reset());

const motionPlanFile = 'plans/motion.md';
const idleFlags = (fps = '12', min = '3.5', max = '4') => ['--idle-fps', fps, '--idle-period-min', min, '--idle-period-max', max];
const proposeMotion = (dir: string, ...flags: string[]) => planCommand(['propose', 'motion', dir, '--file', motionPlanFile, '--by', 'agent', ...flags]);
const motionPlanCodes = (findings: ReturnType<typeof check>['refusals']) =>
  findings.filter(finding => finding.code.startsWith('MOTION_PLAN_')).map(finding => finding.code);
const idleSet = (fps: number, dir = 'idle@1fps') => ({ animation: 'idle', dir, fps, duration: 25, written: 1 });
const frameSets = (dir: string, root: string, ...sets: JsonObject[]) =>
  write(dir, `${root}/frames.json`, { spec: 'rigc-frames/1', sets });

function motionPlanFixture(at = Date.parse(MOTION_PLAN_FACTS_SINCE), idleDuration = 4) {
  const f = sceneFixture();
  testClock.set(at);
  currentRig(f, idleDuration);
  write(f.dir, motionPlanFile, 'Render the synthetic idle at 12 fps for four seconds.\n');
  render(f.dir, false);
  frameSets(f.dir, motionFrom, idleSet(12), { ...idleSet(6, 'turn@6fps'), animation: 'turn' });
  return f;
}

test('#1435 matching motion facts bind one proposal through feedback and a same-clock append', () => {
  const f = motionPlanFixture();
  expect(proposeMotion(f.dir, ...idleFlags()).exit).toBe(0);
  const plans = () => ((f.load().interview as JsonObject).step_plans as JsonObject[]);
  expect(plans()[0]?.motion_facts).toEqual({ idle_fps: 12, idle_period_seconds: { min: 3.5, max: 4 } });
  testClock.set(testClock.now() + 1_000);
  const output = JSON.parse(recordMotion(f.dir).stdout) as JsonObject;
  expect(output.built_from).toContainEqual(binding(f.dir, 'outputs/rig/motion.json'));
  expect(output.motion_plan).toEqual({ index: 0, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
  const recorded = raw(f.dir, 'project.json');
  expect(proposeMotion(f.dir, ...idleFlags()).exit).toBe(0);
  expect(raw(f.dir, 'project.json')).toEqual(recorded);

  const saidAt = testClock.iso();
  write(f.dir, 'evidence/motion-feedback.txt', 'Keep the idle.');
  expect(planCommand(['feedback', 'motion', f.dir, '--words-file', join(f.dir, 'evidence/motion-feedback.txt'),
    '--by', 'owner', '--said-at', saidAt, '--relayed-by', 'agent']).exit).toBe(0);
  expect(motionPlanCodes(check(f.dir).refusals)).toEqual([]);
  expect(plans()[0]?.feedback).toHaveLength(1);

  expect(proposeMotion(f.dir, ...idleFlags('24')).exit).toBe(0);
  const [first, second] = plans();
  expect(plans()).toHaveLength(2);
  expect(second?.at).toBe(output.at);
  expect(second?.sha256).toBe(first?.sha256);
  expect(second?.inputs).toEqual(first?.inputs);
  expect(second?.motion_facts).toEqual({ idle_fps: 24, idle_period_seconds: { min: 3.5, max: 4 } });
  expect((f.load().current as JsonObject).motion).toEqual(output);
  const report = check(f.dir);
  expect(motionPlanCodes([...report.refusals, ...report.warnings])).toEqual([]);

  render(f.dir, false);
  frameSets(f.dir, motionFrom, idleSet(12));
  expect(() => recordMotion(f.dir)).toThrow(expect.objectContaining({ code: 'MOTION_PLAN_FPS_MISMATCH' }));
  frameSets(f.dir, motionFrom, idleSet(24));
  const replacement = JSON.parse(recordMotion(f.dir).stdout) as JsonObject;
  expect(replacement.motion_plan).toMatchObject({ index: 1 });
  expect(replacement.motion_plan).not.toEqual(output.motion_plan);
  expect(motionPlanCodes(check(f.dir).refusals)).toEqual([]);
});

test.each([0, 1_000])('#1435 check refuses a missing or changed motion proposal binding, elapsed=%s ms', elapsed => {
  const f = motionPlanFixture();
  expect(proposeMotion(f.dir, ...idleFlags()).exit).toBe(0);
  testClock.set(testClock.now() + elapsed);
  expect(recordMotion(f.dir).exit).toBe(0);
  const original = f.load();
  for (const change of ['missing', 'wrong index', 'changed facts'] as const) {
    const project = structuredClone(original);
    const motion = (project.current as JsonObject).motion as JsonObject;
    const [proposal] = (project.interview as JsonObject).step_plans as JsonObject[];
    if (change === 'missing') delete motion.motion_plan;
    else if (change === 'wrong index') (motion.motion_plan as JsonObject).index = 1;
    else (proposal!.motion_facts as JsonObject).idle_fps = 24;
    f.save(project);
    expect(motionPlanCodes(check(f.dir).refusals)).toEqual(['MOTION_PLAN_BINDING_INVALID']);
  }
});

test.each([
  { code: 'MOTION_PLAN_FPS_MISMATCH', sets: [idleSet(24)], duration: 4 },
  { code: 'MOTION_PLAN_PERIOD_MISMATCH', sets: [idleSet(12)], duration: 4.1 },
  { code: 'MOTION_PLAN_IDLE_SET_AMBIGUOUS', sets: [idleSet(12), idleSet(24, 'idle@24fps')], duration: 4 },
  { code: 'MOTION_PLAN_FPS_UNBOUND', sets: [{ ...idleSet(12), animation: 'turn' }], duration: 4 },
  { code: 'MOTION_PLAN_PERIOD_UNBOUND', sets: [idleSet(12)], duration: 0 },
])('#1435 record motion refuses $code before changing project or output bytes', ({ code, sets, duration }) => {
  const f = motionPlanFixture(Date.parse(MOTION_PLAN_FACTS_SINCE), duration);
  expect(proposeMotion(f.dir, ...idleFlags()).exit).toBe(0);
  frameSets(f.dir, motionFrom, ...sets);
  const original = raw(f.dir, 'project.json');
  const staged = treeFiles(f.dir, motionFrom);
  expect(() => recordMotion(f.dir)).toThrow(expect.objectContaining({ code }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(treeFiles(f.dir, motionFrom)).toEqual(staged);
  expect(existsSync(join(f.dir, motionRoot))).toBe(false);
});

test.each([false, true])('#1435 recorded check dates motion mismatches and catches unbound frame bytes, historical=%s', historical => {
  const boundary = Date.parse(MOTION_PLAN_FACTS_SINCE);
  const f = motionPlanFixture(historical ? boundary - 2_000 : boundary);
  expect(proposeMotion(f.dir, ...idleFlags()).exit).toBe(0);
  testClock.set(testClock.now() + 1_000);
  expect(recordMotion(f.dir).exit).toBe(0);
  if (historical) {
    const project = f.load();
    delete ((project.current as JsonObject).motion as JsonObject).motion_plan;
    f.save(project);
  }
  const findings = (code: string) => {
    const report = check(f.dir);
    expect(motionPlanCodes(historical ? report.warnings : report.refusals)).toContain(code);
    expect(motionPlanCodes(historical ? report.refusals : report.warnings)).not.toContain(code);
  };
  frameSets(f.dir, motionRoot, idleSet(24));
  findings('MOTION_PLAN_FPS_UNBOUND');
  const project = f.load();
  const motion = (project.current as JsonObject).motion as JsonObject;
  const files = treeFiles(f.dir, motionRoot);
  motion.files = files;
  motion.files_sha256 = outputSetHash(files);
  f.save(project);
  findings('MOTION_PLAN_FPS_MISMATCH');
});

test.each([0, 1_000])('#1435 check keeps a replacement rig period out of the prior render, elapsed=%s ms', elapsed => {
  const f = motionPlanFixture();
  expect(proposeMotion(f.dir, ...idleFlags()).exit).toBe(0);
  testClock.set(testClock.now() + 1_000);
  expect(recordMotion(f.dir).exit).toBe(0);
  write(f.dir, 'outputs/rig/motion.json', { spec: 'rigc-motion/1', animations: { idle: { duration: 8 } } });
  expect(motionPlanCodes(check(f.dir).refusals)).toContain('MOTION_PLAN_PERIOD_UNBOUND');

  testClock.set(testClock.now() + elapsed);
  const project = f.load();
  const rig = (project.current as JsonObject).rig as JsonObject;
  const files = treeFiles(f.dir, 'outputs/rig');
  Object.assign(rig, { at: testClock.iso(), files, files_sha256: outputSetHash(files) });
  f.save(project);
  const report = check(f.dir);
  expect(motionPlanCodes([...report.refusals, ...report.warnings])).toEqual([]);
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.motion' }));
});

test('#1435 prose-only motion plans preserve recording and typed idle flags belong to motion proposals', () => {
  const f = motionPlanFixture();
  frameSets(f.dir, motionFrom, idleSet(24));
  const original = raw(f.dir, 'project.json');
  for (const flags of [['--idle-fps', '0.5'], ['--idle-fps', 'Infinity'], ['--idle-period-min', '4'], ['--idle-period-min', '4', '--idle-period-max', '3']]) {
    expect(() => proposeMotion(f.dir, ...flags)).toThrow(expect.objectContaining({ code: 'STEP_PLAN_MOTION_FACTS_INVALID' }));
  }
  expect(() => planCommand(['propose', 'rigging', f.dir, '--file', motionPlanFile, '--by', 'agent', '--idle-fps', '12']))
    .toThrow(expect.objectContaining({ code: 'STEP_PLAN_MOTION_FACTS_INVALID' }));
  expect(() => planCommand(['feedback', 'motion', f.dir, '--idle-fps', '12']))
    .toThrow(expect.objectContaining({ code: 'PLAN_OPTION_INVALID' }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(proposeMotion(f.dir).exit).toBe(0);
  expect(((f.load().interview as JsonObject).step_plans as JsonObject[])[0]?.motion_facts).toBeUndefined();
  const result = recordMotion(f.dir);
  expect(result.exit).toBe(0);
  expect((JSON.parse(result.stdout) as JsonObject).motion_plan).toBeUndefined();
  const proseRecord = raw(f.dir, 'project.json');
  expect(() => proposeMotion(f.dir, ...idleFlags())).toThrow(expect.objectContaining({ code: 'STEP_PLAN_MOTION_FACTS_SAME_TIME' }));
  expect(raw(f.dir, 'project.json')).toEqual(proseRecord);
  testClock.set(testClock.now() + 1);
  expect(proposeMotion(f.dir, ...idleFlags()).exit).toBe(0);
  const report = check(f.dir);
  expect(motionPlanCodes([...report.refusals, ...report.warnings])).toEqual([]);
});

test.each([
  ['changed model', 'RECORD_MOTION_RIG_INVALID'],
  ['negative idle fps', 'MOTION_PLAN_FPS_UNBOUND'],
] as const)('#1688 motion rejects %s without installing frames', (fault, code) => {
  const { dir } = motionPlanFixture();
  expect(proposeMotion(dir, ...idleFlags()).exit).toBe(0);
  if (fault === 'changed model') write(dir, CURRENT_RIG_MODEL, { changed: true });
  else frameSets(dir, motionFrom, idleSet(-1));
  const original = raw(dir, 'project.json');
  const staged = treeFiles(dir, motionFrom);
  expect(() => recordMotion(dir)).toThrow(expect.objectContaining({ code }));
  expect(raw(dir, 'project.json')).toEqual(original);
  expect(treeFiles(dir, motionFrom)).toEqual(staged);
  expect(existsSync(join(dir, motionRoot))).toBe(false);
});
