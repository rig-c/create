import { lstatSync } from './check-reads.ts';
import { join, resolve } from 'node:path';

type PathState = 'missing' | 'directory' | 'link' | 'occupied' | 'unreadable';

export function evidencePathState(dir: string, path: string): PathState {
  try {
    const stat = lstatSync(join(dir, path));
    if (stat.isDirectory()) return 'directory';
    return stat.isSymbolicLink() ? 'link' : 'occupied';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable';
  }
}

/** Check each directory before asking a producer to write beneath it. */
export function usableEvidenceDirectory(dir: string, directory: string): boolean {
  for (const path of new Set(['evidence', directory])) {
    const state = evidencePathState(dir, path);
    if (state !== 'directory' && state !== 'missing') return false;
  }
  return true;
}

/** Find a fresh report destination and keep the existing candidates in search order. */
export function partsCheckPaths(
  dir: string, file: string, retained: ReadonlySet<string>, isFresh: (dir: string, path: string) => boolean,
): { fresh: string; existing: string[] } | undefined {
  if (!usableEvidenceDirectory(dir, 'evidence')) return;
  const existing: string[] = [];
  for (let suffix = 0; ; suffix++) {
    const directory = suffix === 0 ? 'evidence' : `evidence/parts-check-${suffix}`;
    const report = `${directory}/${file}`;
    if (retained.has(report)) continue;
    if (suffix !== 0) {
      const state = evidencePathState(dir, directory);
      if (state === 'unreadable') return;
      if (state === 'link') {
        // The retained-report reader decides whether an existing link stays
        // within the project. A producer destination always needs real directories.
        existing.push(report);
        continue;
      }
      if (state === 'occupied') continue;
    }
    const state = evidencePathState(dir, report);
    if (state === 'unreadable') return;
    if (state === 'missing') {
      return isFresh(dir, report) ? { fresh: report, existing } : undefined;
    }
    existing.push(report);
  }
}

export function partsEvidencePaths(draftId: string, retouch: boolean): { directory: string; check: string; diff: string; triage: string } {
  const directory = retouch ? `evidence/parts-${encodeURIComponent(draftId)}` : 'evidence';
  return { directory, check: `${directory}/parts-check.json`, diff: `${directory}/diff-components.json`, triage: `${directory}/diff-triage.json` };
}

/** An occupied path is never a fresh producer destination, including dangling links. */
export function retouchPathExists(dir: string, path: string): boolean {
  try { lstatSync(resolve(dir, path)); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}
