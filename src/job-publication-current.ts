import { checkInputs } from './inputs.ts';
import { pngDimensions } from './scene-plates.ts';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { lstatSync, realpathSync } from './check-reads.ts';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import * as reviewJobHost from '@rig-c/review/job-host';
import { type JobPublishedContext, type JobSelector } from '@rig-c/review/job-host';
import { asArray, isObject } from './job-publication-json.ts';
import type { Finding } from './check-context.ts';
import { COMPOSE_CAMERA_REPORT_SPEC, validateComposeCameraModel } from './direction-compose.ts';
import { DirectionError } from './direction.ts';
import { CURRENT_PUBLICATION_OUTPUTS, jobHash, pendingPublications, isRecordResult, type CurrentPublicationOutput, type CurrentPublicationSelector, type PendingPublication } from './job-outbox.ts';
import { CURRENT_RIG_MODEL, currentRigConfigBinding, currentShapeFindings, partsConfigPath } from './current.ts';
import { resolvePublishedRecordCommit } from './project-step-commit.ts';
import { decodeReviewAct, retainedActBy, reviewActVerdict } from './review-act.ts';
import { Refusal, refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';
import { partsEnumerator, CURRENT_LIVE_MANIFEST, CURRENT_RIG_CONFIG_UNAVAILABLE, CURRENT_DIRECTION_SCENE_REPORT } from './job-publication-identity.ts';
import { publicationFile, type FileSeal } from './job-publication-files.ts';
import { sourcePaintingIndex, publishedSourcePainting } from './job-publication-painting.ts';
import { type PublishedChestLandmarks, rigChestLandmarks } from './job-publication-landmarks.ts';
import { inspectCurrentParts } from './job-publication-current-parts.ts';
import { inspectDirectionSource, assertCurrentDirectionSourceLimit } from './job-publication-current-direction.ts';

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

function validateCameraModel(report: JsonObject, hash: string, path: string, label: string): void {
  try { validateComposeCameraModel(report, hash, path); }
  catch (error) {
    if (error instanceof DirectionError) refuse(error.code, `${label}: ${error.message}`);
    throw error;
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
  if (!CURRENT_PUBLICATION_OUTPUTS.includes(output)) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json.current: select parts, rig or direction for job open --current');
  }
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

  if (output === 'parts') return inspectCurrentParts({ partsEnumerator, partsConfigPath, jobHash }, root, node, revision, painting, seals, addSeal);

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
  const direction = output === 'direction'
    ? inspectDirectionSource({ reportSpec: COMPOSE_CAMERA_REPORT_SPEC, validateModel: validateCameraModel },
      node, modelPath, recordedModel!, recordedSceneReport, seals, addSeal) : undefined;
  const directionPaths = direction?.paths;
  if (painting) directionPaths?.add(painting.file.path);
  const sceneReport = direction?.sceneReport;
  const manifest = {
    schema: 'rig-review/1',
    id: 'create',
    revision,
    title: `current ${output}`,
    model: modelPath,
    ...(sceneReport ? { sceneReport } : {}),
    ...(direction ? { direction: direction.direction } : {}),
    references: painting ? [painting.reference] : [],
    animations: [],
    checkpoints: [],
    authoring: [],
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  if (directionPaths && preflightRecordBytes !== undefined) {
    assertCurrentDirectionSourceLimit(root, directionPaths, CURRENT_LIVE_MANIFEST, manifestBytes.length, preflightRecordBytes);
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
  const existing = lstatSync(target, { throwIfNoEntry: false }) ? publicationFile(root, CURRENT_LIVE_MANIFEST) : undefined;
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
