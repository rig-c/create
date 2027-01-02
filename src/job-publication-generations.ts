import { isDeepStrictEqual } from 'node:util';
import { asArray, isObject, type Finding } from './check-context.ts';
import { jobHash } from './job-outbox.ts';
import { Refusal, refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';
import { publicationFile } from './job-publication-files.ts';
import { originalPaintingReference } from './job-publication-painting.ts';

/** Optional, append-only legacy-to-painting upgrade. Absent history retains the old contract. */
export function liveManifestPath(root: string, project: JsonObject, n: number, identity?: { readonly id: string; readonly revision: string }): string {
  const version = asArray(project.versions).filter(isObject).find(v => v.n === n);
  const history = version?.publication_generations;
  const legacy = `review-live-v${n}.json`;
  if (history === undefined) return legacy;
  const fail = (): never => refuse('PUBLICATION_GENERATION_INVALID', `versions[v${n}].publication_generations: broken generation chain; restore the immutable predecessor, manifest hashes, timestamp and reason`);
  if ((version?.kind !== 'rig' && version?.kind !== 'post') || !Array.isArray(history) || history.length !== 1) return fail();
  const entry = history[0];
  if (!isObject(entry) || entry.generation !== 2 || !isObject(entry.supersedes) || !isObject(entry.manifest) ||
      entry.supersedes.generation !== 1 || entry.supersedes.path !== legacy || entry.manifest.path !== `review-live-v${n}-g2.json` ||
      typeof entry.at !== 'string' || !Number.isFinite(Date.parse(entry.at)) || new Date(entry.at).toISOString() !== entry.at || typeof entry.reason !== 'string' || !entry.reason.trim()) return fail();
  let selected = entry.manifest.path;
  try {
    const old = publicationFile(root, legacy), bytes = publicationFile(root, entry.manifest.path);
    if (jobHash(old) !== entry.supersedes.sha256 || jobHash(bytes) !== entry.manifest.sha256) return fail();
    const previous = JSON.parse(old.toString('utf8'));
    const current = JSON.parse(bytes.toString('utf8'));
    if (version.kind === 'post') {
      const directionPath = `evidence/direction/v${n}.json`;
      const directionBytes = publicationFile(root, directionPath);
      const binding = isObject(version.provenance) ? version.provenance.direction : undefined;
      if (!isObject(binding) || binding.path !== directionPath || binding.sha256 !== jobHash(directionBytes)) return fail();
      const direction = JSON.parse(directionBytes.toString('utf8')) as JsonObject;
      const scene = direction.scene;
      if (direction.schema !== 'rig-create/direction@2' || !isObject(scene) || typeof scene.path !== 'string' ||
          !asArray(project.scenes).filter(isObject).some(value => value.n === scene.n && value.path === scene.path && value.sha256 === scene.sha256) ||
          jobHash(publicationFile(root, scene.path)) !== scene.sha256) return fail();
      if (previous.schema !== 'rig-review/1' || previous.id !== `create-v${n}` || previous.revision !== `v${n}` ||
          previous.model !== `derived/review/v${String(version.rig_version)}/out/check/build/skeleton.model.json` ||
          previous.direction !== directionPath || previous.scene !== undefined || !Array.isArray(previous.references) ||
          !isDeepStrictEqual(current, { ...previous, revision: `v${n}-g2`, scene: scene.path })) return fail();
      return identity && previous.id === identity.id && previous.revision === identity.revision ? legacy : selected;
    }
    if (previous.schema !== 'rig-review/1' || previous.model !== `derived/review/v${n}/out/check/build/skeleton.model.json` || previous.id !== `create-v${n}` || previous.revision !== `v${n}`) return fail();
    if (!Array.isArray(previous.references) || previous.references.length !== 0 ||
        !isDeepStrictEqual(current, { ...previous, revision: `v${n}-g2`, references: [originalPaintingReference(root, project, n)] })) return fail();
    if (identity && previous.id === identity.id && previous.revision === identity.revision) selected = legacy;
  } catch { return fail(); }
  return selected;
}

export function checkPublicationGenerations(root: string, project: JsonObject, refusals: Finding[]): void {
  for (const version of asArray(project.versions).filter(isObject)) {
    if (version.publication_generations === undefined) continue;
    try { liveManifestPath(root, project, Number(version.n)); }
    catch (error) {
      if (!(error instanceof Refusal)) throw error;
      refusals.push({ code: error.code, path: `versions[v${String(version.n)}].publication_generations`, message: error.message });
    }
  }
}
