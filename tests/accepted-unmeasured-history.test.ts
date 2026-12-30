import { expect, test } from 'bun:test';
import { appendFileSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { amendCommand } from '../src/amend-writer.ts';
import { currentRecordHash, outputSetHash } from '../src/current.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { stepHash } from '../src/step-hash.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import {
  reportPaths, sha, partsJson, read, save, workedProject, beforeAcceptance, beforeAcceptanceWithoutPost,
  expectedPartsAndRig, accept, publishAndAccept, handoffJson,
} from './accepted-unmeasured-fixture.ts';

test('accepting from motion without post work uses the Parts and rig bindings only', () => {
  const { dir, project } = workedProject();
  const expected = expectedPartsAndRig(dir, project);
  beforeAcceptanceWithoutPost(dir, project);

  // The direction report is still on disk, without a current binding.
  expect(read(dir, reportPaths.direction).spec).toBe('rig-parts-check/1');
  const acceptance = accept(dir);
  expect(acceptance).toMatchObject({ from_stage: 'motion', stage: 'accepted', post_not_passed: true });
  expect(acceptance.unmeasured).toEqual(expected);
  expect(handoffJson(dir).unmeasured).toEqual(expected);
});

test('returning to motion leaves the acceptance receipt in history and out of handoff', async () => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  const acceptance = await publishAndAccept(dir);
  expect(handoffJson(dir).unmeasured).toEqual(acceptance.unmeasured);
  expect(arr(acceptance.unmeasured).length).toBeGreaterThan(0);

  const change = 'evidence/motion-change.json';
  const words = join(dir, 'owner-words.txt');
  writeFileSync(join(dir, change), '{"wind":2}\n');
  writeFileSync(words, 'Change the wind track.\n');
  let now = EXAMPLE_NOW + 2000;
  expect(amendCommand(['rigging', dir, '--kind', 'motion-track', '--target', 'wind', '--change', change,
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(now - 1000).toISOString(),
    '--relayed-by', 'agent'], now).exit).toBe(0);
  cpSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'), { recursive: true });
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now += 1000).exit).toBe(0);
  expect(advanceCommand(['motion', dir], now += 1000).exit).toBe(0);
  const reopened = read(dir);
  expect(reopened.stage).toBe('motion');
  expect(arr(reopened.advances)).toContainEqual(acceptance);
  expect(handoffJson(dir, now)).not.toHaveProperty('unmeasured');
}, 70_000);

test('a changed bound direction report cannot mint an acceptance receipt', () => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  const before = readFileSync(join(dir, 'project.json'));
  appendFileSync(join(dir, reportPaths.direction), '\n');

  expect(() => advanceCommand(['accepted', dir], EXAMPLE_NOW)).toThrow(expect.objectContaining({ code: 'ADVANCE_ACCEPTED_INCOMPLETE' }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
});

test.each([false, true])('acceptance lists every owner rule with its state: active with its outcome, replaced by its entry, withdrawn with the words (carried by a revise: %p)', carried => {
  const { dir, project } = workedProject();
  const path = reportPaths.rig;
  const report = read(dir, path);
  report.visible_sway = { spec: 'rig-parts-visible-sway/1', clip: 'idle', metric: 'peak_to_peak_tip_minus_root_x',
    unit: 'output_px', comparator: 'gte', subject: { part: 'tip', slot: 'tip', attachment: 'tip' }, threshold_px: 2,
    model_sha256: obj(report.build).model_sha256!,
    sampling: { start_s: 0, end_s: 1, fps: 2, viewport: { x: 0, y: 0, width: 12, height: 10, scale: 1, pixelWidth: 12, pixelHeight: 10 },
      physics: 'off', preroll: 0, frames_sha256: 'a'.repeat(64) }, frames_measured: 2, frames_excluded: 0, status: 'PASS', excursion_px: 2 };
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
  const plan = obj(project.plan);
  const steps = arr(plan.steps).map(obj);
  const rule = (threshold_px: number) => ({ spec: 'rig-parts-visible-sway/1', metric: 'peak_to_peak_tip_minus_root_x', unit: 'output_px',
    comparator: 'gte', subject: { part: 'tip', slot: 'tip', attachment: 'tip' }, threshold_px });
  const entry = (id: string, seconds: number, typed: { rule: JsonObject | null; supersedes?: JsonObject }): JsonObject => {
    const step = steps.find(row => row.id === id)!;
    return { schema: 'rig-create/bar-amendment@2', step: structuredClone(step), rule: typed.rule,
      ...(typed.supersedes ? { supersedes: typed.supersedes } : {}), sha256: stepHash(step), generation: 0,
      amended_bar: 'Measure the tip sway.', by: 'operator', at: new Date(EXAMPLE_NOW - seconds * 1000).toISOString(),
      reason: 'Relay the owner.', verbatim: `Owner words ${seconds}.` };
  };
  const reference = (row: JsonObject) => ({ step: obj(row.step).id as string, sha256: row.sha256 as string, generation: 0, at: row.at });
  const first = entry('motion', 40, { rule: rule(3) });
  const bones = entry('bones', 30, { rule: rule(2) });
  const replacement = entry('motion', 20, { rule: rule(2), supersedes: reference(first) });
  const withdrawal = entry('bones', 10, { rule: null, supersedes: reference(bones) });
  plan.bar_amendments = [first, bones, replacement, withdrawal];
  if (carried) {
    // What plan revise writes for the unchanged motion row: its retained version and a carry of the active rule.
    const motion = steps.find(row => row.id === 'motion')!;
    plan.replaced = [{ step: structuredClone(motion), sha256: stepHash(motion), action: 'revised', at: new Date(EXAMPLE_NOW - 5000).toISOString(),
      by: 'agent', reason: 'Recheck the step against its answers.' }];
    plan.bar_carries = [{ step: 'motion', sha256: stepHash(motion), generation: 1, carries: reference(replacement) }];
  }
  save(dir, project);
  const cite = reference;
  const expected: JsonObject[] = [
    { step: 'motion', rule: rule(3), entry: cite(first), verbatim: 'Owner words 40.', state: 'replaced', replaced_by: cite(replacement) },
    { step: 'bones', rule: rule(2), entry: cite(bones), verbatim: 'Owner words 30.', state: 'withdrawn', withdrawn_by: cite(withdrawal), words: 'Owner words 10.' },
    { step: 'motion', rule: rule(2), entry: cite(replacement), verbatim: 'Owner words 20.', state: 'active', outcome: 'PASS' },
  ];
  const accepted = accept(dir);
  expect(accepted.owner_rules).toEqual(expected);
});

test.each(['parts', 'rig'] as const)('#1696 a byte-only change to the %s report blocks acceptance', kind => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  const before = readFileSync(join(dir, 'project.json'));
  appendFileSync(join(dir, reportPaths[kind]), ' ');
  expect(() => advanceCommand(['accepted', dir], EXAMPLE_NOW)).toThrow(expect.objectContaining({ code: 'ADVANCE_ACCEPTED_INCOMPLETE' }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
});
