import { expect, test } from 'bun:test';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { nextProject } from '../src/next.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { handoffCommand } from '../src/review-handoff.ts';
import { shellWord } from '../src/shell-word.ts';
import { directionPublicationMove, withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { arr, obj } from './fixtures.ts';
import {
  directionRoot, bundle, missingSeams, sha, read, save, workedProject, refreshDirectionTarget,
  removeRecordedMotionSeams, syntheticMotionSeams, recordComposedDirection,
} from './accepted-unmeasured-fixture.ts';

test.each([
  ['unstamped later record without evidence', false, 'missing', 'warn'],
  ['stamped record without evidence', true, 'missing', 'refuse'],
  ['stamped record with intact evidence', true, 'intact', 'clean'],
  ['unstamped record with tampered evidence', false, 'tampered', 'refuse'],
] as const)('check and handoff agree on motion seams (%s)', (_name, stamped, evidence, outcome) => {
  const { dir, project } = workedProject();
  const direction = obj(obj(project.current).direction);
  const frame = `${directionRoot}/${bundle}/frames/f0000.png`;
  if (stamped) direction.motion_seams_required = true;
  else delete direction.motion_seams_required;
  if (evidence === 'missing') removeRecordedMotionSeams(dir, direction);
  if (outcome === 'warn') direction.at = new Date(EXAMPLE_NOW).toISOString();
  if (evidence === 'tampered') {
    appendFileSync(join(dir, frame), 'changed frame');
    const bytes = readFileSync(join(dir, frame));
    // Rebind the output inventory while keeping the producer's frame attestation intact.
    Object.assign(arr(direction.files).map(obj).find(file => file.path === frame)!, { bytes: bytes.length, sha256: sha(bytes) });
  }
  refreshDirectionTarget(project);
  save(dir, project);

  const finding = evidence === 'tampered'
    ? { code: 'DIRECTION_MOTION_SEAMS_BINDING', path: frame }
    : { code: missingSeams, path: 'current.direction.motion_seams' };
  const warnings = outcome === 'warn' ? [finding] : [];
  // The worked acceptance cites its direction. Any other recorded direction, including one dated after
  // the acceptance, is not accepted until it is published and accepted again.
  const unaccepted = evidence === 'intact' ? [] : [{ code: 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', path: 'current.direction' }];
  const refusals = [...unaccepted, ...(outcome === 'refuse' ? [finding] : [])];
  const now = EXAMPLE_NOW + 60_000;
  const checked = checkProject(dir, undefined, { now, readOnly: true });
  expect(checked.ok).toBe(refusals.length === 0);
  expect(checked.stage).toBe('accepted');
  expect(checked.warnings.map(({ code, path }) => ({ code, path }))).toEqual(warnings);
  expect(checked.refusals.map(({ code, path }) => ({ code, path }))).toEqual(refusals);

  const handoff = handoffCommand([dir, '--json'], now);
  expect(handoff.exit).toBe(refusals.length === 0 ? 0 : 1);
  const report = obj(JSON.parse(handoff.stdout));
  expect(report.ok).toBe(checked.ok);
  expect<unknown>(report.warnings ?? []).toEqual(checked.warnings);
  expect<unknown>(report.refusals ?? []).toEqual(checked.refusals);

  const text = handoffCommand([dir], now);
  expect(text.exit).toBe(handoff.exit);
  const output = checked.ok ? text.stdout : text.stderr ?? '';
  expect(output.split('\n').filter(line => line.startsWith('  WARN '))).toEqual(
    checked.warnings.map(({ code, message }) => `  WARN ${code}: ${message}`),
  );
});

const UNPUBLISHED = 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED';
const UNPUBLISHED_MESSAGE = 'current.direction: the acceptance was written by an earlier release, which did not record a publication of the direction. The acceptance stands; publishing the direction with rig-create job open --current direction and running rig-create advance accepted again binds one.';
const STALE_MESSAGE = "current.direction: the recorded direction is not the direction this acceptance's Review publication names, so the acceptance does not cover it. Publish it with rig-create job open --current direction, then run rig-create advance accepted.";

/** Record a newly composed direction through the writer while the project stays at accepted. */
function rerecordAcceptedDirection(dir: string): void {
  const before = obj(obj(read(dir).current).direction);
  syntheticMotionSeams(dir, 'PASS', 1);
  expect(recordComposedDirection(dir).exit).toBe(0);
  const project = read(dir);
  expect(project.stage).toBe('accepted');
  expect(obj(obj(project.current).direction)).not.toEqual(before);
}

/** Check and handoff (JSON and text) give the same findings; returns the check report. */
type FindingText = { code: string; path: string; message: string };

function expectReaderParity(dir: string, refusals: FindingText[], warnings: FindingText[]) {
  const checked = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(checked.stage).toBe('accepted');
  expect(checked.refusals.map(({ code, path, message }) => ({ code, path, message }))).toEqual(refusals);
  expect(checked.warnings.map(({ code, path, message }) => ({ code, path, message }))).toEqual(warnings);
  const handoff = handoffCommand([dir, '--json'], EXAMPLE_NOW);
  expect(handoff.exit).toBe(refusals.length === 0 ? 0 : 1);
  const report = obj(JSON.parse(handoff.stdout));
  expect(report.ok).toBe(checked.ok);
  expect<unknown>(report.refusals ?? []).toEqual(checked.refusals);
  expect<unknown>(report.warnings ?? []).toEqual(checked.warnings);
  const text = handoffCommand([dir], EXAMPLE_NOW);
  expect(text.exit).toBe(handoff.exit);
  const lines = (checked.ok ? text.stdout : text.stderr ?? '').split('\n');
  for (const { code, message } of checked.refusals) expect(lines.some(line => line.includes(`${code}: ${message}`))).toBe(true);
  return checked;
}

const nextCommands = (dir: string) => nextProject(dir, EXAMPLE_NOW).moves.map(move => move.command);

test('#1506 a direction recorded after a stamped acceptance refuses until it is published and accepted again', async () => {
  const { dir } = workedProject();
  expect(obj(arr(read(dir).advances).at(-1)).direction_publication).toMatchObject({ seeded: true });
  rerecordAcceptedDirection(dir);
  const stale = [{ code: UNPUBLISHED, path: 'current.direction', message: STALE_MESSAGE }];
  expectReaderParity(dir, stale, []);
  const advance = `rig-create advance accepted ${shellWord(dir)}`;
  // Unpublished: publish first, then accept again.
  expect(nextCommands(dir)).toEqual([directionPublicationMove(dir), advance]);

  await withPublishedCurrentDirection(dir, EXAMPLE_NOW, () => {
    // Published but not accepted again: the acceptance still cites the earlier direction.
    expectReaderParity(dir, stale, []);
    expect(nextCommands(dir)).toEqual([advance]);
    expect(advanceCommand(['accepted', dir], EXAMPLE_NOW).exit).toBe(0);
  });
  const project = read(dir);
  expect(project.stage).toBe('accepted');
  expect(arr(project.advances).map(obj).filter(move => move.stage === 'accepted')).toHaveLength(2);
  expectReaderParity(dir, [], []);
}, 70_000);

test('#1506 a direction recorded after an unstamped earlier-release acceptance keeps the WARN', () => {
  const { dir, project } = workedProject();
  delete obj(arr(project.advances).at(-1)).direction_publication;
  save(dir, project);
  const warning = { code: UNPUBLISHED, path: 'current.direction', message: UNPUBLISHED_MESSAGE };
  expectReaderParity(dir, [], [warning]);
  rerecordAcceptedDirection(dir);
  expectReaderParity(dir, [], [warning]);
});
