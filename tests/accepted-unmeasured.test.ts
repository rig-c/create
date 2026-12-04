import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { amendCommand } from '../src/amend-writer.ts';
import { checkProject } from '../src/check.ts';
import { currentRecordHash, outputSetHash } from '../src/current.ts';
import { nextProject } from '../src/next.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { handoffCommand } from '../src/review.ts';
import { ADVANCE_ACCEPTED_PRODUCER_SKIP_SINCE } from '../src/stage-progress.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';

const reportPaths = {
  parts: 'outputs/parts/check/parts-check.json',
  rig: 'outputs/rig/check/check.json',
  direction: 'outputs/direction/check/check.json',
} as const;

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const read = (dir: string, path = 'project.json'): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8'));
const save = (dir: string, project: JsonObject): void =>
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

function workedProject() {
  const dir = mkdtempSync(join(tmpdir(), 'create-accepted-unmeasured-'));
  roots.push(dir);
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  return { dir, project: read(dir) };
}

function beforeAcceptance(dir: string, project: JsonObject, stage: 'direction' | 'motion') {
  const advances = arr(project.advances).map(obj);
  const last = advances.findLastIndex(move => move.stage === stage);
  expect(last).toBeGreaterThanOrEqual(0);
  project.stage = stage;
  project.advances = advances.slice(0, last + 1);
  save(dir, project);
}

function reportSource(dir: string, project: JsonObject, kind: keyof typeof reportPaths) {
  const report = reportPaths[kind];
  const report_sha256 = createHash('sha256').update(readFileSync(join(dir, report))).digest('hex');
  expect(obj(obj(project.current)[kind]).report).toEqual({ path: report, sha256: report_sha256 });
  return { report, report_sha256 };
}

