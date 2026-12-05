import { expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { sha256 } from '../src/current.ts';
import { nextCommand } from '../src/next.ts';
import { activeOwnerRule, effectiveBar, entryReference, ownerRuleRows, parseReferenceArgument, producerBarFinding, referenceArgument } from '../src/plan-bar-amendments.ts';
import { planCommand } from '../src/plan-writers.ts';
import { stepStatusCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { handoffCommand } from '../src/review.ts';
import { stepHash } from '../src/step-hash.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { collectAcceptanceOutcomes, measuredVisibleSway } from '../src/unmeasured.ts';
import { readVisibleSway, VISIBLE_SWAY_SPEC } from '../src/visible-sway.ts';
import { arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';

const RIG = 'outputs/rig';
const STAGED = 'outputs/rig.next';
const REPORT = 'check/check.json';
const RUN = 'check/check-run.json';
const CONFIG = 'specs/rig/config.json';
const rule = {
  spec: VISIBLE_SWAY_SPEC, metric: 'peak_to_peak_tip_minus_root_x', unit: 'output_px', comparator: 'gte',
  subject: { part: 'tip', slot: 'tip', attachment: 'tip' }, threshold_px: 2,
};
const reasons = { sampling: null, frames_measured: 0, frames_excluded: 0, status: 'SKIP', reason: 'missing_idle' };
const samples = {
  sampling: { start_s: 0, end_s: 1, fps: 2, viewport: { x: 0, y: 0, width: 12, height: 10, scale: 1, pixelWidth: 12, pixelHeight: 10 },
    physics: 'off', preroll: 0, frames_sha256: 'a'.repeat(64) },
  frames_measured: 2, frames_excluded: 0,
};
const project = (dir: string): JsonObject => read(dir, 'project.json');
const read = (dir: string, path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8'));
const write = (dir: string, path: string, data: JsonObject): void => writeFileSync(join(dir, path), JSON.stringify(data));
const check = (dir: string) => checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
const handoff = (dir: string) => handoffCommand([dir, '--json'], EXAMPLE_NOW);
const record = (dir: string) => recordCommand(['rig', dir, '--from', STAGED, '--config', CONFIG, '--json'], EXAMPLE_NOW);

function copy(): string {
  const dir = join(tempDir(), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  return dir;
}

/** Plant an internally bound Parts shape without reimplementing the instrument. */
function stageReport(dir: string, reading: JsonObject) {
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

test.each([{ status: 'PASS', excursion_px: 2 }, { status: 'FAIL', excursion_px: 0 }])(
  '#1529 record and handoff carry a numeric advisory visible sway %j without deriving a measurement', reading => {
    const dir = copy();
    stageReport(dir, { ...samples, ...reading });
    expect(JSON.parse(record(dir).stdout).visible_sway_required).toBe(true);
    expect(check(dir).refusals).toEqual([]);
    const expected = { name: 'VISIBLE_SWAY', field: 'visible_sway', unit: 'output_px', threshold_px: 2,
      report: `${RIG}/${REPORT}`, ...reading, advisory: true, requested_by: 'agent' };
    expect(measuredVisibleSway(dir, project(dir), true, EXAMPLE_NOW)).toEqual([expect.objectContaining(expected)]);
    const result = handoff(dir);
    expect(result.exit, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).measured).toContainEqual(expect.objectContaining(expected));
    const text = handoffCommand([dir], EXAMPLE_NOW);
    expect(text.exit).toBe(0);
    expect(text.stdout).toContain(`VISIBLE_SWAY: ${reading.status} (advisory, requested by agent) — ${reading.excursion_px} output px (threshold 2)`);
  });

test('SKIP is unmeasured, and a missing stamped report is refused by check and handoff', () => {
  const dir = copy();
  stageReport(dir, reasons);
  expect(record(dir).exit).toBe(0);
  const expected = expect.objectContaining({ name: 'VISIBLE_SWAY', status: 'SKIP', reason: 'missing_idle', field: 'visible_sway' });
  expect(collectAcceptanceOutcomes(dir, project(dir), true).unmeasured).toContainEqual(expected);
  expect(JSON.parse(handoff(dir).stdout).unmeasured).toContainEqual(expected);
  const reportPath = `${RIG}/${REPORT}`;
  const report = read(dir, reportPath);
  delete report.visible_sway;
  write(dir, reportPath, report);
  const refusal = expect.objectContaining({ code: 'VISIBLE_SWAY_STALE', path: 'current.rig.report.visible_sway' });
  expect(check(dir).refusals).toContainEqual(refusal);
  const handedOff = handoff(dir);
  expect(handedOff.exit).toBe(1);
  expect(JSON.parse(handedOff.stdout).refusals).toContainEqual(refusal);
  expect(JSON.parse(nextCommand([dir, '--json'], EXAMPLE_NOW).stdout).moves.length).toBeGreaterThan(0);
});

test.each([
  [{ ...reasons, spec: 'rig-parts-visible-sway/99' }, 'VISIBLE_SWAY_SPEC_UNSUPPORTED'],
  [{ ...reasons, model_sha256: '0'.repeat(64) }, 'VISIBLE_SWAY_STALE'],
  [{ ...reasons, reason: 'other' }, 'VISIBLE_SWAY_INVALID'],
] as const)('record refuses malformed, stale or unknown readings before writing project bytes', (reading, code) => {
  const dir = copy();
  stageReport(dir, reading);
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(() => record(dir)).toThrow(expect.objectContaining({ code }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test.each([
  ['an extra key', { ...samples, status: 'PASS', excursion_px: 2, note: 'extra' }],
  ['a reordered top level', { ...samples, excursion_px: 2, status: 'PASS' }],
  ['a reordered subject', { subject: { slot: 'tip', part: 'tip', attachment: 'tip' }, ...samples, status: 'PASS', excursion_px: 2 }],
  ['a reordered sampling', { ...samples, sampling: { start_s: 0, end_s: 1, fps: 2, physics: 'off', viewport: samples.sampling.viewport,
    preroll: 0, frames_sha256: 'a'.repeat(64) }, status: 'PASS', excursion_px: 2 }],
] as const)('record refuses a visible sway reading with %s outside the shape Parts publishes', (_name, reading) => {
  const dir = copy();
  stageReport(dir, reading as JsonObject);
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(() => record(dir)).toThrow(expect.objectContaining({ code: 'VISIBLE_SWAY_INVALID' }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test('a reading written by the installed Parts check is accepted in the order Parts writes it', () => {
  const dir = copy();
  const requirements = read(dir, 'specs/rig/interview-requirements.json');
  requirements.visible_sway = { part: 'lantern', slot: 'lantern', attachment: 'lantern', threshold_px: 1 };
  write(dir, 'req-sway.json', requirements);
  const partsBin = join(import.meta.dir, '../node_modules/@rig-c/parts/bin/rig-parts.cjs');
  Bun.spawnSync([process.execPath, partsBin, 'check', '--rig', '.', '--out', '../../probe-check', '--parts', '../parts/rig',
    '--source', '../../inputs/painting.png', '--page-edges', 'free', '--pack-shape', 'polygon',
    '--requirements', '../../req-sway.json', '--no-extremes'], { cwd: join(dir, RIG), stdout: 'pipe', stderr: 'pipe' });
  const report = read(dir, 'probe-check/check.json');
  const raw = obj(report.visible_sway);
  expect(Object.keys(raw)).toEqual(['spec', 'clip', 'metric', 'unit', 'comparator', 'subject', 'threshold_px', 'model_sha256',
    'sampling', 'frames_measured', 'frames_excluded', 'status', raw.status === 'SKIP' ? 'reason' : 'excursion_px']);
  const resolved = readVisibleSway(report, 'current.rig.report.visible_sway', obj(report.build).model_sha256);
  expect(resolved.finding).toBeUndefined();
  expect(resolved.reading).toMatchObject({ subject: { part: 'lantern', slot: 'lantern', attachment: 'lantern' }, threshold_px: 1, status: raw.status });
}, 120_000);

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

/** The worked example moved back to its motion stage, without motion or direction outputs. */
function motionStage(dir: string): void {
  const draft = project(dir);
  draft.stage = 'motion';
  delete obj(draft.current).motion;
  delete obj(draft.current).direction;
  draft.advances = arr(draft.advances).filter(row => ['rigging', 'motion'].includes(String(obj(row).stage)));
  draft.signoffs = arr(draft.signoffs).filter(row => obj(row).stage !== 'direction-review');
  write(dir, 'project.json', draft);
}

/** A motion-stage project whose motion step carries a typed owner rule; returns the bar-amend arguments. */
function ruledMotion(dir: string): string[] {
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

test('an unavailable reading under an active owner rule is one finding in check and one move in next', () => {
  const dir = copy();
  ruledMotion(dir);
  stageReport(dir, { ...samples, status: 'PASS', excursion_px: 2 });
  expect(record(dir).exit).toBe(0);
  const reportPath = `${RIG}/${REPORT}`;
  const report = read(dir, reportPath);
  delete report.visible_sway;
  write(dir, reportPath, report);
  const field = 'current.rig.report.visible_sway';
  const checked = check(dir);
  const sway = [...checked.refusals, ...checked.warnings].filter(finding => finding.code.startsWith('VISIBLE_SWAY_'));
  expect(sway).toEqual([expect.objectContaining({ code: 'VISIBLE_SWAY_STALE', path: field })]);
  const next = JSON.parse(nextCommand([dir, '--json'], EXAMPLE_NOW).stdout);
  expect(arr(next.moves).map(obj).filter(move => move.field === field)).toHaveLength(1);
});

test('next names the field of a visible sway move in awaits', () => {
  const dir = copy();
  stageReport(dir, reasons);
  expect(record(dir).exit).toBe(0);
  const reportPath = `${RIG}/${REPORT}`;
  const report = read(dir, reportPath);
  delete report.visible_sway;
  write(dir, reportPath, report);
  const next = JSON.parse(nextCommand([dir, '--json'], EXAMPLE_NOW).stdout);
  const field = 'current.rig.report.visible_sway';
  expect(arr(next.moves).map(obj).filter(move => move.field === field)).toHaveLength(1);
  expect(arr(next.awaits).filter(name => name === field)).toHaveLength(1);
});

const LATER = EXAMPLE_NOW + 60_000;
const recordMotionAt = (dir: string, now: number) => recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now);
const motionStep = (dir: string): JsonObject => arr(obj(project(dir).plan).steps).map(obj).find(row => row.id === 'motion')!;

/** bar-amend arguments for the motion step with fresh owner words; the extra flags name the rule or what it supersedes. */
function barAmend(dir: string, words: string, extra: string[]): string[] {
  writeFileSync(join(dir, 'reason'), 'Relay the owner.');
  writeFileSync(join(dir, 'quote'), words);
  writeFileSync(join(dir, 'bar'), 'Measure the tip sway.');
  const target = extra.indexOf('--supersedes');
  const relay = target < 0 ? ['--by', 'operator', '--quote-file', join(dir, 'quote')]
    : ['--by', 'owner', '--owner-chat', join(dir, 'quote'), '--said-at', parseReferenceArgument(extra[target + 1]!)!.at, '--relayed-by', 'operator'];
  return ['bar-amend', 'motion', dir, ...relay, '--reason-file', join(dir, 'reason'), '--bar-file', join(dir, 'bar'), ...extra, '--json'];
}

function activeReference(dir: string): string {
  return referenceArgument(entryReference(obj(arr(obj(project(dir).plan).bar_amendments).at(-1))));
}

function failingRule(dir: string): void {
  ruledMotion(dir);
  stageReport(dir, { ...samples, status: 'FAIL', excursion_px: 0 });
  expect(record(dir).exit).toBe(0);
  cpSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'), { recursive: true });
}

test('withdrawing the owner rule with the owner\'s words clears it, and the output completes when nothing else blocks', () => {
  const dir = copy();
  failingRule(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(() => recordMotionAt(dir, LATER)).toThrow(expect.objectContaining({ code: 'VISIBLE_SWAY_FAILED' }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  const result = planCommand(barAmend(dir, 'Drop the sway bar.', ['--supersedes', activeReference(dir), '--withdraw']), LATER);
  expect(result.exit).toBe(0);
  const withdrawal = obj(arr(JSON.parse(result.stdout).bar_amendments).at(-1));
  expect(Object.keys(withdrawal)).toEqual(['schema', 'step', 'rule', 'supersedes', 'sha256', 'generation', 'amended_bar', 'by', 'at', 'reason', 'verbatim',
    'owner_chat_required', 'source', 'said_at', 'relayed_by']);
  expect(withdrawal).toMatchObject({ schema: 'rig-create/bar-amendment@2', rule: null, verbatim: 'Drop the sway bar.' });
  expect(producerBarFinding(dir, project(dir), motionStep(dir), LATER)).toBeUndefined();
  expect(recordMotionAt(dir, LATER).exit).toBe(0);
  const checked = checkProject(dir, undefined, { now: LATER, readOnly: true });
  expect([...checked.refusals, ...checked.warnings].filter(finding => /^(VISIBLE_SWAY|BAR_AMENDMENT)_/.test(finding.code))).toEqual([]);
});

test('a withdrawal without the owner\'s words file or without supersedes is refused before writing', () => {
  const dir = copy();
  failingRule(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  const withdraw = barAmend(dir, 'Drop the sway bar.', ['--supersedes', activeReference(dir), '--withdraw']);
  const unquoted = withdraw.filter((_value, index) => index !== withdraw.indexOf('--owner-chat') && index !== withdraw.indexOf('--owner-chat') + 1);
  expect(() => planCommand(unquoted, LATER)).toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_OWNER_CHAT_REQUIRED' }));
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

test('a second entry superseding an already superseded owner rule is refused at the writer', () => {
  const dir = copy();
  failingRule(dir);
  const first = activeReference(dir);
  expect(planCommand(['revise', 'motion', dir, '--by', 'agent', '--reason', 'Recheck the step against its answers.'], LATER).exit).toBe(0);
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  expect(planCommand(barAmend(dir, 'Use three output pixels.', ['--rule-file', join(dir, 'rule.json'), '--supersedes', first]), LATER + 1000).exit).toBe(0);
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(() => planCommand(barAmend(dir, 'Drop the sway bar.', ['--supersedes', first, '--withdraw']), LATER + 2000))
    .toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_SUPERSEDES_INVALID' }));
  write(dir, 'rule.json', { ...rule, threshold_px: 4 });
  expect(() => planCommand(barAmend(dir, 'Use four output pixels.', ['--rule-file', join(dir, 'rule.json')]), LATER + 2000))
    .toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_CONFLICT' }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test('A, then B superseding A, then C superseding B in one generation: replaying B appends nothing and C stays active', () => {
  const dir = copy();
  failingRule(dir);
  const a = activeReference(dir);
  const ruleFile = join(dir, 'rule.json');
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  const commandB = barAmend(dir, 'Use three output pixels.', ['--rule-file', ruleFile, '--supersedes', a]);
  expect(planCommand(commandB, LATER).exit).toBe(0);
  const b = activeReference(dir);
  write(dir, 'rule.json', { ...rule, threshold_px: 4 });
  const commandC = barAmend(dir, 'Use four output pixels.', ['--rule-file', ruleFile, '--supersedes', b]);
  expect(planCommand(commandC, LATER + 1000).exit).toBe(0);
  const c = activeReference(dir);
  const entries = arr(obj(project(dir).plan).bar_amendments).map(obj);
  expect(entries.map(entry => entry.generation)).toEqual([0, 0, 0]);
  expect(new Set(entries.map(entry => referenceArgument(entryReference(entry)))).size).toBe(3);
  const bytes = readFileSync(join(dir, 'project.json'));
  // B's command, replayed byte for byte: its rule file and owner words again.
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  const replayB = barAmend(dir, 'Use three output pixels.', ['--rule-file', ruleFile, '--supersedes', a]).filter(arg => arg !== '--json');
  const replayed = planCommand(replayB, LATER + 2000);
  expect(replayed.exit).toBe(0);
  expect(replayed.stdout).toBe(`plan: bar motion already recorded as ${b}; replaced by ${c}`);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  expect(referenceArgument(entryReference(activeOwnerRule(project(dir), motionStep(dir), LATER + 2000)!))).toBe(c);
  expect(obj(activeOwnerRule(project(dir), motionStep(dir), LATER + 2000)!.rule).threshold_px).toBe(4);
});

test('a second entry naming A after B replaced it is refused, and replaying the active rule\'s own command is a no-op', () => {
  const dir = copy();
  failingRule(dir);
  const a = activeReference(dir);
  const ruleFile = join(dir, 'rule.json');
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  const commandB = barAmend(dir, 'Use three output pixels.', ['--rule-file', ruleFile, '--supersedes', a]);
  expect(planCommand(commandB, LATER).exit).toBe(0);
  const b = activeReference(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  write(dir, 'rule.json', { ...rule, threshold_px: 4 });
  expect(() => planCommand(barAmend(dir, 'Use four output pixels.', ['--rule-file', ruleFile, '--supersedes', a]), LATER + 1000))
    .toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_SUPERSEDES_INVALID', message: expect.stringContaining(`name ${b}`) }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  const replayed = planCommand(barAmend(dir, 'Use three output pixels.', ['--rule-file', ruleFile, '--supersedes', a]).filter(arg => arg !== '--json'), LATER + 2000);
  expect(replayed.exit).toBe(0);
  expect(replayed.stdout).toBe(`plan: bar motion already recorded as ${b}`);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

/** A motion step under a passing owner rule whose output is recorded: the step is finished. */
function finishedMotion(dir: string): void {
  ruledMotion(dir);
  stageReport(dir, { ...samples, status: 'PASS', excursion_px: 2 });
  expect(record(dir).exit).toBe(0);
  cpSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'), { recursive: true });
  expect(recordMotionAt(dir, EXAMPLE_NOW).exit).toBe(0);
}

const findingCodes = (dir: string, now: number) => {
  const checked = checkProject(dir, undefined, { now, readOnly: true });
  return [...checked.refusals, ...checked.warnings].map(finding => `${finding.code} ${finding.path}`);
};

test('a finished step takes the owner\'s withdrawal: the acceptance row is withdrawn with the words and check is otherwise unchanged', () => {
  const dir = copy();
  finishedMotion(dir);
  const before = findingCodes(dir, LATER);
  const ruleEntry = entryReference(activeOwnerRule(project(dir), motionStep(dir), LATER)!);
  const result = planCommand(barAmend(dir, 'Drop the sway bar.', ['--supersedes', activeReference(dir), '--withdraw']), LATER);
  expect(result.exit).toBe(0);
  const withdrawal = obj(arr(obj(project(dir).plan).bar_amendments).at(-1));
  expect(withdrawal).toMatchObject({ rule: null, verbatim: 'Drop the sway bar.' });
  expect(activeOwnerRule(project(dir), motionStep(dir), LATER)).toBeUndefined();
  const rows = ownerRuleRows(dir, project(dir), LATER);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.entry).toEqual(ruleEntry);
  expect(rows[0]).toMatchObject({ state: 'withdrawn', withdrawn_by: entryReference(withdrawal), words: 'Drop the sway bar.' });
  expect(findingCodes(dir, LATER)).toEqual(before);
});

test('a new rule on a finished step is refused by scope naming the reopen command, and applies once that command reopens it', () => {
  const dir = copy();
  finishedMotion(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  const replace = () => barAmend(dir, 'Use three output pixels.', ['--rule-file', join(dir, 'rule.json'), '--supersedes', activeReference(dir)]);
  const reopen = `rig-create plan revise motion ${dir} --by <operator> --reason <text>`;
  expect(() => planCommand(replace(), LATER)).toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_SCOPE',
    message: expect.stringContaining(`a finished step takes a withdrawal of the owner's rule but not a new rule. Reopen it with ${reopen}`) }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  expect(planCommand(['revise', 'motion', dir, '--by', 'operator', '--reason', 'Reopen the step for the owner\'s new rule.'], LATER).exit).toBe(0);
  const active = activeReference(dir);
  expect(planCommand(barAmend(dir, 'Use three output pixels.', ['--rule-file', join(dir, 'rule.json'), '--supersedes', active]), LATER + 1000).exit).toBe(0);
  expect(obj(activeOwnerRule(project(dir), motionStep(dir), LATER + 1000)!.rule).threshold_px).toBe(3);
  expect(producerBarFinding(dir, project(dir), motionStep(dir), LATER + 1000)?.code).toBe('VISIBLE_SWAY_THRESHOLD_MISMATCH');
});

test('plan remove names the exact withdraw command while the owner rule is active, and removes the step after the withdrawal', () => {
  const dir = copy();
  failingRule(dir);
  const reference = activeReference(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(() => planCommand(['remove', 'motion', dir, '--by', 'agent'], LATER)).toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_SUBJECT_GONE',
    message: expect.stringContaining(`Withdraw first with the owner's words: rig-create plan bar-amend motion ${dir} --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator> --reason-file <file> --bar-file <file> --supersedes ${reference} --withdraw`) }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  expect(planCommand(barAmend(dir, 'Drop the sway bar.', ['--supersedes', reference, '--withdraw']), LATER).exit).toBe(0);
  expect(planCommand(['remove', 'motion', dir, '--by', 'agent'], LATER + 1000).exit).toBe(0);
  expect(arr(obj(project(dir).plan).steps).map(obj).some(row => row.id === 'motion')).toBe(false);
});

test('after the owner withdraws a rule, new owner words without supersedes record an active rule in the same generation', () => {
  const dir = copy();
  failingRule(dir);
  expect(planCommand(barAmend(dir, 'Drop the sway bar.', ['--supersedes', activeReference(dir), '--withdraw']), LATER).exit).toBe(0);
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  const fresh = planCommand(barAmend(dir, 'Use three output pixels.', ['--rule-file', join(dir, 'rule.json')]), LATER + 1000);
  expect(fresh.exit).toBe(0);
  const entries = arr(obj(project(dir).plan).bar_amendments).map(obj);
  expect(entries.map(entry => entry.generation)).toEqual([0, 0, 0]);
  expect(entries.at(-1)).not.toHaveProperty('supersedes');
  const active = activeOwnerRule(project(dir), motionStep(dir), LATER + 1000)!;
  expect(active).toEqual(entries.at(-1)!);
  expect(obj(active.rule).threshold_px).toBe(3);
  expect(checkProject(dir, undefined, { now: LATER + 1000, readOnly: true }).refusals.filter(finding => finding.code.startsWith('BAR_AMENDMENT_'))).toEqual([]);
  const bytes = readFileSync(join(dir, 'project.json'));
  write(dir, 'rule.json', { ...rule, threshold_px: 4 });
  expect(() => planCommand(barAmend(dir, 'Use four output pixels.', ['--rule-file', join(dir, 'rule.json')]), LATER + 2000))
    .toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_CONFLICT' }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test('a revise that lost its carry is refused in check and handoff; a version-one amendment across a revise reads as today', () => {
  const dir = copy();
  ruledMotion(dir);
  stageReport(dir, { ...samples, status: 'PASS', excursion_px: 2 });
  expect(record(dir).exit).toBe(0);
  expect(planCommand(['revise', 'motion', dir, '--by', 'agent', '--reason', 'Recheck the step against its answers.'], EXAMPLE_NOW).exit).toBe(0);
  const carried = project(dir);
  expect(arr(obj(carried.plan).bar_carries)).toHaveLength(1);
  delete obj(carried.plan).bar_carries;
  write(dir, 'project.json', carried);
  const missing = expect.objectContaining({ code: 'BAR_AMENDMENT_CARRY_MISSING', path: 'plan.bar_amendments[0]' });
  expect(check(dir).refusals).toContainEqual(missing);
  const handedOff = handoff(dir);
  expect(handedOff.exit).toBe(1);
  expect(JSON.parse(handedOff.stdout).refusals).toContainEqual(missing);

  const legacy = copy();
  motionStage(legacy);
  stageReport(legacy, { ...samples, status: 'PASS', excursion_px: 2 });
  expect(record(legacy).exit).toBe(0);
  expect(planCommand(barAmend(legacy, 'Use the sway wording.', []), EXAMPLE_NOW).exit).toBe(0);
  expect(planCommand(['revise', 'motion', legacy, '--by', 'agent', '--reason', 'Recheck the step against its answers.'], EXAMPLE_NOW).exit).toBe(0);
  expect(obj(project(legacy).plan).bar_carries).toBeUndefined();
  const barCodes = (findings: { code: string }[]) => findings.filter(finding => finding.code.startsWith('BAR_AMENDMENT_'));
  expect(barCodes(check(legacy).refusals)).toEqual([]);
  expect(barCodes(JSON.parse(handoff(legacy).stdout).refusals ?? [])).toEqual([]);
  expect(effectiveBar(project(legacy), motionStep(legacy), EXAMPLE_NOW)).toBe(String(motionStep(legacy).bar));
});

test('replaying any recorded bar-amend command appends nothing, names the entry and what withdrew it, and keeps the active rule', () => {
  const dir = copy();
  failingRule(dir);
  const ruleA = activeReference(dir);
  const withdrawA = barAmend(dir, 'Drop the sway bar.', ['--supersedes', ruleA, '--withdraw']);
  expect(planCommand(withdrawA, LATER).exit).toBe(0);
  const withdrawal = activeReference(dir);
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  expect(planCommand(barAmend(dir, 'Use three output pixels.', ['--rule-file', join(dir, 'rule.json')]), LATER + 1000).exit).toBe(0);
  const fresh = activeReference(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  const text = (args: string[]) => args.filter(arg => arg !== '--json');
  // The withdrawal's own command, replayed.
  const replayedWithdrawal = planCommand(text(barAmend(dir, 'Drop the sway bar.', ['--supersedes', ruleA, '--withdraw'])), LATER + 2000);
  expect(replayedWithdrawal).toMatchObject({ exit: 0, stdout: `plan: bar motion already recorded as ${withdrawal}` });
  // The first rule's command, replayed after the owner withdrew it.
  write(dir, 'rule.json', rule);
  writeFileSync(join(dir, 'reason'), 'Use a numeric producer bar.');
  writeFileSync(join(dir, 'quote'), 'Use two output pixels.');
  const replayedRule = planCommand(['bar-amend', 'motion', dir, '--by', 'operator', '--reason-file', join(dir, 'reason'),
    '--quote-file', join(dir, 'quote'), '--bar-file', join(dir, 'bar'), '--rule-file', join(dir, 'rule.json')], LATER + 3000);
  expect(replayedRule).toMatchObject({ exit: 0, stdout: `plan: bar motion already recorded as ${ruleA}; withdrawn by ${withdrawal}` });
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  expect(referenceArgument(entryReference(activeOwnerRule(project(dir), motionStep(dir), LATER + 3000)!))).toBe(fresh);
});
