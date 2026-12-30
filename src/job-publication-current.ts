import { checkInputs } from './inputs.ts';
import { pngDimensions } from './scene.ts';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { existsSync, lstatSync, realpathSync } from './check-reads.ts';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { partsFileReferences } from '@rig-c/parts/src/parts.ts';
import * as reviewJobHost from '@rig-c/review/job-host';
import { type JobPublishedContext, type JobSelector } from '@rig-c/review/job-host';
import { COMPOSE_CAMERA_REPORT_SPEC, validateComposeCameraModel } from './direction-compose.ts';
import { DirectionError } from './direction.ts';
import { asArray, isObject, type Finding } from './check.ts';
import { jobHash, pendingPublications, isRecordResult, type CurrentPublicationOutput, type CurrentPublicationSelector, type PendingPublication } from './job-outbox.ts';
import { CURRENT_DIRECTION_PATH, CURRENT_DIRECTION_SPEC } from './current-direction.ts';
import { CURRENT_RIG_MODEL, currentRigConfigBinding, currentShapeFindings, partsConfigPath } from './current.ts';
import { resolvePublishedRecordCommit } from './project-step-commit.ts';
import { decodeReviewAct, retainedActBy, reviewActVerdict } from './review-act.ts';
import { Refusal, refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';
import { partsEnumerator, CURRENT_LIVE_MANIFEST, CURRENT_RIG_CONFIG_UNAVAILABLE, CURRENT_DIRECTION_SCENE_REPORT } from './job-publication-identity.ts';
import { REVIEW_REFUSED_JOB_PATH, isPublicationPath, publicationFile, publicationFilePath, type FileSeal } from './job-publication-files.ts';
import { sourcePaintingIndex, publishedSourcePainting } from './job-publication-painting.ts';
import { type PublishedChestLandmarks, rigChestLandmarks } from './job-publication-landmarks.ts';

// Review main implements the field before its package version moves. Use its
// public error catalogue to detect the contract in source and registry builds.
const reviewJobErrors: readonly string[] = reviewJobHost.JOB_ERROR_CODES;
const supportsAnsweredDirectionFeedback = reviewJobErrors.includes('JOB_ANSWERED_DIRECTION_FEEDBACK_INVALID');

export function answeredDirectionFeedbackContext(project: JsonObject, postVersion: number) {
  const jobId = isObject(project.review_job) ? project.review_job.jobId : undefined;
  if (!supportsAnsweredDirectionFeedback || typeof jobId !== 'string' || !jobId) return {};

  const versions = asArray(project.versions).filter(isObject);
  const post = versions.find(version => version.n === postVersion);
  const receipts = asArray(project.review_acts).filter(isObject);
  const answeredDirectionFeedback = asArray(post?.answers_feedback).filter(isObject).flatMap(ref => {
    if (typeof ref.version !== 'number' || ref.version >= postVersion || typeof ref.verdict !== 'number') return [];
    const earlier = versions.find(version => version.n === ref.version && version.kind === 'post');
    const verdict = asArray(earlier?.verdicts)[ref.verdict];
    if (!isObject(verdict) || verdict.review !== 'direction-review' || verdict.verdict !== 'bounced') return [];

    const matches = receipts.filter(row => row.schema === 'rig-create/review-act@1' && row.kind === undefined
      && row.version === ref.version && row.verdict === ref.verdict);
    const receipt = matches[0];
    if (matches.length !== 1 || receipt.jobId !== jobId || typeof receipt.actId !== 'string'
      || typeof receipt.bytes !== 'string' || jobHash(receipt.bytes) !== receipt.sha256) return [];
    try {
      const act = decodeReviewAct(receipt.bytes);
      if (act.jobId !== jobId || act.actId !== receipt.actId || act.source.selector?.kind !== 'post'
        || act.source.selector.version !== ref.version
        || !isDeepStrictEqual(verdict, reviewActVerdict(act, retainedActBy(act, verdict.by)))) return [];
      return [{ jobId, actId: act.actId }];
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return [];
    }
  });
  return answeredDirectionFeedback.length ? { answeredDirectionFeedback } : {};
}

function currentPaintingReference(
  root: string,
  project: JsonObject,
  label: string,
  warnings: Finding[] = [],
): { reference: { id: string; label: string; type: 'image'; path: string; width?: number; height?: number }; file: { path: string; sha256: string } } | undefined {
  if (project.inputs === undefined || (Array.isArray(project.inputs) && project.inputs.length === 0)) return undefined;
  let painting: { path: string; sha256: string };
  try {
    painting = publishedSourcePainting(root, project, label);
  } catch (error) {
    const findings = { dir: root, project, refusals: [] as Finding[], warnings: [] as Finding[] };
    checkInputs(findings);
    const legacy = findings.warnings.find(finding => finding.code === 'INPUT_WRITER_MISSING' && finding.path === `inputs[${sourcePaintingIndex(project, label)}]`);
    if (!legacy) throw error;
    warnings.push(legacy);
    return undefined;
  }
  let size: { width?: number; height?: number } = {};
  if (/\.png$/i.test(painting.path)) {
    try { size = pngDimensions(publicationFile(root, painting.path), painting.path); }
    catch { refuse('JOB_PUBLICATION_INVALID', `${label}: ${painting.path} needs a valid PNG header; restore the recorded original painting before publishing`); }
  }
  return {
    reference: { id: 'original-painting', label: 'Original painting', type: 'image', path: painting.path, ...size },
    file: painting,
  };
}

export interface CurrentPublicationInspection {
  readonly manifestBytes: Buffer;
  readonly legacyManifest?: { bytes: Buffer; closureFiles: CurrentPublicationInspection['closureFiles'] };
  readonly parts: JobPublishedContext['parts'];
  readonly partIds: readonly string[];
  readonly closureFiles: { path: string; sha256: string }[];
  readonly chestLandmarks?: PublishedChestLandmarks;
}

/** Review requires a config when declaring a painting. Use only a verifiable assembly binding. */
function currentPartsPublicationConfig(root: string, node: JsonObject, seals: ReadonlyMap<string, string>): FileSeal | undefined {
  const replacement = isObject(node.replacement) ? node.replacement.assembly_config : undefined;
  const configPath = isObject(node.run) && typeof node.run.path === 'string' && seals.get(node.run.path) === node.run.sha256
    ? partsConfigPath(root, node) : undefined;
  const binding = isObject(replacement) ? replacement : asArray(node.built_from).filter(isObject).find(row => row.path === configPath);
  if (typeof binding?.path !== 'string' || typeof binding.sha256 !== 'string') return undefined;
  try {
    if (jobHash(publicationFile(root, binding.path)) === binding.sha256) return { path: binding.path, sha256: binding.sha256 };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
  }
  return undefined;
}

function currentDirectionSceneReport(recorded: FileSeal & { bytes: Buffer }, modelSha256: string, take: JsonObject): FileSeal | undefined {
  const { path, sha256, bytes } = recorded;
  const label = `project.json.current.direction.files (${path})`;
  const invalid = (): never => refuse('JOB_PUBLICATION_INVALID',
    `${label}: expected a Parts scene report with a supported spec and valid camera track metadata; restore the recorded report or compose and record direction again`);
  let report: Json;
  try { report = JSON.parse(bytes.toString('utf8')) as Json; }
  catch { return invalid(); }
  if (!isObject(report)) return invalid();
  if (report.spec === 'spine-parts-scene-report/1') return undefined;
  if (report.spec !== COMPOSE_CAMERA_REPORT_SPEC) return invalid();

  try { validateComposeCameraModel(report, modelSha256, path); }
  catch (error) {
    if (error instanceof DirectionError) refuse(error.code, `${label}: ${error.message}`);
    throw error;
  }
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
  let model: Json;
  try { model = JSON.parse(bytes.toString('utf8')) as Json; }
  catch { return invalid(); }
  if (!isObject(model) || model.spec !== 'rigc-compiled/3' || !Array.isArray(model.pages)) return invalid();
  return model.pages.map(page => {
    const name = isObject(page) ? page.name : undefined;
    if (typeof name !== 'string' || !name.trim() || REVIEW_REFUSED_JOB_PATH.test(name)
      || /[\x00-\x1f]/.test(name) || name.split('/').some(piece => !piece)) return invalid();
    const path = posix.join(posix.dirname(modelPath), name);
    if (!isPublicationPath(path)) return invalid();
    return path;
  });
}

// Review's documented retained-source limits (docs/REVIEW_PACKAGE.md). Review
// can add interview and discovered package files to the known direction inputs.
const REVIEW_SOURCE_MAX_BYTES = 256 * 1024 * 1024;
const REVIEW_SOURCE_MAX_FILE_BYTES = 64 * 1024 * 1024;
const REVIEW_SOURCE_MAX_FILES = 4096;

function assertCurrentDirectionSourceLimit(root: string, paths: ReadonlySet<string>, manifestBytes: number, recordBytes: number): void {
  const files = new Map<string, number>([[CURRENT_LIVE_MANIFEST, manifestBytes], ['project.json', recordBytes]]);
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

export function inspectCurrentPublication(
  root: string,
  project: JsonObject,
  output: CurrentPublicationOutput,
  recordHash: string,
  warnings: Finding[] = [],
  preflightRecordBytes?: number,
): CurrentPublicationInspection {
  root = realpathSync(root);
  const label = `current.${output}`;
  const node = isObject(project.current) ? project.current[output] : undefined;
  if (!isObject(node)) {
    refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: no current ${output} output is recorded; run rig-create record ${output} before job open --current ${output}`);
  }
  const shape = currentShapeFindings(output, node, project)[0];
  if (shape) refuse(shape.code, shape.message);

  const seals = new Map<string, string>();
  const addSeal = (path: string, sha256: string, expectedBytes?: number): Buffer => {
    const bytes = publicationFile(root, path);
    if (jobHash(bytes) !== sha256 || (expectedBytes !== undefined && bytes.length !== expectedBytes)) {
      refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: ${path} differs from its recorded hash; restore the recorded output or rerun rig-create record ${output}`);
    }
    const prior = seals.get(path);
    if (prior !== undefined && prior !== sha256) {
      refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: ${path} has conflicting publication hashes; restore a single immutable identity`);
    }
    seals.set(path, sha256);
    return bytes;
  };

  let recordedSceneReport: (FileSeal & { bytes: Buffer }) | undefined;
  let recordedModel: Buffer | undefined;
  for (const raw of asArray(node.files).filter(isObject)) {
    const path = String(raw.path);
    const sha256 = String(raw.sha256);
    const bytes = addSeal(path, sha256, typeof raw.bytes === 'number' ? raw.bytes : undefined);
    if (output === 'direction' && path === CURRENT_DIRECTION_SCENE_REPORT) recordedSceneReport = { path, sha256, bytes };
    if (output !== 'parts' && path.endsWith('/check/build/skeleton.model.json')) recordedModel = bytes;
  }

  const revision = recordHash.slice(0, 12);
  const painting = currentPaintingReference(root, project, label, warnings);
  if (painting) addSeal(painting.file.path, painting.file.sha256);

  if (output === 'parts') {
    const manifests = [...seals.keys()].filter(path => path === 'outputs/parts/rig/parts.json' || /\/(?:rig|out)\/parts\.json$/.test(path));
    if (manifests.length !== 1) {
      refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: expected one recorded parts manifest in ${label}.files; rerun rig-create record parts`);
    }
    const manifestPath = manifests[0]!;
    const manifestBuf = publicationFile(root, manifestPath);
    const directory = dirname(join(root, manifestPath));
    let enumerated: ReturnType<typeof partsFileReferences>;
    try { enumerated = partsEnumerator.enumerate(directory); }
    catch { refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: official Parts enumeration refused ${manifestPath}; restore the recorded parts output before publishing`); }
    const images = enumerated.map(row => {
      const rel = relative(root, resolve(directory, row.path)).split(sep).join('/');
      const sha256 = jobHash(publicationFile(root, rel));
      addSeal(rel, sha256);
      return { ...row, sha256, projectPath: rel };
    });
    let parsedParts: unknown;
    try { parsedParts = (JSON.parse(manifestBuf.toString('utf8')) as { parts?: unknown }).parts; }
    catch { parsedParts = undefined; }
    if (!Array.isArray(parsedParts) || parsedParts.length === 0
      || parsedParts.some(part => !isObject(part as Json) || typeof (part as JsonObject).name !== 'string' || !(part as JsonObject).name)) {
      refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: ${manifestPath} must declare a non-empty parts list; rerun rig-create record parts`);
    }
    const partIds = (parsedParts as { name: string }[]).map(part => part.name);
    const references: JsonObject[] = images.map((image, index) => ({
      id: `image-${index}`,
      label: `${image.role} ${image.path}`,
      type: 'image',
      path: image.projectPath,
    }));
    if (painting && !images.some(image => image.role === 'painting')) {
      references.unshift(painting.reference);
    }
    const legacyManifest = {
      schema: 'rig-review/1',
      id: 'create',
      revision,
      title: 'current parts',
      references,
      animations: [],
      checkpoints: [],
      authoring: [],
      panels: {
        schema: 'rig-review/panels@1',
        left: ['parts.list'],
        stage: ['parts.canvas'],
        toolbar: ['parts.layers'],
        side: ['parts.issues', 'act.submit'],
      },
    };
    const sealedFiles = () => [...seals].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, sha256]) => ({ path, sha256 }));
    const config = painting ? currentPartsPublicationConfig(root, node, seals) : undefined;
    const producer = config && painting ? { config: config.path, parts: posix.dirname(manifestPath), source: painting.file.path } : undefined;
    const legacy = producer ? { bytes: Buffer.from(`${JSON.stringify(legacyManifest, null, 2)}\n`), closureFiles: sealedFiles() } : undefined;
    if (config) addSeal(config.path, config.sha256);
    const manifest = producer ? { ...legacyManifest, producer } : legacyManifest;
    return {
      manifestBytes: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
      ...(legacy ? { legacyManifest: legacy } : {}),
      parts: {
        enumeratorVersion: partsEnumerator.version,
        manifest: { path: manifestPath, sha256: jobHash(manifestBuf) },
        images: images.map(({ role, path, sha256 }) => ({ role, path, sha256 })),
      },
      partIds,
      closureFiles: sealedFiles(),
    };
  }

  const canonicalModel = output === 'rig' ? CURRENT_RIG_MODEL : 'outputs/direction/check/build/skeleton.model.json';
  const models = [...seals.keys()].filter(path => path === canonicalModel || path.endsWith('/check/build/skeleton.model.json'));
  if (models.length !== 1) {
    refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: expected one compiled skeleton.model.json in ${label}.files; rerun rig-create record ${output}`);
  }
  const modelPath = models[0]!;
  const config = output === 'rig' ? currentRigConfigBinding(root, project) : undefined;
  let chest: ReturnType<typeof rigChestLandmarks> = {};
  if (config) {
    // Landmark seeds are optional. An unavailable working config leaves the sealed rig viewable.
    let bytes: Buffer | undefined;
    try { bytes = publicationFile(root, config.path); } catch { /* No retained config identity can be declared. */ }
    const found = bytes ? jobHash(bytes) : 'missing';
    if (bytes && found === config.sha256) {
      chest = rigChestLandmarks(bytes, config.sha256, () => recordedModel,
        'project.json.current.rig', 'rebuild from that config and rerun rig-create record rig before publishing');
      addSeal(config.path, config.sha256);
    } else {
      warnings.push({
        code: CURRENT_RIG_CONFIG_UNAVAILABLE,
        path: config.path,
        message: `${config.path}: current.rig config recorded SHA-256 ${config.sha256}, found ${found}. Restore the recorded config or rebuild and run rig-create record rig to publish chest landmarks.`,
      });
    }
  }
  let directionField: { direction?: string } = {};
  let sceneReport: FileSeal | undefined;
  let directionPaths: Set<string> | undefined;
  if (output === 'direction') {
    const builtFrom = asArray(node.built_from).filter(isObject).find(entry => entry.path === CURRENT_DIRECTION_PATH);
    if (!builtFrom || typeof builtFrom.sha256 !== 'string') {
      refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: ${CURRENT_DIRECTION_PATH} binding is missing from ${label}.built_from; rerun rig-create record direction`);
    }
    const directionBuf = addSeal(CURRENT_DIRECTION_PATH, builtFrom.sha256);
    if (directionBuf.length > 256 * 1024) {
      refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: ${CURRENT_DIRECTION_PATH} exceeds the 256 KiB publication limit; rerun rig-create direction write and record direction`);
    }
    let directionDoc: unknown;
    try { directionDoc = JSON.parse(directionBuf.toString('utf8')); }
    catch { directionDoc = undefined; }
    const take = isObject(directionDoc as Json) ? (directionDoc as JsonObject).take : undefined;
    if (!isObject(directionDoc as Json)
      || (directionDoc as JsonObject).schema !== CURRENT_DIRECTION_SPEC
      || !isObject(take)
      || typeof take.duration !== 'number'
      || !Number.isFinite(take.duration)
      || take.duration <= 0
      || typeof take.loop !== 'boolean') {
      refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: ${CURRENT_DIRECTION_PATH} must be a ${CURRENT_DIRECTION_SPEC} spec with take.duration > 0 and boolean take.loop; rerun rig-create direction write and record direction`);
    }
    if (recordedSceneReport) sceneReport = currentDirectionSceneReport(recordedSceneReport, seals.get(modelPath)!, take);
    directionField = { direction: CURRENT_DIRECTION_PATH };
    directionPaths = new Set([modelPath, ...currentDirectionModelPages(modelPath, recordedModel!), CURRENT_DIRECTION_PATH]);
    if (painting) directionPaths.add(painting.file.path);
    if (sceneReport) directionPaths.add(sceneReport.path);
  }
  const manifest = {
    schema: 'rig-review/1',
    id: 'create',
    revision,
    title: `current ${output}`,
    model: modelPath,
    ...(sceneReport ? { sceneReport } : {}),
    ...directionField,
    references: painting ? [painting.reference] : [],
    animations: [],
    checkpoints: [],
    authoring: [],
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  if (directionPaths && preflightRecordBytes !== undefined) {
    assertCurrentDirectionSourceLimit(root, directionPaths, manifestBytes.length, preflightRecordBytes);
  }
  // The full inventory was verified above. A direction declares only the
  // sealed files that its manifest and compiled model expose to Review.
  const closureFiles = [...seals].filter(([path]) => !directionPaths || directionPaths.has(path))
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, sha256]) => ({ path, sha256 }));
  return {
    manifestBytes,
    parts: null,
    partIds: [],
    closureFiles,
    ...chest,
  };
}

