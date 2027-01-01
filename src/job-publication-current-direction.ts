import { posix } from 'node:path';
import { lstatSync } from './check-reads.ts';
import { asArray, isObject, publicationObject } from './job-publication-json.ts';
import { CURRENT_DIRECTION_PATH, CURRENT_DIRECTION_SPEC } from './current-direction-contract.ts';
import { REVIEW_REFUSED_JOB_PATH, isPublicationPath, publicationFilePath, type FileSeal } from './job-publication-files.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

interface CameraContract {
  readonly reportSpec: string;
  readonly validateModel: (report: JsonObject, hash: string, path: string, label: string) => void;
}

function currentDirectionSceneReport(camera: CameraContract, recorded: FileSeal & { bytes: Buffer }, modelSha256: string, take: JsonObject): FileSeal | undefined {
  const { path, sha256, bytes } = recorded;
  const label = `project.json.current.direction.files (${path})`;
  const invalid = (): never => refuse('JOB_PUBLICATION_INVALID',
    `${label}: expected a Parts scene report with a supported spec and valid camera track metadata; restore the recorded report or compose and record direction again`);
  const report = publicationObject(bytes, path);
  if (report.spec === 'spine-parts-scene-report/1') return undefined;
  if (report.spec !== camera.reportSpec) return invalid();

  camera.validateModel(report, modelSha256, path, label);
  const tracks = isObject(report.camera) ? report.camera.tracks : undefined;
  if (!isObject(tracks)) return invalid();
  if (!Object.hasOwn(tracks, 'idle')) return undefined;
  const idle = tracks.idle;
  if (!isObject(idle) || typeof idle.duration !== 'number' || !Number.isFinite(idle.duration) || typeof idle.loop !== 'boolean') return invalid();

  const field = take.duration !== idle.duration ? 'duration' : take.loop !== idle.loop ? 'loop' : undefined;
  if (field) refuse('DIRECTION_TAKE_MISMATCH',
    `project.json.current.direction: ${CURRENT_DIRECTION_PATH} take.${field} (${String(take[field])}) differs from ${path} camera.tracks.idle.${field} (${String(idle[field])}); compose again using the cited take, then run rig-create record direction`);
  return { path, sha256 };
}

function currentDirectionModelPages(modelPath: string, bytes: Buffer): string[] {
  const invalid = (): never => refuse('JOB_PUBLICATION_INVALID',
    `project.json.current.direction.files (${modelPath}): expected a compiled rigc-compiled/3 model with literal page paths; rebuild and record direction again`);
  const model = publicationObject(bytes, modelPath);
  if (model.spec !== 'rigc-compiled/3' || !Array.isArray(model.pages)) return invalid();
  return model.pages.map(page => {
    const name = isObject(page) ? page.name : undefined;
    if (typeof name !== 'string' || !name.trim() || REVIEW_REFUSED_JOB_PATH.test(name)
      || /[\x00-\x1f]/.test(name) || name.split('/').some(piece => !piece)) return invalid();
    const path = posix.join(posix.dirname(modelPath), name);
    if (!isPublicationPath(path)) return invalid();
    return path;
  });
}

