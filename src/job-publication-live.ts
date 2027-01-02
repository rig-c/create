import { checkInputs } from './inputs.ts';
import { writeFileSync } from 'node:fs';
import { existsSync } from './check-reads.ts';
import { join } from 'node:path';
import { DIRECTION_COMPOSE_SPEC, composeInventory } from './direction-compose.ts';
import { readDirection } from './direction.ts';
import { asArray, isObject, type Finding } from './check-context.ts';
import { jobHash, type NumberedPublicationSelector } from './job-outbox.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';
import { assertPublicationPath, publicationFile } from './job-publication-files.ts';
import { originalPaintingReference, sourcePaintingIndex, publishedSourcePainting } from './job-publication-painting.ts';
import { liveManifestPath } from './job-publication-generations.ts';

export function composedPublishedBuildFiles(root: string, project: JsonObject, n: number): { doc: JsonObject; files: { path: string; sha256: string }[] } {
  const buildPrefix = `outputs/v${n}/compose/check/build/`;
  const version = asArray(project.versions).filter(isObject).find(v => v.n === n && v.kind === 'post');
  for (const row of asArray(version?.outputs).filter(isObject)) {
    if (typeof row.path === 'string' && row.path.startsWith(buildPrefix)) assertPublicationPath(row.path);
  }
  const doc = readDirection(root, project, n);
  const prefix = `${String((doc.compose as JsonObject).out)}/check/build/`;
  const files = composeInventory(project, doc)
    .filter(row => String(row.path).startsWith(prefix))
    .map(row => {
      const path = String(row.path);
      const sha256 = String(row.sha256);
      if (jobHash(publicationFile(root, path)) !== sha256) {
        refuse('JOB_PUBLICATION_INVALID', `versions[v${n}].outputs: ${path} differs from its recorded hash; restore the retained bytes before publishing`);
      }
      return { path, sha256 };
    });
  return { doc, files };
}

/** Inspect a numbered post and validate the independent compose closure when present. */
export function inspectNumberedPostPublication(root: string, project: JsonObject, n: number) {
  const directionPath = `evidence/direction/v${n}.json`;
  let direction: JsonObject | undefined;
  try { direction = JSON.parse(publicationFile(root, directionPath).toString('utf8')) as JsonObject; } catch { /* Legacy posts may lack a direction document. */ }
  const composed = direction?.schema === DIRECTION_COMPOSE_SPEC
    ? composedPublishedBuildFiles(root, project, n) : undefined;
  return { directionPath, direction, composed };
}

export function publicationSelector(project: JsonObject, n: number): NumberedPublicationSelector {
  const version = (project.versions as JsonObject[]).find(version => version.n === n);
  if (!version) refuse('JOB_PUBLICATION_INVALID', `versions[v${n}]: result version is missing; restore the recorded version`);
  return version.kind === 'post'
    ? { kind: 'post', version: n, rigVersion: Number(version.rig_version) }
    : { kind: 'rig', version: n };
}

/** Validate the same retained scene and plate identities for every publication writer and reader. */
export function sealedScene(root: string, project: JsonObject, directionPath: string, direction: JsonObject | undefined): {
  path: string; sha256: string; plates: { path: string; sha256: string }[];
} | undefined {
  if (direction?.schema !== 'rig-create/direction@2') return undefined;
  const reference = direction.scene;
  if (!isObject(reference) || typeof reference.path !== 'string' || typeof reference.sha256 !== 'string') refuse('JOB_PUBLICATION_SCENE_MISSING', `${directionPath}: direction.scene is missing; restore its committed scene reference before publishing`);
  const entry = asArray(project.scenes).filter(isObject).find(value => value.n === reference.n && value.path === reference.path && value.sha256 === reference.sha256);
  if (!entry || reference.path !== `evidence/scene/s${String(reference.n)}.json`) refuse('JOB_PUBLICATION_SCENE_CHANGED', `${directionPath}: direction.scene differs from project.scenes; restore the committed scene reference before publishing`);
  let bytes: Buffer;
  try { bytes = publicationFile(root, reference.path); }
  catch { refuse('JOB_PUBLICATION_SCENE_MISSING', `${reference.path}: scene is missing or unreadable; restore its retained bytes before publishing`); }
  if (jobHash(bytes) !== reference.sha256) refuse('JOB_PUBLICATION_SCENE_CHANGED', `${reference.path}: scene hash moved; restore its retained bytes before publishing`);
  let doc: JsonObject;
  try { doc = JSON.parse(bytes.toString('utf8')) as JsonObject; }
  catch { refuse('JOB_PUBLICATION_SCENE_CHANGED', `${reference.path}: scene is not JSON; restore its retained bytes before publishing`); }
  if (!isObject(doc) || doc.schema !== 'rig-create/scene@1' || doc.n !== reference.n || !Array.isArray(doc.plates) || !doc.plates.length) refuse('JOB_PUBLICATION_SCENE_CHANGED', `${reference.path}: scene identity or plates differ; restore the committed scene before publishing`);
  const plates: { path: string; sha256: string }[] = [];
  for (const plate of doc.plates) {
    if (!isObject(plate) || typeof plate.path !== 'string' || typeof plate.sha256 !== 'string') refuse('JOB_PUBLICATION_PLATE_MISSING', `${reference.path}: plate identity is missing; restore every retained plate before publishing`);
    let plateBytes: Buffer;
    try { plateBytes = publicationFile(root, plate.path); }
    catch { refuse('JOB_PUBLICATION_PLATE_MISSING', `${reference.path}: ${plate.path} is missing or unreadable; restore the retained plate before publishing`); }
    if (jobHash(plateBytes) !== plate.sha256) refuse('JOB_PUBLICATION_PLATE_CHANGED', `${reference.path}: ${plate.path} hash moved; restore the retained plate bytes before publishing`);
    plates.push({ path: plate.path, sha256: plate.sha256 });
  }
  return { path: reference.path, sha256: reference.sha256, plates };
}

