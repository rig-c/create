import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { lstatSync } from './check-reads.ts';
import { dirname, join, relative, resolve } from 'node:path';
import type { JobPublishedContext } from '@rig-c/review/job-host';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';
import { publicationFile, type FileSeal } from './job-publication-files.ts';
import { publicationPartIds, publicationSteps } from './job-publication-inventory.ts';
import { asArray, isObject, publicationObject } from './job-publication-json.ts';

type Hash = (bytes: string | Buffer) => string;

export function draftInventory(
  root: string, project: JsonObject, draft: JsonObject, id: string, painting: FileSeal,
  partsEnumerator: typeof import('./job-publication-identity.ts').partsEnumerator, jobHash: Hash,
): JobPublishedContext {
  const parts = draft.parts;
  if (!isObject(parts) || typeof parts.path !== 'string' || !Array.isArray(parts.files) || !Array.isArray(draft.files)
    || (draft.config_inputs !== undefined && !Array.isArray(draft.config_inputs))) {
    refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: restore the recorded parts path and file inventories`);
  }
  const identities = [draft.config, ...asArray(draft.config_inputs), ...parts.files, ...draft.files];
  const files = identities.map(identity => {
    if (!isObject(identity) || typeof identity.path !== 'string' || typeof identity.sha256 !== 'string') {
      refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: restore a literal path and sha256 for every retained file`);
    }
    const { path, sha256 } = identity;
    if (jobHash(publicationFile(root, path)) !== sha256) refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: ${path} differs from its retained hash; restore the draft or record a new id`);
    return { path, sha256 };
  });
  if (!files.some(file => file.path === painting.path)) files.push(painting);
  const manifestPath = `${parts.path}/parts.json`;
  if (!parts.files.some(row => isObject(row) && row.path === manifestPath)) {
    refuse('JOB_PUBLICATION_INVALID', `drafts[${id}].parts.files: restore the recorded binding for ${manifestPath}`);
  }
  const manifest = publicationFile(root, manifestPath);
  const partIds = publicationPartIds(manifest, manifestPath);
  const directory = dirname(join(root, manifestPath));
  const images = partsEnumerator.enumerate(directory).map(row => ({ ...row,
    sha256: jobHash(publicationFile(root, relative(root, resolve(directory, row.path)).split('\\').join('/'))) }));
  return { selector: { kind: 'draft', id }, plan: project.plan ? { steps: publicationSteps(project) } : null,
    parts: { enumeratorVersion: partsEnumerator.version, manifest: { path: manifestPath, sha256: jobHash(manifest) }, images },
    subjects: [],
    partIds, files };
}

export function renderDraftManifest(
  root: string, draft: JsonObject, id: string, parts: NonNullable<JobPublishedContext['parts']>,
  source: string, identity: { id: string; path: string }, jobHash: Hash,
) {
  if (!Array.isArray(draft.files)
    || !isObject(draft.config) || typeof draft.config.path !== 'string'
    || !isObject(draft.parts) || typeof draft.parts.path !== 'string') {
    refuse('JOB_PUBLICATION_INVALID', 'project.json.drafts: restore the config, parts path and output file inventory');
  }
  const files = Array.from(draft.files, file => {
    if (!isObject(file) || typeof file.path !== 'string') {
      refuse('JOB_PUBLICATION_INVALID', 'project.json.drafts: restore the recorded output paths before publishing');
    }
    return { path: file.path };
  });
  const models = files.filter(file => file.path.endsWith('/skeleton.model.json'));
  if (models.length > 1) refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: multiple compiled models are ambiguous; retain one draft output`);
  const revision = jobHash(`${JSON.stringify(draft, null, 2)}\n`);
  const legacyManifest = { schema: 'rig-review/1', id: identity.id, revision, title: `draft ${id}`,
    ...(models.length ? { model: models[0].path } : {}),
    references: parts.images.map((image, index) => ({ id: `image-${index}`, label: `${image.role} ${image.path}`, type: 'image',
      path: relative(root, resolve(root, dirname(parts.manifest.path), image.path)).split('\\').join('/') })),
    animations: [], checkpoints: [], authoring: files.filter(file => /\/(rig|motion|mesh_report)\.json$/.test(file.path))
      .map(file => ({ label: file.path.split('/').at(-1), path: file.path })) };
  const producer = { config: draft.config.path, parts: draft.parts.path, source };
  const panels = { schema: 'rig-review/panels@1', left: ['parts.list'], stage: ['parts.canvas'], toolbar: ['parts.layers'], side: ['parts.issues', 'act.submit'] };
  const manifest = { ...legacyManifest, producer, panels };
  return { identity, legacyManifest, panels, bytes: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) };
}

export function matchesLegacyDraftManifest(existing: Buffer, { legacyManifest, panels }: ReturnType<typeof renderDraftManifest>): boolean {
  const legacyPanelsBytes = Buffer.from(`${JSON.stringify({ ...legacyManifest, panels }, null, 2)}\n`);
  const legacyBytes = Buffer.from(`${JSON.stringify(legacyManifest, null, 2)}\n`);
  return existing.equals(legacyPanelsBytes) || existing.equals(legacyBytes);
}

export function writeDraftManifest(
  root: string, project: JsonObject, id: string, rigging: boolean, manifest: ReturnType<typeof renderDraftManifest>,
  jobHash: Hash, isPending: (revision: string) => boolean,
): string {
  const { identity: { path }, bytes } = manifest;
  if (lstatSync(join(root, path), { throwIfNoEntry: false })) {
    const existing = publicationFile(root, path);
    if (!existing.equals(bytes)) {
      let orphaned = false;
      try {
        const prior = publicationObject(existing, path);
        const revisions = asArray(project.drafts).filter(isObject).map(item => jobHash(`${JSON.stringify(item, null, 2)}\n`));
        orphaned = prior.schema === 'rig-review/1' && prior.id === manifest.identity.id
          && typeof prior.revision === 'string' && /^[a-f0-9]{64}$/.test(prior.revision)
          && !revisions.includes(prior.revision)
          && !isPending(prior.revision);
      } catch { /* An unreadable manifest is never evidence of an orphaned revision. */ }
      if (!orphaned && (rigging || !matchesLegacyDraftManifest(existing, manifest))) {
        refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: retained publication manifest differs; restore it before reconciling, or run rig-create job close --retire-refused to retire a refused publication`);
      }
      const target = join(root, path);
      const tmp = `${target}.${process.pid}-${crypto.randomUUID()}.tmp`;
      try {
        writeFileSync(tmp, bytes, { flag: 'wx' });
        renameSync(tmp, target);
      } finally {
        rmSync(tmp, { force: true });
      }
    }
  } else writeFileSync(join(root, path), bytes, { flag: 'wx' });
  return path;
}
