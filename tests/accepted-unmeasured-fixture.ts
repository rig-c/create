import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { currentRecordHash, outputSetHash } from '../src/current.ts';
import { DIRECTION_MOTION_SEAMS_SINCE } from '../src/current-direction.ts';
import { MOTION_SEAMS_INVENTORY, MOTION_SEAMS_REPORT, MOTION_SEAMS_UNMEASURED } from '../src/direction-motion-seams.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { handoffCommand } from '../src/review-handoff.ts';
import type { JsonObject } from '../src/templates.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { arr, obj } from './fixtures.ts';
import { trackTempDir } from './helpers.ts';

export const reportPaths = {
  parts: 'outputs/parts/check/parts-check.json',
  rig: 'outputs/rig/check/check.json',
  direction: 'outputs/direction/check/check.json',
} as const;
export const directionRoot = 'outputs/direction';
export const composeFrom = `${directionRoot}.next`;
export const bundle = 'motion-seams';
export const seamCutoff = Date.parse(DIRECTION_MOTION_SEAMS_SINCE);
export const missingSeams = 'DIRECTION_MOTION_SEAMS_MISSING';
export const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
export const partsJson = (value: JsonObject) => `${JSON.stringify(value, null, 1)}\n`;

export const read = (dir: string, path = 'project.json'): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8'));
export const save = (dir: string, project: JsonObject): void =>
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

export function workedProject() {
  const dir = mkdtempSync(join(tmpdir(), 'create-accepted-unmeasured-'));
  trackTempDir(dir);
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  return { dir, project: read(dir) };
}

export function beforeAcceptance(dir: string, project: JsonObject, stage: 'direction' | 'motion') {
  const advances = arr(project.advances).map(obj);
  const last = advances.findLastIndex(move => move.stage === stage);
  expect(last).toBeGreaterThanOrEqual(0);
  project.stage = stage;
  project.advances = advances.slice(0, last + 1);
  save(dir, project);
}

export function beforeAcceptanceWithoutPost(dir: string, project: JsonObject) {
  delete obj(project.current).direction;
  project.signoffs = arr(project.signoffs).filter(row => !['direction-review', 'post-interview'].includes(String(obj(row).stage)));
  const post = obj(obj(project.interview).post);
  for (const item of arr(post.items).map(obj)) {
    item.guide = { not_applicable: true, because: 'No post work for this project.', by: 'owner', at: new Date(EXAMPLE_NOW - 1000).toISOString() };
  }
  const plan = obj(project.plan);
  plan.steps = arr(plan.steps).filter(row => obj(row).phase !== 'post');
  beforeAcceptance(dir, project, 'motion');
}

export function reportSource(dir: string, project: JsonObject, kind: keyof typeof reportPaths) {
  const report = reportPaths[kind];
  const report_sha256 = sha(readFileSync(join(dir, report)));
  expect(obj(obj(project.current)[kind]).report).toEqual({ path: report, sha256: report_sha256 });
  return { report, report_sha256 };
}

export function refreshDirectionTarget(project: JsonObject) {
  const direction = obj(obj(project.current).direction);
  direction.files_sha256 = outputSetHash(arr(direction.files).map(obj).map(file => ({ path: String(file.path), sha256: String(file.sha256) })));
  const signoff = arr(project.signoffs).map(obj).find(row => row.stage === 'direction-review');
  if (signoff) Object.assign(obj(signoff.target), { record_sha256: currentRecordHash(direction), files_sha256: direction.files_sha256 });
}

export function removeRecordedMotionSeams(dir: string, direction: JsonObject) {
  delete direction.motion_seams;
  direction.files = arr(direction.files).filter(file => !String(obj(file).path).startsWith(`${directionRoot}/${bundle}/`));
  rmSync(join(dir, directionRoot, bundle), { recursive: true });
}

