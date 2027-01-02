import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DIRECTION_COMPOSE_SPEC } from './direction-compose.ts';
import { assembleOnlyDraftPath, assembleOnlyDraftTarget, assembleOnlyVersionFinding, assertDraftHasRig } from './draft-layout.ts';
import { jobHash, publicationVersionHash, readAcknowledgedPublication, type AcknowledgedPublication } from './job-outbox.ts';
import {
  compiledDraftManifestBytes, composedPublishedBuildFiles, draftPackageIdentity, draftPublishedContext,
  eligibleRigDraftModel, liveManifestPath, publicationFile, publishedSourcePainting,
} from './job-publication.ts';
import { refuse } from './refusal.ts';
import { asArray } from './check-context.ts';
import { stepHash } from './step-hash.ts';
import { type Json, type JsonObject } from './templates.ts';
import { type DraftReviewVerdictAct, type ReviewVerdictAct, isDraftReviewVerdict, object, file, failure } from './review-act-model.ts';
import { decodeReviewAct } from './review-act-decode.ts';

/** Exact #184 identity, discounting verdicts and exact evidence added after this receipt. */
export function reviewActVersionHash(project: JsonObject, act: ReviewVerdictAct, verdictsBefore?: number): string {
  const selector = act.source.selector;
  if (!selector || (selector.kind !== 'rig' && selector.kind !== 'post' && selector.kind !== 'draft' && selector.kind !== 'current')) {
    return failure('REVIEW_ACT_KIND_MISMATCH', 'a candidate publication cannot bind a version verdict');
  }
  if (!Array.isArray(project.versions)) return failure('REVIEW_ACT_SOURCE_STALE', 'versions are absent');
  const versions = project.versions.map(raw => {
    if (!object(raw) || !('version' in selector) || raw.n !== selector.version || verdictsBefore === undefined) return raw;
    const added = (Array.isArray(project.review_acts) ? project.review_acts : []).filter(object)
      .filter(receipt => receipt.version === raw.n && Number(receipt.verdict) >= verdictsBefore)
      .flatMap(receipt => Array.isArray(receipt.added_evidence) ? receipt.added_evidence : []);
    return { ...raw, evidence: Array.isArray(raw.evidence) ? raw.evidence.filter(entry => {
        const index = added.findIndex(value => isDeepStrictEqual(value, entry));
        if (index < 0) return true;
        added.splice(index, 1); return false;
      }) : raw.evidence,
      verdicts: Array.isArray(raw.verdicts) ? raw.verdicts.slice(0, verdictsBefore) : [] };
  });
  const hash = publicationVersionHash(Buffer.from(JSON.stringify({ versions })), { path: '', selector });
  if (!hash) return failure('REVIEW_ACT_SOURCE_STALE', 'reviewed version is absent');
  return hash;
}

function previousPublicationVerdict(project: JsonObject, act: ReviewVerdictAct): number | undefined {
  if (!Array.isArray(project.review_acts)) return undefined;
  const receipts = project.review_acts.filter(object).filter(entry => {
    if (entry.kind === 'review-verdict' && entry.draft_id !== undefined) return false;
    if (entry.kind === 'parts-verdict' || entry.kind === 'interview-picks' || entry.kind === 'checkpoint' || entry.kind === 'signoff' || entry.kind === 'comments' || entry.kind === 'discarded' || entry.jobId !== act.jobId || typeof entry.bytes !== 'string') return false;
    return decodeReviewAct(entry.bytes).publicationId === act.publicationId;
  });
  return receipts.length ? Math.min(...receipts.map(entry => Number(entry.verdict))) : undefined;
}

export function reviewActPublicationWarning(root: string, project: JsonObject, act: ReviewVerdictAct): string | null {
  const receipt = readAcknowledgedPublication(root, act.jobId, act.publicationId);
  if (!receipt) return 'REVIEW_ACT_VERSION_UNVERIFIED: project.json.review_acts: publication receipt is absent, so the first-ingest version-entry check was skipped; retain acknowledged publications for future ingests';
  if (!isDeepStrictEqual(receipt.result.selector, act.source.selector) || receipt.versionHash !== reviewActVersionHash(project, act, previousPublicationVerdict(project, act))) {
    failure('REVIEW_ACT_SOURCE_STALE', 'version entry differs from its acknowledged publication');
  }
  return null;
}

export function assertReviewActSource(root: string, project: JsonObject, act: ReviewVerdictAct): void {
  if (isDraftReviewVerdict(act)) { assertDraftReviewActSource(root, project, act); return; }
  assertVersionReviewActSource(root, project, act.source);
}

