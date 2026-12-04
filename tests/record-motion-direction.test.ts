import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { JOB_COMMENT_ONLY_ACT_SCHEMA } from '@rig-c/review/job-host';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { asArray, checkProject, isObject } from '../src/check.ts';
import { commentEntry } from '../src/comment-record.ts';
import { COMPOSE_CHECK_PATH, COMPOSE_RUN_PATH, CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { CURRENT_MOTION_FRAMES, CURRENT_RIG_MODEL, currentShapeFindings, outputRoot, outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { MOTION_SEAMS_REPORT } from '../src/direction-motion-seams.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { feedbackCommand } from '../src/feedback-writers.ts';
import { LOOP_SEAM_REPORT_SINCE } from '../src/motion-loop-seam.ts';
import { MOTION_PLAN_FACTS_SINCE } from '../src/motion-plan.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { seedStoredVerdict } from './historical-review-fixture.ts';
import { nextCommand, nextProject } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { decodeReviewAct, reviewActBy } from '../src/review-act.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import type { JsonObject } from '../src/templates.ts';
import { advanceCommand, planCommand, testClock } from './clock.ts';
import { composeFixture } from './direction-compose-fixture.ts';
import { fixture } from './fixtures.ts';
import { clockedCli, gitEnv, ownerChatArgs, run } from './helpers.ts';
import { lazySuiteTempDir } from './lazy-suite-temp.ts';
import { sceneFixture } from './scene-fixture.ts';

afterEach(() => testClock.reset());

const motionFrom = 'outputs/motion.next';
const motionRoot = outputRoot('motion');
const motionPng = `${motionRoot}/idle@1fps/f0000.png`;
const directionFrom = 'outputs/direction.next';
const partsScene = 'specs/direction/compose-scene.json';
const intentPath = 'evidence/direction-intent.json';
const write = (dir: string, path: string, value: string | JsonObject): void => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), typeof value === 'string' ? value : JSON.stringify(value));
};
const raw = (dir: string, path: string): Buffer => readFileSync(join(dir, path));
const json = (dir: string, path: string): JsonObject => JSON.parse(raw(dir, path).toString()) as JsonObject;
const binding = (dir: string, path: string) => ({ path, sha256: sha256(raw(dir, path)) });
const recordMotion = (dir: string) => recordCommand(['motion', dir, '--from', motionFrom, '--json'], testClock.now());
const recordDirection = (dir: string, ...flags: string[]) =>
  recordCommand(['direction', dir, '--from', directionFrom, '--direction', CURRENT_DIRECTION_PATH, '--json', ...flags], testClock.now());
const check = (dir: string) => checkProject(dir, undefined, { now: testClock.now() });

function currentRig(f: { dir: string; model: JsonObject; load: () => JsonObject; save: (value: JsonObject) => void }, idleDuration?: number): void {
  write(f.dir, CURRENT_RIG_MODEL, f.model);
  write(f.dir, 'outputs/rig/check/build/skeleton.json', '{}');
  write(f.dir, 'outputs/rig/check/build/skeleton.atlas', 'atlas bytes');
  write(f.dir, 'outputs/rig/run.json', '{}');
  write(f.dir, 'outputs/rig/check/check.json', { spec: 'rig-parts-check/1', PASS: true });
  write(f.dir, 'outputs/rig/rig.json', '{"synthetic":"current rig"}');
  write(f.dir, 'outputs/rig/motion.json', idleDuration === undefined ? '{"synthetic":"current motion"}'
    : { spec: 'rigc-motion/1', animations: { idle: { duration: idleDuration } } });
  write(f.dir, 'outputs/rig/images/body.png', 'current body');
  const files = treeFiles(f.dir, 'outputs/rig');
  const project = f.load();
  project.current = { rig: { at: testClock.iso(), built_by: 'agent', built_with: {},
    files, files_sha256: outputSetHash(files), built_from: [], run: binding(f.dir, 'outputs/rig/run.json'),
    report: binding(f.dir, 'outputs/rig/check/check.json'), rebuild: { recorded: false, note: 'synthetic rig producer' } } };
  f.save(project);
}

function render(dir: string, stamped: boolean): JsonObject {
  write(dir, `${motionFrom}/frames.json`, { spec: 'rigc-frames/1', sets: [{ dir: 'idle@1fps', animation: 'idle', fps: 1, sampled: 2, written: 2, stride: 1 }] });
  write(dir, `${motionFrom}/idle@1fps/f0000.png`, 'synthetic frame');
  const run: JsonObject = { spec: 'rigc-run/2', package: { name: '@rig-c/core', version: '3.8.1' }, command: 'render',
    argv: ['--candidate', '../rig/check/build', '--out', '.', '--animation', 'idle'],
    started_at: '2026-11-25T00:00:00.000Z', finished_at: '2026-11-25T00:00:01.000Z',
    inputs: ['skeleton', 'atlas', 'model'].map((role, index) => {
      const file = ['skeleton.json', 'skeleton.atlas', 'skeleton.model.json'][index]!;
      return { role, path: `../rig/check/build/${file}`, sha256: binding(dir, `outputs/rig/check/build/${file}`).sha256 };
    }),
    outputs: treeFiles(dir, motionFrom).map(({ path, sha256 }) => ({ path: path.slice(motionFrom.length + 1), sha256 })),
  };
  if (stamped) write(dir, `${motionFrom}/render-run.json`, run);
  return run;
}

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

test.each([true, false])('record motion binds the frame tree with producer receipt present=%s', stamped => {
  const f = sceneFixture();
  currentRig(f);
  render(f.dir, stamped);
  const before = f.load();
  const result = recordMotion(f.dir);
  expect(result.exit).toBe(0);
  expect(result.stderr).toContain('PROJECT_NOT_IN_GIT');
  const node = JSON.parse(result.stdout) as JsonObject;
  expect(node.report).toBeUndefined();
  expect(node.rebuild).toEqual(stamped ? { recorded: true, runs: [expect.objectContaining({ spec: 'rigc-run/2', ...binding(f.dir, 'outputs/motion/render-run.json') })] }
    : { recorded: false, note: expect.any(String) });
  if (stamped) expect(node.run).toEqual(binding(f.dir, 'outputs/motion/render-run.json'));
  else expect(node.run).toBeUndefined();
  expect(node.built_from).toContainEqual(binding(f.dir, CURRENT_RIG_MODEL));
  expect(node.files).toContainEqual({ ...binding(f.dir, CURRENT_MOTION_FRAMES), bytes: raw(f.dir, CURRENT_MOTION_FRAMES).length });
  expect(currentShapeFindings('motion', node)).toEqual([]);
  expect(existsSync(join(f.dir, motionFrom))).toBe(false);
  expect(f.load().versions).toEqual(before.versions);
  expect(check(f.dir).warnings.some(f => f.code === 'REBUILD_ARGS_UNRECORDED' && f.path === 'current.motion.rebuild')).toBe(!stamped);
});

const seamSpec = 'specs/motion/loop-seam.json';
const seamBudget = { channel_delta: 8, pixels_above: 0, warmup_cap: 12 };
const stagedSeamPath = `${motionFrom}/idle@1fps/loop-seam.json`;