export function inspectDirectionSource(
  camera: CameraContract, node: JsonObject, modelPath: string, model: Buffer, recordedSceneReport: (FileSeal & { bytes: Buffer }) | undefined,
  seals: ReadonlyMap<string, string>, addSeal: (path: string, sha256: string) => Buffer,
) {
  const label = 'current.direction';
  const bindings = asArray(node.built_from).filter(isObject).filter(entry => entry.path === CURRENT_DIRECTION_PATH);
  const [builtFrom] = bindings;
  if (!builtFrom || typeof builtFrom.sha256 !== 'string') {
    refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: ${CURRENT_DIRECTION_PATH} binding is missing from ${label}.built_from; rerun rig-create record direction`);
  }
  if (bindings.some(entry => entry.sha256 !== builtFrom.sha256)) {
    refuse('JOB_PUBLICATION_INVALID', `project.json.${label}.built_from: conflicting hashes for ${CURRENT_DIRECTION_PATH}; rerun rig-create record direction`);
  }
  const directionBuf = addSeal(CURRENT_DIRECTION_PATH, builtFrom.sha256);
  if (directionBuf.length > 256 * 1024) {
    refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: ${CURRENT_DIRECTION_PATH} exceeds the 256 KiB publication limit; rerun rig-create direction write and record direction`);
  }
  const directionDoc = publicationObject(directionBuf, CURRENT_DIRECTION_PATH);
  const take = directionDoc.take;
  if (directionDoc.schema !== CURRENT_DIRECTION_SPEC
    || !isObject(take)
    || typeof take.duration !== 'number'
    || !Number.isFinite(take.duration)
    || take.duration <= 0
    || typeof take.loop !== 'boolean') {
    refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: ${CURRENT_DIRECTION_PATH} must be a ${CURRENT_DIRECTION_SPEC} spec with take.duration > 0 and boolean take.loop; rerun rig-create direction write and record direction`);
  }
  const sceneReport = recordedSceneReport && currentDirectionSceneReport(camera, recordedSceneReport, seals.get(modelPath)!, take);
  const paths = new Set([modelPath, CURRENT_DIRECTION_PATH]);
  for (const path of currentDirectionModelPages(modelPath, model)) {
    if (!seals.has(path)) {
      refuse('JOB_PUBLICATION_INVALID', `project.json.current.direction.files: ${path} is missing from the recorded model pages; rebuild and record direction again`);
    }
    paths.add(path);
  }
  if (sceneReport) paths.add(sceneReport.path);
  return { paths, sceneReport, direction: CURRENT_DIRECTION_PATH };
}

// Review's documented retained-source limits (docs/REVIEW_PACKAGE.md). Review
// can add interview and discovered package files to the known direction inputs.
const REVIEW_SOURCE_MAX_BYTES = 256 * 1024 * 1024;
const REVIEW_SOURCE_MAX_FILE_BYTES = 64 * 1024 * 1024;
const REVIEW_SOURCE_MAX_FILES = 4096;

export function assertCurrentDirectionSourceLimit(root: string, paths: ReadonlySet<string>, manifestPath: string, manifestBytes: number, recordBytes: number): void {
  if (!Number.isSafeInteger(recordBytes) || recordBytes < 0) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json.current.direction: supply the recorded byte count of project.json before checking publication limits');
  }
  const files = new Map<string, number>([[manifestPath, manifestBytes], ['project.json', recordBytes]]);
  for (const path of paths) {
    if (!files.has(path)) files.set(path, lstatSync(publicationFilePath(root, path)).size);
  }
  const overLimit = (detail: string, folder: string): never => refuse('JOB_PUBLICATION_SOURCE_LIMIT',
    `project.json.current.direction: ${detail} (folder ${folder}); reduce the published source in that folder and retry rig-create job open --current direction`);
  const folders = new Map<string, { files: number; bytes: number }>();
  let total = 0;
  for (const [path, size] of files) {
    const folder = posix.dirname(path);
    if (size > REVIEW_SOURCE_MAX_FILE_BYTES) {
      overLimit(`${path} has ${size} bytes, exceeding Review's ${REVIEW_SOURCE_MAX_FILE_BYTES}-byte file limit`, folder);
    }
    const stats = folders.get(folder) ?? { files: 0, bytes: 0 };
    stats.files += 1;
    stats.bytes += size;
    folders.set(folder, stats);
    total += size;
  }
  if (files.size > REVIEW_SOURCE_MAX_FILES) {
    const [folder, stats] = [...folders].sort(([, a], [, b]) => b.files - a.files)[0]!;
    overLimit(`at least ${files.size} retained files exceed Review's ${REVIEW_SOURCE_MAX_FILES}-file limit; ${folder} has the most files (${stats.files})`, folder);
  }
  if (total > REVIEW_SOURCE_MAX_BYTES) {
    const [folder, stats] = [...folders].sort(([, a], [, b]) => b.bytes - a.bytes)[0]!;
    overLimit(`at least ${total} retained bytes exceed Review's ${REVIEW_SOURCE_MAX_BYTES}-byte limit; ${folder} carries the most bytes (${stats.bytes})`, folder);
  }
}
