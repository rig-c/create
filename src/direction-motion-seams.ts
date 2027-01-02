import { asArray, isObject } from './check-context.ts';
import { matchesPackedDuration } from './direction-clock.ts';
import { COMPOSE_CHECK_PATH, COMPOSE_MODEL_PATH } from './direction-loop-seam.ts';
import { closed, directionFail, directionHash, hex } from './direction.ts';
import type { Json, JsonObject } from './templates.ts';

const root = 'motion-seams';
export const MOTION_SEAMS_REPORT = `${root}/report.json`;
export const MOTION_SEAMS_INVENTORY = `${root}/inventory.json`;
export const MOTION_SEAMS_FRAMES = `${root}/frames/`;
export const MOTION_SEAMS_REQUEST_SPEC = 'rig-parts-motion-seams-request/1';
export const MOTION_SEAMS_UNMEASURED = 'DIRECTION_MOTION_SEAMS_UNMEASURED';
const reportPath = MOTION_SEAMS_REPORT;
const inventoryPath = MOTION_SEAMS_INVENTORY;
const reportSpec = 'rig-parts-motion-seams/1';
const inventorySpec = 'rig-parts-motion-seams-frames/1';
const build = 'check/build';

type Binding = { spec: string; path: string; sha256: string };

export type DirectionMotionSeams = {
  report: Binding;
  inventory: Binding;
  verdict: { status: 'PASS' | 'SKIP'; reason: string };
};

type Read = (relative: string) => Buffer | undefined;

const bindingFailure = (path: string, why: string): never =>
  directionFail('DIRECTION_MOTION_SEAMS_BINDING', path, why);
