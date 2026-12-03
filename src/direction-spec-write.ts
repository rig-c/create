import { closeSync, linkSync, mkdirSync, openSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { lstatSync } from './check-reads.ts';
import { assertProjectWriterVersion } from './package-upgrades.ts';
import { restoreSharedOriginals, trackedProjectStepPaths } from './project-step-commit.ts';
import { sceneBytes, sceneFail } from './scene.ts';
import type { JsonObject } from './templates.ts';

export function directionSpecBytes(doc: JsonObject): Buffer {
  return Buffer.from(`${JSON.stringify(doc, null, 2)}\n`);
}

interface DirectionSpecFile { path: string; bytes: Buffer; immutable?: boolean }

/** Validate the whole set under one lock before any target is published. */
export function writeDirectionSpecs<T>(
  dir: string, path: string, code: string, prepare: (snapshots: Map<string, Buffer>) => DirectionSpecFile[],
  published: (originals: ReadonlyMap<string, Buffer | null>) => T, beforeCommit?: () => void,
): T {
  assertProjectWriterVersion(dir);
  const lock = join(dir, '.direction.lock');
  let descriptor: number;
  try { descriptor = openSync(lock, 'wx'); }
  catch { return sceneFail(code, path, 'another scene or direction writer holds the lock; retry after it finishes'); }
  const snapshots = new Map<string, Buffer>();
  const originals = new Map<string, Buffer | null>();
  const written = new Map<string, Buffer | null>();
  const created: string[] = [];
  const staged = new Map<string, string>();
  const priorBytes = (file: string) => lstatSync(join(dir, file), { throwIfNoEntry: false })
    ? sceneBytes(dir, file, code) : null;
  try {
    const files = prepare(snapshots);
    for (const file of files) {
      const [first, second] = posix.dirname(file.path).split('/');
      for (const parent of [first!, `${first}/${second}`]) {
        const absolute = join(dir, parent);
        const stat = lstatSync(absolute, { throwIfNoEntry: false });
        if (stat) {
          if (!stat.isDirectory()) sceneFail(code, file.path, `${parent} must be a real directory`);
        } else { mkdirSync(absolute); created.push(absolute); }
      }
      const prior = priorBytes(file.path);
      originals.set(file.path, prior);
      if (prior?.equals(file.bytes)) continue;
      if (prior && file.immutable) sceneFail(code, file.path, 'generated destination holds different bytes; preserve the file elsewhere and retry');
      const temp = join(dir, `${file.path}.${crypto.randomUUID()}.tmp`);
      staged.set(file.path, temp);
      writeFileSync(temp, file.bytes, { flag: 'wx' });
    }
    beforeCommit?.();
    for (const [source, bytes] of snapshots) {
      if (!sceneBytes(dir, source, code).equals(bytes)) sceneFail(code, source, 'source changed before publishing the spec; retry with the current inputs');
    }
    for (const [file, prior] of originals) {
      const latest = priorBytes(file);
      if (prior ? !latest?.equals(prior) : latest) sceneFail(code, file, 'destination changed while validating; retry with the current spec');
    }
    for (const [file, temp] of staged) {
      const target = join(dir, file);
      const prior = originals.get(file) ?? null;
      if (prior) renameSync(temp, target);
      else linkSync(temp, target);
      written.set(file, prior);
      if (!prior) rmSync(temp);
    }
    return published(written);
  } catch (error) {
    if (written.size) restoreSharedOriginals(dir, written);
    throw error;
  } finally {
    for (const temp of staged.values()) rmSync(temp, { force: true });
    for (const parent of created.reverse()) { try { rmdirSync(parent); } catch { /* Keep directories with a published spec. */ } }
    closeSync(descriptor);
    rmSync(lock);
  }
}

/** Single-spec scene and direction writers retain their tracked-file rollback. */
export function writeDirectionSpec(
  dir: string, path: string, code: string, prepare: (snapshots: Map<string, Buffer>) => JsonObject, beforeCommit?: () => void,
): (() => void) | undefined {
  return writeDirectionSpecs(dir, path, code, snapshots => [{ path, bytes: directionSpecBytes(prepare(snapshots)) }], originals => {
    const prior = originals.get(path);
    return prior && trackedProjectStepPaths(dir, [path]).length > 0
      ? () => { restoreSharedOriginals(dir, new Map([[path, prior]])); } : undefined;
  }, beforeCommit);
}