function bindSyntheticDirectionReport(dir: string, project: JsonObject, outcomes: JsonObject) {
  const path = reportPaths.direction;
  // Keep the attested model and loop seam. Only the synthetic bar readings are replaced.
  const report = { ...read(dir, path), ...outcomes };
  if (!Object.hasOwn(outcomes, 'characters')) delete report.characters;
  const bytes = Buffer.from(`${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(dir, path), bytes);
  const direction = obj(obj(project.current).direction);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const files = arr(direction.files).map(obj);
  const entry = files.find(file => file.path === path)!;
  Object.assign(entry, { sha256, bytes: bytes.length });
  direction.report = { path, sha256 };
  direction.files_sha256 = outputSetHash(files.map(file => ({ path: String(file.path), sha256: String(file.sha256) })));
  const signoff = arr(project.signoffs).map(obj).find(row => row.stage === 'direction-review');
  if (signoff) Object.assign(obj(signoff.target), { record_sha256: currentRecordHash(direction), files_sha256: direction.files_sha256 });
  return { report: path, report_sha256: sha256 };
}

const skip = (reason: string) => ({ status: 'SKIP', reason });
const pass = { status: 'PASS' };
const skipCode = 'ADVANCE_ACCEPTED_PRODUCER_SKIP';

function expectRefusedAcceptance(dir: string, fields: string[]) {
  const before = readFileSync(join(dir, 'project.json'));
  expect(() => advanceCommand(['accepted', dir], EXAMPLE_NOW)).toThrow(expect.objectContaining({
    code: skipCode,
    message: expect.stringContaining(`${reportPaths.direction} reports SKIP/no-parts for ${fields.join(', ')}.`),
  }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
}

function expectedPartsAndRig(dir: string, project: JsonObject) {
  const parts = reportSource(dir, project, 'parts');
  const holes = arr(read(dir, parts.report).holes).map(obj);
  expect(holes.map(hole => hole.code)).toEqual([
    'PARTS_PLATE_GHOST', 'PARTS_PLATE_STRUCTURE', 'PARTS_PLATE_SMEAR', 'PARTS_PLATE_STEPS',
    'PARTS_INVENTED_MATERIAL', 'PARTS_INVENTED_EXPOSURE', 'PARTS_PAINTING_ALLOCATION',
  ]);
  const rig = reportSource(dir, project, 'rig');
  const skips = {
    BLINK_NO_HOLE: 'no-blink-track', CHAIN_LAG: 'no-comparable-tracks', TIP_OVER_ROOT: 'no-swing-parts',
    TEXTURE_STRETCH: 'no-meshes', FEET_STAY_LEVEL: 'no-hanging-footwear', STRESS_OFF_CHAIN: 'no-handwear',
    LIMB_ONE_BONE: 'no-limb-segments', SEAM_OVER_RANGE: 'no-joint-range', ART_JOINT_DISTANCE: 'undeclared',
    CUT_JOINT_MATERIAL: 'undeclared', BOUNDARY_COLOUR_STEP: 'undeclared', BEHIND_PART_SEAMS: 'undeclared',
    SEAM_OVER_MOTION: 'no-root-gate',
  };
  return [
    ...holes.map((hole, i) => ({ name: String(hole.code), status: 'HOLE', reason: hole.reason, ...parts, field: `holes[${i}]` })),
    ...Object.entries(skips).map(([name, reason]) => ({ name, status: 'SKIP', reason, ...rig, field: `bar_outcomes.${name}` })),
  ];
}

function accept(dir: string): JsonObject {
  expect(advanceCommand(['accepted', dir], EXAMPLE_NOW).exit).toBe(0);
  const project = read(dir);
  expect(project.stage).toBe('accepted');
  return obj(arr(project.advances).at(-1));
}

function handoffJson(dir: string, now = EXAMPLE_NOW): JsonObject {
  const result = handoffCommand([dir, '--json'], now);
  expect(result.exit).toBe(0);
  return JSON.parse(result.stdout);
}

test('Parts 2.72 acceptance preserves the pinned legacy SKIPs and Parts HOLEs in both handoff forms', () => {
  const { dir, project } = workedProject();
  // Extracted from the generated Parts 2.72 worked example at cfd9dc99.
  const legacy = read(join(import.meta.dir, 'fixtures'), 'parts-2.72-direction-outcomes.json');
  const direction = bindSyntheticDirectionReport(dir, project, legacy);
  const directionReport = read(dir, direction.report);
  expect(obj(obj(directionReport.bar_outcomes).gate).status).toBe('PASS');
  expect(obj(directionReport.RECOMPOSITE_HOLES).status).toBe('SKIP');
  expect(directionReport).not.toHaveProperty('characters');
  const directionSkips = {
    seam: 'no-parts', BREATH_VISIBLE: 'no-parts', BLINK_NO_HOLE: 'no-parts', CHAIN_LAG: 'no-comparable-tracks',
    TIP_OVER_ROOT: 'no-parts', STILL_REGIONS_DARK: 'no-parts', TEXTURE_STRETCH: 'no-meshes',
    FEET_STAY_LEVEL: 'no-parts', STRESS_OFF_CHAIN: 'no-parts', LIMB_ONE_BONE: 'no-parts', SEAM_OVER_RANGE: 'no-parts',
    ART_JOINT_DISTANCE: 'undeclared', CUT_JOINT_MATERIAL: 'undeclared', SETUP_MATCHES_PAINTING: 'undeclared',
    BOUNDARY_COLOUR_STEP: 'undeclared', BEHIND_PART_SEAMS: 'undeclared', SEAM_OVER_MOTION: 'no-root-gate',
  };
  const expected = [
    ...expectedPartsAndRig(dir, project),
    ...Object.entries(directionSkips).map(([name, reason]) => ({
      name, status: 'SKIP', reason, ...direction, field: `bar_outcomes.${name}`,
    })),
  ];

  beforeAcceptance(dir, project, 'direction');
  expect(handoffJson(dir)).not.toHaveProperty('unmeasured');
  const acceptance = accept(dir);
  expect(acceptance).toMatchObject({ from_stage: 'direction', stage: 'accepted' });
  expect(acceptance.unmeasured).toEqual(expected);
  const rigSource = reportSource(dir, project, 'rig');
  const passing = [
    ...['gate', 'loop', 'seam', 'BREATH_VISIBLE', 'STILL_REGIONS_DARK', 'ANIMATIONS_DO_NOT_FOLD', 'SETUP_MATCHES_PAINTING']
      .map(name => ({ name, status: 'PASS', ...rigSource, field: `bar_outcomes.${name}` })),
    ...['gate', 'loop', 'ANIMATIONS_DO_NOT_FOLD']
      .map(name => ({ name, status: 'PASS', ...direction, field: `bar_outcomes.${name}` })),
  ];
  const json = handoffJson(dir);
  expect(json.unmeasured).toEqual(expected);
  expect(json.measured).toEqual(passing);
  const text = handoffCommand([dir], EXAMPLE_NOW);
  expect(text.exit).toBe(0);
  const lines = text.stdout.split('\n');
  const rig = obj(obj(project.current).rig);
  expect(lines[0]).toBe(`handoff: post work is on current.rig recorded at ${rig.at}`);
  expect(lines[1]).toBe(`  recorded files: ${arr(rig.files).length} (use --json for paths and SHA-256 hashes)`);
  expect(lines.slice(2)).toEqual([
    ...passing.map(row => `  ${row.name}: PASS (${row.report}#${row.field})`),
    ...expected.map(row => `  ${row.name}: ${row.status}${row.reason === undefined ? '' : ` — ${row.reason}`} (${row.report}#${row.field})`),
  ]);
  expect(text.stdout).not.toContain('RECOMPOSITE_HOLES');

  // Both handoff forms refuse once the bound direction report changes.
  appendFileSync(join(dir, direction.report), '\n');
  const checked = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(checked.ok).toBe(false);
  expect(checked.refusals.map(({ code, path }) => ({ code, path }))).toEqual([
    { code: 'SIGNOFF_TARGET_STALE', path: 'signoffs[2].target' },
    { code: 'DIRECTION_LOOP_SEAM_INVALID', path: direction.report },
  ]);

  const refusedJson = handoffCommand([dir, '--json'], EXAMPLE_NOW);
  expect(refusedJson.exit).toBe(1);
  expect(JSON.parse(refusedJson.stdout)).toEqual({
    ok: false,
    project_dir: checked.project_dir,
    refusals: checked.refusals,
    warnings: checked.warnings,
  });

  const refusedText = handoffCommand([dir], EXAMPLE_NOW);
  expect(refusedText.exit).toBe(1);
  expect(refusedText.stdout).toBe('');
  expect(refusedText.stderr).toContain(`  path: ${direction.report}`);
});

