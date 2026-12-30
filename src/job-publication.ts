import { pngDimensions } from './scene.ts';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { existsSync } from './check-reads.ts';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { partsFileReferences } from '@rig-c/parts/src/parts.ts';
import * as reviewJobHost from '@rig-c/review/job-host';
import { type JobPublicationReader, type JobPublishedContext } from '@rig-c/review/job-host';
import { stepHash } from './step-hash.ts';
import { checkpointEvidenceContext } from './checkpoint-evidence.ts';
import { asArray, checkProject, isObject, type Finding } from './check.ts';
import { checkDiffMap, diffStackCandidates, reportShape } from './diff-map.ts';
import { PARTS_CHECK_SPEC, partsCheckFindings } from './parts-check.ts';
import { PAUSED_STAGE, PROJECT_STAGE_ORDER } from './stages.ts';
import { previousPartsApproval, retainedJson } from './structure.ts';
import { partsStructureSnapshot } from './job-acts.ts';
import { jobHash, pendingPublications, isRecordResult, type PackagePublicationResult } from './job-outbox.ts';
import { refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';
import { partsEnumerator, draftPackageIdentity, riggingDraftOutput, riggingDraftPartsChange, reviewPackageIdentity } from './job-publication-identity.ts';
import { publicationFile, type FileSeal } from './job-publication-files.ts';
import { inspectNumberedPostPublication, publicationSelector, sealedScene, sealedIdleFrames } from './job-publication-live.ts';
import { publishedSourcePainting } from './job-publication-painting.ts';
import { answeredDirectionFeedbackContext, readCurrentPublished } from './job-publication-current.ts';
import { numberedRigChestLandmarks } from './job-publication-landmarks.ts';
import { liveManifestPath } from './job-publication-generations.ts';

export { JOB_READER_ID, JOB_BINDING_ID, JOB_ENUMERATOR_ID, partsEnumerator, CURRENT_LIVE_MANIFEST, CURRENT_RIG_CONFIG_UNAVAILABLE, draftPackageIdentity, eligibleRigDraftModel, riggingDraftPartsChange, currentJobIdentity } from './job-publication-identity.ts';
export { type RecordPartsIdentity, type RecordPublicationResult, recordOptionSets, optionPublicationStage, optionPublicationRemedy, type RecordPublicationRequest, type RecordOptionContext, type RecordPlanContext, type RecordPublishedContext, RecordClosureIncomplete, loadedPartsIdentity, readRecordPublished } from './job-publication-record.ts';
export { REVIEW_REFUSED_JOB_PATH, isPublicationPath, assertPublicationPath, publicationFile, publicationFilePath } from './job-publication-files.ts';
export { composedPublishedBuildFiles, inspectNumberedPostPublication, publicationSelector, sealedScene, sealedIdleFrames, prepareLiveManifest } from './job-publication-live.ts';
export { originalPaintingReference, sourcePaintingIndex, publishedSourcePainting } from './job-publication-painting.ts';
export { type CurrentPublicationInspection, inspectCurrentPublication, prepareCurrentManifest, writeCurrentManifest } from './job-publication-current.ts';
export { liveManifestPath, checkPublicationGenerations } from './job-publication-generations.ts';

/** Actual public create read contract, called only under the writer's freeze. */
export const readPublished: JobPublicationReader = async ({ root, record, result }): Promise<JobPublishedContext> => {
  const bytes = publicationFile(root, record.path);
  const typedResult = result as PackagePublicationResult;
  if (record.path !== 'project.json' || jobHash(bytes) !== record.sha256 || !typedResult.selector) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json: publication requires the exact committed rig/post record; restore its bound bytes');
  }
  const project = JSON.parse(bytes.toString('utf8')) as JsonObject;
  if (typedResult.selector.kind === 'draft') return readDraftPublished(root, project, typedResult.selector.id, typedResult.path);
  if (typedResult.selector.kind === 'current') return readCurrentPublished(root, project, record.sha256, typedResult.selector, typedResult.path);
  const selector = publicationSelector(project, typedResult.selector.version);
  if (!isDeepStrictEqual(selector, typedResult.selector) || typedResult.path !== liveManifestPath(root, project, selector.version)) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json: publication result differs from its recorded version; restore the writer result');
  }
  const answered = selector.kind === 'post' ? answeredDirectionFeedbackContext(project, selector.version) : {};
  if (selector.kind === 'post') {
    const { directionPath, composed } = inspectNumberedPostPublication(root, project, selector.version);
    if (composed) {
      const { files } = composed;
      files.push({ path: directionPath, sha256: jobHash(publicationFile(root, directionPath)) }, { path: result.path, sha256: jobHash(publicationFile(root, result.path)) });
      const steps = isObject(project.plan) ? asArray(project.plan.steps).filter(isObject) : [];
      return { selector, plan: { steps: steps.map(step => ({ id: String(step.id), hash: stepHash(step) })) }, parts: null,
        subjects: [], partIds: [], files, ...answered };
    }
  }
  const rig = selector.kind === 'post' ? selector.rigVersion : selector.version;
  const rigVersion = (project.versions as JsonObject[]).find(version => version.n === rig);
  const packageRecord = rigVersion?.review_package as JsonObject | undefined;
  if (!Array.isArray(packageRecord?.files)) refuse('JOB_PUBLICATION_INVALID', `versions[v${rig}].review_package: retained package identity is missing; restore the recorded package before reconciling`);
  const packageFiles = packageRecord.files;
  const files = packageFiles.map(raw => {
    const identity = reviewPackageIdentity(rig, raw as JsonObject);
    const { path } = identity;
    if (jobHash(publicationFile(root, path)) !== identity.sha256) {
      refuse('JOB_PUBLICATION_INVALID', `versions[v${rig}].review_package: ${path} differs from its recorded hash; restore the retained bytes before reconciling`);
    }
    return { path, sha256: String(identity.sha256) };
  });
  // The package records its producer root. Its copied layout historically omits
  // sibling painting/mask PNGs, which the official enumerator still references.
  const partsRoot = typeof packageRecord.from === 'string' ? packageRecord.from : `derived/review/v${rig}/out`;
  const manifestPath = `${partsRoot}/parts.json`;
  const manifest = publicationFile(root, manifestPath);
  const retainedManifest = packageFiles.find(raw => (raw as JsonObject).path === 'out/parts.json') as JsonObject | undefined;
  if (retainedManifest?.sha256 !== jobHash(manifest)) refuse('JOB_PUBLICATION_INVALID', `versions[v${rig}].review_package.from: parts manifest differs from the retained package; restore the declared producer bytes`);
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
  if (selector.kind === 'rig' && result.path !== `review-live-v${selector.version}.json`) files.push(publishedSourcePainting(root, project, `versions[v${selector.version}]`));
  files.push({ path: result.path, sha256: jobHash(publicationFile(root, result.path)) });
  if (selector.kind === 'rig') {
    const idle = sealedIdleFrames(root, project, selector.version);
    if (idle) files.push(idle);
  }
  if (selector.kind === 'post') {
    const direction = `evidence/direction/v${selector.version}.json`;
    const version = (project.versions as JsonObject[]).find(version => version.n === selector.version)!;
    const binding = (version.provenance as JsonObject)?.direction as JsonObject | undefined;
    const sha256 = jobHash(publicationFile(root, direction));
    if (binding?.path !== direction || binding.sha256 !== sha256) refuse('JOB_PUBLICATION_INVALID', `versions[v${selector.version}].provenance.direction: retained direction changed; restore its recorded bytes before reconciling`);
    files.push({ path: direction, sha256 });
    let docDirection: JsonObject | undefined;
    try { docDirection = JSON.parse(publicationFile(root, direction).toString('utf8')) as JsonObject; } catch { /* Preserve the legacy direction publication contract. */ }
    const scene = sealedScene(root, project, direction, docDirection);
    if (scene) files.push(...scene.plates, { path: scene.path, sha256: scene.sha256 });
  }
  const plan = project.plan as JsonObject | undefined;
  const steps = Array.isArray(plan?.steps) ? plan.steps as JsonObject[] : [];
  return {
    selector, plan: { steps: steps.map(step => ({ id: String(step.id), hash: stepHash(step) })) },
    parts: { enumeratorVersion: partsEnumerator.version, manifest: { path: manifestPath, sha256: jobHash(manifest) }, images },
    ...(selector.kind === 'rig' ? numberedRigChestLandmarks(root, rig, packageFiles) : {}),
    subjects: [], ...checkpointEvidenceContext(root, project, files),
    partIds: (JSON.parse(manifest.toString('utf8')).parts as { name: string }[]).map(part => part.name), files, ...answered,
  };
};

