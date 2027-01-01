import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { checkProject } from './check.ts';
import { bindingDestination, readRegularBindingFile } from './collection-binding-files.ts';
import type { BindingSnapshot } from './collection-binding-snapshot.ts';
import { toolSubject } from './history-subjects.ts';
import { assertCleanProjectStep, commitToolWrite, trackedProjectStepPaths } from './project-step-commit.ts';
import { refuse } from './refusal.ts';
import { isEligibleBoundPath } from './writer-commit-paths.ts';

export function requireBindingDestination(dir: string, path: string) {
  const dest = bindingDestination(dir, path);
  if (!dest.ok || !isEligibleBoundPath(path)) {
    refuse('COLLECTION_BINDING_PATH_INVALID',
      `collection-binding: --out ${JSON.stringify(path)}: ${dest.ok ? 'reserved output' : dest.reason}; choose a project-relative evidence file`);
  }
  return dest;
}

function replaceFile(file: string, bytes: Buffer | string): void {
  const temp = join(dirname(file), `.collection-binding-${process.pid}-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, bytes, { flag: 'wx' });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function saveBinding(snapshot: BindingSnapshot, now: number): void {
  const { project, originalProjectBytes, snapshotBytes, result } = snapshot;
  const { dir, collection, member, binding } = result;
  const dest = requireBindingDestination(dir, binding.path);
  const prior = dest.exists ? readRegularBindingFile(dir, binding.path) : null;
  if (prior && !prior.ok) {
    refuse('COLLECTION_BINDING_PATH_INVALID', `collection-binding: ${binding.path}: ${prior.reason}; choose a readable evidence file`);
  }
  const previous = prior?.bytes ?? null;
  if (isDeepStrictEqual(project.collection_binding, binding) && previous?.equals(snapshotBytes)) return;

  assertCleanProjectStep(dir, ['project.json']);
  assertCleanProjectStep(dir, [binding.path], true);
  const tracked = dest.exists && trackedProjectStepPaths(dir, [binding.path]).length > 0;
  const candidate = structuredClone(project);
  candidate.collection_binding = { ...binding };
  const created: string[] = [];
  let bindingWritten = false;
  let recordWritten = false;
  try {
    for (const parent of dest.missingParents) {
      mkdirSync(parent);
      created.push(parent);
    }
    replaceFile(dest.file, snapshotBytes);
    bindingWritten = true;

    const report = checkProject(dir, candidate, { now });
    const first = report.refusals[0] ?? report.holes?.[0];
    if (first !== undefined) refuse(first.code, first.message);

    replaceFile(join(dir, 'project.json'), `${JSON.stringify(candidate, null, 2)}\n`);
    recordWritten = true;
    commitToolWrite(dir, 'collection-binding', ['project.json', binding.path], originalProjectBytes,
      toolSubject('collection-binding', `${collection}/${member} (${binding.sha256.slice(0, 8)})`));
  } catch (error) {
    // commitToolWrite restores project.json. Keep new untracked evidence for history baseline.
    if (bindingWritten && (!recordWritten || tracked)) {
      try {
        requireBindingDestination(dir, binding.path);
        if (previous === null) rmSync(dest.file, { force: true });
        else replaceFile(dest.file, previous);
      } catch { /* Preserve the original failure. */ }
    }
    if (!recordWritten) {
      for (const parent of created.reverse()) {
        try { rmdirSync(parent); } catch { /* Only remove empty directories we created. */ }
      }
    }
    throw error;
  }
}