test('synthetic Parts 2.73 legacy report shape preserves its top-level SKIP rows', () => {
  const { dir, project } = workedProject();
  const bar_outcomes = { gate: pass, seam: skip('no-parts'), SEAM_OVER_MOTION: skip('no-root-gate') };
  const source = bindSyntheticDirectionReport(dir, project, { bar_outcomes });
  beforeAcceptance(dir, project, 'direction');
  const expected = [
    ...expectedPartsAndRig(dir, project),
    { name: 'seam', ...bar_outcomes.seam, ...source, field: 'bar_outcomes.seam' },
    { name: 'SEAM_OVER_MOTION', ...bar_outcomes.SEAM_OVER_MOTION, ...source, field: 'bar_outcomes.SEAM_OVER_MOTION' },
  ];
  expect(accept(dir).unmeasured).toEqual(expected);
  expect(handoffJson(dir).unmeasured).toEqual(expected);
});

test('a legacy direction with the no-parts motion seam marker lists every named no-parts check', () => {
  const { dir, project } = workedProject();
  bindSyntheticDirectionReport(dir, project, { bar_outcomes: {
    gate: pass, seam: skip('no-parts'), BREATH_VISIBLE: skip('no-parts'), BLINK_NO_HOLE: skip('no-reading'),
    SEAM_OVER_MOTION: skip('no-parts'),
  } });
  beforeAcceptance(dir, project, 'direction');
  expectRefusedAcceptance(dir, ['bar_outcomes.seam', 'bar_outcomes.BREATH_VISIBLE', 'bar_outcomes.SEAM_OVER_MOTION']);
});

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

