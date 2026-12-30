import { closeSync, fsyncSync, mkdirSync, openSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { existsSync, lstatSync, readFileSync } from './check-reads.ts';
import { dirname, join } from 'node:path';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

export function readProject(dir: string): { file: string; project: JsonObject; bytes: Buffer } {
  const file = join(dir, 'project.json');
  if (!existsSync(file)) refuse('PROJECT_JSON_MISSING', `${file} does not exist; run in a project folder or name one`);
  let bytes: Buffer;
  let parsed: unknown;
  try {
    bytes = readFileSync(file);
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (e) {
    refuse('PROJECT_JSON_INVALID', `${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) refuse('PROJECT_JSON_INVALID', `${file}: not a JSON object`);
  return { file, project: parsed as JsonObject, bytes };
}

type ReviewEvidenceFile = { path: string; bytes: Buffer };
type ReviewEvidenceWrite = 'version' | 'draft';

function hasRetainedReviewEvidence(destination: string, file: ReviewEvidenceFile, mode: ReviewEvidenceWrite): boolean {
  const info = mode === 'version' ? undefined : lstatSync(destination, { throwIfNoEntry: false });
  const exists = mode === 'version' ? existsSync(destination) : info !== undefined;
  if (!exists) return false;
  if ((mode !== 'version' && !info?.isFile()) || !readFileSync(destination).equals(file.bytes)) {
    refuse('REVIEW_ACT_STILL_INVALID', `${file.path}: retained bytes differ; restore the original export`);
  }
  return true;
}

/** Make an evidence directory and record each directory this call made, so a refusal removes only those. */
function makeReviewEvidenceDirectory(directory: string, created: string[]): void {
  const first = mkdirSync(directory, { recursive: true });
  if (first === undefined) return;
  const made: string[] = [];
  for (let path = directory; ; path = dirname(path)) {
    made.unshift(path);
    if (path === first) break;
  }
  created.push(...made);
}

export function retainReviewSidecar(root: string, file: ReviewEvidenceFile, created: string[], target: ReviewEvidenceWrite): void {
  const destination = join(root, file.path);
  if (hasRetainedReviewEvidence(destination, file, target)) return;
  makeReviewEvidenceDirectory(dirname(destination), created);
  if (target === 'version') {
    writeFileSync(destination, file.bytes, { flag: 'wx' });
    created.push(destination);
    return;
  }
  const fd = openSync(destination, 'wx', 0o600);
  created.push(destination);
  try { writeFileSync(fd, file.bytes); fsyncSync(fd); } finally { closeSync(fd); }
}

/** Remove what a refused write created, newest first, so its directories are empty when removed. */
export function discardReviewActOutputs(created: string[], discardMesh?: () => void): void {
  discardMesh?.();
  for (const path of [...created].reverse()) {
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) rmSync(path, { force: true });
    else {
      // A directory something else wrote into is kept; the refusal is still the one reported.
      try { rmdirSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error; }
    }
  }
}
