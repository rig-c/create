import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { startJobHost, type JobHostOptions, type JobOwnerHost, type JobPublicationV3 } from '@rig-c/review/job-host';
import { asArray, isObject } from './check-context.ts';
import { Refusal, refuse } from './refusal.ts';
import { draftPackageIdentity, prepareCurrentManifest, prepareDraftManifest, prepareLiveManifest, readPublished, readRecordPublished, recordOptionSets } from './job-publication.ts';
import { acknowledgePublication, failPublication, jobHash, pendingPublications, publicationVersionHash, readAcknowledgedPublication, reconcilePublication, isPublicationTime, isRecordResult, type AcknowledgedPartsDisplay, type CreateJobSelector, type PublicationResult, type JobIdentity, type PendingPublication, type PublicationSubject } from './job-outbox.ts';
import { refusePendingJobAsks } from './job-close.ts';
import type { JsonObject } from './templates.ts';
import { postJobProgress } from './job-progress.ts';
import { isCurrentProject } from './current.ts';
import { reviewInterviewPublication } from './interview-publication.ts';
import { attachCreateJob } from './job-host-attachment.ts';

export async function publishPending(
  entry: PendingPublication,
  requested?: JobIdentity,
  beforeAttach?: () => void | Promise<void>,
  startHost: (options: JobHostOptions) => Promise<JobOwnerHost> = startJobHost,
  onPublished?: (publication: { publicationId: string; replaced: boolean }) => void,
  now?: number,
): Promise<void> {
  const host = await attachCreateJob(entry, requested, beforeAttach, startHost, now);
  try {
    const reportsProgress = await postJobProgress(entry.root, host, { phase: 'publish', text: 'Preparing the Review publication', step: { i: 1, n: 2 } });
    const bytes = readFileSync(join(entry.root, 'project.json'));
    if (publicationVersionHash(bytes, entry.result) !== entry.versionHash) refuse('JOB_PUBLICATION_STALE', 'project.json: pending version changed; restore its retained entry/files before reconciling');
    const currentHash = jobHash(bytes);
    if (currentHash !== entry.recordHash) {
      entry.recordHash = currentHash;
      delete entry.generation;
      delete entry.commit;
      if (!isRecordResult(entry.result) && entry.result.selector?.kind === 'current') {
        entry.result = { ...entry.result, selector: { ...entry.result.selector, record: currentHash } };
      }
    }
    const project = JSON.parse(bytes.toString('utf8')) as JsonObject;
    const selector = entry.result.selector;
    const isCurrentSelector = selector?.kind === 'current';
    const viewOnly = isCurrentSelector || (isCurrentProject(project) && (selector?.kind === 'rig' || selector?.kind === 'post'));
    let subjects: readonly PublicationSubject[];
    if (isRecordResult(entry.result)) {
      subjects = readRecordPublished({ root: entry.root, record: { path: 'project.json', sha256: entry.recordHash }, result: entry.result, phase: 'inventory' }, now).subjects;
    } else {
      if (!entry.result.selector) refuse('JOB_PUBLICATION_INVALID', 'project.json: a result selector is required for reconciliation');
      if (entry.result.selector.kind === 'draft') prepareDraftManifest(entry.root, project, entry.result.selector.id, entry.result.path);
      else if (entry.result.selector.kind === 'current') prepareCurrentManifest(entry.root, project, entry.result.selector.output, entry.recordHash);
      else prepareLiveManifest(entry.root, project, entry.result.selector.version);
      subjects = (await readPublished({ root: entry.root, record: { path: 'project.json', sha256: entry.recordHash }, result: entry.result as Parameters<typeof readPublished>[0]['result'] })).subjects;
    }
    const beforePublishAt = isCurrentSelector && selector.output === 'parts' ? new Date().toISOString() : undefined;
    const status = host.session.status();
    if (entry.generation === undefined) {
      if (isRecordResult(entry.result)) {
        // A recovered outbox entry may not have reached its first guarded attempt.
        await refusePendingJobAsks(entry.root, entry.jobId, host, entry.result);
      } else if (selector && (viewOnly || selector.kind === 'draft' && status.publication && 'selection' in status.publication.source)) {
        // A record published earlier in this reconcile can have opened a new ask.
        await refusePendingJobAsks(entry.root, entry.jobId, host, selector);
      }
      entry.generation = status.generation;
      if (isCurrentSelector) entry.generationKeyed = true;
    }
    entry.phase = 'pending';
    failPublication(entry.root, entry, entry.failure);
    // Current outputs can return as head at a later generation with identical bytes.
    // Keep the original key for an in-flight legacy request, including a lost acknowledgment.
    const attempt = jobHash(JSON.stringify((entry.generationKeyed || isRecordResult(entry.result) || selector?.kind === 'draft')
      ? [entry.id, entry.recordHash, entry.generation]
      : [entry.id, entry.recordHash]));
    const request = {
      schema: isRecordResult(entry.result) ? 'rig-review/job-api@3' : entry.identity.apiSchema, verb: 'publish', jobId: entry.jobId,
      requestId: attempt, idempotencyKey: attempt, expectedGeneration: entry.generation,
      result: entry.result, freeze: { kind: 'producer-held', holdId: entry.id, record: { path: 'project.json', sha256: entry.recordHash } },
    };
    if (reportsProgress) {
      await postJobProgress(entry.root, host, { phase: 'publish', text: 'Sending the publication to Review', step: { i: 2, n: 2 } });
    }
    const response = await host.ports.handleJobApi(new Request(`${host.origin}/jobs/${entry.jobId}/api`, {
      method: 'POST', headers: { authorization: `Bearer ${host.session.hostCredentials().agent}`, 'content-type': 'application/json' },
      body: JSON.stringify(request),
    }));
    const result = await response.json() as { schema: string; ok: boolean; error?: { code: string; message?: string }; value?: {
      publicationId: string; generation: number;
      publishedAt?: JobPublicationV3['publishedAt'];
      source?: JobPublicationV3['source'];
      seeded?: unknown;
    } };
    if (result.schema !== request.schema || !result.ok) {
      const code = result.error?.code ?? 'JOB_PUBLICATION_INVALID';
      // Neither rejection applied this request. The next reconcile must run the guard again.
      const staleGeneration = code === 'JOB_GENERATION_STALE' && (viewOnly || isRecordResult(entry.result));
      const legacyKeyConflict = code === 'JOB_IDEMPOTENCY_CONFLICT' && isCurrentSelector && !entry.generationKeyed;
      if (result.schema === request.schema && (staleGeneration || legacyKeyConflict)) delete entry.generation;
      const reason = typeof result.error?.message === 'string' && result.error.message.trim() ? `: ${result.error.message}` : '';
      refuse(code, `project.json: publication of record ${entry.recordHash} was refused by review (${code})${reason}; run rig-create job reconcile after restoring the bound sources`);
    }
    if (!result.value || typeof result.value !== 'object' || Array.isArray(result.value)) {
      refuse('JOB_OUTBOX_INVALID', 'project.json: publication response lacks its identity; reconcile the pending publication');
    }
    const draftIdentity = selector?.kind === 'draft' ? draftPackageIdentity(selector.id, true) : undefined;
    let draftSource;
    if (draftIdentity && entry.result.path === draftIdentity.path) {
      const source = result.value.source;
      if (!source || !('package' in source) || source.package?.id !== draftIdentity.id || source.package.revision !== entry.versionHash
        || !isDeepStrictEqual(source.selector, selector) || source.projectHash !== entry.recordHash
        || !/^[a-f0-9]{64}$/.test(source.sourceHash)) {
        refuse('JOB_PUBLICATION_INVALID', 'project.json: Review acknowledged a different rigging draft source; reconcile the retained draft');
      }
      draftSource = { sourceHash: source.sourceHash, projectHash: source.projectHash };
    }
    const { publicationId, generation, seeded } = result.value;
    if (seeded !== undefined && seeded !== true) {
      refuse('JOB_OUTBOX_INVALID', 'project.json: Review publication acknowledgment has an invalid seeded marker; reconcile the original pending publication');
    }
    const prior = readAcknowledgedPublication(entry.root, entry.jobId, publicationId);
    // An exact replay keeps the old receipt's authority for historical act decoders.
    const replay = prior?.requestId === attempt ? prior : undefined;
    let partsDisplay: AcknowledgedPartsDisplay | undefined = replay?.partsDisplay;
    if (!replay && selector?.kind === 'current' && selector.output === 'parts') {
      const { source, publishedAt } = result.value;
      if (!source || !('parts' in source) || !source.parts || !isDeepStrictEqual(source.selector, selector) || source.projectHash !== entry.recordHash
        || !/^[a-f0-9]{64}$/.test(source.sourceHash) || publishedAt !== undefined && !isPublicationTime(publishedAt)) {
        refuse('JOB_PUBLICATION_INVALID', 'project.json: Review did not acknowledge the sealed current Parts source; publish current Parts again');
      }
      // The reply followed Review's commit. The first verified observation is a
      // conservative floor on older servers, including when the first reply was lost.
      partsDisplay = { sourceHash: source.sourceHash, parts: source.parts, observedAt: new Date().toISOString(),
        ...(publishedAt === undefined ? {} : { publishedAt }),
        ...(beforePublishAt !== undefined && generation > status.generation ? { beforePublishAt } : {}) };
    }
    const acknowledgedSubjects = replay ? replay.subjects : viewOnly && !isCurrentSelector
      ? host.session.retainedSource(publicationId).subjects : subjects;
    let interview = replay?.interview;
    if (!replay && isRecordResult(entry.result) && entry.result.kind === 'option-set') {
      const source = result.value.source;
      const evidence = source && reviewInterviewPublication({ source, publishedAt: result.value.publishedAt }, entry.recordHash);
      if (!evidence || !isDeepStrictEqual(evidence.sets.map(({ questionId, setId }) => ({ questionId, setId })), recordOptionSets(entry.result))) {
        refuse('JOB_PUBLICATION_INVALID', 'project.json: Review acknowledged different interview options; reconcile the retained option-set publication');
      }
      interview = evidence;
    }
    acknowledgePublication(entry, publicationId, generation, attempt, acknowledgedSubjects,
      replay ? replay.draftSource : draftSource, replay?.draftReview,
      { interview, partsDisplay, ...(seeded === true ? { seeded } : {}) });
    onPublished?.({ publicationId: result.value.publicationId, replaced: Boolean(status.publication && status.publication.publicationId !== result.value.publicationId) });
  } finally { host.stop(); }
}

