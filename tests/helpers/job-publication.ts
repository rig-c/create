import { afterEach } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { JOB_API_V3_SCHEMA, type JobOwnerHost } from '@rig-c/review/job-host';
import { openCreateJob } from '../../src/job-host.ts';
import { enqueuePublication, jobHash, jobHostStateRoot, jobPrivateRoot, readWriterBinding } from '../../src/job-outbox.ts';
import { prepareLiveManifest } from '../../src/job-publication.ts';
import type { JsonObject } from '../../src/templates.ts';

export const roots: string[] = [];

export const hosts: JobOwnerHost[] = [];

export const now = Date.parse('2026-11-08T00:00:00Z');

export function registerCleanup(): void {
  afterEach(() => {
    for (const host of hosts.splice(0)) host.stop();
    for (const root of roots.splice(0)) {
      rmSync(jobPrivateRoot(root), { recursive: true, force: true });
      rmSync(jobHostStateRoot(root), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
}

/** A synthetic setup mesh in place of the fixture's region, and the rig build's config (#679). */
export const chestMesh = { kind: 'mesh', uvs: [0, 0, 1, 0, 1, 1, 0, 1], triangles: [0, 1, 2, 0, 2, 3],
  vertices: { weighted: false, xy: [-4, 16, 4, 16, 4, 0, -4, 0] }, hull: 4, width: 8, height: 16 };

export function setup(build?: { config: JsonObject; mesh?: boolean }): { root: string; project: JsonObject } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-test-')));
  roots.push(root);
  const project: JsonObject = { schema: 'rig-create/project@0', owner: { language: 'en' }, stage: 'interview', stage_values: [],
    interview: {}, plan: { steps: [] }, versions: [{ n: 1, kind: 'rig' }] };
  const put = (path: string, bytes: string | Buffer): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  };
  put('project.json', JSON.stringify(project));
  cpSync(join(import.meta.dir, '../fixtures/rig-registration/build'), join(root, 'derived/review/v1/out/check/build'), { recursive: true });
  const png = readFileSync(join(import.meta.dir, '../fixtures/rig-registration/build/rectangle.png'));
  project.inputs = [{ path: 'derived/review/v1/out/painting_in_rig.png', sha256: jobHash(png), bytes: png.length, origin: 'synthetic original', at: new Date(now).toISOString() }];
  put('derived/review/v1/out/parts.json', JSON.stringify({ rig_size: [8, 16], scale_rig_per_source: 1, ghost_px: {},
    painting_in_rig: { path: 'painting_in_rig.png', sha256: jobHash(png), resample: 'lanczos3-rgb-opaque' },
    parts: [{ name: 'rectangle', from: 'painting:rectangle', x: 0, y: 0, w: 8, h: 16, opaque_px: 128,
      projected_core_px: 128, source_px_taken: 128, refused_drift_px: 0, merged_px: 0, seam_override_px: 0 }] }));
  put('derived/review/v1/out/parts/rectangle.png', png);
  put('derived/review/v1/out/painting_in_rig.png', png);
  if (build?.mesh) {
    const modelPath = 'derived/review/v1/out/check/build/skeleton.model.json';
    const model = JSON.parse(readFileSync(join(root, modelPath), 'utf8')) as JsonObject;
    ((((model.skins as JsonObject[])[0]!.attachments as JsonObject).rectangle as JsonObject).rectangle) = chestMesh;
    put(modelPath, JSON.stringify(model));
  }
  if (build) put('derived/review/v1/config.json', JSON.stringify(build.config));
  (project.versions as JsonObject[])[0].review_package = { files: [...(build ? ['config.json'] : []), 'out/parts.json', 'out/painting_in_rig.png', 'out/parts/rectangle.png',
    ...['rectangle.png', 'skeleton.json', 'skeleton.model.json', 'skeleton.atlas'].map(name => `out/check/build/${name}`)]
    .map(path => ({ path, sha256: jobHash(readFileSync(join(root, 'derived/review/v1', path))) })) };
  put('project.json', JSON.stringify(project));
  return { root, project };
}

export async function bound(build?: Parameters<typeof setup>[0]) {
  const { root, project } = setup(build);
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  const binding = readWriterBinding(root)!;
  const path = prepareLiveManifest(root, project, 1);
  const entry = enqueuePublication(root, binding, { path, selector: { kind: 'rig', version: 1 } });
  return { root, project, host, binding, entry };
}

export function mockedOwnerHost(
  jobId: string,
  origin: string,
  reused: boolean,
  attachment: JobOwnerHost['attachment'],
): JobOwnerHost {
  return {
    session: {
      jobId,
      publicationMode: 'record-and-package',
      apiSchema: JOB_API_V3_SCHEMA,
      status: () => ({ jobId, generation: 0, status: 'active' as const, publication: null, pending: [], cursor: null }),
      hostCredentials: () => ({ agent: 'a'.repeat(64), ui: 'b'.repeat(64) }),
      dispose: () => {},
    } as unknown as JobOwnerHost['session'],
    ports: {
      handleJobApi: async () => Response.json({
        schema: 'rig-review/job-api@2', verb: 'publish', jobId, requestId: 'synthetic-req', generation: 1,
        ok: true, value: { publicationId: 'pub-synthetic-1', generation: 1 },
      }),
      subscribeJob: () => { throw Error('unused'); },
      readPublication: () => { throw Error('unused'); },
      commitUIAct: () => { throw Error('unused'); },
      ackDisplayed: () => { throw Error('unused'); },
      jobLiveness: async () => ({ ok: true as const, value: { active: true, busy: false } }),
    },
    origin,
    ownerUrl: `${origin}/jobs/${jobId}/#cap=${'b'.repeat(64)}`,
    reused,
    attachment,
    stop: () => {},
  };
}

export function generationSetup(): { root: string; project: JsonObject } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-generation-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../../templates/example-chain/checkpoints/3-rig-review'), root, { recursive: true });
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  return { root, project };
}
