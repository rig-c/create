import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { nextCommand } from '../src/next.ts';
import { type JsonObject } from '../src/templates.ts';
import { collectAcceptanceOutcomes, measuredVisibleSway } from '../src/unmeasured.ts';
import { readVisibleSway } from '../src/visible-sway.ts';
import { arr, obj } from './fixtures.ts';
import { RIG, REPORT, reasons, samples, project, read, write, check, handoff, record, copy, stageReport, ruledMotion } from './visible-sway-fixture.ts';

test.each([{ status: 'PASS', excursion_px: 2 }, { status: 'FAIL', excursion_px: 0 }])(
  'record and handoff carry a numeric visible sway %j without deriving a measurement', reading => {
    const dir = copy();
    stageReport(dir, { ...samples, ...reading });
    expect(JSON.parse(record(dir).stdout).visible_sway_required).toBe(true);
    expect(check(dir).refusals).toEqual([]);
    const expected = { name: 'VISIBLE_SWAY', field: 'visible_sway', unit: 'output_px', threshold_px: 2,
      report: `${RIG}/${REPORT}`, ...reading };
    expect(measuredVisibleSway(dir, project(dir), true)).toEqual([expect.objectContaining(expected)]);
    const result = handoff(dir);
    expect(result.exit, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).measured).toContainEqual(expect.objectContaining(expected));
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