export function prepareCurrentManifest(
  root: string,
  project: JsonObject,
  output: CurrentPublicationOutput,
  recordHash: string,
  warnings: Finding[] = [],
): { path: string; closurePaths: string[] } {
  return writeCurrentManifest(root, inspectCurrentPublication(root, project, output, recordHash, warnings));
}

export function writeCurrentManifest(
  root: string,
  { manifestBytes, closureFiles }: CurrentPublicationInspection,
): { path: string; closurePaths: string[] } {
  root = realpathSync(root);
  const target = join(root, CURRENT_LIVE_MANIFEST);
  const existing = existsSync(target) ? publicationFile(root, CURRENT_LIVE_MANIFEST) : undefined;
  if (!existing || !existing.equals(manifestBytes)) {
    const tmp = `${target}.${process.pid}-${crypto.randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, manifestBytes, { flag: 'wx' });
      renameSync(tmp, target);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  return {
    path: CURRENT_LIVE_MANIFEST,
    closurePaths: [...closureFiles.map(file => file.path), CURRENT_LIVE_MANIFEST],
  };
}

export function readCurrentPublished(
  root: string,
  project: JsonObject,
  recordHash: string,
  selector: CurrentPublicationSelector,
  path: string,
): JobPublishedContext {
  if (selector.record !== recordHash || path !== CURRENT_LIVE_MANIFEST) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json: current publication result differs from its committed record or manifest path; rerun rig-create job open --current');
  }
  const { manifestBytes, legacyManifest, parts, partIds, closureFiles, chestLandmarks } = inspectCurrentPublication(root, project, selector.output, recordHash);
  const manifestDisk = publicationFile(root, CURRENT_LIVE_MANIFEST);
  const retainedFiles = manifestDisk.equals(manifestBytes) ? closureFiles
    : legacyManifest?.bytes.equals(manifestDisk) ? legacyManifest.closureFiles : undefined;
  if (!retainedFiles) {
    refuse('JOB_PUBLICATION_INVALID', `project.json.current.${selector.output}: ${CURRENT_LIVE_MANIFEST} differs from the expected current manifest; rerun rig-create job open --current ${selector.output}`);
  }
  const files = [...retainedFiles, { path: CURRENT_LIVE_MANIFEST, sha256: jobHash(manifestDisk) }]
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  let pendingEntry: PendingPublication | undefined;
  try {
    pendingEntry = pendingPublications(root).find(entry => !isRecordResult(entry.result)
      && entry.recordHash === recordHash && isDeepStrictEqual(entry.result.selector, selector));
  } catch { /* Read-only publication contexts without private outbox access fall back to HEAD below. */ }
  let commit: string | undefined;
  try {
    commit = pendingEntry !== undefined
      ? (pendingEntry.commit ? resolvePublishedRecordCommit(root, recordHash, pendingEntry.commit) : undefined)
      : resolvePublishedRecordCommit(root, recordHash);
  } catch (error) {
    refuse('PROJECT_COMMIT_FAILED', `project.json: ${error instanceof Error ? error.message : String(error)}; repair the project Git work tree and rerun rig-create job open --current ${selector.output}`);
  }
  return {
    selector: selector as unknown as JobSelector,
    plan: null,
    parts,
    subjects: [],
    partIds: [...partIds],
    files,
    ...(chestLandmarks ? { chestLandmarks } : {}),
    ...(commit ? { commit } : {}),
  };
}
