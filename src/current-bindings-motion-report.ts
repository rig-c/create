import { posix } from 'node:path';
import { finiteFragment } from './choices-fragments.ts';
import { decodeRecordObject } from './record-json.ts';
import type { Json } from './templates.ts';

function motionFrameSets(report: Json | undefined): Json[] | undefined {
  if (report && typeof report === 'object' && !Array.isArray(report)
    && report.spec === 'rigc-frames/1' && Array.isArray(report.sets) && report.sets.length > 0) return report.sets;
}

export function isMotionFramesReport(report: Json | undefined): boolean {
  return motionFrameSets(report) !== undefined;
}

interface MotionInventory {
  binding: { path: string };
  files: readonly { path: string }[];
}

/** A bound digest identifies the bytes. The sidecar still needs one unambiguous JSON interpretation. */
export function motionFramesMatch(bytes: Buffer, inventory: MotionInventory,
  literalPath: (value: Json | undefined) => value is string, requireIdle = false): boolean {
  try {
    const report = decodeRecordObject(bytes);
    const sets = motionFrameSets(report);
    if (!sets || !finiteFragment(report)) return false;
    let hasIdle = false;
    for (const set of sets) {
      if (!set || typeof set !== 'object' || Array.isArray(set)
        || typeof set.animation !== 'string' || set.animation.length === 0
        || typeof set.fps !== 'number' || !Number.isFinite(set.fps) || set.fps <= 0
        || !literalPath(set.dir) || typeof set.written !== 'number' || !Number.isSafeInteger(set.written) || set.written <= 0) return false;
      const directory = `${inventory.binding.path}/${set.dir}`;
      const frames = inventory.files.filter(file => posix.dirname(file.path) === directory
        && /^f\d+\.png$/.test(posix.basename(file.path)));
      if (frames.length !== set.written) return false;
      if (set.animation === 'idle') hasIdle = true;
    }
    return !requireIdle || hasIdle;
  } catch { return false; }
}