export function publishedDraft(project: JsonObject, id: string): JsonObject {
  const drafts = Array.isArray(project.drafts) ? project.drafts as JsonObject[] : [];
  const found = drafts.filter(draft => draft.id === id);
  if (found.length !== 1) refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: a unique retained draft is required; record a labelled draft with a new id`);
  return found[0];
}
type PreviousDraft = NonNullable<JobPublishedContext['previousDraft']>;
const PREVIOUS_DRAFT_SCHEMA = 'rig-review-previous-draft/1';

function stackPaths(root: string, manifestPath: string): string[] {
  return diffStackCandidates(resolve(root, manifestPath)).map(file => relative(root, file).split(sep).join('/'));
}

function retainedReport(root: string, binding: Json | undefined): JsonObject | undefined {
  try { return retainedJson(root, binding); } catch { return undefined; }
}

function stackBindings(root: string, project: JsonObject, draft: JsonObject, partsPath: string, candidates: string[]): JsonObject[] {
  const onCandidate = (row: JsonObject) => typeof row.path === 'string' && candidates.includes(row.path);
  const bound = asArray(draft.files).filter(isObject).filter(onCandidate);
  if (bound.length) return bound;

  // The shared map belongs to the stack named by the producer, not the draft currently being published.
  const maps = [project.diff_map, ...asArray(project.signoffs).filter(isObject)
    .filter(row => row.stage === 'parts-review' && row.checkpoint === null && row.draft_id === draft.id)
    .map(row => row.diff_map)];
  const measured = maps.filter(isObject).flatMap(map => {
    const report = retainedReport(root, map.report);
    if (!report || !reportShape(report) || !isObject(report.stack) || typeof report.stack.path !== 'string') return [];
    const row = { path: relative(root, resolve(root, report.stack.path)).split(sep).join('/'), sha256: report.stack.sha256 };
    return onCandidate(row) ? [row] : [];
  });
  if (measured.length) return measured;

  const partFiles = asArray((draft.parts as JsonObject).files).filter(isObject);
  const manifest = partFiles.find(row => row.path === `${partsPath}/parts.json`);
  const audited = manifest ? asArray(project.advances).flatMap((move, index) => {
    if (!isObject(move) || move.from_stage !== 'parts' || move.stage !== 'parts-review') return [];
    const binding = move.parts_check;
    if (!isObject(binding) || binding.parts !== partsPath || binding.spec !== PARTS_CHECK_SPEC
      || partsCheckFindings(root, binding, `advances[${index}].parts_check`, false).length) return [];
    const report = retainedReport(root, binding);
    const inputs = asArray(report?.inputs).filter(isObject).filter(row => row.status === 'read');
    if (!inputs.some(row => row.path === 'parts.json' && row.sha256 === manifest.sha256)) return [];
    return inputs.filter(row => row.path === 'recomposite_rig.png')
      .map(row => ({ path: `${partsPath}/${String(row.path)}`, sha256: row.sha256 }));
  }) : [];
  return [...partFiles.filter(onCandidate), ...audited];
}

function sealedStack(root: string, project: JsonObject, draft: JsonObject, rigSize: Json | undefined): FileSeal {
  const partsPath = String((draft.parts as JsonObject).path);
  const candidates = stackPaths(root, `${partsPath}/parts.json`);
  const bound = stackBindings(root, project, draft, partsPath, candidates);
  const row = bound[0];
  if (!row || typeof row.path !== 'string' || typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256)) {
    throw Error(`no bound SHA-256 for ${candidates.join(' or ')}`);
  }
  if (bound.some(other => other.path !== row.path || other.sha256 !== row.sha256)) throw Error('conflicting retained recomposite identities');
  const { path, sha256 } = row;
  const bytes = publicationFile(root, path);
  if (jobHash(bytes) !== sha256) throw Error(`${path} differs from its bound SHA-256`);
  const { width, height } = pngDimensions(bytes, path);
  if (bytes[24] !== 8 || bytes[25] !== 6 || bytes[28] !== 0) throw Error(`${path} requires a noninterlaced RGBA8 producer PNG`);
  if (!Array.isArray(rigSize) || width !== rigSize[0] || height !== rigSize[1]) throw Error(`${path} does not match the current rig_size`);
  return { path, sha256 };
}

function previousDraftContext(root: string, project: JsonObject, id: string, manifest: FileSeal,
  files: FileSeal[], warnings: Finding[]): { previousDraft?: PreviousDraft } {
  if (Reflect.get(reviewJobHost, 'JOB_PREVIOUS_DRAFT_SCHEMA') !== PREVIOUS_DRAFT_SCHEMA) return {};
  const precedingId = previousPartsApproval(root, project, id)?.draft_id;
  if (typeof precedingId !== 'string') return {};
  const manifestBytes = publicationFile(root, manifest.path);
  if (jobHash(manifestBytes) !== manifest.sha256) {
    refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: ${manifest.path} differs from its publication seal; restore the retained parts manifest`);
  }
  const { rig_size: rigSize } = JSON.parse(manifestBytes.toString('utf8')) as { rig_size?: Json };
  let path = `drafts[${id}].files`;
  try {
    const current = sealedStack(root, project, publishedDraft(project, id), rigSize);
    path = `drafts[${precedingId}].files`;
    const preceding = publishedDraft(project, precedingId);
    const previous = sealedStack(root, project, preceding, rigSize);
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

/** Retain the official positional inventory, including duplicate paths/roles. */
export function draftPublishedContext(root: string, project: JsonObject, id: string): JobPublishedContext {
  const draft = publishedDraft(project, id);
  const painting = publishedSourcePainting(root, project, `drafts[${id}]`);
  const parts = draft.parts as JsonObject;
  const identities = [draft.config, ...(draft.config_inputs as JsonObject[] ?? []), ...(parts.files as JsonObject[]), ...(draft.files as JsonObject[])];
  const files = identities.map(raw => {
    const identity = raw as JsonObject;
    const path = String(identity.path), sha256 = String(identity.sha256);
    if (jobHash(publicationFile(root, path)) !== sha256) refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: ${path} differs from its retained hash; restore the draft or record a new id`);
    return { path, sha256 };
  });
  if (!files.some(file => file.path === painting.path)) files.push(painting);
  const manifestPath = `${String(parts.path)}/parts.json`;
  const manifest = publicationFile(root, manifestPath);
  const directory = dirname(join(root, manifestPath));
  const images = partsEnumerator.enumerate(directory).map(row => ({ ...row,
    sha256: jobHash(publicationFile(root, relative(root, resolve(directory, row.path)).split('\\').join('/'))) }));
  const plan = project.plan as JsonObject | undefined;
  return { selector: { kind: 'draft', id }, plan: plan ? { steps: (plan.steps as JsonObject[] ?? []).map(step => ({ id: String(step.id), hash: stepHash(step) })) } : null,
    parts: { enumeratorVersion: partsEnumerator.version, manifest: { path: manifestPath, sha256: jobHash(manifest) }, images },
    subjects: [],
    partIds: (JSON.parse(manifest.toString('utf8')).parts as { name: string }[]).map(part => part.name), files };
}

function draftManifest(root: string, project: JsonObject, draft: JsonObject, parts: NonNullable<JobPublishedContext['parts']>, rigging: boolean) {
  const id = String(draft.id);
  const painting = publishedSourcePainting(root, project, `drafts[${id}]`);
  const files = draft.files as JsonObject[];
  const models = files.filter(file => String(file.path).endsWith('/skeleton.model.json'));
  if (models.length > 1) refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: multiple compiled models are ambiguous; retain one draft output`);
  const revision = jobHash(`${JSON.stringify(draft, null, 2)}\n`);
  const identity = draftPackageIdentity(id, rigging);
  const legacyManifest = { schema: 'rig-review/1', id: identity.id, revision, title: `draft ${id}`,
    ...(models.length ? { model: models[0].path } : {}),
    references: parts.images.map((image, index) => ({ id: `image-${index}`, label: `${image.role} ${image.path}`, type: 'image',
      path: relative(root, resolve(root, dirname(parts.manifest.path), image.path)).split('\\').join('/') })),
    animations: [], checkpoints: [], authoring: files.filter(file => /\/(rig|motion|mesh_report)\.json$/.test(String(file.path)))
      .map(file => ({ label: String(file.path).split('/').at(-1), path: file.path })) };
  const producer = { config: String((draft.config as JsonObject).path), parts: String((draft.parts as JsonObject).path), source: painting.path };
  const panels = { schema: 'rig-review/panels@1', left: ['parts.list'], stage: ['parts.canvas'], toolbar: ['parts.layers'], side: ['parts.issues', 'act.submit'] };
  const manifest = { ...legacyManifest, producer, panels };
  return { identity, legacyManifest, panels, bytes: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) };
}

function matchesLegacyDraftManifest(existing: Buffer, { legacyManifest, panels }: ReturnType<typeof draftManifest>): boolean {
  const legacyPanelsBytes = Buffer.from(`${JSON.stringify({ ...legacyManifest, panels }, null, 2)}\n`);
  const legacyBytes = Buffer.from(`${JSON.stringify(legacyManifest, null, 2)}\n`);
  return existing.equals(legacyPanelsBytes) || existing.equals(legacyBytes);
}

export function prepareDraftManifest(root: string, project: JsonObject, id: string, path?: string): string {
  const context = draftPublishedContext(root, project, id);
  const draft = publishedDraft(project, id);
  const rigging = path === undefined
    ? riggingDraftOutput(draft)?.kind === 'mesh' && draftPublicationStage(root, project) === 'rigging'
    : path === draftPackageIdentity(id, true).path;
  const manifest = draftManifest(root, project, draft, context.parts!, rigging);
  const { identity, bytes } = manifest;
  if ((path !== undefined && path !== identity.path) || (rigging && riggingDraftOutput(draft)?.kind !== 'mesh')) {
    refuse('JOB_PUBLICATION_INVALID', `drafts[${id}]: result path differs from its draft publication; restore the writer manifest`);
  }
  path = identity.path;
  if (existsSync(join(root, path))) {
    const existing = publicationFile(root, path);
    if (!existing.equals(bytes)) {
      let orphaned = false;
      try {
        const retained: unknown = JSON.parse(existing.toString('utf8'));
        if (isObject(retained as Json)) {
          const prior = retained as JsonObject;
          const revisions = asArray(project.drafts).filter(isObject).map(item => jobHash(`${JSON.stringify(item, null, 2)}\n`));
          orphaned = prior.schema === 'rig-review/1' && prior.id === identity.id
            && typeof prior.revision === 'string' && /^[a-f0-9]{64}$/.test(prior.revision)
            && !revisions.includes(prior.revision)
            && !pendingPublications(root).some(entry => !isRecordResult(entry.result)
              && entry.result.path === path && entry.versionHash === prior.revision);
        }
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