/**
 * Receipt IDs are hashes and carry no order, so pending entries go in record order (#849).
 * Record results go first: a draft or version published before them could invalidate the
 * generation a queued record publication reserved. Drafts follow in project.drafts order,
 * then rig and post versions by number, so the newest version ends as the page head.
 * `last` names the entry the caller asked for; it goes last and ends as the head.
 */
function inRecordOrder(root: string, entries: PendingPublication[], last?: string): PendingPublication[] {
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const drafts = asArray(project.drafts).map(draft => isObject(draft) ? draft.id : undefined);
  const unknown = Number.MAX_SAFE_INTEGER;
  const rank = (entry: PendingPublication): [number, number] => {
    if (entry.id === last) return [3, 0];
    if (isRecordResult(entry.result)) return [0, 0];
    const selector = entry.result.selector;
    if (selector?.kind === 'draft') {
      const index = drafts.indexOf(selector.id);
      return [1, index < 0 ? unknown : index];
    }
    return [2, selector && 'version' in selector && typeof selector.version === 'number' ? selector.version : unknown];
  };
  return entries.map((entry, index) => ({ entry, index, rank: rank(entry) }))
    .sort((left, right) => left.rank[0] - right.rank[0] || left.rank[1] - right.rank[1] || left.index - right.index)
    .map(item => item.entry);
}

