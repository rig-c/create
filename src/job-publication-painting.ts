import { pngDimensions } from './scene-plates.ts';
import { isObject } from './check-context.ts';
import { jobHash } from './job-outbox.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';
import { publicationFile } from './job-publication-files.ts';

export function originalPaintingReference(root: string, project: JsonObject, n: number) {
  const painting = publishedSourcePainting(root, project, `versions[v${n}]`);
  let size: { width?: number; height?: number } = {};
  if (/\.png$/i.test(painting.path)) {
    try { size = pngDimensions(publicationFile(root, painting.path), painting.path); }
    catch { refuse('JOB_PUBLICATION_INVALID', `versions[v${n}]: ${painting.path} needs a valid PNG header; restore the recorded original painting before publishing`); }
  }
  return { id: 'original-painting', label: 'Original painting', type: 'image', path: painting.path, ...size };
}

/**
 * The input that holds the source painting: the one `project.painting` declares, or `inputs[0]` when nothing is
 * declared, so records made before the declaration existed publish unchanged. A declaration that names no
 * registered input refuses rather than falling back to position.
 */
export function sourcePaintingIndex(project: JsonObject, label: string): number {
  if (project.painting === undefined) return 0;
  const inputs = Array.isArray(project.inputs) ? project.inputs : [];
  const index = typeof project.painting === 'string' ? inputs.findIndex(input => isObject(input) && input.path === project.painting) : -1;
  if (index < 0) refuse('JOB_PUBLICATION_INVALID', `${label}: painting must name a registered input; restore the declaration written by init --painting, input add --painting or input painting before publishing`);
  return index;
}

export function publishedSourcePainting(root: string, project: JsonObject, label: string): { path: string; sha256: string } {
  const inputs = Array.isArray(project.inputs) ? project.inputs : [];
  const index = sourcePaintingIndex(project, label);
  const first = inputs[index];
  if (
    !isObject(first) ||
    typeof first.path !== 'string' ||
    !first.path.trim() ||
    first.path === 'project.json' ||
    first.path === '.input.lock' ||
    typeof first.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(first.sha256) ||
    (first.bytes !== undefined && (typeof first.bytes !== 'number' || !Number.isSafeInteger(first.bytes) || first.bytes < 0))
  ) {
    refuse('JOB_PUBLICATION_INVALID', `${label}: inputs[${index}] must record the original painting {path, sha256}; restore the declared inputs[${index}] entry in project.json before publishing`);
  }
  const path = first.path;
  const sha256 = first.sha256;
  const bytes = publicationFile(root, path);
  if (jobHash(bytes) !== sha256 || (typeof first.bytes === 'number' && bytes.length !== first.bytes)) {
    refuse('JOB_PUBLICATION_INVALID', `${label}: inputs[${index}] (${path}) differs from its registered sha256; restore the original painting bytes before publishing`);
  }
  return { path, sha256 };
}
