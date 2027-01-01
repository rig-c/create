import { join } from 'node:path';
import { existsSync } from './check-reads.ts';
import { COLLECTION_BINDING_SPEC, isLiveMemberRoot, isValidCollectionBindingPath, projectUsesCollection, verifyCollectionBinding } from './collection-binding-reader.ts';
import { asArray, isObject } from './job-publication-json.ts';
import { publicationFile } from './job-publication-files.ts';
import { refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';

/** Each list is unique. Different parts of the closure can cite the same sealed file. */
export function recordClosure(root: string, project: JsonObject, readers: {
  jobHash: (bytes: Buffer) => string;
  optionContextFiles: (context: JsonObject) => Json[];
  reviewPackageIdentity: (version: number, row: JsonObject) => JsonObject;
}) {
  const { jobHash, optionContextFiles, reviewPackageIdentity } = readers;
  const seals = new Map<string, string>();
  const seal = (raw: Json): { path: string; sha256: string } => {
    if (!isObject(raw) || typeof raw.path !== 'string' || typeof raw.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(raw.sha256)) refuse('JOB_PUBLICATION_INVALID', 'project.json: retained file identity is malformed; restore its literal path and sha256');
    const { path, sha256 } = raw;
    if (seals.has(path) && seals.get(path) !== sha256) refuse('JOB_PUBLICATION_INVALID', `project.json: ${path} has conflicting hashes; restore one immutable identity`);
    if (jobHash(publicationFile(root, path)) !== sha256) refuse('JOB_PUBLICATION_INVALID', `project.json: ${path} differs from its retained bytes; restore its sealed bytes`);
    seals.set(path, sha256);
    return { path, sha256 };
  };
  const list = (raw: Json | undefined): { path: string; sha256: string }[] => {
    if (!Array.isArray(raw)) refuse('JOB_PUBLICATION_INVALID', 'project.json: retained file list is missing; restore its declared identities');
    const paths = new Set<string>();
    return raw.map(value => {
      const identity = seal(value);
      if (paths.has(identity.path)) refuse('JOB_PUBLICATION_INVALID', `project.json: ${identity.path} is declared twice in one list; retain a single declaration`);
      paths.add(identity.path);
      return identity;
    });
  };
  const sealContext = (context: JsonObject): void => {
    if (context.kind === 'inputs') list(context.files);
    if (isObject(context.parts)) list(context.parts.files);
    for (const binding of optionContextFiles(context)) seal(binding);
    if (context.kind !== 'rig') return;
    const rig = asArray(project.versions).filter(isObject).find(version => version.n === context.rig_version);
    if (!rig || typeof rig.n !== 'number' || !isObject(rig.review_package)) return;
    const version = rig.n;
    const buildFiles = asArray(rig.review_package.files).filter(isObject)
      .filter(row => typeof row.path === 'string' && row.path.startsWith('out/check/build/'));
    list(buildFiles.map(row => reviewPackageIdentity(version, row)));
  };

  return { seal, list, sealContext, files: () => [...seals]
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, sha256]) => ({ path, sha256 })) };
}

/** Inventory verifies the member before loading Parts. Replay verifies the sealed copy. */
export function recordCollectionBinding(root: string, project: JsonObject, phase: 'inventory' | 'retained') {
  const needsCollectionBinding = isLiveMemberRoot(root) || project.collection_binding !== undefined || projectUsesCollection(project);
  let verifiedCollection: JsonObject | null = null;
  if (phase === 'inventory' && needsCollectionBinding) {
    const verified = verifyCollectionBinding(root, project, { requireBindingWhenExternal: true });
    if (!verified.valid) {
      refuse(
        'JOB_RECORD_COLLECTION_EXTERNAL',
        verified.finding?.message ??
          "project.json: a member record's inherited answers depend on ../../collection.json, which the project-relative closure cannot seal; bind ../../collection.json with rig-create collection-binding <member dir>",
      );
    }
    verifiedCollection = verified.boundCollection;
  }
  return (seal: (binding: JsonObject) => void): JsonObject | null => {
    if (project.collection_binding !== undefined) {
      if (
        !isObject(project.collection_binding) ||
        project.collection_binding.spec !== COLLECTION_BINDING_SPEC ||
        typeof project.collection_binding.path !== 'string' ||
        !isValidCollectionBindingPath(project.collection_binding.path) ||
        typeof project.collection_binding.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(project.collection_binding.sha256) ||
        typeof project.collection_binding.collection_sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(project.collection_binding.collection_sha256)
      ) {
        refuse('JOB_PUBLICATION_INVALID', 'project.json: retained collection_binding identity is malformed; restore its path, sha256, spec, and collection_sha256');
      }
      if (phase === 'inventory' || existsSync(join(root, project.collection_binding.path))) {
        seal({ path: project.collection_binding.path, sha256: project.collection_binding.sha256 });
        if (phase === 'retained') {
          const verified = verifyCollectionBinding(root, project, { requireBindingWhenExternal: true });
          if (!verified.valid) {
            refuse(
              isLiveMemberRoot(root) ? 'JOB_RECORD_COLLECTION_EXTERNAL' : 'JOB_PUBLICATION_INVALID',
              verified.finding?.message ?? 'project.json: retained collection_binding is invalid',
            );
          }
          verifiedCollection = verified.boundCollection;
        }
      }
    } else if (phase === 'retained' && needsCollectionBinding) {
      refuse(
        'JOB_RECORD_COLLECTION_EXTERNAL',
        "project.json: a member record's inherited answers depend on ../../collection.json, which the project-relative closure cannot seal without collection_binding",
      );
    }
    return verifiedCollection;
  };
}
