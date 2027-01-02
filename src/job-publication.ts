import { resolve } from 'node:path';
import * as reviewJobHost from '@rig-c/review/job-host';
import { type JobPublicationReader, type JobPublishedContext } from '@rig-c/review/job-host';
import { checkpointEvidenceContext } from './checkpoint-evidence.ts';
import { isDeepStrictEqual } from 'node:util';
import { asArray, isObject, checkProject, type Finding } from './check.ts';
import { pngDimensions } from './scene-plates.ts';
import { PARTS_CHECK_SPEC, partsCheckFindings } from './parts-check.ts';
import { PAUSED_STAGE, PROJECT_STAGE_ORDER } from './stages.ts';
import { checkDiffMap, diffStackCandidates, reportShape } from './diff-map.ts';
import { previousPartsApproval } from './structure.ts';
import { partsStructureSnapshot } from './job-acts.ts';
import { jobHash, pendingPublications, isRecordResult, type NumberedPublicationSelector, type PackagePublicationResult } from './job-outbox.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';
import { partsEnumerator, reviewPackageIdentity, draftPackageIdentity, riggingDraftOutput, riggingDraftPartsChange } from './job-publication-identity.ts';
import { isPublicationPath, publicationFile, type FileSeal } from './job-publication-files.ts';
import { publicationObject } from './job-publication-json.ts';
import { answeredDirectionFeedbackContext, readCurrentPublished } from './job-publication-current.ts';
import { numberedPackage } from './job-publication-numbered.ts';
import { publicationSteps } from './job-publication-inventory.ts';
import { inspectNumberedPostPublication, publicationSelector, sealedScene, sealedIdleFrames } from './job-publication-live.ts';
import { publishedSourcePainting } from './job-publication-painting.ts';
import { numberedRigChestLandmarks } from './job-publication-landmarks.ts';
import { liveManifestPath } from './job-publication-generations.ts';
import { sealedStack } from './job-publication-stack.ts';
import { draftInventory, matchesLegacyDraftManifest, renderDraftManifest, writeDraftManifest } from './job-publication-draft.ts';

export { JOB_READER_ID, JOB_BINDING_ID, JOB_ENUMERATOR_ID, partsEnumerator, CURRENT_LIVE_MANIFEST, CURRENT_RIG_CONFIG_UNAVAILABLE, draftPackageIdentity, eligibleRigDraftModel, riggingDraftPartsChange, currentJobIdentity } from './job-publication-identity.ts';
export { type RecordPartsIdentity, type RecordPublicationResult, recordOptionSets, optionPublicationStage, optionPublicationRemedy, type RecordPublicationRequest, type RecordOptionContext, type RecordPlanContext, type RecordPublishedContext, RecordClosureIncomplete, loadedPartsIdentity, readRecordPublished } from './job-publication-record.ts';
export { REVIEW_REFUSED_JOB_PATH, isPublicationPath, assertPublicationPath, publicationFile, publicationFilePath } from './job-publication-files.ts';
export { composedPublishedBuildFiles, inspectNumberedPostPublication, publicationSelector, sealedScene, sealedIdleFrames, prepareLiveManifest } from './job-publication-live.ts';
export { originalPaintingReference, sourcePaintingIndex, publishedSourcePainting } from './job-publication-painting.ts';
export { type CurrentPublicationInspection, inspectCurrentPublication, prepareCurrentManifest, writeCurrentManifest } from './job-publication-current.ts';
export { liveManifestPath, checkPublicationGenerations } from './job-publication-generations.ts';

/** Actual public create read contract, called only under the writer's freeze. */
export const readPublished: JobPublicationReader = async ({ root, record, result }): Promise<JobPublishedContext> => {
  const bytes = publicationFile(root, 'project.json');
  const typedResult = result as PackagePublicationResult;
  if (record.path !== 'project.json' || jobHash(bytes) !== record.sha256 || !typedResult.selector) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json: publication requires the exact committed rig/post record; restore its bound bytes');
  }
  const project = publicationObject(bytes, record.path);
  if (typedResult.selector.kind === 'draft') return readDraftPublished(root, project, typedResult.selector.id, typedResult.path);
  if (typedResult.selector.kind === 'current') return readCurrentPublished(root, project, record.sha256, typedResult.selector, typedResult.path);
  return readNumberedPublished(root, project, typedResult.selector, typedResult.path);
};

