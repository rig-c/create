import { expect } from 'bun:test';
import { Database, constants as sqlite } from 'bun:sqlite';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { startJobHost, type JobHostOptions, type JobOwnerHost } from '@rig-c/review/job-host';
import { openCreateJob } from '../src/job-host.ts';
import { JOB_BINDING_FILE, jobHash, jobHostStateRoot, jobPrivateRoot, readWriterBinding, writePrivateJson, type WriterBinding } from '../src/job-outbox.ts';
import { partsEnumerator } from '../src/job-publication.ts';
import type { JsonObject } from '../src/templates.ts';

export const CLI = join(import.meta.dir, '../src/cli.ts');
export const now = Date.parse('2026-11-08T00:00:00Z');
export const OLD_ENUMERATOR_VERSION = '2.35.0';
export const OLD_READER_ID = 'rig-create/publication-reader/1';

export const roots: string[] = [];
export const hosts: JobOwnerHost[] = [];

export function cleanupJobs(): void {
  for (const host of hosts.splice(0)) host.stop();
  for (const root of roots.splice(0)) {
    rmSync(jobPrivateRoot(root), { recursive: true, force: true });
    rmSync(jobHostStateRoot(root), { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
}

export function setupProject(): { root: string; project: JsonObject } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-close-retire-')));
  roots.push(root);
  const project: JsonObject = {
    schema: 'rig-create/project@0',
    owner: { language: 'en' },
    stage: 'interview',
    stage_values: [],
    interview: {},
    plan: { steps: [] },
    versions: [{ n: 1, kind: 'rig' }],
  };
  const put = (path: string, bytes: string | Buffer): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  };
  put('project.json', `${JSON.stringify(project, null, 2)}\n`);
  cpSync(join(import.meta.dir, 'fixtures/rig-registration/build'), join(root, 'derived/review/v1/out/check/build'), { recursive: true });
  const png = readFileSync(join(import.meta.dir, 'fixtures/rig-registration/build/rectangle.png'));
  project.inputs = [{ path: 'derived/review/v1/out/painting_in_rig.png', sha256: jobHash(png), bytes: png.length }];
  put('derived/review/v1/out/parts.json', JSON.stringify({
    rig_size: [8, 16],
    scale_rig_per_source: 1,
    ghost_px: {},
    painting_in_rig: { path: 'painting_in_rig.png', sha256: jobHash(png), resample: 'lanczos3-rgb-opaque' },
    parts: [{
      name: 'rectangle',
      from: 'painting:rectangle',
      x: 0,
      y: 0,
      w: 8,
      h: 16,
      opaque_px: 128,
      projected_core_px: 128,
      source_px_taken: 128,
      refused_drift_px: 0,
      merged_px: 0,
      seam_override_px: 0,
    }],
  }));
  put('derived/review/v1/out/parts/rectangle.png', png);
  put('derived/review/v1/out/painting_in_rig.png', png);
  (project.versions as JsonObject[])[0].review_package = {
    files: [
      'out/parts.json',
      'out/painting_in_rig.png',
      'out/parts/rectangle.png',
      ...['rectangle.png', 'skeleton.json', 'skeleton.model.json', 'skeleton.atlas'].map(name => `out/check/build/${name}`),
    ].map(path => ({ path, sha256: jobHash(readFileSync(join(root, 'derived/review/v1', path))) })),
  };
  put('project.json', `${JSON.stringify(project, null, 2)}\n`);
  return { root, project };
}

/**
 * Start a real Review 2.7.0 host bound with an older enumerator version (and optional older readerId),
 * installing the private WriterBinding and project.json review_job exactly as `job open` did before a pin bump.
 */
export async function openLegacyBoundHost(
  root: string,
  overrides: { enumeratorVersion?: string; readerId?: string } = {},
): Promise<{ host: JobOwnerHost; binding: WriterBinding }> {
  const enumeratorVersion = overrides.enumeratorVersion ?? OLD_ENUMERATOR_VERSION;
  const readerId = overrides.readerId ?? 'rig-create/publication-reader/2';
  expect(enumeratorVersion).not.toBe(partsEnumerator.version);

  const host = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, now, async (opts: JobHostOptions) => {
    return await startJobHost({
      ...opts,
      readerId,
      partsEnumerator: {
        version: enumeratorVersion,
        enumerate: partsEnumerator.enumerate,
      },
    });
  });
  hosts.push(host);
  const currentBinding = readWriterBinding(root)!;
  const legacyBinding: WriterBinding = {
    ...currentBinding,
    identity: {
      ...currentBinding.identity,
      readerId,
      enumeratorVersion,
    },
  };
  writePrivateJson(join(root, JOB_BINDING_FILE), legacyBinding, true);
  return { host, binding: readWriterBinding(root)! };
}

export function storedJobActive(stateDir: string, jobId: string): number | null {
  const db = new Database(join(stateDir, 'jobs.sqlite'), sqlite.SQLITE_OPEN_READONLY | sqlite.SQLITE_OPEN_NOFOLLOW);
  try {
    return db.query<{ active: number }, [string]>('SELECT active FROM jobs WHERE job_id=?').get(jobId)?.active ?? null;
  } finally {
    db.close();
  }
}
