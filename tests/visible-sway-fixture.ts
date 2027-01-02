import { expect } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { sha256 } from '../src/current.ts';
import { entryReference, referenceArgument } from '../src/plan-bar-amendments.ts';
import { planCommand } from '../src/plan-writers.ts';
import { recordCommand } from '../src/record.ts';
import { handoffCommand } from '../src/review-handoff.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { VISIBLE_SWAY_SPEC } from '../src/visible-sway.ts';
import { arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';

export const RIG = 'outputs/rig';
const STAGED = 'outputs/rig.next';
export const REPORT = 'check/check.json';
const RUN = 'check/check-run.json';
const CONFIG = 'specs/rig/config.json';
export const rule = {
  spec: VISIBLE_SWAY_SPEC, metric: 'peak_to_peak_tip_minus_root_x', unit: 'output_px', comparator: 'gte',
  subject: { part: 'tip', slot: 'tip', attachment: 'tip' }, threshold_px: 2,
};
export const reasons = { sampling: null, frames_measured: 0, frames_excluded: 0, status: 'SKIP', reason: 'missing_idle' };
export const samples = {
  sampling: { start_s: 0, end_s: 1, fps: 2, viewport: { x: 0, y: 0, width: 12, height: 10, scale: 1, pixelWidth: 12, pixelHeight: 10 },
    physics: 'off', preroll: 0, frames_sha256: 'a'.repeat(64) },
  frames_measured: 2, frames_excluded: 0,
};
export const project = (dir: string): JsonObject => read(dir, 'project.json');
export const read = (dir: string, path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8'));
export const write = (dir: string, path: string, data: JsonObject): void => writeFileSync(join(dir, path), JSON.stringify(data));
export const check = (dir: string) => checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
export const handoff = (dir: string) => handoffCommand([dir, '--json'], EXAMPLE_NOW);
export const record = (dir: string) => recordCommand(['rig', dir, '--from', STAGED, '--config', CONFIG, '--json'], EXAMPLE_NOW);

export function copy(): string {
  const dir = join(tempDir(), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  return dir;
}

/** Plant an internally bound Parts shape without reimplementing the instrument. */
export function stageReport(dir: string, reading: JsonObject) {
  cpSync(join(dir, RIG), join(dir, STAGED), { recursive: true });
  const reportPath = `${STAGED}/${REPORT}`;
  const report = read(dir, reportPath);
  report.visible_sway = { spec: rule.spec, clip: 'idle', metric: rule.metric, unit: rule.unit, comparator: rule.comparator,
    subject: rule.subject, threshold_px: rule.threshold_px, model_sha256: obj(report.build).model_sha256!, ...reading };
  write(dir, reportPath, report);
  const runPath = `${STAGED}/${RUN}`;
  const run = read(dir, runPath);
  const row = arr(run.outputs).map(obj).find(row => row.path === 'check.json')!;
  row.sha256 = sha256(readFileSync(join(dir, reportPath)));
  write(dir, runPath, run);
}

/** The worked example moved back to its motion stage, without motion or direction outputs. */
export function motionStage(dir: string): void {
  const draft = project(dir);
  draft.stage = 'motion';
  delete obj(draft.current).motion;
  delete obj(draft.current).direction;
  draft.advances = arr(draft.advances).filter(row => ['rigging', 'motion'].includes(String(obj(row).stage)));
  draft.signoffs = arr(draft.signoffs).filter(row => obj(row).stage !== 'direction-review');
  write(dir, 'project.json', draft);
}

/** A motion-stage project whose motion step carries a typed owner rule; returns the bar-amend arguments. */
export function ruledMotion(dir: string): string[] {
  motionStage(dir);
  for (const [name, text] of [['reason', 'Use a numeric producer bar.'], ['quote', 'Use two output pixels.'], ['bar', 'Measure the tip sway.']]) {
    writeFileSync(join(dir, name!), text!);
  }
  write(dir, 'rule.json', rule);
  const args = ['bar-amend', 'motion', dir, '--by', 'operator', '--reason-file', join(dir, 'reason'),
    '--quote-file', join(dir, 'quote'), '--bar-file', join(dir, 'bar'), '--rule-file', join(dir, 'rule.json'), '--json'];
  expect(planCommand(args, EXAMPLE_NOW).exit).toBe(0);
  return args;
}

export const LATER = EXAMPLE_NOW + 60_000;
export const recordMotionAt = (dir: string, now: number) => recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now);
export const motionStep = (dir: string): JsonObject => arr(obj(project(dir).plan).steps).map(obj).find(row => row.id === 'motion')!;

/** bar-amend arguments for the motion step with fresh owner words; the extra flags name the rule or what it supersedes. */
export function barAmend(dir: string, words: string, extra: string[]): string[] {
  writeFileSync(join(dir, 'reason'), 'Relay the owner.');
  writeFileSync(join(dir, 'quote'), words);
  writeFileSync(join(dir, 'bar'), 'Measure the tip sway.');
  return ['bar-amend', 'motion', dir, '--by', 'operator', '--reason-file', join(dir, 'reason'), '--quote-file', join(dir, 'quote'),
    '--bar-file', join(dir, 'bar'), ...extra, '--json'];
}

export function activeReference(dir: string): string {
  return referenceArgument(entryReference(obj(arr(obj(project(dir).plan).bar_amendments).at(-1))));
}

export function failingRule(dir: string): void {
  ruledMotion(dir);
  stageReport(dir, { ...samples, status: 'FAIL', excursion_px: 0 });
  expect(record(dir).exit).toBe(0);
  cpSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'), { recursive: true });
}

/** A motion step under a passing owner rule whose output is recorded: the step is finished. */
export function finishedMotion(dir: string): void {
  ruledMotion(dir);
  stageReport(dir, { ...samples, status: 'PASS', excursion_px: 2 });
  expect(record(dir).exit).toBe(0);
  cpSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'), { recursive: true });
  expect(recordMotionAt(dir, EXAMPLE_NOW).exit).toBe(0);
}

export const findingCodes = (dir: string, now: number) => {
  const checked = checkProject(dir, undefined, { now, readOnly: true });
  return [...checked.refusals, ...checked.warnings].map(finding => `${finding.code} ${finding.path}`);
};
