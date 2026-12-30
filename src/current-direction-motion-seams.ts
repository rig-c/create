import { join } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { lstatSync } from './check-reads.ts';
import {
  CURRENT_DIRECTION_PATH, CURRENT_DIRECTION_SPEC, type Binding, type DirectionFailure, type DirectionFailureClass, type DirectionFinding as Finding,
} from './current-direction-contract.ts';
import type { Json, JsonObject } from './templates.ts';

const MOTION_SEAMS_BINDING = 'DIRECTION_MOTION_SEAMS_BINDING';
export const DIRECTION_MOTION_SEAMS_SINCE = '2026-12-04T10:00:00Z';

type ComposedMotionSeams<SeamBinding, Verdict> = { report: SeamBinding; inventory: SeamBinding; verdict: Verdict };
type MotionSeamRequest = {
  outputPath: string;
  fps: number;
  duration: number;
  animation: string;
  framePaths?: readonly string[];
  read: (relative: string) => Buffer | undefined;
};

export function bindComposedMotionSeams<Failure extends DirectionFailure, SeamBinding extends Binding, Verdict>(dependencies: () => {
  DirectionError: DirectionFailureClass<Failure>;
  SceneError: DirectionFailureClass;
  directionFail: (code: string, path: string, why: string) => never;
  directionFinding: (error: Failure) => Finding;
  directionJson: (bytes: Buffer, path: string) => JsonObject;
  hex: (digest: unknown) => digest is string;
  isObject: (value: Json | undefined) => value is JsonObject;
  objects: (value: Json | undefined) => JsonObject[];
  outputRoot: (kind: 'direction') => string;
  sceneBinding: (value: unknown) => value is JsonObject;
  sceneBytes: (dir: string, path: string, code: string, snapshots?: Map<string, Buffer>) => Buffer;
  sha256: (bytes: Buffer) => string;
  MOTION_SEAMS_FRAMES: string;
  MOTION_SEAMS_INVENTORY: string;
  MOTION_SEAMS_REPORT: string;
  motionSeamsIdleFps: (bytes: Buffer, path: string) => number;
  readDirectionMotionSeams: (input: MotionSeamRequest) => ComposedMotionSeams<SeamBinding, Verdict> | undefined;
}) {
  function missingDirectionMotionSeamsError(): Failure {
    const { DirectionError } = dependencies();
    return new DirectionError('DIRECTION_MOTION_SEAMS_MISSING', 'current.direction.motion_seams',
      'the composed take has no bound Parts motion-seams report and frame inventory',
      'follow rig-create next to recompose in a fresh output with --motion-seams at the recorded motion fps, verify the bundle and record direction again');
  }

  function boundComposeSeamFps(dir: string, frames: Binding, snapshots?: Map<string, Buffer>): number {
    const { sceneBytes, sha256, directionFail, motionSeamsIdleFps } = dependencies();
    const bytes = sceneBytes(dir, frames.path, MOTION_SEAMS_BINDING, snapshots);
    if (sha256(bytes) !== frames.sha256) {
      directionFail(MOTION_SEAMS_BINDING, frames.path, 'restore the frame manifest sealed by the direction scene or record motion and reseal the scene');
    }
    return motionSeamsIdleFps(bytes, frames.path);
  }

  function readComposedMotionSeams(dir: string, from: string, destination: string, frames: Binding,
    duration: number, inventory?: Map<string, string>, snapshots?: Map<string, Buffer>): ComposedMotionSeams<SeamBinding, Verdict> | undefined {
    const {
      MOTION_SEAMS_FRAMES, MOTION_SEAMS_INVENTORY, MOTION_SEAMS_REPORT, readDirectionMotionSeams, sceneBytes, sha256, directionFail,
    } = dependencies();
    function present(relative: string): boolean {
      if (inventory) return inventory.has(`${destination}/${relative}`);
      try { lstatSync(join(dir, from, relative)); return true; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        return directionFail(MOTION_SEAMS_BINDING, `${from}/${relative}`, 'inspect and restore the Parts motion-seams bundle');
      }
    }
    if (!present(MOTION_SEAMS_REPORT) && !present(MOTION_SEAMS_INVENTORY)) return;
    const bound = readDirectionMotionSeams({
      outputPath: from,
      fps: boundComposeSeamFps(dir, frames, snapshots), duration, animation: 'idle',
      framePaths: inventory === undefined ? undefined : [...inventory.keys()]
        .filter(path => path.startsWith(`${destination}/${MOTION_SEAMS_FRAMES}`)).map(path => path.slice(destination.length + 1)),
      read: relative => {
        if (!present(relative)) return;
        const path = `${from}/${relative}`;
        const bytes = sceneBytes(dir, path, MOTION_SEAMS_BINDING, snapshots);
        if (inventory && sha256(bytes) !== inventory.get(`${destination}/${relative}`)) {
          directionFail(MOTION_SEAMS_BINDING, path, 'restore the bound output bytes or recompose with --motion-seams and record direction again');
        }
        return bytes;
      },
    });
    if (!bound) return;
    return {
      report: { ...bound.report, path: `${destination}/${bound.report.path}` },
      inventory: { ...bound.inventory, path: `${destination}/${bound.inventory.path}` },
      verdict: bound.verdict,
    };
  }

  /** Replay the same attestation used at record time, from the recorded file set. */
  function checkCurrentDirectionMotionSeams(dir: string, project: JsonObject, refusals: Finding[], warnings: Finding[]): void {
    const {
      DirectionError, SceneError, directionFail, directionFinding, directionJson, hex, isObject, objects,
      outputRoot, sceneBinding, sceneBytes, sha256, MOTION_SEAMS_INVENTORY, MOTION_SEAMS_REPORT,
    } = dependencies();
    const node = isObject(project.current) ? project.current.direction : undefined;
    if (!isObject(node) || node.adopted !== undefined) return;
    // OUTPUT_STALE already directs the operator to rebuild from the changed inputs.
    if (warnings.some(w => w.code === 'OUTPUT_STALE' && w.path === 'current.direction')) return;
    const root = outputRoot('direction');
    const inventory = new Map(objects(node.files).flatMap(({ path, sha256 }) =>
      typeof path === 'string' && hex(sha256) ? [[path, sha256] as const] : []));
    const hasEvidence = Object.hasOwn(node, 'motion_seams') || inventory.has(`${root}/${MOTION_SEAMS_REPORT}`)
      || inventory.has(`${root}/${MOTION_SEAMS_INVENTORY}`);
    const where = 'current.direction.motion_seams';
    const inputs = objects(node.built_from);
    const specBinding = inputs.find(row => row.path === CURRENT_DIRECTION_PATH);
    if (!hasEvidence && !specBinding) return;
    try {
      function sealed(binding: unknown): JsonObject {
        if (!sceneBinding(binding) || !inputs.some(row => row.path === binding.path && row.sha256 === binding.sha256)) {
          return directionFail(MOTION_SEAMS_BINDING, where, 'retain the sealed direction and scene inputs; recompose and record direction');
        }
        const bytes = sceneBytes(dir, String(binding.path), MOTION_SEAMS_BINDING);
        if (sha256(bytes) !== binding.sha256) {
          directionFail(MOTION_SEAMS_BINDING, String(binding.path), 'restore the sealed direction inputs or recompose and record direction');
        }
        return directionJson(bytes, String(binding.path));
      }
      const spec = sealed(specBinding);
      if (!hasEvidence) {
        if (spec.schema !== CURRENT_DIRECTION_SPEC) return;
        const target = Object.hasOwn(node, 'motion_seams_required') ? refusals : warnings;
        target.push(directionFinding(missingDirectionMotionSeamsError()));
        return;
      }
      const scene = sealed(spec.scene);
      const animation = isObject(scene.rig) ? scene.rig.animation : undefined;
      const frames = isObject(animation) ? animation.frames : undefined;
      const duration = isObject(spec.take) ? spec.take.duration : undefined;
      if (!sceneBinding(frames) || typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
        return directionFail(MOTION_SEAMS_BINDING, where, 'reseal the direction with its recorded motion frames and take duration, then recompose and record');
      }
      const expected = readComposedMotionSeams(dir, root, root, { path: String(frames.path), sha256: String(frames.sha256) }, duration, inventory);
      if (!expected || !equal(node.motion_seams, expected)) {
        directionFail(MOTION_SEAMS_BINDING, where, 'record the verified Parts motion-seams report and inventory from the same composed output');
      }
    } catch (error) {
      if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
      // Without seam evidence, only an intact current direction spec establishes this contract.
      if (hasEvidence) refusals.push({ code: error.code, path: error.path, message: error.message });
    }
  }

  return { missingDirectionMotionSeamsError, boundComposeSeamFps, readComposedMotionSeams, checkCurrentDirectionMotionSeams };
}
