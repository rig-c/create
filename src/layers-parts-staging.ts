import { join, posix } from 'node:path';
import { lstatSync } from './check-reads.ts';
import { shellWord } from './job-acts.ts';
import { readMotionLoopSeamPolicy } from './motion-loop-seam.ts';
import type { NextMove } from './next-report.ts';

// Validate the parent before probing a child. A missing leaf under a linked
// outputs directory would otherwise look like a fresh producer destination.
function absentOrLiteral(dir: string, path: string, directory: boolean): boolean {
  try {
    const entry = lstatSync(join(dir, path));
    return directory ? entry.isDirectory() : entry.isFile();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

export function stagingProblem(dir: string, from: string, field: string): NextMove | undefined {
  const path = [posix.dirname(from), from].find(candidate => !absentOrLiteral(dir, candidate, true));
  if (path) return {
    role: 'producer', field, awaits: field, command: null,
    act: `RECORD_FROM_INVALID: ${path} must be a real project directory. Preserve the existing entry at an unused path and run next again.`,
  };
}

export function stagingFileAllowed(dir: string, path: string): boolean {
  return absentOrLiteral(dir, path, false);
}

export const MOTION_LOOP_SEAM_STARTING_BUDGET = 'For a starting budget, use {"channel_delta":8,"pixels_above":0,"warmup_cap":12}.';

export function postStaging(dir: string, root: string, from: string, field: string, record: () => NextMove,
  retouchPathExists: (dir: string, path: string) => boolean) {
  const inProject = (command: string) => `(cd ${shellWord(dir)} && ${command})`;
  const { policy: seam, finding: seamProblem } = readMotionLoopSeamPolicy(dir);
  const flags = seam ? ` --loop-seam-bar ${seam.channel_delta},${seam.pixels_above} --loop-seam-cap ${seam.warmup_cap}` : '';
  const preserveStaging = (reason: string, followUp = ''): NextMove => ({
    role: 'producer', field, awaits: field, command: null,
    act: `${reason} Preserve ${from} by moving the whole tree to an unused path, then run next again for the fresh producer command.${followUp}`,
  });
  return { dir, root, from, field, seam, seamProblem, flags, preserveStaging, inProject, record, retouchPathExists };
}

export type PostStaging = ReturnType<typeof postStaging>;