function readNumberedPublished(
  root: string, project: JsonObject, requested: NumberedPublicationSelector, path: string,
): JobPublishedContext {
  const versions = asArray(project.versions).filter(isObject);
  const matches = versions.filter(version => version.n === requested.version);
  const [selected] = matches;
  if (!Number.isSafeInteger(requested.version) || requested.version < 1 || matches.length !== 1
    || versions.length !== asArray(project.versions).length
    || selected.kind !== requested.kind || (selected.kind === 'post' && !Number.isSafeInteger(selected.rig_version))) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json.versions: select a unique recorded rig or post with its original version');
  }
  const selector = publicationSelector(project, requested.version);
  if (!isDeepStrictEqual(selector, requested) || path !== liveManifestPath(root, project, selector.version)) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json: publication result differs from its recorded version; restore the writer result');
  }
  const answered = selector.kind === 'post' ? answeredDirectionFeedbackContext(project, selector.version) : {};
  if (selector.kind === 'post') {
    const { directionPath, composed } = inspectNumberedPostPublication(root, project, selector.version);
    if (composed) {
      const { files } = composed;
      const bytes = publicationFile(root, directionPath);
      publicationObject(bytes, directionPath);
      files.push({ path: directionPath, sha256: jobHash(bytes) }, { path, sha256: jobHash(publicationFile(root, path)) });
      return { selector, plan: { steps: publicationSteps(project) }, parts: null,
        subjects: [], partIds: [], files, ...answered };
    }
  }
  const rig = selector.kind === 'post' ? selector.rigVersion : selector.version;
  const rigVersion = versions.find(version => version.n === rig);
  const { files, packageFiles, partIds, manifest, images } = numberedPackage(root, rig, rigVersion, jobHash, reviewPackageIdentity);
  if (selector.kind === 'rig' && path !== `review-live-v${selector.version}.json`) files.push(publishedSourcePainting(root, project, `versions[v${selector.version}]`));
  files.push({ path, sha256: jobHash(publicationFile(root, path)) });
  if (selector.kind === 'rig') {
    const idle = sealedIdleFrames(root, project, selector.version);
    if (idle) files.push(idle);
  }
  if (selector.kind === 'post') {
    const direction = `evidence/direction/v${selector.version}.json`;
    const binding = (selected.provenance as JsonObject)?.direction as JsonObject | undefined;
    const bytes = publicationFile(root, direction);
    const sha256 = jobHash(bytes);
    if (binding?.path !== direction || binding.sha256 !== sha256) refuse('JOB_PUBLICATION_INVALID', `versions[v${selector.version}].provenance.direction: retained direction changed; restore its recorded bytes before reconciling`);
    files.push({ path: direction, sha256 });
    const docDirection = publicationObject(bytes, direction);
    const scene = sealedScene(root, project, direction, docDirection);
    if (scene) files.push(...scene.plates, { path: scene.path, sha256: scene.sha256 });
  }
  return {
    selector, plan: { steps: publicationSteps(project) },
    parts: { enumeratorVersion: partsEnumerator.version, manifest, images },
    ...(selector.kind === 'rig' ? numberedRigChestLandmarks(root, rig, packageFiles) : {}),
    subjects: [], ...checkpointEvidenceContext(root, project, files),
    partIds, files, ...answered,
  };
}

/** The id becomes part of a single manifest filename at the project root. */
function assertDraftFileId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || id.includes('/') || !isPublicationPath(id)) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json.drafts: select a valid recorded draft id before publishing');
  }
}

export function publishedDraft(project: JsonObject, id: string): JsonObject {
  assertDraftFileId(id);
  const drafts = asArray(project.drafts).filter(isObject);
  const found = drafts.filter(draft => draft.id === id);
  if (found.length !== 1) refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: a unique retained draft is required; record a labelled draft with a new id`);
  return found[0];
}

/** Retain the official positional inventory, including duplicate paths/roles. */
export function draftPublishedContext(root: string, project: JsonObject, id: string): JobPublishedContext {
  const draft = publishedDraft(project, id);
  const painting = publishedSourcePainting(root, project, `drafts[${id}]`);
  return draftInventory(root, project, draft, id, painting, partsEnumerator, jobHash);
}

function draftManifest(root: string, project: JsonObject, draft: JsonObject, parts: NonNullable<JobPublishedContext['parts']>, rigging: boolean) {
  const id = draft.id;
  assertDraftFileId(id);
  const painting = publishedSourcePainting(root, project, `drafts[${id}]`);
  return renderDraftManifest(root, draft, id, parts, painting.path, draftPackageIdentity(id, rigging), jobHash);
}

export function prepareDraftManifest(root: string, project: JsonObject, id: string, path?: string): string {
  const context = draftPublishedContext(root, project, id);
  const draft = publishedDraft(project, id);
  const rigging = path === undefined
    ? riggingDraftOutput(draft)?.kind === 'mesh' && draftPublicationStage(root, project) === 'rigging'
    : path === draftPackageIdentity(id, true).path;
  const manifest = draftManifest(root, project, draft, context.parts!, rigging);
  const { identity } = manifest;
  if ((path !== undefined && path !== identity.path) || (rigging && riggingDraftOutput(draft)?.kind !== 'mesh')) {
    refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: result path differs from its draft publication; restore the writer manifest`);
  }
  return writeDraftManifest(root, project, id, rigging, manifest, jobHash, revision =>
    pendingPublications(root).some(entry => !isRecordResult(entry.result)
      && entry.result.path === identity.path && entry.versionHash === revision));
}