test('native class ii SKIPs keep their character fields and scene-wide rows in the receipt', () => {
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
  const expected = [
    ...expectedPartsAndRig(dir, project),
    { name: 'BREATH_VISIBLE', ...skip('no-reading'), ...source, field: 'characters.actor.bar_outcomes.BREATH_VISIBLE' },
    { name: 'BLINK_NO_HOLE', ...skip('no-eye-parts'), ...source, field: 'characters.actor.bar_outcomes.BLINK_NO_HOLE' },
    { name: 'STILL_REGIONS_DARK', ...skip('no-eligible-region'), ...source, field: 'characters.actor.bar_outcomes.STILL_REGIONS_DARK' },
    { name: 'BLINK_NO_HOLE', ...skip('no-eye-parts'), ...source, field: 'characters.partner.bar_outcomes.BLINK_NO_HOLE' },
    { name: 'TEXTURE_STRETCH', ...skip('no-meshes'), ...source, field: 'bar_outcomes.TEXTURE_STRETCH' },
  ];
  expect(nextProject(dir, EXAMPLE_NOW).moves.some(move => move.command?.startsWith('rig-create advance accepted '))).toBe(true);
  expect(accept(dir).unmeasured).toEqual(expected);
  expect(handoffJson(dir).unmeasured).toEqual(expected);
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

const composeFrom = 'outputs/direction.next';
const bundle = 'motion-seams';
const motionSeamsReport = `${bundle}/report.json`;
const motionSeamsInventory = `${bundle}/inventory.json`;
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const partsJson = (value: JsonObject) => `${JSON.stringify(value, null, 1)}\n`;

function syntheticMotionSeams(dir: string, status: 'PASS' | 'SKIP' | 'FAIL', fps: number) {
  cpSync(join(dir, 'outputs/direction'), join(dir, composeFrom), { recursive: true });
  mkdirSync(join(dir, composeFrom, bundle, 'frames'), { recursive: true });
  const put = (path: string, value: string | Buffer) => {
    writeFileSync(join(dir, composeFrom, path), value);
    return sha(value);
  };
  const digest = (path: string) => sha(readFileSync(join(dir, composeFrom, path)));
  const sample = readFileSync(join(dir, 'outputs/motion/idle@1fps/f0000.png'));
  const frame_count = 4 * fps + 1;
  const frames = Array.from({ length: frame_count }, (_, index) => {
    const path = `frames/f${String(index).padStart(4, '0')}.png`;
    return { index, time: index * (1 / fps), viewport: { minX: 0, minY: 0, maxX: 32, maxY: 32, scale: 1, width: 32, height: 32 },
      path, sha256: put(`${bundle}/${path}`, sample) };
  });
  const animation = 'idle';
  const inventory_sha256 = put(motionSeamsInventory, partsJson({
    spec: 'rig-parts-motion-seams-frames/1', animation, fps, duration: 4, frame_count, frames,
  }));
  const build = 'check/build';
  const { pages } = read(dir, `${composeFrom}/${build}/skeleton.model.json`);
  const reason = status === 'PASS' ? 'COMPLETE' : status === 'SKIP' ? 'NO_DECLARED_PAIRS' : 'OPENING';
  const body = {
    spec: 'rig-parts-motion-seams/1', core: '3.12.0', animation, fps, frame_count,
    request_sha256: sha(partsJson({ spec: 'rig-parts-motion-seams-request/1', animation, fps })),
    sources: {
      model_sha256: digest(`${build}/skeleton.model.json`), skeleton_sha256: digest(`${build}/skeleton.json`),
      atlas_sha256: digest(`${build}/skeleton.atlas`), pages: arr(pages).map(value => String(obj(value).name)).sort()
        .map(path => ({ path, sha256: digest(`${build}/${path}`) })),
      check_sha256: digest('check/check.json'), scene_sha256: digest('scene.json'),
    },
    inventory_sha256, required: false, unmeasured_roots: [], pairs: [],
    verdict: { status, reason, measured: status === 'SKIP' ? 0 : frame_count,
      skipped: 0, warning_frames: 0, failing_frames: status === 'FAIL' ? 1 : 0 },
  };
  const report_sha256 = put(motionSeamsReport, partsJson({ ...body, binding_sha256: sha(partsJson(body)) }));
  return { report_sha256, inventory_sha256, reason };
}

const recordComposedDirection = (dir: string) =>
  recordCommand(['direction', dir, '--from', composeFrom, '--direction', 'specs/direction/direction.json'], EXAMPLE_NOW);

test.each(['PASS', 'SKIP'] as const)('record and acceptance use the bound composed motion-seams %s', status => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  const { report_sha256, inventory_sha256, reason } = syntheticMotionSeams(dir, status, 1);
  expect(recordComposedDirection(dir).exit).toBe(0);
  const report = `outputs/direction/${motionSeamsReport}`;
  const recorded = obj(obj(read(dir).current).direction);
  expect(recorded.motion_seams).toEqual({
    report: { path: report, spec: 'rig-parts-motion-seams/1', sha256: report_sha256 },
    inventory: { path: `outputs/direction/${motionSeamsInventory}`, spec: 'rig-parts-motion-seams-frames/1', sha256: inventory_sha256 },
    verdict: { status, reason },
  });
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW }).refusals).toEqual([]);
  const seamRows = arr(accept(dir).unmeasured).map(obj).filter(row => row.name === 'SEAM_OVER_MOTION');
  const rigSkip = expect.objectContaining({ report: reportPaths.rig, reason: 'no-root-gate' });
  expect(seamRows).toEqual(status === 'SKIP' ? [rigSkip, {
    name: 'SEAM_OVER_MOTION', status: 'SKIP', reason, report, report_sha256, field: 'verdict', code: 'DIRECTION_MOTION_SEAMS_UNMEASURED',
  }] : [rigSkip]);
  if (status === 'SKIP') {
    expect(handoffCommand([dir], EXAMPLE_NOW).stdout).toContain('DIRECTION_MOTION_SEAMS_UNMEASURED');
  }
});

