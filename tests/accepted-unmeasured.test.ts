import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { amendCommand } from '../src/amend-writer.ts';
import { checkProject } from '../src/check.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { handoffCommand } from '../src/review.ts';
import { recordCommand } from '../src/record.ts';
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

test('acceptance carries bound producer HOLEs and canonical SKIPs into both handoff forms', () => {
  const { dir, project } = workedProject();
  const direction = reportSource(dir, project, 'direction');
  const directionReport = read(dir, direction.report);
  expect(obj(obj(directionReport.bar_outcomes).gate).status).toBe('PASS');
  expect(obj(directionReport.RECOMPOSITE_HOLES).status).toBe('SKIP');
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
  expect(handoffJson(dir).unmeasured).toEqual(expected);
  const text = handoffCommand([dir], EXAMPLE_NOW);
  expect(text.exit).toBe(0);
  const lines = text.stdout.split('\n');
  const rig = obj(obj(project.current).rig);
  expect(lines[0]).toBe(`handoff: post work is on current.rig recorded at ${rig.at}`);
  expect(lines[1]).toBe(`  recorded files: ${arr(rig.files).length} (use --json for paths and SHA-256 hashes)`);
  expect(lines).toHaveLength(2 + expected.length);
  const names = new Map(expected.map(({ name, status }) => [name, status]));
  for (const [name, status] of names) {
    const count = expected.filter(row => row.name === name && row.status === status).length;
    expect(lines.filter(line => line.includes(name) && line.includes(status)), name).toHaveLength(count);
  }
  expect(text.stdout).not.toContain('RECOMPOSITE_HOLES');

  // Handoff reads the recorded receipt even when the report it came from changes.
  appendFileSync(join(dir, direction.report), '\n');
  expect(handoffJson(dir).unmeasured).toEqual(expected);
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
  for (const status of ['in-progress', 'done']) {
    expect(stepStatusCommand(['motion', status, dir, '--by', 'agent'], now += 1000).exit).toBe(0);
  }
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