/** The rigging manifest has one canonical form, including its authoring and image paths. */
export function riggingDraftManifestBytes(root: string, project: JsonObject, draft: JsonObject, parts: NonNullable<JobPublishedContext['parts']>): Buffer {
  const { identity, bytes } = draftManifest(root, project, draft, parts, true);
  const retained = publicationFile(root, identity.path);
  if (riggingDraftOutput(draft)?.kind !== 'mesh' || !retained.equals(bytes)) {
    refuse('JOB_PUBLICATION_INVALID', `drafts[${String(draft.id)}]: rigging draft manifest or mesh inventory differs; restore the writer manifest and its recorded rig files`);
  }
  return retained;
}

export function compiledDraftManifestBytes(root: string, project: JsonObject, draft: JsonObject, parts: NonNullable<JobPublishedContext['parts']>): Buffer {
  const { identity, bytes } = draftManifest(root, project, draft, parts, false);
  const retained = publicationFile(root, identity.path);
  if (!retained.equals(bytes)) refuse('JOB_PUBLICATION_INVALID', `drafts[${String(draft.id)}]: compiled draft manifest differs; restore the writer manifest`);
  return retained;
}

type PreviousDraft = NonNullable<JobPublishedContext['previousDraft']>;
const PREVIOUS_DRAFT_SCHEMA = 'rig-review-previous-draft/1';

