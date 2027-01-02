import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { currentRecordHash, outputSetHash } from '../src/current.ts';
import { nextProject } from '../src/next.ts';
import { handoffCommand } from '../src/review-handoff.ts';
import { ADVANCE_ACCEPTED_PRODUCER_SKIP_SINCE } from '../src/stage-progress.ts';
import type { JsonObject } from '../src/templates.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { arr, obj } from './fixtures.ts';
import {
  reportPaths, sha, partsJson, read, save, workedProject, beforeAcceptance, beforeAcceptanceWithoutPost,
  bindSyntheticDirectionReport, skip, pass, skipCode, expectedBoundSkip, expectRefusedAcceptance,
  expectedPartsAndRig, accept, publishAndAccept, handoffJson,
} from './accepted-unmeasured-fixture.ts';

test('aggregate PASS cannot hide a character missing stage-owned direction checks', () => {
  const { dir, project } = workedProject();
  bindSyntheticDirectionReport(dir, project, {
    bar_outcomes: { gate: pass, seam: pass, SEAM_OVER_MOTION: pass },
    characters: {
      actor: { bar_outcomes: { seam: skip('no-parts'), SEAM_OVER_MOTION: skip('no-parts') } },
      partner: { bar_outcomes: { seam: pass, SEAM_OVER_MOTION: pass } },
    },
  });
  beforeAcceptance(dir, project, 'direction');
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).refusals).toEqual([]);
  expect(nextProject(dir, EXAMPLE_NOW).moves.some(move => move.command?.startsWith('rig-create advance accepted '))).toBe(false);
  expectRefusedAcceptance(dir, ['characters.actor.bar_outcomes.seam', 'characters.actor.bar_outcomes.SEAM_OVER_MOTION']);
});

test('native class ii SKIPs keep their character fields and scene-wide rows in the receipt', async () => {
  const { dir, project } = workedProject();
  const source = bindSyntheticDirectionReport(dir, project, {
    bar_outcomes: {
      gate: pass, BREATH_VISIBLE: pass, BLINK_NO_HOLE: skip('no-eye-parts'), TIP_OVER_ROOT: pass,
      STILL_REGIONS_DARK: pass, TEXTURE_STRETCH: skip('no-meshes'),
    },
    characters: {
      actor: {
        bar_outcomes: {
          BREATH_VISIBLE: skip('no-reading'), BLINK_NO_HOLE: skip('no-eye-parts'), TIP_OVER_ROOT: pass,
          STILL_REGIONS_DARK: skip('no-eligible-region'),
        },
        TIP_OVER_ROOT: { status: 'PASS', forwarded_from_build: { not_swinging: { trim: 'build declaration' } } },
      },
      partner: {
        bar_outcomes: { BREATH_VISIBLE: pass, BLINK_NO_HOLE: skip('no-eye-parts'), TIP_OVER_ROOT: pass, STILL_REGIONS_DARK: pass },
        STILL_REGIONS_DARK: { status: 'PASS', face: { slider_driven_slots: { trim: ['dial'] } } },
      },
    },
  });
  beforeAcceptance(dir, project, 'direction');
  const expected: JsonObject[] = [
    ...expectedPartsAndRig(dir, project),
    { name: 'BREATH_VISIBLE', ...skip('no-reading'), ...source, field: 'characters.actor.bar_outcomes.BREATH_VISIBLE' },
    { name: 'BLINK_NO_HOLE', ...skip('no-eye-parts'), ...source, field: 'characters.actor.bar_outcomes.BLINK_NO_HOLE' },
    { name: 'STILL_REGIONS_DARK', ...skip('no-eligible-region'), ...source, field: 'characters.actor.bar_outcomes.STILL_REGIONS_DARK' },
    { name: 'BLINK_NO_HOLE', ...skip('no-eye-parts'), ...source, field: 'characters.partner.bar_outcomes.BLINK_NO_HOLE' },
    { name: 'TEXTURE_STRETCH', ...skip('no-meshes'), ...source, field: 'bar_outcomes.TEXTURE_STRETCH' },
    expectedBoundSkip(dir, project),
  ];
  await withPublishedCurrentDirection(dir, EXAMPLE_NOW, () => {
    expect(nextProject(dir, EXAMPLE_NOW).moves.some(move => move.command?.startsWith('rig-create advance accepted '))).toBe(true);
    expect(accept(dir).unmeasured).toEqual(expected);
  });
  expect(handoffJson(dir).unmeasured).toEqual(expected);
}, 70_000);

