import { afterEach, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CURRENT_MOTION_FRAMES, CURRENT_RIG_MODEL, currentShapeFindings, outputSetHash, treeFiles } from '../src/current.ts';
import { LOOP_SEAM_REPORT_SINCE } from '../src/motion-loop-seam.ts';
import { recordCommand } from '../src/record.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import type { JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { sceneFixture } from './scene-fixture.ts';
import { motionFrom, motionRoot, write, raw, json, binding, recordMotion, check, currentRig, render, seamSpec, seamBudget } from './record-motion-direction-fixture.ts';

afterEach(() => testClock.reset());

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