const finite = (value: Json | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const whole = (value: Json | undefined): boolean =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function readJson(bytes: Buffer, path: string): JsonObject {
  let value: Json;
  try { value = JSON.parse(bytes.toString('utf8')) as Json; }
  catch { return bindingFailure(path, 'expected valid JSON'); }
  if (!isObject(value)) return bindingFailure(path, 'expected a JSON object');
  return value;
}

/** The caller supplies the already bound motion manifest bytes. */
export function motionSeamsIdleFps(bytes: Buffer, path: string): number {
  const manifest = readJson(bytes, path);
  const idle = asArray(manifest.sets).filter(set => isObject(set) && set.animation === 'idle');
  const fps = isObject(idle[0]) ? idle[0].fps : undefined;
  if (manifest.spec !== 'rigc-frames/1' || idle.length !== 1 || !finite(fps) || fps < 1) {
    return bindingFailure(path, 'expected a bound rigc-frames/1 manifest with one idle set at a finite fps of at least 1');
  }
  return fps;
}

/** Bind the producer's verdict to its composed outputs and sample inventory. */
export function readDirectionMotionSeams(input: {
  outputPath: string;
  read: Read;
  framePaths?: readonly string[];
  fps: number;
  duration: number;
  animation: string;
}): DirectionMotionSeams | undefined {
  const { outputPath, fps, duration, animation } = input;
  const projectPath = (relative: string): string => `${outputPath}/${relative}`;
  const bad = (relative: string, why: string): never => bindingFailure(projectPath(relative), why);
  function read(path: string): Buffer | undefined {
    try { return input.read(path); }
    catch (error) { return bad(path, `cannot read bound bytes (${error instanceof Error ? error.message : String(error)})`); }
  }
  function bound(path: string, expected: Json | undefined): Buffer {
    if (!hex(expected)) return bad(path, 'expected a producer SHA-256 digest');
    const bytes = read(path);
    if (bytes === undefined || directionHash(bytes) !== expected) {
      return bad(path, 'restore the exact bytes named by the motion-seams SHA-256 digest');
    }
    return bytes;
  }

  const reportBytes = read(reportPath);
  const inventoryBytes = read(inventoryPath);
  if (reportBytes === undefined && inventoryBytes === undefined) return undefined;
  if (reportBytes === undefined || inventoryBytes === undefined) {
    return bad(reportBytes === undefined ? reportPath : inventoryPath, 'retain the report and frame inventory from the same compose run');
  }

  const { binding_sha256, ...body } = readJson(reportBytes, projectPath(reportPath));
  // Parts hashes its one-space JSON with a trailing newline and preserves key order.
  const bodyHash = directionHash(Buffer.from(`${JSON.stringify(body, null, 1)}\n`));
  if (body.spec !== reportSpec || typeof body.core !== 'string' || body.core.trim() === ''
    || !hex(body.request_sha256) || binding_sha256 !== bodyHash || typeof body.required !== 'boolean'
    || !Array.isArray(body.pairs) || !Array.isArray(body.unmeasured_roots)) {
    return bad(reportPath, `expected a bound ${reportSpec} report`);
  }
  const inventorySha256 = directionHash(inventoryBytes);
  if (body.inventory_sha256 !== inventorySha256) return bad(inventoryPath, 'inventory bytes differ from the report SHA-256 digest');

  const inventory = readJson(inventoryBytes, projectPath(inventoryPath));
  const packedDuration = inventory.duration;
  if (!Number.isFinite(fps) || fps < 1 || !Number.isFinite(duration) || duration < 0
    || animation.trim() === '' || body.fps !== fps || body.animation !== animation) {
    return bad(reportPath, 'expected the recorded motion fps and composed animation with a valid sample schedule');
  }
  if (inventory.spec !== inventorySpec || inventory.fps !== fps || inventory.animation !== animation
    || !finite(packedDuration) || packedDuration < 0) {
    return bad(inventoryPath, `expected ${inventorySpec} for ${animation} at ${fps} fps with a finite nonnegative packed duration`);
  }
  // A reported declaration must be the take's exactly, and the packed timeline must still cover it.
  const matchesDuration = (!Object.hasOwn(inventory, 'declared_duration') || inventory.declared_duration === duration)
    && matchesPackedDuration(duration, packedDuration);
  if (!matchesDuration) return bad(inventoryPath, `expected a producer duration compatible with the declared take of ${duration}s`);
  // Parts schedules from Core's packed timeline, even when the inventory also carries the declaration.
  const count = Math.round(packedDuration * fps) + 1;
  if (count >= 0xffffffff || body.frame_count !== count || inventory.frame_count !== count
    || !Array.isArray(inventory.frames) || inventory.frames.length !== count) {
    return bad(inventoryPath, `expected ${count} frames for ${animation}, ${packedDuration}s at ${fps} fps`);
  }
  const roster = input.framePaths === undefined ? undefined : new Set(input.framePaths);
  for (const [index, row] of inventory.frames.entries()) {
    const path = `frames/f${String(index).padStart(4, '0')}.png`;
    if (!isObject(row) || row.path !== path || row.index !== index || row.time !== index * (1 / fps)) {
      return bad(`${inventoryPath}.frames[${index}]`, `expected the scheduled frame at ${path}`);
    }
    const view = row.viewport;
    if (!closed(view, ['minX', 'minY', 'maxX', 'maxY', 'scale', 'width', 'height'])
      || !Object.values(view).every(finite) || Number(view.minX) >= Number(view.maxX) || Number(view.minY) >= Number(view.maxY)
      || Number(view.scale) <= 0 || Number(view.width) <= 0 || Number(view.height) <= 0) {
      return bad(`${inventoryPath}.frames[${index}].viewport`, 'expected the producer viewport with finite bounds and positive scale and dimensions');
    }
    const relative = `${root}/${path}`;
    roster?.delete(relative);
    bound(relative, row.sha256);
  }
  if (roster?.size) return bad(MOTION_SEAMS_FRAMES, 'retain only the frame PNGs named in the producer inventory');

  const sources = body.sources;
  if (!closed(sources, ['model_sha256', 'skeleton_sha256', 'atlas_sha256', 'pages', 'check_sha256', 'scene_sha256'])
    || !Array.isArray(sources.pages)) return bad(`${reportPath}.sources`, 'expected the composed build, check and scene bindings');
  const check = readJson(bound(COMPOSE_CHECK_PATH, sources.check_sha256), projectPath(COMPOSE_CHECK_PATH));
  const model = readJson(bound(COMPOSE_MODEL_PATH, sources.model_sha256), projectPath(COMPOSE_MODEL_PATH));
  if (check.spec !== 'rig-parts-check/1' || check.gate_spine_html_green !== true
    || !isObject(check.build) || check.build.model_sha256 !== sources.model_sha256) {
    return bad(COMPOSE_CHECK_PATH, 'expected the green rig-parts-check/1 gate for the reported packed model');
  }
  bound(`${build}/skeleton.json`, sources.skeleton_sha256);
  bound(`${build}/skeleton.atlas`, sources.atlas_sha256);
  bound('scene.json', sources.scene_sha256);

  // Core draws this packed build from the page names in the compiled model.
  const pages = asArray(model.pages).map(page => isObject(page) ? page.name : undefined);
  if (pages.length === 0 || sources.pages.length !== pages.length || new Set(pages).size !== pages.length) {
    return bad(`${reportPath}.sources.pages`, 'expected one report binding per packed model page');
  }
  const names = pages.sort();
  for (const [index, page] of sources.pages.entries()) {
    if (!closed(page, ['path', 'sha256']) || typeof page.path !== 'string' || !/^[^/\\:\x00-\x1f]+\.png$/u.test(page.path)
      || page.path !== names[index]) {
      return bad(`${reportPath}.sources.pages[${index}]`, 'expected the literal packed model page name in producer order');
    }
    bound(`${build}/${page.path}`, page.sha256);
  }

  const verdict = body.verdict;
  if (!closed(verdict, ['status', 'reason', 'measured', 'skipped', 'warning_frames', 'failing_frames'])
    || ![verdict.measured, verdict.skipped, verdict.warning_frames, verdict.failing_frames].every(whole)) {
    return bad(`${reportPath}.verdict`, 'expected the producer verdict and its counts');
  }
  const { status, reason } = verdict;
  const incomplete = reason === 'NO_DECLARED_PAIRS' || reason === 'INCOMPLETE';
  if (status === 'FAIL' && (reason === 'OPENING' || incomplete)) {
    return directionFail('DIRECTION_MOTION_SEAMS_FAILED', projectPath(`${reportPath}.verdict`), `Parts attests FAIL (${reason}); correct the composed motion seams and compose again`);
  }
  if (!(status === 'PASS' && reason === 'COMPLETE') && !(status === 'SKIP' && incomplete)) {
    return bad(`${reportPath}.verdict`, 'expected a recognized producer status and reason');
  }
  return {
    report: { spec: reportSpec, path: reportPath, sha256: directionHash(reportBytes) },
    inventory: { spec: inventorySpec, path: inventoryPath, sha256: inventorySha256 },
    verdict: { status, reason },
  };
}