test('TIP_OVER_ROOT no-reading keeps each character’s producer SKIP reason as optional detail', async () => {
  const { dir, project } = workedProject();
  const noReading = { TIP_OVER_ROOT: skip('no-reading') };
  const source = bindSyntheticDirectionReport(dir, project, {
    bar_outcomes: { gate: pass, ...noReading },
    TIP_OVER_ROOT: skip('Aggregate reason.'),
    characters: {
      bare: { bar_outcomes: noReading, TIP_OVER_ROOT: skip('No applicable reading.') },
      declared: {
        bar_outcomes: noReading,
        TIP_OVER_ROOT: { ...skip('The trim was declared not swinging.'), declared_not_swinging: { trim: 'Fixed trim.' } },
      },
      historical: { bar_outcomes: noReading },
      conflicting: { bar_outcomes: noReading, TIP_OVER_ROOT: { ...pass, reason: 'A reading passed.' } },
      nonString: { bar_outcomes: noReading, TIP_OVER_ROOT: { status: 'SKIP', reason: 1 } },
      otherSkip: { bar_outcomes: { TIP_OVER_ROOT: skip('no-swing-parts') }, TIP_OVER_ROOT: skip('No applicable reading.') },
    },
  });
  beforeAcceptance(dir, project, 'direction');
  const row = (id: string, reason: string) => ({
    name: 'TIP_OVER_ROOT', ...skip(reason), ...source, field: `characters.${id}.bar_outcomes.TIP_OVER_ROOT`,
  });
  const expected: JsonObject[] = [
    ...expectedPartsAndRig(dir, project),
    { ...row('bare', 'no-reading'), detail: 'No applicable reading.' },
    { ...row('declared', 'no-reading'), detail: 'The trim was declared not swinging.' },
    row('historical', 'no-reading'),
    row('conflicting', 'no-reading'),
    row('nonString', 'no-reading'),
    row('otherSkip', 'no-swing-parts'),
    expectedBoundSkip(dir, project),
  ];
  expect((await publishAndAccept(dir)).unmeasured).toEqual(expected);
  expect(handoffJson(dir).unmeasured).toEqual(expected);
  const handoff = handoffCommand([dir], EXAMPLE_NOW);
  expect(handoff.exit).toBe(0);
  expect(handoff.stdout).toContain(
    `TIP_OVER_ROOT: SKIP — no-reading — The trim was declared not swinging. (${source.report}#characters.declared.bar_outcomes.TIP_OVER_ROOT)`,
  );
  expect(handoff.stdout).toContain(`TIP_OVER_ROOT: SKIP — no-reading (${source.report}#characters.historical.bar_outcomes.TIP_OVER_ROOT)`);
});