test.each([
  ['wrong fps', 'PASS', 2, 'DIRECTION_MOTION_SEAMS_BINDING'],
  ['changed frame', 'PASS', 1, 'DIRECTION_MOTION_SEAMS_BINDING'],
  ['bound red', 'FAIL', 1, 'DIRECTION_MOTION_SEAMS_FAILED'],
] as const)('refused compose motion seams leave the record byte-identical (%s)', (control, status, fps, code) => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  syntheticMotionSeams(dir, status, fps);
  if (control === 'changed frame') appendFileSync(join(dir, composeFrom, bundle, 'frames/f0000.png'), 'changed frame');
  const path = join(dir, 'project.json');
  const original = readFileSync(path);
  expect(() => recordComposedDirection(dir)).toThrow(expect.objectContaining({ code }));
  expect(readFileSync(path)).toEqual(original);
});

test('accepting from motion without post work uses the Parts and rig bindings only', () => {
  const { dir, project } = workedProject();
  const expected = expectedPartsAndRig(dir, project);
  delete obj(project.current).direction;
  project.signoffs = arr(project.signoffs).filter(row => !['direction-review', 'post-interview'].includes(String(obj(row).stage)));
  const post = obj(obj(project.interview).post);
  for (const item of arr(post.items).map(obj)) {
    item.guide = { not_applicable: true, because: 'No post work for this project.', by: 'owner', at: new Date(EXAMPLE_NOW - 1000).toISOString() };
  }
  const plan = obj(project.plan);
  plan.steps = arr(plan.steps).filter(row => obj(row).phase !== 'post');
  beforeAcceptance(dir, project, 'motion');

  // The direction report is still on disk, without a current binding.
  expect(read(dir, reportPaths.direction).spec).toBe('rig-parts-check/1');
  const acceptance = accept(dir);
  expect(acceptance).toMatchObject({ from_stage: 'motion', stage: 'accepted', post_not_passed: true });
  expect(acceptance.unmeasured).toEqual(expected);
  expect(handoffJson(dir).unmeasured).toEqual(expected);
});

test('returning to motion leaves the acceptance receipt in history and out of handoff', () => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  const acceptance = accept(dir);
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
});

test('a changed bound direction report cannot mint an acceptance receipt', () => {
  const { dir, project } = workedProject();
  beforeAcceptance(dir, project, 'direction');
  const before = readFileSync(join(dir, 'project.json'));
  appendFileSync(join(dir, reportPaths.direction), '\n');

  expect(() => advanceCommand(['accepted', dir], EXAMPLE_NOW)).toThrow(expect.objectContaining({ code: 'ADVANCE_ACCEPTED_INCOMPLETE' }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
});