function seamReport(dir: string, status: 'met' | 'unjudged', pixelsAbove = 0): void {
  write(dir, `${motionFrom}/idle@1fps/loop-wrap.png`, 'synthetic wrap frame');
  const endpoint = (name: string, time: number) => {
    const path = `idle@1fps/${name}`;
    return { path, time, sha256: binding(dir, `${motionFrom}/${path}`).sha256 };
  };
  write(dir, stagedSeamPath, {
    spec: 'rigc-loop-seam/1', animation: 'idle', fps: 1, period: 0.9, status, warmup: 0,
    first: endpoint('f0000.png', 0), wrap: { ...endpoint('loop-wrap.png', 0.9), encoding: 'png' },
    ...(status === 'met' ? { bar: { channelDelta: 8, pixelsAbove: 0 }, cap: 12, pixelsAbove } : {}),
  });
}

test('#1073 a missing requested motion verdict warns before the contract date and refuses from that date', () => {
  const f = sceneFixture();
  currentRig(f);
  render(f.dir, false);
  expect(recordMotion(f.dir).exit).toBe(0);
  write(f.dir, seamSpec, seamBudget);
  const project = f.load();
  const motion = (project.current as JsonObject).motion as JsonObject;
  motion.at = new Date(LOOP_SEAM_REPORT_SINCE).toISOString();
  f.save(project);
  expect(check(f.dir).refusals.map(finding => finding.code)).toContain('MOTION_LOOP_SEAM_MISSING');
  motion.at = new Date(Date.parse(LOOP_SEAM_REPORT_SINCE) - 1).toISOString();
  f.save(project);
  expect(check(f.dir).warnings.map(finding => finding.code)).toContain('MOTION_LOOP_SEAM_MISSING');
  const original = raw(f.dir, 'project.json');
  render(f.dir, false);
  expect(() => recordMotion(f.dir)).toThrow(expect.objectContaining({ code: 'MOTION_LOOP_SEAM_MISSING' }));
  seamReport(f.dir, 'unjudged');
  expect(() => recordMotion(f.dir)).toThrow(expect.objectContaining({ code: 'MOTION_LOOP_SEAM_UNJUDGED' }));
  seamReport(f.dir, 'met', 1);
  expect(() => recordMotion(f.dir)).toThrow(expect.objectContaining({ code: 'MOTION_LOOP_SEAM_OVER_BAR' }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(existsSync(join(f.dir, stagedSeamPath))).toBe(true);
});

test('#1073 motion records producer seam hashes and check detects drift of either endpoint', () => {
  const f = sceneFixture();
  currentRig(f);
  write(f.dir, seamSpec, seamBudget);
  render(f.dir, false);
  seamReport(f.dir, 'met');
  const expected = binding(f.dir, stagedSeamPath).sha256;
  const result = recordMotion(f.dir);
  expect(result.exit).toBe(0);
  expect((JSON.parse(result.stdout) as JsonObject).files).toContainEqual(expect.objectContaining({
    path: 'outputs/motion/idle@1fps/loop-seam.json', sha256: expected,
  }));
  expect([...check(f.dir).refusals, ...check(f.dir).warnings].filter(finding => finding.code.startsWith('MOTION_LOOP_SEAM_'))).toEqual([]);
  write(f.dir, 'outputs/motion/idle@1fps/loop-wrap.png', 'different wrap');
  expect(check(f.dir).refusals.map(finding => finding.code)).toContain('MOTION_LOOP_SEAM_INVALID');
});

test('#1073 motion can retain an unjudged measurement without a declared budget', () => {
  const f = sceneFixture();
  testClock.set(LOOP_SEAM_REPORT_SINCE);
  currentRig(f);
  render(f.dir, false);
  seamReport(f.dir, 'unjudged');
  expect(recordMotion(f.dir).exit).toBe(0);
  expect(check(f.dir).warnings.map(finding => finding.code)).toContain('MOTION_LOOP_SEAM_UNJUDGED');
  write(f.dir, seamSpec, seamBudget);
  expect(check(f.dir).refusals.map(finding => finding.code)).toContain('MOTION_LOOP_SEAM_UNJUDGED');
});

test('#1029 first record motion migrates the legacy pattern without contaminating JSON stdout', () => {
  const f = sceneFixture();
  currentRig(f);
  render(f.dir, false);
  write(f.dir, '.gitignore', '# before\r\n/outputs/\r\n# after\n');
  const first = recordMotion(f.dir);
  expect(first.exit).toBe(0);
  expect(first.stderr?.split('\n')[0]).toBe('gitignore: /outputs/ -> /outputs/* !/outputs/parts/');
  expect(JSON.parse(first.stdout)).toEqual((f.load().current as JsonObject).motion);
  expect(raw(f.dir, '.gitignore').toString()).toBe('# before\r\n/outputs/*\r\n!/outputs/parts/\r\n# after\n');
  const repeat = recordCommand(['motion', f.dir, '--from', motionRoot, '--json'], testClock.now());
  expect(repeat.stderr).toContain('PROJECT_NOT_IN_GIT');
  expect(repeat.stderr).not.toContain('GITIGNORE_PATTERN_ABSENT');
  expect(repeat.stderr).not.toContain('gitignore:');
});

test('motion run and optional report must match files, and rebuild takes only rigc-run/2', () => {
  const f = sceneFixture();
  currentRig(f);
  render(f.dir, true);
  const node = JSON.parse(recordMotion(f.dir).stdout) as JsonObject;
  const fake = { ...binding(f.dir, CURRENT_MOTION_FRAMES), sha256: '0'.repeat(64) };
  expect(currentShapeFindings('motion', { ...node, report: binding(f.dir, CURRENT_MOTION_FRAMES) })).toEqual([]);
  expect(currentShapeFindings('motion', { ...node, report: fake })).toEqual([expect.objectContaining({ code: 'CURRENT_MALFORMED', path: 'current.motion.report' })]);
  expect(currentShapeFindings('motion', { ...node, run: fake })).toEqual([expect.objectContaining({ code: 'CURRENT_MALFORMED', path: 'current.motion.run' })]);
  const { run, ...unbound } = node;
  expect(currentShapeFindings('motion', unbound)).toEqual([expect.objectContaining({ code: 'CURRENT_MALFORMED', path: 'current.motion.run' })]);
  expect(currentShapeFindings('motion', { ...node, rebuild: { recorded: false, note: 'no argv' } })).toEqual([expect.objectContaining({ code: 'CURRENT_MALFORMED', path: 'current.motion.run' })]);
  expect(currentShapeFindings('motion', { ...node, rebuild: { recorded: true, runs: [{ ...run as JsonObject, spec: 'rig-run/2', argv: ['build'] }] } }))
    .toEqual([expect.objectContaining({ code: 'CURRENT_MALFORMED', path: 'current.motion.rebuild.runs[0].spec' })]);
});

test('a present bad render receipt refuses with the old record and both output trees intact', () => {
  const f = sceneFixture();
  currentRig(f);
  render(f.dir, false);
  recordMotion(f.dir);
  const run = render(f.dir, true);
  (run.outputs as JsonObject[])[0]!.sha256 = 'a'.repeat(64);
  write(f.dir, `${motionFrom}/render-run.json`, run);
  const original = raw(f.dir, 'project.json');
  const current = treeFiles(f.dir, 'outputs/motion');
  const staged = treeFiles(f.dir, motionFrom);
  expect(() => recordMotion(f.dir)).toThrow(expect.objectContaining({ code: 'RECORD_RUN_INVALID' }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(treeFiles(f.dir, 'outputs/motion')).toEqual(current);
  expect(treeFiles(f.dir, motionFrom)).toEqual(staged);
});

test('scene write binds the current model and matching frames, and still requires the owner plate choice', () => {
  const f = sceneFixture();
  currentRig(f);
  render(f.dir, false);
  recordMotion(f.dir);
  const args = ['write', f.dir, '--background', 'background.png', '--citations-file', 'background-citation.json'];
  const original = raw(f.dir, 'project.json');
  expect(sceneCommand(args, testClock.now()).exit).toBe(0);
  const authored = raw(f.dir, CURRENT_SCENE_PATH);
  expect(json(f.dir, CURRENT_SCENE_PATH).rig).toEqual({ model: binding(f.dir, CURRENT_RIG_MODEL),
    animation: { name: 'idle', frames: binding(f.dir, CURRENT_MOTION_FRAMES),
      motion: { path: motionRoot, sha256: outputSetHash(treeFiles(f.dir, motionRoot)) } } });
  expect(() => sceneCommand([...args, '--background-rect', '-63,5,128,128'], testClock.now()))
    .toThrow(expect.objectContaining({ code: 'SCENE_CHOICE_MISMATCH' }));
  expect(raw(f.dir, CURRENT_SCENE_PATH)).toEqual(authored);
  expect(raw(f.dir, 'project.json')).toEqual(original);
});

function historicalComposeFixture(...args: Parameters<typeof composeFixture>): ReturnType<typeof composeFixture> {
  const fixture = composeFixture(...args);
  // The hand-seeded compose has the historical scene fixture's clock and no Parts motion-seams bundle.
  testClock.set('2026-11-07T10:00:00Z');
  return fixture;
}

function stagedDirection(f: ReturnType<typeof composeFixture>, partsVersion?: string): void {
  const files = ['check/check.json', 'rig/rig.json', 'rig/motion.json', 'rig/images/body.png'];
  const stage = 'derived/compose-input';
  for (const path of files) {
    const current = `outputs/rig/${path.replace(/^rig\//, '')}`;
    mkdirSync(dirname(join(f.dir, stage, path)), { recursive: true });
    cpSync(join(f.dir, current), join(f.dir, stage, path));
  }
  write(f.dir, `${stage}/parts.json`, '{}');
  const scene = structuredClone(f.scene);
  (scene.characters as JsonObject[])[0]!.build = '../../derived/compose-input';
  for (const plate of scene.plates as JsonObject[]) plate.image = `../../${String(plate.image)}`;
  write(f.dir, partsScene, scene);
  sceneCommand(['write', f.dir, '--compose-scene', partsScene], testClock.now());
  write(f.dir, intentPath, { take: f.doc.take!, citations: f.doc.citations! });
  directionCommand(['write', f.dir, '--file', intentPath], testClock.now());
  write(f.dir, `${directionFrom}/check/build/skeleton.model.json`, f.model);
  write(f.dir, `${directionFrom}/${COMPOSE_CHECK_PATH}`, { spec: 'rig-parts-check/1', PASS: true, gate_spine_html_green: true,
    build: { model_sha256: binding(f.dir, `${directionFrom}/check/build/skeleton.model.json`).sha256 } });
  const report = structuredClone(f.report);
  report.scene = partsScene;
  (report.characters as JsonObject[])[0]!.build = '../../derived/compose-input';
  for (const plate of report.plates as JsonObject[]) plate.image = `../../${String(plate.image)}`;
  write(f.dir, `${directionFrom}/scene.json`, report);
  write(f.dir, `${directionFrom}/${COMPOSE_RUN_PATH}`, { spec: 'rig-compose-run/1',
    ...(partsVersion === undefined ? {} : { parts_version: partsVersion }), scene: binding(f.dir, partsScene),
    characters: [{ id: 'actor', build: '../../derived/compose-input', files: treeFiles(f.dir, stage)
      .map(({ path, sha256 }) => ({ path: path.slice(stage.length + 1), sha256 })) }],
    plate: null, plates: (scene.plates as JsonObject[]).map(plate => ({ name: plate.name!, path: plate.image!,
      sha256: binding(f.dir, String(plate.image).slice('../../'.length)).sha256 })) });
}

test('direction write seals current scene and record direction binds the historical compose receipts', () => {
  const f = historicalComposeFixture();
  currentRig(f);
  render(f.dir, false);
  recordMotion(f.dir);
  stagedDirection(f);
  const before = f.load();
  const baseline = check(f.dir).refusals;
  write(f.dir, '.gitignore', '/outputs/\n');
  const result = recordDirection(f.dir);
  expect(result.stderr?.split('\n')[0]).toBe('gitignore: /outputs/ -> /outputs/* !/outputs/parts/');
  expect(raw(f.dir, '.gitignore').toString()).toBe('/outputs/*\n!/outputs/parts/\n');
  const node = JSON.parse(result.stdout) as JsonObject;
  expect(node.built_with).toEqual({});
  expect(node.motion_seams_required).toBeUndefined();
  expect(node.run).toEqual(binding(f.dir, `outputs/direction/${COMPOSE_RUN_PATH}`));
  expect(node.report).toEqual(binding(f.dir, `outputs/direction/${COMPOSE_CHECK_PATH}`));
  expect(node.built_from).toContainEqual(binding(f.dir, CURRENT_SCENE_PATH));
  expect(node.built_from).toContainEqual(binding(f.dir, CURRENT_DIRECTION_PATH));
  expect(node.built_from).toContainEqual(binding(f.dir, CURRENT_MOTION_FRAMES));
  expect(node.built_from).toContainEqual({ path: motionRoot, sha256: outputSetHash(treeFiles(f.dir, motionRoot)) });
  expect(node.built_from).toContainEqual(binding(f.dir, 'outputs/rig/rig.json'));
  expect(f.load().versions).toEqual(before.versions);
  expect(check(f.dir).refusals).toEqual(baseline);
  const warnings = check(f.dir).warnings.map(f => f.code);
  expect(warnings).toContain('DIRECTION_MOTION_SEAMS_MISSING');
  expect(warnings).not.toContain('OUTPUT_STALE');
});

test('record direction attributes the Parts version from the compose receipt', () => {
  const f = historicalComposeFixture();
  currentRig(f);
  render(f.dir, false);
  recordMotion(f.dir);
  stagedDirection(f, '7.4.2');
  const runPath = `${directionFrom}/${COMPOSE_RUN_PATH}`;
  const run = raw(f.dir, runPath);
  const result = recordDirection(f.dir);
  expect(result.exit).toBe(0);
  const node = (f.load().current as JsonObject).direction as JsonObject;
  expect(node.built_with).toEqual({ '@rig-c/parts': '7.4.2' });
  expect(node.motion_seams_required).toBeUndefined();
  expect(node.run).toEqual({ path: `outputs/direction/${COMPOSE_RUN_PATH}`, sha256: sha256(run) });
  expect(raw(f.dir, `outputs/direction/${COMPOSE_RUN_PATH}`)).toEqual(run);
});

test('current direction records a 12-second wind take from the 4-second timing choice', () => {
  const f = historicalComposeFixture(undefined, false, true);
  currentRig({ ...f, model: { ...f.model, animations: [{ name: 'idle', duration: 4 }] } });
  render(f.dir, false);
  recordMotion(f.dir);
  stagedDirection(f);
  const projectBefore = raw(f.dir, 'project.json');
  const reportPath = `${directionFrom}/scene.json`;
  const reportBefore = raw(f.dir, reportPath);
  const report = json(f.dir, reportPath);
  delete report.repeats;
  write(f.dir, reportPath, report);
  expect(() => recordDirection(f.dir)).toThrow(expect.objectContaining({
    code: 'DIRECTION_COMPOSE_CHOICE_MISMATCH',
    message: expect.stringContaining('repeats'),
  }));
  expect(raw(f.dir, 'project.json')).toEqual(projectBefore);
  writeFileSync(join(f.dir, reportPath), reportBefore);
  expect(recordDirection(f.dir).exit).toBe(0);
  expect(json(f.dir, CURRENT_DIRECTION_PATH).take).toEqual({ duration: 12, loop: true });
});

function stagedDirectionAfterBounce() {
  const legacyPath = 'outputs/v2/compose/compose-run.json';
  const legacyBytes = '{"spec":"rig-compose-run/1"}';
  const dir = fixture(project => {
    delete (project.current as JsonObject).direction;
    project.stage = 'direction-review';
    project.signoffs = asArray(project.signoffs).filter(row => isObject(row) && row.stage !== 'direction-review');
    project.advances = asArray(project.advances).filter(row => isObject(row) && row.stage !== 'accepted');
    project.versions = [
      { n: 1, kind: 'rig', at: '2024-01-01T00:00:00.000Z', outputs: [], provenance: { sections: {} }, verdicts: [
        { review: 'rig-review', verdict: 'accepted', at: '2024-01-02T00:00:00.000Z',
          by: 'user', verbatim: 'The rig is ready.', source: 'synthetic chat', on_items: [] },
      ] },
      { n: 2, kind: 'post', rig_version: 1, at: '2024-01-03T00:00:00.000Z', built_by: 'agent', built_with: {}, provenance: { sections: {} },
        outputs: [{ path: legacyPath, sha256: sha256(legacyBytes), bytes: Buffer.byteLength(legacyBytes) }] },
    ];
  }, 'example-current/project.json', { [legacyPath]: legacyBytes });
  renameSync(join(dir, 'outputs/direction'), join(dir, directionFrom));
  for (const words of ['Keep the whole actor in frame.', 'Keep the background in view.']) {
    seedStoredVerdict(dir, 2, { review: 'direction-review', verdict: 'bounced',
      by: 'user', at: testClock.now(), verbatim: words, source: 'synthetic chat' });
  }
  expect(recordCommand(['direction', dir, '--adopt'], testClock.now()).exit).toBe(0);
  expect(check(dir).refusals).toEqual([]);
  return { dir, load: () => json(dir, 'project.json') };
}

test('a current direction explicitly answers both numbered bounces and carries the answers into later recordings', () => {
  const f = stagedDirectionAfterBounce();
  const versions = f.load().versions;
  const result = recordDirection(f.dir, '--answers-feedback', '2:0', '--answers-feedback', '2:1');
  expect(result.exit).toBe(0);
  const answers = [{ version: 2, verdict: 0 }, { version: 2, verdict: 1 }];
  expect(JSON.parse(result.stdout).answers_feedback).toEqual(answers);
  expect(f.load().versions).toEqual(versions);
  const checked = check(f.dir);
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings.map(finding => finding.code)).not.toContain('FEEDBACK_OPEN');
  expect(checked.feedback.map(row => row.answered_by_current_direction)).toEqual([true, true]);
  expect(nextProject(f.dir, testClock.now()).open_direction_comments).toBeUndefined();

  const original = raw(f.dir, 'project.json');
  const recordInPlace = (...flags: string[]) => recordCommand(['direction', f.dir, '--from', 'outputs/direction',
    '--direction', CURRENT_DIRECTION_PATH, '--json', ...flags], testClock.now());
  expect(() => recordInPlace('--answers-feedback', '2:0')).toThrow(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_REF_INVALID' }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(JSON.parse(recordInPlace().stdout).answers_feedback).toEqual(answers);
  expect(check(f.dir).warnings.map(finding => finding.code)).not.toContain('FEEDBACK_OPEN');

  const laterAcceptance = f.load();
  const post = (laterAcceptance.versions as JsonObject[]).find(version => version.n === 2)!;
  post.verdicts = [...asArray(post.verdicts), {
    review: 'direction-review', verdict: 'accepted', by: 'user', verbatim: 'The old take is accepted.',
    source: 'synthetic chat', at: new Date(testClock.now() + 1000).toISOString(), on_items: [],
  }];
  const afterAcceptance = checkProject(f.dir, laterAcceptance, { now: testClock.now() + 1000 });
  expect(afterAcceptance.refusals).toEqual([]);
  expect(afterAcceptance.feedback.every(row => row.withdrawn && row.answered_by_current_direction)).toBe(true);
});

test('#1178 next supplies all required bounce answers and omission preserves the staged direction', () => {
  const f = stagedDirectionAfterBounce();
  const next = () => nextProject(f.dir, testClock.now()).moves.filter(move => move.field === 'current.direction');
  const flags = ['--answers-feedback', '2:0', '--answers-feedback', '2:1'];
  expect(next()[0]?.command).toEndWith(flags.join(' '));
  const original = raw(f.dir, 'project.json');
  const staged = treeFiles(f.dir, directionFrom);
  expect(() => recordDirection(f.dir)).toThrow(expect.objectContaining({
    code: 'DIRECTION_FEEDBACK_REQUIRED', message: expect.stringMatching(/"Keep the whole actor in frame\.".*--answers-feedback 2:0 or --leaves-feedback '2:0=<owner\|agent>:<reason>'\s+.*"Keep the background in view\.".*--answers-feedback 2:1 or --leaves-feedback '2:1=<owner\|agent>:<reason>'/),
  }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(treeFiles(f.dir, directionFrom)).toEqual(staged);
  expect(() => recordDirection(f.dir, ...flags.slice(0, 2))).toThrow(expect.objectContaining({
    code: 'DIRECTION_FEEDBACK_REQUIRED', message: expect.stringContaining('add --answers-feedback 2:1'),
  }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(treeFiles(f.dir, directionFrom)).toEqual(staged);
  expect(existsSync(join(f.dir, 'outputs/direction'))).toBe(false);

  expect(recordDirection(f.dir, ...flags).exit).toBe(0);
  expect(check(f.dir).warnings.map(finding => finding.code)).not.toContain('FEEDBACK_OPEN');
  expect(next().some(move => /rig-parts compose|--answers-feedback/.test(`${move.command} ${move.act}`))).toBe(false);

  const legacy = f.load();
  delete ((legacy.current as JsonObject).direction as JsonObject).answers_feedback;
  const legacyCheck = checkProject(f.dir, legacy, { now: testClock.now() });
  expect(legacyCheck.refusals).toEqual([]);
  expect(legacyCheck.warnings.filter(finding => finding.code === 'FEEDBACK_OPEN')).toHaveLength(2);
});

test.each(['owner', 'agent'] as const)('#1178 a verdict left for %s stays open without restarting compose', async actor => {
  const f = stagedDirectionAfterBounce();
  const reason = 'Framing is fixed: the open question is background=visible.';
  const before = raw(f.dir, 'project.json');
  expect(() => advanceCommand(['accepted', f.dir])).toThrow(expect.objectContaining({ code: 'ADVANCE_DIRECTION_FEEDBACK_OPEN' }));
  expect(raw(f.dir, 'project.json')).toEqual(before);
  const result = recordDirection(f.dir, '--answers-feedback', '2:0', '--leaves-feedback', `2:1=${actor}:${reason}`);
  expect(result.exit).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ answers_feedback: [{ version: 2, verdict: 0 }],
    leaves_feedback: [{ version: 2, verdict: 1, next: actor, reason }] });
  const report = check(f.dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings.filter(finding => finding.code === 'FEEDBACK_OPEN').map(finding => finding.path)).toEqual(['versions[v2].verdicts[1]']);
  const next = nextProject(f.dir, testClock.now());
  expect(next).toMatchObject({ accepted: false, refusals: [] });
  expect(next.moves.some(move => /rig-parts compose|advance accepted/.test(move.command ?? ''))).toBe(false);
  const deferred = next.moves.find(move => move.field === 'versions[v2].verdicts[1]');
  expect(deferred?.role).toBe(actor === 'owner' ? 'human' : 'agent');
  expect(deferred?.command).toBeNull();
  expect(deferred?.act).toContain(`Agent's reason: ${JSON.stringify(reason)}`);
  expect(nextCommand([f.dir], testClock.now()).stdout).toContain(
    `[${deferred?.role}] (versions[v2].verdicts[1] -> versions[v2].verdicts[1]) ${deferred?.act}`,
  );
  if (actor === 'owner') {
    expect(deferred?.act).toContain('reply in chat so the agent can redo');
    expect(deferred?.act).toContain(`rig-create feedback withdraw 2:1 ${f.dir} --by owner --owner-chat '<words file>' --said-at '<ISO>' --relayed-by '<operator>'`);
  }
  const saved = raw(f.dir, 'project.json');
  expect(() => advanceCommand(['accepted', f.dir])).toThrow(expect.objectContaining({ code: 'ADVANCE_DIRECTION_FEEDBACK_OPEN' }));
  expect(raw(f.dir, 'project.json')).toEqual(saved);

  expect(recordCommand(['direction', f.dir, '--from', 'outputs/direction', '--direction', CURRENT_DIRECTION_PATH,
    '--answers-feedback', '2:1'], testClock.now()).exit).toBe(0);
  expect(check(f.dir).warnings.map(finding => finding.code)).not.toContain('FEEDBACK_OPEN');
  await withPublishedCurrentDirection(f.dir, testClock.now(), () => {
    expect(advanceCommand(['accepted', f.dir]).exit).toBe(0);
  });

  // Emulate a pre-guard record that already reached accepted with a bounce still open.
  const legacy = f.load();
  ((legacy.current as JsonObject).direction as JsonObject).answers_feedback = [{ version: 2, verdict: 0 }];
  write(f.dir, 'project.json', legacy);
  expect(check(f.dir)).toMatchObject({ ok: true, stage: 'accepted', effective_stage: 'accepted', refusals: [] });
  const acceptedNext = nextProject(f.dir, testClock.now());
  expect(acceptedNext).toMatchObject({ stage: 'accepted', accepted: false, refusals: [] });
  for (const warnings of [check(f.dir).warnings, acceptedNext.warnings]) {
    expect(warnings).toContainEqual(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_OPEN_AT_ACCEPTED', path: 'versions[v2].verdicts[1]',
      message: expect.stringMatching(/--answers-feedback 2:1.*rig-create feedback withdraw 2:1/) }));
  }
}, 70_000);

test('#1178 an owner withdrawal closes a left verdict for next, record and advance', async () => {
  const f = stagedDirectionAfterBounce();
  expect(recordDirection(f.dir, '--answers-feedback', '2:0', '--leaves-feedback', '2:1=owner:Confirm the background.').exit).toBe(0);
  testClock.set(testClock.now() + 1000);
  const wordsFile = join(f.dir, 'withdrawal.txt');
  writeFileSync(wordsFile, 'Keep the background as it is. I withdraw that request.\n');
  expect(feedbackCommand(['withdraw', '2:1', f.dir, '--by', 'owner', ...ownerChatArgs(wordsFile)], testClock.now()).exit).toBe(0);

  const checked = check(f.dir);
  const verdict = checked.feedback.find(row => row.verdict === 'versions[v2].verdicts[1]');
  expect(verdict).toMatchObject({ withdrawn: true, withdrawn_by_owner: true });
  expect(verdict?.left_open_by_current_direction).toBeUndefined();
  expect(checked.warnings.map(finding => finding.code)).not.toContain('FEEDBACK_OPEN');
  const next = nextProject(f.dir, testClock.now());
  expect(next.moves.some(move => move.field === 'versions[v2].verdicts[1]')).toBe(false);

  await withPublishedCurrentDirection(f.dir, testClock.now(), () => {
    expect(nextProject(f.dir, testClock.now()).moves.some(move => move.command?.startsWith('rig-create advance accepted '))).toBe(true);
    const args = ['direction', f.dir, '--from', 'outputs/direction', '--direction', CURRENT_DIRECTION_PATH];
    const before = raw(f.dir, 'project.json');
    expect(() => recordCommand([...args, '--leaves-feedback', '2:1=owner:Confirm the background.'], testClock.now()))
      .toThrow(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_LEAVE_INVALID' }));
    expect(() => recordCommand([...args, '--answers-feedback', '2:1'], testClock.now()))
      .toThrow(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_REF_INVALID' }));
    expect(raw(f.dir, 'project.json')).toEqual(before);
    expect(recordCommand(args, testClock.now()).exit).toBe(0);
    expect(advanceCommand(['accepted', f.dir]).exit).toBe(0);
  });
}, 70_000);

test('#1178 malformed and conflicting dispositions preserve both record and staged output', () => {
  const f = stagedDirectionAfterBounce();
  const original = raw(f.dir, 'project.json');
  const staged = treeFiles(f.dir, directionFrom);
  for (const value of ['', '2:1=owner:', '2:1=owner:  ', `2:1=owner:${'x'.repeat(301)}`, '2:1=other:why', '2:9=agent:why']) {
    expect(() => recordDirection(f.dir, '--leaves-feedback', value))
      .toThrow(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_LEAVE_INVALID' }));
    expect(raw(f.dir, 'project.json')).toEqual(original);
    expect(treeFiles(f.dir, directionFrom)).toEqual(staged);
  }
  expect(() => recordDirection(f.dir, '--answers-feedback', '2:1', '--leaves-feedback', '2:1=agent:why'))
    .toThrow(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_DISPOSITION_CONFLICT' }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(treeFiles(f.dir, directionFrom)).toEqual(staged);
  expect(existsSync(join(f.dir, 'outputs/direction'))).toBe(false);
});

test.each(['Review comment', 'new verdict'])('#1182 next records a replacement after a %s and carries the prior leave', trigger => {
  const f = stagedDirectionAfterBounce();
  const reason = "Keep the owner's question open: compare 'wide'=$wide.";
  expect(recordDirection(f.dir, '--answers-feedback', '2:0', '--leaves-feedback', `2:1=owner:${reason}`).exit).toBe(0);
  testClock.set(testClock.now() + 1000);
  if (trigger === 'Review comment') {
    const record = f.load();
    const act = {
      schema: JOB_COMMENT_ONLY_ACT_SCHEMA, actId: 'comment-direction', jobId: 'synthetic-job',
      publicationId: 'synthetic-publication', kind: 'comments', at: testClock.iso(),
      authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'synthetic-owner', role: 'owner' } },
      source: {
        sourceHash: '1'.repeat(64), projectHash: sha256(raw(f.dir, 'project.json')),
        package: { id: 'synthetic-package', revision: 'one' }, selector: null,
        direction: binding(f.dir, CURRENT_DIRECTION_PATH), model: null, optionSet: null, appliedResult: null, plan: null, parts: null,
      },
      value: { comments: [{ text: 'Hold the opening shot.' }] },
    } as const;
    const bytes = JSON.stringify(act);
    const decoded = decodeReviewAct(bytes, 'comments');
    record.comments = [commentEntry(decoded, reviewActBy(decoded), null)];
    record.review_acts = [{ schema: 'rig-create/review-act@1', kind: 'comments', actId: act.actId, jobId: act.jobId,
      bytes, sha256: sha256(bytes), comment: 0 }];
    write(f.dir, 'project.json', record);
  } else {
    seedStoredVerdict(f.dir, 2, { review: 'direction-review', verdict: 'bounced', at: testClock.now(),
      verbatim: 'Hold the opening shot.' });
  }
  cpSync(join(f.dir, 'outputs/direction'), join(f.dir, directionFrom), { recursive: true });
  const next = nextProject(f.dir, testClock.now());
  expect(next.refusals).toEqual([]);
  const move = next.moves.find(move => move.command?.startsWith('rig-create record direction '));
  expect(move).toBeDefined();
  const result = run(['bash', '-c', `function rig-create { "$exe" "$cli" "$instant" "$@"; }
    exe=$1
    cli=$2
    instant=$3
    ${move!.command}`, 'test', process.execPath, ...clockedCli()], f.dir, gitEnv());
  expect(result.code, result.stderr).toBe(0);
  expect(move?.act).toContain('If this take answers 2:1, replace its --leaves-feedback flag with --answers-feedback 2:1.');
  const recorded = (f.load().current as JsonObject).direction as JsonObject;
  expect(recorded.leaves_feedback).toEqual([{ version: 2, verdict: 1, next: 'owner', reason }]);
  expect(recorded.answers_feedback).toEqual(trigger === 'new verdict'
    ? [{ version: 2, verdict: 0 }, { version: 2, verdict: 2 }] : [{ version: 2, verdict: 0 }]);
});

test('a malformed or non-open feedback pair refuses before changing the direction record or output', () => {
  const f = stagedDirectionAfterBounce();
  const original = raw(f.dir, 'project.json');
  const staged = treeFiles(f.dir, directionFrom);
  for (const pair of ['2:not-an-index', '99:0', '1:0', '2:9']) {
    expect(() => recordDirection(f.dir, '--answers-feedback', pair))
      .toThrow(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_REF_INVALID' }));
    expect(raw(f.dir, 'project.json')).toEqual(original);
    expect(treeFiles(f.dir, directionFrom)).toEqual(staged);
    expect(existsSync(join(f.dir, 'outputs/direction'))).toBe(false);
  }
});

test('#1073 direction refuses missing staged evidence and dates the check of a recorded take', () => {
  const f = historicalComposeFixture();
  currentRig(f);
  render(f.dir, false);
  recordMotion(f.dir);
  stagedDirection(f);
  const original = raw(f.dir, 'project.json');
  write(f.dir, seamSpec, seamBudget);
  expect(() => recordDirection(f.dir)).toThrow(expect.objectContaining({ code: 'DIRECTION_LOOP_SEAM_MISSING' }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(existsSync(join(f.dir, directionFrom))).toBe(true);

  rmSync(join(f.dir, seamSpec));
  expect(recordDirection(f.dir).exit).toBe(0);
  write(f.dir, seamSpec, seamBudget);
  const project = f.load();
  const direction = (project.current as JsonObject).direction as JsonObject;
  const since = Date.parse(LOOP_SEAM_REPORT_SINCE);
  direction.at = new Date(since - 1).toISOString();
  f.save(project);
  expect(check(f.dir).warnings.map(f => f.code)).toContain('DIRECTION_LOOP_SEAM_MISSING');
  direction.at = new Date(since).toISOString();
  f.save(project);
  expect(check(f.dir).refusals.map(f => f.code)).toContain('DIRECTION_LOOP_SEAM_MISSING');
});

test('a changed motion PNG with identical frames.json refuses new authoring and stales recorded direction', () => {
  const f = historicalComposeFixture();
  currentRig(f);
  render(f.dir, false);
  recordMotion(f.dir);
  stagedDirection(f);
  const frames = raw(f.dir, CURRENT_MOTION_FRAMES);
  const project = raw(f.dir, 'project.json');
  const scene = raw(f.dir, CURRENT_SCENE_PATH);
  const original = raw(f.dir, motionPng);
  const changed = Buffer.from(original);
  changed[0] = changed[0]! ^ 1;
  writeFileSync(join(f.dir, motionPng), changed);
  expect(() => sceneCommand(['write', f.dir, '--compose-scene', partsScene], testClock.now()))
    .toThrow(expect.objectContaining({ code: 'SCENE_CURRENT_MOTION_REQUIRED' }));
  expect(() => recordDirection(f.dir)).toThrow(expect.objectContaining({ code: 'SCENE_CURRENT_MOTION_REQUIRED' }));
  expect(raw(f.dir, CURRENT_SCENE_PATH)).toEqual(scene);
  expect(raw(f.dir, 'project.json')).toEqual(project);
  expect(existsSync(join(f.dir, directionFrom))).toBe(true);
  writeFileSync(join(f.dir, motionPng), original);
  expect(recordDirection(f.dir).exit).toBe(0);
  writeFileSync(join(f.dir, motionPng), changed);
  expect(raw(f.dir, CURRENT_MOTION_FRAMES)).toEqual(frames);
  expect(check(f.dir).warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.direction' }));
});

test('direction record refuses a staged rig copy even if its producer receipt agrees with the copy', () => {
  const f = historicalComposeFixture();
  currentRig(f);
  render(f.dir, false);
  recordMotion(f.dir);
  stagedDirection(f);
  const path = `${directionFrom}/${COMPOSE_RUN_PATH}`;
  const run = json(f.dir, path);
  const character = (run.characters as JsonObject[])[0]!;
  const rig = (character.files as JsonObject[]).find(file => file.path === 'rig/rig.json')!;
  write(f.dir, 'derived/compose-input/rig/rig.json', '{}');
  rig.sha256 = binding(f.dir, 'derived/compose-input/rig/rig.json').sha256;
  write(f.dir, path, run);
  const original = raw(f.dir, 'project.json');
  expect(() => recordDirection(f.dir)).toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_RUN_RIG' }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(existsSync(join(f.dir, directionFrom))).toBe(true);
  expect(existsSync(join(f.dir, 'outputs/direction'))).toBe(false);
});

test('next offers scene preparation for missing current direction before compose and without a numbered post', () => {
  const dir = fixture(project => {
    project.stage = 'post';
    project.advances = (project.advances as JsonObject[]).filter(move => !['direction-review', 'accepted'].includes(String(move.stage)));
    project.signoffs = (project.signoffs as JsonObject[]).filter(signoff => signoff.stage !== 'direction-review');
  }, 'example-numbered/example-project.json');
  const f = { dir, model: { stage: { x: -64, y: 0, width: 128, height: 128 }, animations: [{ name: 'idle' }] },
    load: () => json(dir, 'project.json'), save: (value: JsonObject) => write(dir, 'project.json', value) };
  currentRig(f);
  render(dir, false);
  const now = EXAMPLE_ANCHOR + 60 * 60_000;
  expect(nextProject(dir, now).moves).toContainEqual(expect.objectContaining({ field: 'current.motion' }));
  recordMotion(dir);
  const directionMove = expect.objectContaining({ field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
    command: `rig-create scene write ${dir} --compose-scene specs/direction/compose-scene.json` });
  expect(nextProject(dir, now).moves).toContainEqual(directionMove);
  write(dir, CURRENT_DIRECTION_PATH, {});
  write(dir, `${directionFrom}/${COMPOSE_RUN_PATH}`, {});
  write(dir, `${directionFrom}/${COMPOSE_CHECK_PATH}`, {});
  const withPost = f.load();
  const versions = (withPost.versions as JsonObject[]).filter(version => version.kind !== 'post');
  f.save({ ...withPost, versions });
  const danglingPost = nextProject(dir, now);
  expect(danglingPost.refusals.map(({ code, field }) => ({ code, field }))).toEqual([
    { code: 'DIRECTION_CONTRACT_INVALID', field: 'direction_contract.grandfathered_posts' },
  ]);
  expect(danglingPost.moves).toEqual([]);

  f.save({ ...withPost, versions, direction_contract: { ...withPost.direction_contract as JsonObject, grandfathered_posts: [] } });
  const withoutPost = nextProject(dir, now);
  expect(withoutPost.refusals).toEqual([]);
  expect(withoutPost.moves).toContainEqual(directionMove);
  expect(withoutPost.moves.some(move => move.command?.startsWith('rig-create advance direction-review '))).toBe(false);
  f.save(withPost);
  const next = nextProject(dir, now);
  expect(next.moves).toContainEqual(directionMove);
  expect(next.moves.some(move => move.command?.includes('record motion'))).toBe(false);
});

describe('#992 real compose from next in two folders', () => {
  const repo = join(import.meta.dir, '..');
  const templateDir = join(repo, 'templates/example-current');
  const cliAt = join(import.meta.dir, 'cli-at.ts');
  const now = EXAMPLE_ANCHOR + 60_000;
  const newSuiteDir = lazySuiteTempDir('rig-create-992-');
  let dirA = '';
  let dirB = '';
  let composeCmdA = '';
  let composeCmdB = '';

  function buildDirectionFromNext(targetDir: string, env: Record<string, string>): string {
    cpSync(templateDir, targetDir, { recursive: true });
    rmSync(join(targetDir, 'outputs/direction'), { recursive: true, force: true });
    const project = json(targetDir, 'project.json');
    project.stage = 'post';
    project.advances = (project.advances as JsonObject[]).filter(
      move => !['direction-review', 'accepted'].includes(String(move.stage)),
    );
    project.signoffs = (project.signoffs as JsonObject[]).filter(
      signoff => signoff.stage !== 'direction-review',
    );
    delete (project.current as JsonObject).direction;
    writeFileSync(join(targetDir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

    expect(run(['git', 'init'], targetDir, env).code).toBe(0);
    expect(run(['git', 'add', '.'], targetDir, env).code).toBe(0);
    expect(run(['git', 'commit', '-m', 'seed synthetic project before compose'], targetDir, env).code).toBe(0);

    const beforeCompose = nextProject(targetDir, now);
    expect(beforeCompose.refusals).toEqual([]);
    const producerMove = beforeCompose.moves.find(
      move => move.role === 'producer' && move.field === 'current.direction',
    );
    expect(producerMove?.command).toBeDefined();
    const composeCommand = producerMove!.command!;
    const request = `${directionFrom}.motion-seams-request.json`;
    expect(composeCommand).toContain(` --motion-seams ${request}`);
    expect(composeCommand).toContain(`receipt=$(rig-parts compose --verify-motion-seams ${directionFrom} --motion-seams ${request} || {`);
    const composed = run(['sh', '-ec', composeCommand], repo, env);
    expect(composed.code, `${composed.stdout}\n${composed.stderr}`).toBe(0);
    const rawVerification = run(['rig-parts', 'compose', '--verify-motion-seams', directionFrom, '--motion-seams', request], targetDir, env);
    expect(rawVerification.code, `${rawVerification.stdout}\n${rawVerification.stderr}`).toBe(1);
    expect(rawVerification.stdout).toMatch(
      /^bound motion seams: SKIP — (?:NO_DECLARED_PAIRS|INCOMPLETE), \d+ verified frame\(s\); binding SHA-256 [a-f0-9]{64}\n$/,
    );
    expect(composed.stdout).toEndWith(rawVerification.stdout);

    const afterCompose = nextProject(targetDir, now);
    expect(afterCompose.refusals).toEqual([]);
    const recordMove = afterCompose.moves.find(
      move => move.role === 'agent' && move.field === 'current.direction',
    );
    expect(recordMove?.command).toBeDefined();
    const recorded = run(['sh', '-c', recordMove!.command!], repo, env);
    expect(recorded.code, `${recorded.stdout}\n${recorded.stderr}`).toBe(0);

    const report = checkProject(targetDir, undefined, { now });
    expect(report.refusals.map(f => f.code)).toEqual([]);
    expect(report.warnings.map(f => f.code)).toEqual([]);
    return composeCommand;
  }

  beforeAll(() => {
    const suiteRoot = newSuiteDir();
    const binDir = join(suiteRoot, 'bin');
    mkdirSync(binDir, { recursive: true });
    const createBin = join(binDir, 'rig-create');
    writeFileSync(
      createBin,
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cliAt)} ${JSON.stringify(new Date(now).toISOString())} "$@"\n`,
    );
    chmodSync(createBin, 0o755);

    const gitConfig = join(suiteRoot, 'gitconfig');
    writeFileSync(
      gitConfig,
      '[init]\n\tdefaultBranch = main\n[user]\n\tname = Synthetic Runner\n\temail = synthetic@localhost\n',
    );
    const cleanEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !key.startsWith('GIT_')) cleanEnv[key] = value;
    }
    const env: Record<string, string> = {
      ...cleanEnv,
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_NOSYSTEM: '1',
      PATH: [binDir, join(repo, 'node_modules/.bin'), cleanEnv.PATH ?? ''].filter(Boolean).join(delimiter),
    };

    dirA = join(suiteRoot, 'alpha', 'synthetic-project');
    dirB = join(suiteRoot, 'bravo-deeper', 'nested', 'synthetic-project');
    composeCmdA = buildDirectionFromNext(dirA, env);
    composeCmdB = buildDirectionFromNext(dirB, env);
  }, 120_000);

  test('produces byte-identical check/check.json and compose receipts across two folders', () => {
    expect(composeCmdA).toContain('rig-parts compose --scene specs/direction/compose-scene.json --out outputs/direction.next');
    expect(composeCmdB).toContain('rig-parts compose --scene specs/direction/compose-scene.json --out outputs/direction.next');

    const checkA = raw(dirA, `outputs/direction/${COMPOSE_CHECK_PATH}`);
    const checkB = raw(dirB, `outputs/direction/${COMPOSE_CHECK_PATH}`);
    expect(checkA.equals(checkB)).toBe(true);

    const parsed = JSON.parse(checkA.toString('utf8')) as JsonObject;
    expect(parsed.PASS).toBe(true);
    expect(parsed.gate_spine_html_green).toBe(true);
    const statuses = {
      TIP_OVER_ROOT: 'SKIP',
      BREATH_VISIBLE: 'PASS',
      RECOMPOSITE_HOLES: 'REPORTED',
      BLINK_NO_HOLE: 'SKIP',
      STILL_REGIONS_DARK: 'PASS',
    } as const;
    for (const [key, status] of Object.entries(statuses)) {
      const bar = parsed[key] as JsonObject | undefined;
      expect(bar?.status, key).toBe(status);
      if (status === 'SKIP') expect(typeof bar?.reason, key).toBe('string');
    }
    expect(parsed.skipped).toBeUndefined();

    expect(raw(dirA, `outputs/direction/${COMPOSE_RUN_PATH}`).equals(raw(dirB, `outputs/direction/${COMPOSE_RUN_PATH}`))).toBe(true);
    expect(raw(dirA, 'outputs/direction/scene.json').equals(raw(dirB, 'outputs/direction/scene.json'))).toBe(true);

    const directionA = (json(dirA, 'project.json').current as JsonObject).direction as JsonObject;
    const directionB = (json(dirB, 'project.json').current as JsonObject).direction as JsonObject;
    expect(directionA.files_sha256).toBe(directionB.files_sha256);
    expect(directionA.report).toEqual(directionB.report);
    expect(directionA.run).toEqual(directionB.run);
    const seamReport = 'outputs/direction/' + MOTION_SEAMS_REPORT;
    expect(directionA.motion_seams).toMatchObject({
      report: binding(dirA, seamReport),
      verdict: { status: 'SKIP' },
    });
    expect(directionB.motion_seams).toEqual(directionA.motion_seams);
  });

  test('leaves no absolute project path anywhere in the recorded compose tree', () => {
    for (const dir of [dirA, dirB]) {
      const composeTree = join(dir, 'outputs/direction');
      const candidates = [...new Set([dir, realpathSync(dir)])];
      for (const absPath of candidates) {
        const grepped = run(
          ['sh', '-c', 'command grep -rnF "$1" "$2"', 'grep-check', absPath, composeTree],
          repo,
          process.env as Record<string, string>,
        );
        expect(grepped.code, `unexpected match for ${absPath}:\n${grepped.stdout}\n${grepped.stderr}`).toBe(1);
        expect(grepped.stdout).toBe('');
      }
    }
  });
});

test('#1062 direction@4 accepts unsigned post steps, still requires unique camera and timing steps, and binds live post-interview signoffs when present', () => {
  const f = composeFixture();
  currentRig(f);
  render(f.dir, false);
  recordMotion(f.dir);
  const files = ['check/check.json', 'rig/rig.json', 'rig/motion.json', 'rig/images/body.png'];
  const stage = 'derived/compose-input';
  for (const path of files) {
    const current = `outputs/rig/${path.replace(/^rig\//, '')}`;
    mkdirSync(dirname(join(f.dir, stage, path)), { recursive: true });
    cpSync(join(f.dir, current), join(f.dir, stage, path));
  }
  write(f.dir, `${stage}/parts.json`, '{}');
  const scene = structuredClone(f.scene);
  (scene.characters as JsonObject[])[0]!.build = '../../derived/compose-input';
  for (const plate of scene.plates as JsonObject[]) plate.image = `../../${String(plate.image)}`;
  write(f.dir, partsScene, scene);
  sceneCommand(['write', f.dir, '--compose-scene', partsScene], testClock.now());
  write(f.dir, intentPath, { take: f.doc.take!, citations: f.doc.citations! });

  const withSignoffs = f.load();
  const unsigned = structuredClone(withSignoffs);
  unsigned.signoffs = (unsigned.signoffs as JsonObject[]).filter(s => s.stage !== 'post-interview');
  f.save(unsigned);
  expect(directionCommand(['write', f.dir, '--file', intentPath], testClock.now()).exit).toBe(0);

  const missingCamera = structuredClone(unsigned);
  (missingCamera.plan as JsonObject).steps = ((missingCamera.plan as JsonObject).steps as JsonObject[])
    .filter(step => step.id !== 'camera');
  f.save(missingCamera);
  expect(() => directionCommand(['write', f.dir, '--file', intentPath], testClock.now()))
    .toThrow(expect.objectContaining({ code: 'DIRECTION_CITATION', message: expect.stringContaining('plan.steps[camera]') }));

  const staleSigned = structuredClone(withSignoffs);
  (((staleSigned.plan as JsonObject).steps as JsonObject[]).find(step => step.id === 'camera')!).does = 'Changed after post-interview signoff';
  f.save(staleSigned);
  expect(() => directionCommand(['write', f.dir, '--file', intentPath], testClock.now()))
    .toThrow(expect.objectContaining({ code: 'DIRECTION_CITATION', message: expect.stringContaining('plan.steps[camera]') }));
});
