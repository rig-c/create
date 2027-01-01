import { dirname, join, relative, resolve } from 'node:path';
import { partsFileReferences } from '@rig-c/parts/src/parts.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';
import { publicationFile } from './job-publication-files.ts';
import { publicationPartIds } from './job-publication-inventory.ts';
import { isObject } from './job-publication-json.ts';

/** Verify the retained package and the producer inventory of its declared images. */
export function numberedPackage(root: string, rig: number, rigVersion: JsonObject | undefined,
  jobHash: (bytes: Buffer) => string, reviewPackageIdentity: typeof import('./job-publication-identity.ts').reviewPackageIdentity,
) {
  const packageRecord = rigVersion?.review_package;
  if (!isObject(packageRecord) || !Array.isArray(packageRecord.files)) refuse('JOB_PUBLICATION_INVALID', `versions[v${rig}].review_package: retained package identity is missing; restore the recorded package before reconciling`);
  const packageFiles = packageRecord.files;
  const files = packageFiles.map(raw => {
    if (!isObject(raw) || typeof raw.path !== 'string' || typeof raw.sha256 !== 'string') {
      refuse('JOB_PUBLICATION_INVALID', `versions[v${rig}].review_package.files: restore each recorded path and sha256`);
    }
    const identity = reviewPackageIdentity(rig, raw);
    const { path } = identity;
    if (jobHash(publicationFile(root, path)) !== identity.sha256) {
      refuse('JOB_PUBLICATION_INVALID', `versions[v${rig}].review_package: ${path} differs from its recorded hash; restore the retained bytes before reconciling`);
    }
    return { path, sha256: raw.sha256 };
  });
  // The package records its producer root. Its copied layout historically omits
  // sibling painting/mask PNGs, which the official enumerator still references.
  if (packageRecord.from !== undefined && typeof packageRecord.from !== 'string') {
    refuse('JOB_PUBLICATION_INVALID', `versions[v${rig}].review_package.from: restore the recorded producer path`);
  }
  const partsRoot = typeof packageRecord.from === 'string' ? packageRecord.from : `derived/review/v${rig}/out`;
  const manifestPath = `${partsRoot}/parts.json`;
  const manifest = publicationFile(root, manifestPath);
  const retainedManifest = packageFiles.find(raw => (raw as JsonObject).path === 'out/parts.json') as JsonObject | undefined;
  if (retainedManifest?.sha256 !== jobHash(manifest)) refuse('JOB_PUBLICATION_INVALID', `versions[v${rig}].review_package.from: parts manifest differs from the retained package; restore the declared producer bytes`);
  const partIds = publicationPartIds(manifest, manifestPath);
  const directory = dirname(join(root, manifestPath));
  let references: ReturnType<typeof partsFileReferences>;
  try { references = partsFileReferences(directory); }
  catch { refuse('JOB_PUBLICATION_INVALID', `versions[v${rig}].review_package.from: official Parts enumeration refused the manifest; restore the retained producer report before reconciling`); }
  const images = references.map(row => {
    const sha256 = jobHash(publicationFile(root, relative(root, resolve(directory, row.path)).split('\\').join('/')));
    const retained = packageFiles.find(raw => (raw as JsonObject).path === `out/${row.path}`) as JsonObject | undefined;
    if (retained && retained.sha256 !== sha256) refuse('JOB_PUBLICATION_INVALID', `versions[v${rig}].review_package.from: ${row.path} differs from its recorded package hash; restore the declared producer bytes`);
    return { ...row, sha256 };
  });
  return { files, packageFiles, partIds, manifest: { path: manifestPath, sha256: jobHash(manifest) }, images };
}