/** The label `job open` prints for a publication result. */
export function resultLabel(result: PublicationResult): string {
  if (isRecordResult(result)) {
    return result.kind === 'plan' ? 'plan' : `option-set ${recordOptionSets(result).map(({ questionId, setId }) => `${questionId}/${setId}`).join(', ')}`;
  }
  return result.selector ? selectorLabel(result.selector) : 'publication';
}

/** One line for every pending publication a `job open` published besides the one it asked for (#849). */
function pendingPublishedLines(published: readonly PendingPublication[], target: string): string[] {
  return published.filter(entry => entry.id !== target).map(entry => `job: pending ${resultLabel(entry.result)} published`);
}

/** Publish every pending entry under the caller's job lock. */
export async function reconcileLocked(
  root: string,
  publish: (entry: PendingPublication) => Promise<unknown> = entry => publishPending(entry, undefined, undefined, undefined, undefined, now),
  now?: number,
  last?: string,
): Promise<{ count: number; published: PendingPublication[] }> {
  const published: PendingPublication[] = [];
  const entries = inRecordOrder(root, pendingPublications(root, true), last);
  for (const entry of entries) {
    try {
      await reconcilePublication(root, entry, async item => {
        await publish(item);
      });
    } catch (error) {
      const failure = error instanceof Refusal ? { code: error.code, message: error.message }
        : { code: 'JOB_PUBLISH_PENDING', message: 'project.json: host publication failed; restore the live host before rig-create job reconcile' };
      failPublication(root, entry, failure);
      const status = !isRecordResult(entry.result) && entry.result.selector?.kind === 'current'
        ? `${resultLabel(entry.result)} for record ${entry.recordHash} is awaiting Review acknowledgment`
        : `record ${entry.recordHash} remains pending`;
      refuse('JOB_PUBLISH_PENDING', `project.json: ${status} (${failure.code}: ${failure.message}); run rig-create job reconcile after restoring the sources, or job close --retire-refused to archive failed publications and close without publishing them`);
    }
    published.push(entry);
  }
  return { count: entries.length, published };
}

/** Keep the requested publication's ID even if reconciliation advances the page head. */
export async function reconcileOpenPublication(
  root: string, target: string, now: number, last?: string, startHost?: typeof startJobHost,
) {
  let publicationId: string | undefined;
  const { published } = await reconcileLocked(root, entry =>
    publishPending(entry, undefined, undefined, startHost, publication => {
      if (entry.id === target) publicationId = publication.publicationId;
    }, now), now, last);
  if (publicationId === undefined) {
    refuse('JOB_OUTBOX_INVALID', 'project.json: reconciliation did not acknowledge the requested publication; inspect the Review job and retry rig-create job open');
  }
  return { publicationId, others: pendingPublishedLines(published, target) };
}

export function selectorLabel(selector: CreateJobSelector): string {
  if (selector.kind === 'draft') return `draft ${selector.id}`;
  if (selector.kind === 'current') return `current ${selector.output}`;
  return `${selector.kind} v${selector.version}`;
}
