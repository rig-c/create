import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from './check-reads.ts';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnCommandSync } from './git-spawn.ts';
import { jobRuntimeExecArgv } from './job-writer.ts';
import { JOB_CHEST_LANDMARKS_ACT_SCHEMA, type JobPublishedChestLandmark } from '@rig-c/review/job-host';
import { readWriterBinding } from './job-outbox.ts';
import { refuse } from './refusal.ts';
import { asArray } from './check-context.ts';
import { type JsonObject } from './templates.ts';
import { type ReviewActKind, type DecodedReviewAct, type ChestReviewVerdictAct, object, id, failure } from './review-act-model.ts';
import { isDiscardReceipt } from './review-act-withdrawal.ts';
import { decodeReviewAct, decodeReviewResponse } from './review-act-decode.ts';

export const REVIEW_ACT_FETCH_TIMEOUT_MS = 10_000;
let defaultReviewActFetchTimeoutMs = REVIEW_ACT_FETCH_TIMEOUT_MS;

/** Override the default live Review fetch abort in tests; production keeps 10 s. */
export function setReviewActFetchTimeoutMs(timeoutMs = REVIEW_ACT_FETCH_TIMEOUT_MS): void {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new RangeError(`timeoutMs must be a positive safe integer, got ${String(timeoutMs)}`);
  }
  defaultReviewActFetchTimeoutMs = timeoutMs;
}

export interface ReviewActTransport {
  origin: string;
  jobId: string;
  actId: string;
  fetchCapability: string;
  kind?: Exclude<ReviewActKind, 'review-verdict' | 'reopen'>;
  timeoutMs?: number;
}

export interface BustPublicationQuery {
  root: string;
  jobId: string;
  publicationId: string;
  sourceHash: string;
}

/** Synchronous writers use the same authenticated fetch/decoder through the private runtime. */
export function fetchReviewActRuntime(transport: ReviewActTransport): { bytes: string } {
  const input = transport.timeoutMs === undefined && defaultReviewActFetchTimeoutMs !== REVIEW_ACT_FETCH_TIMEOUT_MS
    ? { ...transport, timeoutMs: defaultReviewActFetchTimeoutMs }
    : transport;
  return reviewActRuntime<{ bytes: string }>(input);
}

export function fetchBustPublicationSeeds(root: string, act: Pick<ChestReviewVerdictAct, 'jobId' | 'publicationId'> & {
  source: Pick<ChestReviewVerdictAct['source'], 'sourceHash'>;
}): readonly JobPublishedChestLandmark[] {
  const { jobId, publicationId, source: { sourceHash } } = act;
  return reviewActRuntime<{ seeds: JobPublishedChestLandmark[] }>(
    { root: realpathSync(root), jobId, publicationId, sourceHash }, 'bust-publication',
  ).seeds;
}

function reviewActRuntime<Result>(input: ReviewActTransport | BustPublicationQuery, action?: 'bust-publication'): Result {
  const child = spawnCommandSync([process.execPath, ...jobRuntimeExecArgv(), fileURLToPath(new URL('./review-act-runtime.ts', import.meta.url)),
    ...(action ? [action] : [])], { stdin: Buffer.from(JSON.stringify(input)) });
  let response: ({ ok: true } & Result) | { ok: false; code: string; message: string };
  try { response = JSON.parse(child.stdout.toString()); }
  catch { return failure('REVIEW_ACT_FETCH_REFUSED', 'fetch adapter failed'); }
  if (!response.ok) refuse(response.code, response.message);
  if (child.exitCode !== 0) failure('REVIEW_ACT_FETCH_REFUSED', 'fetch adapter did not complete');
  return response;
}

export function fetchReviewActBytes(transport: ReviewActTransport): string {
  return fetchReviewActRuntime(transport).bytes;
}

/** Only the route and fetch grant leave the binding reader. Never attach a host. */
export function reviewActTransport(root: string, actId: string): ReviewActTransport {
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const discarded = asArray(project.review_acts).findIndex(entry => isDiscardReceipt(entry) && entry.actId === actId);
  if (discarded !== -1) refuse('REVIEW_ACT_DISCARDED', `project.json.review_acts[${discarded}]: Review act ${actId} was discarded; publish the current target and submit a fresh comment in Review`);
  const binding = readWriterBinding(root);
  if (!binding) failure('JOB_BINDING_INVALID', 'writer binding is absent, open the live job first');
  if (binding.identity.root !== realpathSync(root) || !object(project.review_job)
    || project.review_job.jobId !== binding.jobId || project.review_job.origin !== binding.origin) failure('JOB_BINDING_INVALID', 'writer binding and project job locator disagree');
  let origin: URL;
  try { origin = new URL(binding.origin); } catch { return failure('JOB_BINDING_INVALID', 'writer route is invalid'); }
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.username || origin.password
    || origin.pathname !== '/' || origin.search || origin.hash || !id(binding.jobId) || !id(actId)) failure('JOB_BINDING_INVALID', 'fetch requires an exact loopback job route');
  return { origin: origin.origin, jobId: binding.jobId, actId, fetchCapability: binding.fetchCapability };
}

export async function fetchReviewAct(
  transport: ReviewActTransport,
  fetchAdapter: typeof fetch = fetch,
  timeoutMs = transport.timeoutMs ?? defaultReviewActFetchTimeoutMs,
): Promise<{ act: DecodedReviewAct; bytes: string }> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    return failure('REVIEW_ACT_FETCH_REFUSED', 'live Review fetch failed');
  }
  const requestId = randomUUID();
  const request = JSON.stringify({ schema: 'rig-review/job-api@2', verb: 'fetch-act', jobId: transport.jobId, actId: transport.actId, requestId });
  async function read(accept: string): Promise<Response> {
    try {
      const response = await fetchAdapter(`${transport.origin}/jobs/${transport.jobId}/api`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { authorization: `Bearer ${transport.fetchCapability}`, 'content-type': 'application/json', accept }, body: request,
      });
      if (!response.ok) return failure('REVIEW_ACT_FETCH_REFUSED', 'live Review refused fetch');
      return response;
    } catch { return failure('REVIEW_ACT_FETCH_REFUSED', 'live Review fetch failed'); }
  }
  if (transport.kind === 'parts-verdict' || transport.kind === 'interview-picks' || transport.kind === 'checkpoint' || transport.kind === 'signoff' || transport.kind === 'comments') return decodeReviewResponse(await (await read('application/json')).text(), transport.jobId, transport.actId, requestId, transport.kind);
  const raw = Buffer.from(await (await read('application/vnd.rig-review.act+json')).arrayBuffer());
  const bytes = new TextDecoder().decode(raw);
  const act = decodeReviewAct(bytes);
  if (act.jobId !== transport.jobId || act.actId !== transport.actId) failure('REVIEW_ACT_INVALID', 'fetched act identity differs from the request');
  if (act.schema === JOB_CHEST_LANDMARKS_ACT_SCHEMA && !Buffer.from(bytes).equals(raw)) {
    failure('REVIEW_ACT_INVALID', 'chest act export cannot be retained byte-for-byte as UTF-8 JSON');
  }
  return { act, bytes };
}
