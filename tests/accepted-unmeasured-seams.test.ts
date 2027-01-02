import { expect, test } from 'bun:test';
import { appendFileSync, cpSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { MOTION_SEAMS_INVENTORY, MOTION_SEAMS_REPORT, MOTION_SEAMS_UNMEASURED } from '../src/direction-motion-seams.ts';
import { handoffCommand } from '../src/review-handoff.ts';
import { arr, obj } from './fixtures.ts';
import {
  reportPaths, directionRoot, composeFrom, bundle, seamCutoff, missingSeams, read, save, workedProject,
  beforeAcceptance, publishAndAccept, handoffJson, syntheticMotionSeams, recordComposedDirection,
} from './accepted-unmeasured-fixture.ts';

test('record direction refuses a missing bundle at the cutoff and preserves the project bytes', () => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  cpSync(join(dir, directionRoot), join(dir, composeFrom), { recursive: true });
  rmSync(join(dir, composeFrom, bundle), { recursive: true });
  const path = join(dir, 'project.json');
  const original = readFileSync(path);
  expect(() => recordComposedDirection(dir, seamCutoff)).toThrow(expect.objectContaining({
    code: missingSeams, message: expect.stringContaining('current.direction.motion_seams'),
  }));
  expect(readFileSync(path)).toEqual(original);

  // A replay just before the cutoff has no direction signoff of its own.
  project.signoffs = arr(project.signoffs).filter(row => obj(row).stage !== 'direction-review');
  save(dir, project);
  expect(recordComposedDirection(dir, seamCutoff - 1).exit).toBe(0);
  const direction = obj(obj(read(dir).current).direction);
  expect(direction.at).toBe(new Date(seamCutoff - 1).toISOString());
  expect(direction).not.toHaveProperty('motion_seams');
  expect(direction).not.toHaveProperty('motion_seams_required');
});

test.each(['PASS', 'SKIP'] as const)('record and acceptance use the bound composed motion-seams %s', async status => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  const { report_sha256, inventory_sha256, reason } = syntheticMotionSeams(dir, status, 1);
  expect(recordComposedDirection(dir).exit).toBe(0);
  const report = `${directionRoot}/${MOTION_SEAMS_REPORT}`;
  const recorded = obj(obj(read(dir).current).direction);
  expect(recorded.motion_seams_required).toBe(true);
  expect(recorded.motion_seams).toEqual({
    report: { path: report, spec: 'rig-parts-motion-seams/1', sha256: report_sha256 },
    inventory: { path: `${directionRoot}/${MOTION_SEAMS_INVENTORY}`, spec: 'rig-parts-motion-seams-frames/1', sha256: inventory_sha256 },
    verdict: { status, reason },
  });
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW }).refusals).toEqual([]);
  const seamRows = arr((await publishAndAccept(dir)).unmeasured).map(obj).filter(row => row.name === 'SEAM_OVER_MOTION');
  const rigSkip = expect.objectContaining({ report: reportPaths.rig, reason: 'no-root-gate' });
  expect(seamRows).toEqual(status === 'SKIP' ? [rigSkip, {
    name: 'SEAM_OVER_MOTION', status: 'SKIP', reason, report, report_sha256, field: 'verdict', code: MOTION_SEAMS_UNMEASURED,
  }] : [rigSkip]);
  const measured = arr(handoffJson(dir).measured).map(obj).filter(row => row.name === 'SEAM_OVER_MOTION');
  expect(measured).toEqual(status === 'PASS' ? [
    { name: 'SEAM_OVER_MOTION', status, reason, report, report_sha256, field: 'verdict' },
  ] : []);
  if (status === 'SKIP') {
    expect(handoffCommand([dir], EXAMPLE_NOW).stdout).toContain(MOTION_SEAMS_UNMEASURED);
  }
});

test.each([
  ['wrong fps', 'PASS', 2, 'DIRECTION_MOTION_SEAMS_BINDING', MOTION_SEAMS_REPORT],
  ['changed frame', 'PASS', 1, 'DIRECTION_MOTION_SEAMS_BINDING', `${bundle}/frames/f0000.png`],
  ['bound red', 'FAIL', 1, 'DIRECTION_MOTION_SEAMS_FAILED', `${MOTION_SEAMS_REPORT}.verdict`],
] as const)('refused compose motion seams leave the record byte-identical (%s)', (control, status, fps, code, findingPath) => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  syntheticMotionSeams(dir, status, fps);
  if (control === 'changed frame') appendFileSync(join(dir, composeFrom, bundle, 'frames/f0000.png'), 'changed frame');
  const path = join(dir, 'project.json');
  const original = readFileSync(path);
  expect(() => recordComposedDirection(dir)).toThrow(expect.objectContaining({
    code,
    message: expect.stringContaining(`${composeFrom}/${findingPath}:`),
  }));
  expect(readFileSync(path)).toEqual(original);
});