export function assertVersionReviewActSource(root: string, project: JsonObject, source: Exclude<ReviewVerdictAct, DraftReviewVerdictAct>['source']): void {
  const stale = (detail: string): never => failure('REVIEW_ACT_SOURCE_STALE', detail);
  const selector = source.selector!;
  if ('version' in selector) {
    assertDraftHasRig(assembleOnlyDraftTarget(project, selector.version), 'project.json.review_acts');
  }
  assertDraftHasRig(assembleOnlyDraftPath(root, project, source.model?.path), 'project.json.review_acts.source.model');
  const version = (project.versions as JsonObject[] | undefined)?.find(v => v.n === ('version' in selector ? selector.version : -1));
  if (!version || version.kind !== selector.kind || selector.kind === 'post' && version.rig_version !== selector.rigVersion) stale('reviewed version selection changed');
  const rig = selector.kind === 'post' ? selector.rigVersion : selector.kind === 'rig' ? selector.version : -1;
  const rigVersion = (project.versions as JsonObject[]).find(v => v.n === rig);
  for (const candidate of [version, rigVersion]) {
    if (!candidate) continue;
    const finding = assembleOnlyVersionFinding(root, project, candidate, 'project.json.review_acts');
    if (finding) refuse(finding.code, finding.message);
  }
  const retained = object(rigVersion?.review_package) ? rigVersion.review_package : null;
  const boundFile = (identity: { readonly path: string; readonly sha256: string }): void => {
    try { if (jobHash(publicationFile(root, identity.path)) !== identity.sha256) stale(`${identity.path} changed`); }
    catch { stale(`${identity.path} is missing or changed`); }
  };
  boundFile(source.model!);
  let composed = false;
  if (selector.kind === 'post') {
    if (source.direction!.path !== `evidence/direction/v${selector.version}.json`) stale('displayed direction is not the retained post direction');
    boundFile(source.direction!);
    const provenance = object(version!.provenance) ? version!.provenance : null;
    if (!object(provenance?.direction) || !isDeepStrictEqual(provenance.direction, source.direction)) stale('post direction binding changed');
    let rawDirection: JsonObject | undefined;
    try {
      const parsed: unknown = JSON.parse(publicationFile(root, source.direction!.path).toString('utf8'));
      if (object(parsed)) rawDirection = parsed;
    } catch { /* Legacy post path below. */ }
    if (rawDirection?.schema === DIRECTION_COMPOSE_SPEC) {
      composed = true;
      if (source.parts !== null) stale('composed post does not bind parts');
      let published: ReturnType<typeof composedPublishedBuildFiles>;
      try { published = composedPublishedBuildFiles(root, project, selector.version); }
      catch { return stale('composed post build or direction changed'); }
      const prefix = `${String((published.doc.compose as JsonObject).out)}/check/build/`;
      if (!source.model!.path.startsWith(prefix) || !isDeepStrictEqual(source.model, published.doc.model)
        || !published.files.some(row => isDeepStrictEqual(row, source.model))) {
        stale('displayed model is not the retained composed model');
      }
    }
  }
  if (!composed) {
    if (source.model!.path !== `derived/review/v${rig}/out/check/build/skeleton.model.json`) stale('displayed model is not the retained rig model');
    if (!retained || !Array.isArray(retained.files)) stale('retained review package is absent');
    for (const raw of retained!.files as Json[]) {
      if (!file(raw)) return stale('retained review package identity is malformed');
      boundFile({ path: `derived/review/v${rig}/${raw.path}`, sha256: String(raw.sha256) });
    }
    const parts = source.parts;
    if (!parts) return stale('parts binding is absent');
    const partsRoot = typeof retained!.from === 'string' ? retained!.from : `derived/review/v${rig}/out`;
    if (parts.manifest.path !== `${partsRoot}/parts.json`) stale('parts producer root changed');
    boundFile(parts.manifest);
    for (const row of parts.images) boundFile({ path: join(dirname(parts.manifest.path), row.path), sha256: row.sha256 });
  }
  const manifestPath = liveManifestPath(root, project, 'version' in selector ? selector.version : -1, source.package);
  let manifest: JsonObject;
  try { manifest = JSON.parse(publicationFile(root, manifestPath).toString('utf8')); }
  catch { return stale('published review manifest is absent or unreadable'); }
  if (manifest.id !== source.package.id || manifest.revision !== source.package.revision
    || manifest.model !== source.model!.path || (manifest.direction ?? null) !== (source.direction?.path ?? null)) stale('published package identity changed');
  if (source.plan) {
    const plan = object(project.plan) ? project.plan : null;
    const steps = Array.isArray(plan?.steps) ? plan.steps : [];
    if (!isDeepStrictEqual(source.plan.steps, steps.map(raw => ({ id: object(raw) ? raw.id : null, hash: object(raw) ? stepHash(raw) : null })))) stale('displayed plan step identities changed');
  }
}

export function assertDraftReviewActSource(root: string, project: JsonObject, act: DraftReviewVerdictAct): NonNullable<AcknowledgedPublication['draftReview']> {
  const source = act.source;
  const { id } = source.selector;
  const publication = readAcknowledgedPublication(root, act.jobId, act.publicationId);
  const binding = publication?.draftReview;
  const stale = (): never => failure('REVIEW_ACT_SOURCE_STALE', `draft ${id} does not match its acknowledged rigging publication`);
  const drafts = asArray(project.drafts).filter(object).filter(draft => draft.id === id);
  if (!binding || drafts.length !== 1 || publication.result.path !== draftPackageIdentity(id).path
    || !isDeepStrictEqual(publication.result.selector, source.selector)
    || publication.versionHash !== jobHash(`${JSON.stringify(drafts[0], null, 2)}\n`)
    || !publication.subjects?.some(subject => subject.kind === 'review-verdict' && subject.stage === 'rig-review')
    || binding.projectHash !== source.projectHash || binding.sourceHash !== source.sourceHash || !isDeepStrictEqual(binding.model, source.model)) return stale();
  try {
    const context = draftPublishedContext(root, project, id);
    const manifest = JSON.parse(compiledDraftManifestBytes(root, project, drafts[0], context.parts!).toString('utf8'));
    if (!isDeepStrictEqual(context.parts, source.parts) || !isDeepStrictEqual(eligibleRigDraftModel(drafts[0]), source.model)
      || !isDeepStrictEqual(publishedSourcePainting(root, project, `drafts[${id}]`), binding.painting)
      || manifest.id !== source.package.id || manifest.revision !== source.package.revision || manifest.model !== source.model.path) return stale();
  } catch { return stale(); }
  return binding;
}
