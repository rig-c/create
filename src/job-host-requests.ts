import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { asArray, isObject, type Finding } from './check-context.ts';
import { assembleOnlyDraftTarget, assembleOnlyVersionFinding, assertDraftHasRig, readAssembleOnlyDraftTarget } from './draft-layout.ts';
import { DirectionError } from './direction.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { draftPublicationStage, draftPublishedContext, eligibleRigDraftModel, inspectCurrentPublication, inspectNumberedPostPublication, publicationFile, publicationSelector, publishedDraft, riggingDraftPartsChange } from './job-publication.ts';
import { CURRENT_PUBLICATION_OUTPUTS, jobHash, readWriterBinding, type CurrentPublicationOutput, type CurrentPublicationSelector, type NumberedPublicationSelector } from './job-outbox.ts';
import { checkReviewPackages } from './review-package.ts';
import type { JsonObject } from './templates.ts';
import { requireOwnerLanguage } from './owner-language.ts';

/** The stages whose record consumes a draft: `job open` publishes the latest one there. */
const DRAFT_OPEN_STAGES = ['parts', 'parts-review'];

export function assertRequestedDraft(root: string, requested?: string, now = Date.now()): { bytes: Buffer; ids: string[]; stage: string | null; draftId?: string } {
  root = realpathSync(root);
  const bytes = readFileSync(join(root, 'project.json'));
  const project = JSON.parse(bytes.toString('utf8')) as JsonObject;
  const ids = (Array.isArray(project.drafts) ? project.drafts : []).map(draft => (draft as { id?: unknown })?.id).filter((id): id is string => typeof id === 'string');
  if (requested !== undefined && !ids.includes(requested)) {
    refuse('JOB_DRAFT_UNKNOWN', `project.json.drafts: no recorded draft has id ${requested}; drafts[] is read-only — name a recorded draft id, or record current outputs with rig-create record parts --from <dir> --config <file> and inspect with rig-create job open --current parts`);
  }
  const stage = draftPublicationStage(root, project, now);
  if (requested !== undefined && stage === 'rigging') {
    const draft = publishedDraft(project, requested);
    const change = riggingDraftPartsChange(root, project, draft, stage);
    if (change) refuse(change.code, change.message);
    if (eligibleRigDraftModel(draft)) draftPublishedContext(root, project, requested);
  }
  const draftId = requested ?? (DRAFT_OPEN_STAGES.includes(String(stage)) ? ids.at(-1) : undefined);
  return { bytes, ids, stage, ...(draftId === undefined ? {} : { draftId }) };
}

/** Validate an explicit registered rig or post before job open installs a binding or starts a host. */
export function assertRequestedRig(root: string, requested?: string, draft?: string): NumberedPublicationSelector | undefined {
  if (requested === undefined) return undefined;
  if (draft !== undefined) refuse('JOB_BINDING_INVALID', 'project.json: job open takes either --draft <id> or --rig <n>; choose one recorded result');
  const n = Number(requested.replace(/^v/, ''));
  if (!Number.isSafeInteger(n) || n < 1) {
    assertDraftHasRig(readAssembleOnlyDraftTarget(root, requested), 'project.json.versions');
    refuse('JOB_PUBLICATION_INVALID', 'project.json.versions: --rig needs a positive registered rig or post version (1 or v1); choose its recorded number');
  }
  root = realpathSync(root);
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  assertDraftHasRig(assembleOnlyDraftTarget(project, requested), 'project.json.versions');
  const matches = asArray(project.versions).filter(version => isObject(version) && version.n === n);
  if (matches.length === 1 && isObject(matches[0])) {
    const finding = assembleOnlyVersionFinding(root, project, matches[0], `versions[v${n}]`);
    if (finding) refuse(finding.code, finding.message);
  }
  if (matches.length !== 1 || !isObject(matches[0]) || !['rig', 'post'].includes(String(matches[0].kind))) {
    refuse('JOB_PUBLICATION_INVALID', `versions[v${n}]: --rig needs one recorded rig or post version; choose an existing result number`);
  }
  const selector = publicationSelector(project, n);
  const rig = selector.kind === 'post' ? selector.rigVersion : n;
  if (selector.kind === 'post') assertDraftHasRig(assembleOnlyDraftTarget(project, rig), `versions[v${n}].rig_version`);
  const parents = asArray(project.versions).filter(version => isObject(version) && version.n === rig && version.kind === 'rig');
  if (parents.length !== 1 || !isObject(parents[0])) refuse('JOB_PUBLICATION_INVALID', `versions[v${n}].rig_version: restore the one recorded parent rig before job open`);
  const rigVersion = parents[0];
  if (selector.kind === 'post') {
    const finding = assembleOnlyVersionFinding(root, project, rigVersion, `versions[v${rig}]`);
    if (finding) refuse(finding.code, finding.message);
    try {
      // A composed post is sealed by its own build, while still binding the recorded parent above.
      if (inspectNumberedPostPublication(root, project, n).composed) return selector;
    } catch (error) {
      if (error instanceof DirectionError) refuse(error.code, error.message);
      throw error;
    }
  }
  const pkg = rigVersion.review_package;
  if (!isObject(pkg) || !Array.isArray(pkg.files) || pkg.files.length === 0) {
    refuse('JOB_PUBLICATION_INVALID', `versions[v${rig}].review_package: retained package identity is missing; restore the recorded package before job open`);
  }
  publicationFile(root, `derived/review/v${rig}/out/check/build/skeleton.model.json`);
  const context = {
    dir: root,
    // Explicit publication requires package integrity even for a pre-interview rig.
    project: { ...project, versions: asArray(project.versions).map(version => version === rigVersion ? { ...rigVersion, pre_interview: false } : version) },
    refusals: [] as Finding[], warnings: [] as Finding[],
  };
  checkReviewPackages(context);
  const failure = context.refusals[0];
  if (failure) refuse(failure.code, `${failure.message}; restore the frozen review package before job open`);
  return selector;
}

/** Validate `--current <parts|rig|direction>` before any file write or Review host startup. */
export function assertRequestedCurrent(
  root: string,
  requested?: string,
  draft?: string,
  rig?: string,
): CurrentPublicationSelector | undefined {
  if (requested === undefined) return undefined;
  if (draft !== undefined || rig !== undefined) {
    refuse('JOB_BINDING_INVALID', 'project.json: job open takes one of --draft, --rig or --current; choose one recorded result', USAGE_EXIT);
  }
  if (!(CURRENT_PUBLICATION_OUTPUTS as readonly string[]).includes(requested)) {
    refuse('JOB_BINDING_INVALID', 'project.json: job open --current expects parts, rig or direction', USAGE_EXIT);
  }
  const output = requested as CurrentPublicationOutput;
  root = realpathSync(root);
  const bytes = readFileSync(join(root, 'project.json'));
  const project = JSON.parse(bytes.toString('utf8')) as JsonObject;
  requireOwnerLanguage(project);
  const record = jobHash(bytes);
  // An existing host may reuse its acknowledged publication with older record
  // bytes. Count the new record under the lock only if the page is republished.
  const hasLocalBinding = output === 'direction' && readWriterBinding(root)?.identity.root === root;
  inspectCurrentPublication(root, project, output, record, [], hasLocalBinding ? 0 : bytes.length);
  return { kind: 'current', output, record };
}