test('stored acceptance dates the finding by the move and ignores a later direction replacement', () => {
  const { dir, project } = workedProject();
  const cutoff = Date.parse(ADVANCE_ACCEPTED_PRODUCER_SKIP_SINCE);
  const direction = obj(obj(project.current).direction);
  const acceptance = obj(arr(project.advances).at(-1));
  expect(acceptance.stage).toBe('accepted');
  direction.at = new Date(cutoff - 1).toISOString();
  bindSyntheticDirectionReport(dir, project, {
    bar_outcomes: { gate: pass, seam: pass },
    characters: { actor: { bar_outcomes: { seam: skip('no-parts') } }, partner: { bar_outcomes: { seam: pass } } },
  });
  const finding = expect.objectContaining({ code: skipCode, path: 'current.direction.report' });

  acceptance.at = direction.at;
  const earlier = checkProject(dir, project, { now: EXAMPLE_NOW, readOnly: true });
  expect(earlier.warnings).toContainEqual(finding);
  expect(earlier.refusals).not.toContainEqual(finding);

  acceptance.at = new Date(cutoff).toISOString();
  const atCutoff = checkProject(dir, project, { now: EXAMPLE_NOW, readOnly: true });
  expect(atCutoff.refusals).toContainEqual(finding);
  expect(atCutoff.warnings).not.toContainEqual(finding);

  direction.at = new Date(cutoff + 1).toISOString();
  const replaced = checkProject(dir, project, { now: EXAMPLE_NOW, readOnly: true });
  expect([...replaced.refusals, ...replaced.warnings]).not.toContainEqual(finding);
});

test('the earlier accepted record hands off without an unmeasured field', () => {
  const { dir, project } = workedProject();
  const acceptance = obj(arr(project.advances).at(-1));
  expect(acceptance.stage).toBe('accepted');
  delete acceptance.unmeasured;
  save(dir, project);
  expect(handoffJson(dir)).not.toHaveProperty('unmeasured');
});

test.each([
  { sampling: { start_s: 0, end_s: 1, fps: 2, viewport: { x: 0, y: 0, width: 12, height: 10, scale: 1, pixelWidth: 12, pixelHeight: 10 },
    physics: 'off', preroll: 0, frames_sha256: 'a'.repeat(64) }, frames_measured: 2, frames_excluded: 0, status: 'FAIL', excursion_px: 0 },
  { sampling: null, frames_measured: 0, frames_excluded: 0, status: 'SKIP', reason: 'missing_idle' },
] as JsonObject[])('acceptance and handoff retain the producer visible-sway outcome %j', reading => {
  const { dir, project } = workedProject();
  const path = reportPaths.rig;
  const report = read(dir, path);
  report.visible_sway = { spec: 'rig-parts-visible-sway/1', clip: 'idle', metric: 'peak_to_peak_tip_minus_root_x',
    unit: 'output_px', comparator: 'gte', subject: { part: 'tip', slot: 'tip', attachment: 'tip' }, threshold_px: 2,
    model_sha256: obj(report.build).model_sha256!, ...reading };
  const bytes = Buffer.from(partsJson(report));
  const report_sha256 = sha(bytes);
  writeFileSync(join(dir, path), bytes);
  const rig = obj(obj(project.current).rig);
  rig.report = { path, sha256: report_sha256 };
  const files = arr(rig.files).map(obj);
  Object.assign(files.find(file => file.path === path)!, { sha256: report_sha256, bytes: bytes.length });
  rig.files_sha256 = outputSetHash(files.map(file => ({ path: String(file.path), sha256: String(file.sha256) })));
  const signoff = arr(project.signoffs).map(obj).find(row => row.stage === 'rig-review')!;
  Object.assign(obj(signoff.target), { record_sha256: currentRecordHash(rig), files_sha256: rig.files_sha256 });
  beforeAcceptanceWithoutPost(dir, project);
  const accepted = accept(dir);
  const handoff = handoffJson(dir);
  const common = { name: 'VISIBLE_SWAY', status: reading.status, report: path, report_sha256, field: 'visible_sway' };
  const field = reading.status === 'SKIP' ? 'unmeasured' : 'measured';
  const expected = reading.status === 'SKIP' ? { ...common, reason: reading.reason }
    : { ...common, excursion_px: 0, threshold_px: 2, unit: 'output_px' };
  expect(arr(accepted[field])).toContainEqual(expected);
  expect(arr(handoff[field])).toContainEqual(expected);
});