/** Validate the retained registration.idle frame record for a rig publication writer and reader. */
export function sealedIdleFrames(root: string, project: JsonObject, n: number): { path: string; sha256: string } | undefined {
  const version = asArray(project.versions).filter(isObject).find(v => v.n === n);
  if (version?.kind !== 'rig') return undefined;
  const idle = isObject(version.registration) ? version.registration.idle : undefined;
  if (idle === undefined) return undefined;
  const recordPath = `versions[v${n}].registration.idle`;
  if (!isObject(idle) || typeof idle.path !== 'string' || typeof idle.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(idle.sha256)) {
    refuse('JOB_PUBLICATION_FRAMES_CHANGED', `${recordPath}: idle frames binding is malformed; restore the recorded {path, sha256} binding and retained frames.json bytes before publishing`);
  }
  assertPublicationPath(idle.path);
  let bytes: Buffer;
  try { bytes = publicationFile(root, idle.path); }
  catch { refuse('JOB_PUBLICATION_FRAMES_CHANGED', `${recordPath}: ${idle.path} is missing or unreadable; restore the retained frames.json bytes before publishing`); }
  if (jobHash(bytes) !== idle.sha256) {
    refuse('JOB_PUBLICATION_FRAMES_CHANGED', `${recordPath}: ${idle.path} differs from its recorded sha256; restore the retained frames.json bytes before publishing`);
  }
  return { path: idle.path, sha256: idle.sha256 };
}

/** A manifest over the existing frozen model/direction, with project-relative paths.
 * Source documents and compiled producer output remain byte-identical.
 */
export function prepareLiveManifest(root: string, project: JsonObject, n: number, warnings: Finding[] = []): string {
  const selected = liveManifestPath(root, project, n);
  if (selected !== `review-live-v${n}.json`) return selected;
  const selector = publicationSelector(project, n);
  const rig = selector.kind === 'post' ? selector.rigVersion : n;
  let model = `derived/review/v${rig}/out/check/build/skeleton.model.json`;
  const frames = selector.kind === 'rig' ? sealedIdleFrames(root, project, n)?.path : undefined;
  let scene: string | undefined;
  let composed = false;
  if (selector.kind === 'post') {
    const { directionPath, direction, composed: compose } = inspectNumberedPostPublication(root, project, n);
    if (compose) {
      composed = true;
      model = String((compose.doc.model as JsonObject).path);
    }
    scene = sealedScene(root, project, directionPath, direction)?.path;
  }
  publicationFile(root, model);
  const legacyManifest = {
    schema: 'rig-review/1', id: `create-v${n}`, revision: `v${n}`,
    title: selector.kind === 'post' ? `post v${n} (rig v${rig})` : `rig v${n}`,
    model, ...(selector.kind === 'post' ? { direction: `evidence/direction/v${n}.json` } : {}),
    references: [], animations: [], checkpoints: [], authoring: [],
  };
  const path = `review-live-v${n}.json`;
  const existing = existsSync(join(root, path)) ? publicationFile(root, path) : undefined;
  // Reopening an exact old publication preserves both its bytes and its identity.
  const legacyBytes = Buffer.from(`${JSON.stringify(legacyManifest, null, 2)}\n`);
  const currentManifest = { ...legacyManifest, ...(frames ? { frames } : {}), ...(scene ? { scene } : {}) };
  const currentBytes = frames || scene ? Buffer.from(`${JSON.stringify(currentManifest, null, 2)}\n`) : legacyBytes;
  if (existing?.equals(legacyBytes) || existing?.equals(currentBytes)) return path;
  if (composed) {
    if (existing) refuse('JOB_PUBLICATION_INVALID', `versions[v${n}]: ${path} already differs; restore the composed manifest`);
    writeFileSync(join(root, path), legacyBytes, { flag: 'wx' });
    return path;
  }
  // init permits projects without an original; publication did not require one.
  if (project.inputs === undefined || (Array.isArray(project.inputs) && project.inputs.length === 0)) {
    if (existing) refuse('JOB_PUBLICATION_INVALID', `versions[v${n}]: ${path} already differs; preserve it and restore the writer-generated manifest`);
    writeFileSync(join(root, path), currentBytes, { flag: 'wx' });
    return path;
  }
  try { publishedSourcePainting(root, project, `versions[v${n}]`); }
  catch (error) {
    const findings = { dir: root, project, refusals: [] as Finding[], warnings: [] as Finding[] };
    checkInputs(findings);
    const legacy = findings.warnings.find(finding => finding.code === 'INPUT_WRITER_MISSING' && finding.path === `inputs[${sourcePaintingIndex(project, `versions[v${n}]`)}]`);
    if (!legacy) throw error;
    if (existing) refuse('JOB_PUBLICATION_INVALID', `versions[v${n}]: ${path} already differs; preserve it and restore the writer-generated manifest`);
    warnings.push(legacy);
    writeFileSync(join(root, path), currentBytes, { flag: 'wx' });
    return path;
  }
  const reference = originalPaintingReference(root, project, n);
  const manifest = { ...currentManifest, references: [reference] };
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  if (existing) {
    const previous = Buffer.from(`${JSON.stringify({ ...legacyManifest, references: [reference] }, null, 2)}\n`);
    if (!existing.equals(bytes) && !existing.equals(previous)) refuse('JOB_PUBLICATION_INVALID', `versions[v${n}]: ${path} already differs; preserve it and restore the writer-generated manifest`);
  } else writeFileSync(join(root, path), bytes, { flag: 'wx' });
  return path;
}