function previousDraftContext(root: string, project: JsonObject, id: string, manifest: FileSeal,
  files: FileSeal[], warnings: Finding[]): { previousDraft?: PreviousDraft } {
  if (Reflect.get(reviewJobHost, 'JOB_PREVIOUS_DRAFT_SCHEMA') !== PREVIOUS_DRAFT_SCHEMA) return {};
  const precedingId = previousPartsApproval(root, project, id)?.draft_id;
  if (typeof precedingId !== 'string') return {};
  const manifestBytes = publicationFile(root, manifest.path);
  if (jobHash(manifestBytes) !== manifest.sha256) {
    refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: ${manifest.path} differs from its publication seal; restore the retained parts manifest`);
  }
  const { rig_size: rigSize } = publicationObject(manifestBytes, manifest.path);
  let path = `drafts[${id}].files`;
  try {
    const readers = {
      jobHash, pngDimensions, diffStackCandidates, reportShape,
      acceptsPartsCheck: (binding: JsonObject, index: number) => binding.spec === PARTS_CHECK_SPEC
        && !partsCheckFindings(root, binding, `advances[${index}].parts_check`, false).length,
    };
    const current = sealedStack(readers, root, project, publishedDraft(project, id), rigSize);
    path = `drafts[${precedingId}].files`;
    const preceding = publishedDraft(project, precedingId);
    const previous = sealedStack(readers, root, project, preceding, rigSize);
    const previousDraft: PreviousDraft = { schema: PREVIOUS_DRAFT_SCHEMA,
      draft: { id: precedingId, revision: jobHash(`${JSON.stringify(preceding, null, 2)}\n`) }, composites: { current, previous } };
    if (current.path === previous.path && current.sha256 !== previous.sha256) throw Error('operands have conflicting seals for the same path');
    const operands = current.path === previous.path ? [current] : [current, previous];
    if (operands.some(row => files.some(file => file.path === row.path && file.sha256 !== row.sha256))) throw Error('closure contains a conflicting recomposite seal');
    files.push(...operands.filter(row => !files.some(file => file.path === row.path)));
    return { previousDraft };
  } catch (error) {
    warnings.push({ code: 'PREVIOUS_DRAFT_UNAVAILABLE', path,
      message: `${path}: previous-draft comparison omitted (${error instanceof Error ? error.message : String(error)}); restore the bound producer recomposite or register a new draft with its recomposite retained` });
    return {};
  }
}

/** Register inventory early; ask for approval only after agent evidence and the advance. */
export function draftPublicationContext(root: string, project: JsonObject, id: string, warnings: Finding[] = []): JobPublishedContext {
  return inspectDraftPublication(root, project, id, warnings).context;
}

export function inspectDraftPublication(root: string, project: JsonObject, id: string, warnings: Finding[] = [], stage = draftPublicationStage(root, project)) {
  const draft = publishedDraft(project, id);
  const change = riggingDraftPartsChange(root, project, draft, stage);
  if (change) refuse(change.code, change.message);
  const rigging = stage === 'rigging' && riggingDraftOutput(draft)?.kind === 'mesh';
  return describeDraftPublication(root, project, id, warnings, stage, rigging);
}

function describeDraftPublication(root: string, project: JsonObject, id: string, warnings: Finding[], stage: string | null, rigging: boolean): {
  context: JobPublishedContext;
  missingStructure: string | undefined;
  diffFinding: Finding | undefined;
  rigging: boolean;
} {
  // Validate the mandatory closure before looking for optional comparison evidence.
  const context = draftPublishedContext(root, project, id);
  const errors: Finding[] = [];
  if (stage === 'parts-review') {
    checkDiffMap(root, { stage: 'parts-review', checkpoint: null, draft_id: id }, `signoffs[${asArray(project.signoffs).length}]`,
      resolve(root, context.parts!.manifest.path), errors, [], project);
    if (errors.length) warnings.push(...errors);
  }
  const structure = stage === 'parts-review' ? partsStructureSnapshot(root, project, id) : undefined;
  const missingStructure = structure && !structure.valid ? structure.path : undefined;
  const files = [...context.files];
  const checkpoints = checkpointEvidenceContext(root, project, files);
  const comparison = previousDraftContext(root, project, id, context.parts!.manifest, files, warnings);
  return { context: { ...context, subjects: [], files, ...checkpoints, ...comparison }, missingStructure, diffFinding: errors[0], rigging };
}

function readDraftPublished(root: string, project: JsonObject, id: string, path: string): JobPublishedContext {
  assertDraftFileId(id);
  const rigging = path === draftPackageIdentity(id, true).path;
  if (!rigging && path !== draftPackageIdentity(id).path) {
    refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: result path differs from its publication; restore the writer manifest`);
  }
  // Retain the reader for already-issued publications and their acknowledged acts.
  const stage = draftPublicationStage(root, project);
  const eligible = rigging && stage === 'rigging' && riggingDraftOutput(publishedDraft(project, id))?.kind === 'mesh';
  const { context } = describeDraftPublication(root, project, id, [], stage, eligible);
  if (rigging && !eligible) {
    refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: rigging mesh feedback needs the current model-less rigging draft; publish it at rigging or open the current review`);
  }
  const draft = publishedDraft(project, id);
  const manifest = rigging ? riggingDraftManifestBytes(root, project, draft, context.parts!) : publicationFile(root, path);
  if (!rigging) {
    const expected = draftManifest(root, project, draft, context.parts!, false);
    if (!manifest.equals(expected.bytes) && !matchesLegacyDraftManifest(manifest, expected)) {
      refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: ${path} differs from the recorded draft; restore the writer manifest`);
    }
  }
  return { ...context, files: [...context.files, { path, sha256: jobHash(manifest) }] };
}

/** Preserve the mesh-package route when a steps-order pause follows a numbered rigging move. */
export function draftPublicationStage(root: string, project: JsonObject, now = Date.now()): string | null {
  const report = checkProject(root, project, { now, readOnly: true, rawStageReport: true });
  const stage = report.effective_stage;
  if (project.stage !== PAUSED_STAGE || stage !== 'rigging-interview') return stage;
  if (report.refusals.some(({ code }) => code === 'ADVANCE_MALFORMED' || code === 'PAUSE_MALFORMED'
    || code === 'STAGE_MOVE_UNLINKED' || code.startsWith('REOPEN_'))) return stage;
  const pauses = asArray(project.pauses);
  const pause = pauses.at(-1);
  if (!isObject(pause) || pause.order !== PROJECT_STAGE_ORDER || pause.stage !== PAUSED_STAGE || pause.from_stage !== 'rigging') return stage;
  const at = Date.parse(String(pause.at));
  const prior = [...asArray(project.advances), ...asArray(project.reopens), ...pauses.slice(0, -1)]
    .filter(isObject).map(move => ({ move, at: Date.parse(String(move.at)) }))
    .filter(event => event.at <= at).sort((a, b) => a.at - b.at).at(-1)?.move;
  return prior?.stage === 'rigging' && prior.order !== PROJECT_STAGE_ORDER ? 'rigging' : stage;
}