export function bindSyntheticDirectionReport(dir: string, project: JsonObject, outcomes: JsonObject) {
  const path = reportPaths.direction;
  // Keep the attested model and loop seam. Only the synthetic bar readings are replaced.
  const report = { ...read(dir, path), ...outcomes };
  if (!Object.hasOwn(outcomes, 'characters')) delete report.characters;
  const direction = obj(obj(project.current).direction);
  const files = arr(direction.files).map(obj);
  const replace = (file: string, text: string) => {
    const bytes = Buffer.from(text);
    writeFileSync(join(dir, file), bytes);
    const digest = sha(bytes);
    Object.assign(files.find(entry => entry.path === file)!, { sha256: digest, bytes: bytes.length });
    return digest;
  };
  const sha256 = replace(path, `${JSON.stringify(report, null, 2)}\n`);
  direction.report = { path, sha256 };
  if (direction.motion_seams !== undefined) {
    // The bundle also binds check.json. Preserve the real frames and replace only the synthetic check's digest.
    const binding = obj(obj(direction.motion_seams).report);
    const file = String(binding.path);
    const body = read(dir, file);
    delete body.binding_sha256;
    obj(body.sources).check_sha256 = sha256;
    binding.sha256 = replace(file, partsJson({ ...body, binding_sha256: sha(partsJson(body)) }));
  }
  refreshDirectionTarget(project);
  return { report: path, report_sha256: sha256 };
}

export const skip = (reason: string) => ({ status: 'SKIP', reason });
export const pass = { status: 'PASS' };
export const skipCode = 'ADVANCE_ACCEPTED_PRODUCER_SKIP';

export function expectedBoundSkip(dir: string, project: JsonObject) {
  const report = `${directionRoot}/${MOTION_SEAMS_REPORT}`;
  const inventory = `${directionRoot}/${MOTION_SEAMS_INVENTORY}`;
  const sample = read(dir, report);
  const report_sha256 = sha(readFileSync(join(dir, report)));
  expect(sample).toMatchObject({ spec: 'rig-parts-motion-seams/1', animation: 'idle', fps: 1, frame_count: 5,
    verdict: skip('NO_DECLARED_PAIRS') });
  expect(obj(obj(project.current).direction).motion_seams).toEqual({
    report: { path: report, spec: 'rig-parts-motion-seams/1', sha256: report_sha256 },
    inventory: { path: inventory, spec: 'rig-parts-motion-seams-frames/1', sha256: sha(readFileSync(join(dir, inventory))) },
    verdict: skip('NO_DECLARED_PAIRS'),
  });
  return { name: 'SEAM_OVER_MOTION', ...skip('NO_DECLARED_PAIRS'), report, report_sha256,
    field: 'verdict', code: MOTION_SEAMS_UNMEASURED };
}

export function expectRefusedAcceptance(dir: string, fields: string[]) {
  const before = readFileSync(join(dir, 'project.json'));
  expect(() => advanceCommand(['accepted', dir], EXAMPLE_NOW)).toThrow(expect.objectContaining({
    code: skipCode,
    message: expect.stringContaining(`${reportPaths.direction} reports SKIP/no-parts for ${fields.join(', ')}.`),
  }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
}

export function expectedPartsAndRig(dir: string, project: JsonObject) {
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

export function accept(dir: string): JsonObject {
  expect(advanceCommand(['accepted', dir], EXAMPLE_NOW).exit).toBe(0);
  const project = read(dir);
  expect(project.stage).toBe('accepted');
  return obj(arr(project.advances).at(-1));
}

/** Each report variant must be published with the exact output inventory it will accept. */
export const publishAndAccept = (dir: string) =>
  withPublishedCurrentDirection(dir, EXAMPLE_NOW, () => accept(dir));

export function handoffJson(dir: string, now = EXAMPLE_NOW): JsonObject {
  const result = handoffCommand([dir, '--json'], now);
  expect(result.exit).toBe(0);
  return JSON.parse(result.stdout);
}

export function syntheticMotionSeams(dir: string, status: 'PASS' | 'SKIP' | 'FAIL', fps: number) {
  cpSync(join(dir, directionRoot), join(dir, composeFrom), { recursive: true });
  rmSync(join(dir, composeFrom, bundle), { recursive: true });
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
  const inventory_sha256 = put(MOTION_SEAMS_INVENTORY, partsJson({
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
  const report_sha256 = put(MOTION_SEAMS_REPORT, partsJson({ ...body, binding_sha256: sha(partsJson(body)) }));
  return { report_sha256, inventory_sha256, reason };
}

export const recordComposedDirection = (dir: string, now = EXAMPLE_NOW) =>
  recordCommand(['direction', dir, '--from', composeFrom, '--direction', 'specs/direction/direction.json'], now);
