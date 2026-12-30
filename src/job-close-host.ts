import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { startJobHost, type JobHostAttachFailure, type JobHostOptions, type JobHostReuseBinding, type JobOwnerHost, type JobPublicationReader } from '@rig-c/review/job-host';
import { relocatedReviewJobRemedy } from './check-review-comments.ts';
import { shellWord } from './job-acts.ts';
import { hostPortRefuses } from './job-host-state.ts';
import { reportOwnerSubmitRefusal } from './job-refusal.ts';
import { jobHostStateRoot, privateJson, type JobIdentity, type WriterBinding } from './job-outbox.ts';
import { currentJobIdentity } from './job-publication.ts';
import { refuse } from './refusal.ts';

function isAttachRefused(error: unknown): error is Extract<JobHostAttachFailure, { code: 'JOB_HOST_ATTACH_REFUSED' }> {
  return typeof error === 'object' && error !== null
    && (error as { code?: unknown }).code === 'JOB_HOST_ATTACH_REFUSED'
    && typeof (error as { reason?: unknown }).reason === 'string'
    && typeof (error as { phase?: unknown }).phase === 'string';
}

function isReuseMismatch(error: unknown): error is Extract<JobHostAttachFailure, { code: 'JOB_HOST_REUSE_MISMATCH' }> {
  return typeof error === 'object' && error !== null
    && (error as { code?: unknown }).code === 'JOB_HOST_REUSE_MISMATCH'
    && typeof (error as { field?: unknown }).field === 'string'
    && 'expected' in error && 'actual' in error;
}

function closeReuseBinding(identity: JobIdentity): JobHostReuseBinding {
  return {
    root: identity.root,
    stateDir: identity.stateDir,
    fingerprint: identity.fingerprint,
    reviewer: { id: identity.reviewer.id, role: identity.reviewer.role },
    readerId: identity.readerId,
    bindingId: identity.bindingId,
    partsEnumeratorId: identity.partsEnumeratorId,
    partsEnumeratorVersion: identity.enumeratorVersion,
    apiSchema: identity.apiSchema as JobHostReuseBinding['apiSchema'],
    actSchema: identity.actSchema as JobHostReuseBinding['actSchema'],
  };
}

export const failClosedCloseReadPublished: JobPublicationReader = async () => {
  refuse('JOB_HOST_REUSE_MISMATCH', 'project.json: close attach must not invoke readPublished; reopen the live job at the current pin before publishing');
};

export function failClosedCloseEnumerate(): never {
  refuse('JOB_HOST_REUSE_MISMATCH', 'project.json: close attach must not invoke partsEnumerator.enumerate; reopen the live job at the current pin before publishing');
}

export async function failClosedCloseInstallBinding(): Promise<never> {
  refuse('JOB_HOST_REUSE_MISMATCH', 'project.json: close attach must not install a writer binding');
}

export function closeHostOptions(binding: WriterBinding): JobHostOptions {
  const { identity } = binding;
  return {
    root: identity.root,
    stateDir: identity.stateDir,
    fingerprint: identity.fingerprint,
    reviewer: { id: identity.reviewer.id, role: identity.reviewer.role },
    readerId: identity.readerId,
    readPublished: failClosedCloseReadPublished,
    ...(identity.publicationMode ? { publicationMode: identity.publicationMode, readRecordPublished: () => refuse('JOB_HOST_REUSE_MISMATCH', 'project.json: close attach must not invoke the record reader; reopen the live job before publishing') } : {}),
    partsEnumeratorId: identity.partsEnumeratorId,
    partsEnumerator: {
      version: identity.enumeratorVersion,
      enumerate: failClosedCloseEnumerate,
    },
    bindingId: identity.bindingId,
    installWriterBinding: failClosedCloseInstallBinding,
    onRefusal: reportOwnerSubmitRefusal,
    reuseOnly: {
      expected: {
        jobId: binding.jobId,
        origin: binding.origin,
        listenerIncarnation: binding.listenerIncarnation,
        binding: closeReuseBinding(identity),
      },
    },
  };
}

export function assertStoredCloseBinding(root: string, binding: WriterBinding): void {
  const identity = binding.identity as Partial<JobIdentity> | null | undefined;
  if (
    typeof identity !== 'object' || identity === null
    || typeof identity.root !== 'string'
    || typeof identity.stateDir !== 'string'
    || typeof identity.fingerprint !== 'string'
    || typeof identity.reviewer !== 'object' || identity.reviewer === null
    || typeof identity.reviewer.id !== 'string'
    || (identity.reviewer.role !== 'owner' && identity.reviewer.role !== 'delegate')
    || typeof identity.readerId !== 'string'
    || typeof identity.bindingId !== 'string'
    || typeof identity.partsEnumeratorId !== 'string'
    || typeof identity.apiSchema !== 'string'
    || typeof identity.actSchema !== 'string'
    || typeof identity.enumeratorVersion !== 'string'
  ) {
    refuse('JOB_BINDING_INVALID', 'project.json: malformed private live-job binding; reopen the job through rig-create job open');
  }
  if (identity.root !== root) {
    const remedy = relocatedReviewJobRemedy(root, identity)?.message ?? 'restore the bound host configuration, then run rig-create job close';
    refuse('JOB_HOST_REUSE_MISMATCH', `project.json: root expected=${JSON.stringify(identity.root)} found=${JSON.stringify(root)}. ${remedy}`);
  }
  let project: { review_job?: unknown };
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw Error();
    project = parsed as { review_job?: unknown };
  } catch {
    refuse('PROJECT_JSON_INVALID', 'project.json: project record is not a JSON object');
  }
  if (project.review_job !== undefined) {
    if (
      typeof project.review_job !== 'object' || project.review_job === null || Array.isArray(project.review_job)
      || typeof (project.review_job as { jobId?: unknown }).jobId !== 'string'
      || typeof (project.review_job as { origin?: unknown }).origin !== 'string'
    ) {
      refuse('JOB_BINDING_INVALID', 'project.json: malformed review_job locator; reopen the job through rig-create job open');
    }
    const locator = project.review_job as { jobId: string; origin: string };
    if (locator.jobId !== binding.jobId) {
      refuse('JOB_HOST_REUSE_MISMATCH', `project.json: jobId expected=${JSON.stringify(locator.jobId)} found=${JSON.stringify(binding.jobId)}; restore the bound host configuration, then run rig-create job close`);
    }
    if (locator.origin !== binding.origin) {
      refuse('JOB_HOST_REUSE_MISMATCH', `project.json: origin expected=${JSON.stringify(locator.origin)} found=${JSON.stringify(binding.origin)}; restore the bound host configuration, then run rig-create job close`);
    }
  }
  if (!binding.listenerIncarnation) {
    refuse('JOB_HOST_REUSE_MISMATCH', 'project.json: listenerIncarnation expected=a bound listener found=absent in the private binding; reopen the live job through rig-create job open, then run rig-create job close');
  }
}

function refuseCloseAttach(
  root: string,
  binding: WriterBinding,
  error: Extract<JobHostAttachFailure, { code: 'JOB_HOST_ATTACH_REFUSED' }>,
): never {
  // Close reads the finalized owner acts and retires the job through the live host when the
  // current checkout can still reopen that host: a stopped same-pin host restarts first.
  const reopen = `rig-create job open ${shellWord(root)} --reviewer ${shellWord(binding.identity.reviewer.id)} --role ${binding.identity.reviewer.role}`;
  refuse('JOB_HOST_ATTACH_REFUSED', `project.json: live host attach refused (reason=${error.reason}, phase=${error.phase}); job close reads the job's finalized owner acts from the bound live host, so restart it with ${reopen} and retry rig-create job close, which waits out the restarted host's publication freeze`);
}

function handleCloseStartError(root: string, binding: WriterBinding, error: unknown): never {
  if (isAttachRefused(error)) refuseCloseAttach(root, binding, error);
  if (isReuseMismatch(error)) {
    refuse('JOB_HOST_REUSE_MISMATCH', `project.json: ${error.field} expected=${JSON.stringify(error.expected)} found=${JSON.stringify(error.actual)}; restore the bound host configuration, then run rig-create job close`);
  }
  if (error instanceof Error) {
    const code = (error as Error & { code?: string }).code;
    if (code === 'JOB_HOST_REUSE_MISMATCH') {
      refuse('JOB_HOST_REUSE_MISMATCH', `project.json: ${error.message}; restore the bound host options before rig-create job close`);
    }
    if (code && ['JOB_REQUEST_INVALID', 'JOB_AUTHORITY_REFUSED', 'JOB_PARTS_ENUMERATOR_UNSUPPORTED', 'JOB_SOURCE_UNRETAINABLE'].includes(code)) {
      refuse('JOB_BINDING_INVALID', `project.json: malformed private live-job binding (${code}); reopen the job through rig-create job open`);
    }
  }
  throw error;
}

function isRetiredCloseBinding(root: string, binding: WriterBinding): boolean {
  const { identity } = binding;
  const current = currentJobIdentity({
    root,
    stateDir: identity.stateDir,
    fingerprint: identity.fingerprint,
    reviewer: identity.reviewer,
    ...(identity.publicationMode ? { publicationMode: identity.publicationMode } : {}),
  }, root);
  return !isDeepStrictEqual(identity, current);
}

function stoppedCloseHostOptions(binding: WriterBinding): JobHostOptions {
  const { reuseOnly: _reuseOnly, ...base } = closeHostOptions(binding);
  return {
    ...base,
    port: 0,
    installWriterBinding: async () => {},
  };
}

type CloseAttachment =
  | { kind: 'live'; host: JobOwnerHost }
  | { kind: 'stopped-store'; host: JobOwnerHost; finish: () => void }
  | { kind: 'absent-store' };

/**
 * Close-only attachment boundary: uses the stored private binding's hook IDs and
 * `enumeratorVersion` so a live host opened before a pin bump or reader ID bump can
 * still be retired without weakening normal publication/reconcile/attach checks.
 */
export async function attachCreateJobForClose(
  root: string,
  binding: WriterBinding,
  startHost: (options: JobHostOptions) => Promise<JobOwnerHost> = startJobHost,
): Promise<JobOwnerHost> {
  assertStoredCloseBinding(root, binding);
  let host: JobOwnerHost;
  try {
    host = await startHost(closeHostOptions(binding));
  } catch (error) {
    handleCloseStartError(root, binding, error);
  }
  if (!host.reused || host.session.jobId !== binding.jobId || host.origin !== binding.origin) {
    host.stop();
    refuse('JOB_HOST_REUSE_MISMATCH', `project.json: host incarnation expected=${binding.jobId}@${binding.origin} found=${host.session.jobId}@${host.origin} reused=${host.reused}; restore the original live host before rig-create job close`);
  }
  return host;
}

export async function openJobForClose(
  root: string,
  binding: WriterBinding,
  startHost: (options: JobHostOptions) => Promise<JobOwnerHost>,
): Promise<CloseAttachment> {
  assertStoredCloseBinding(root, binding);
  let attachError: Extract<JobHostAttachFailure, { code: 'JOB_HOST_ATTACH_REFUSED' }>;
  try {
    const host = await startHost(closeHostOptions(binding));
    if (!host.reused || host.session.jobId !== binding.jobId || host.origin !== binding.origin) {
      host.stop();
      refuse('JOB_HOST_REUSE_MISMATCH', `project.json: host incarnation expected=${binding.jobId}@${binding.origin} found=${host.session.jobId}@${host.origin} reused=${host.reused}; restore the original live host before rig-create job close`);
    }
    return { kind: 'live', host };
  } catch (error) {
    if (!isAttachRefused(error)) handleCloseStartError(root, binding, error);
    attachError = error;
  }

  // A binding that matches the current pin and hooks can still restart its host via `job open`.
  if (!isRetiredCloseBinding(root, binding)) refuseCloseAttach(root, binding, attachError);
  if (binding.identity.fingerprint !== 'rig-create/live-review/1') {
    refuse('JOB_HOST_REUSE_MISMATCH', `project.json: fingerprint expected="rig-create/live-review/1" found=${JSON.stringify(binding.identity.fingerprint)}; restore the bound host configuration, then run rig-create job close`);
  }
  if (!/^[a-f0-9]{64}$/.test(binding.fetchCapability)) {
    refuse('JOB_BINDING_INVALID', 'project.json: malformed private live-job binding; reopen the job through rig-create job open');
  }
  let rootInfo;
  try { rootInfo = lstatSync(root); } catch { refuseCloseAttach(root, binding, attachError); }
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || realpathSync(root) !== root) {
    refuseCloseAttach(root, binding, attachError);
  }
  let port: number;
  try {
    const parsedOrigin = new URL(binding.origin);
    port = Number(parsedOrigin.port);
    if (parsedOrigin.protocol !== 'http:' || parsedOrigin.hostname !== '127.0.0.1'
      || parsedOrigin.origin !== binding.origin || !Number.isSafeInteger(port) || port <= 0 || port > 65535) {
      throw Error();
    }
  } catch {
    refuse('JOB_BINDING_INVALID', 'project.json: malformed private live-job binding; reopen the job through rig-create job open');
  }
  if (!await hostPortRefuses(port)) refuseCloseAttach(root, binding, attachError);

  if (attachError.phase === 'state' && attachError.reason === 'missing') {
    const canonicalStateDir = join(jobHostStateRoot(root), 'host');
    if (binding.identity.stateDir !== canonicalStateDir || existsSync(join(canonicalStateDir, 'jobs.sqlite'))) {
      refuseCloseAttach(root, binding, attachError);
    }
    return { kind: 'absent-store' };
  }
  if (attachError.phase === 'state' && attachError.reason === 'closed') {
    const descriptorPath = join(binding.identity.stateDir, 'job-ui', `${binding.jobId}.json`);
    if (existsSync(descriptorPath)) {
      let descriptor: { jobId?: unknown; origin?: unknown; listenerIncarnation?: unknown };
      try { descriptor = privateJson(descriptorPath) as { jobId?: unknown; origin?: unknown; listenerIncarnation?: unknown }; }
      catch { refuseCloseAttach(root, binding, attachError); }
      if (descriptor.jobId !== binding.jobId) {
        refuse('JOB_HOST_REUSE_MISMATCH', `project.json: jobId expected=${JSON.stringify(binding.jobId)} found=${JSON.stringify(descriptor.jobId ?? null)}; restore the bound host configuration, then run rig-create job close`);
      }
      if (descriptor.origin !== binding.origin) {
        refuse('JOB_HOST_REUSE_MISMATCH', `project.json: origin expected=${JSON.stringify(binding.origin)} found=${JSON.stringify(descriptor.origin ?? null)}; restore the bound host configuration, then run rig-create job close`);
      }
      if (descriptor.listenerIncarnation !== binding.listenerIncarnation) {
        refuse('JOB_HOST_REUSE_MISMATCH', `project.json: listenerIncarnation expected=${JSON.stringify(binding.listenerIncarnation)} found=${JSON.stringify(descriptor.listenerIncarnation ?? null)}; restore the bound host configuration, then run rig-create job close`);
      }
    }
    return { kind: 'absent-store' };
  }
  if (
    (attachError.reason === 'probe' && (attachError.phase === 'record' || attachError.phase === 'probe'))
    || (attachError.reason === 'missing' && attachError.phase === 'record')
  ) {
    const descriptorPath = join(binding.identity.stateDir, 'job-ui', `${binding.jobId}.json`);
    const savedDescriptor = existsSync(descriptorPath) ? readFileSync(descriptorPath) : null;
    const restoreDescriptor = (): void => {
      if (savedDescriptor === null) {
        rmSync(descriptorPath, { force: true });
        return;
      }
      const temporary = `${descriptorPath}.${randomUUID()}.restore.tmp`;
      try {
        writeFileSync(temporary, savedDescriptor, { flag: 'wx', mode: 0o600 });
        renameSync(temporary, descriptorPath);
      } finally {
        rmSync(temporary, { force: true });
      }
    };
    let host: JobOwnerHost;
    try {
      host = await startHost(stoppedCloseHostOptions(binding));
    } catch {
      restoreDescriptor();
      refuseCloseAttach(root, binding, attachError);
    }
    const finish = (): void => {
      host.stop();
      restoreDescriptor();
    };
    if (host.reused || host.session.jobId !== binding.jobId) {
      finish();
      refuse('JOB_HOST_REUSE_MISMATCH', `project.json: host incarnation expected=${binding.jobId}@${binding.origin} found=${host.session.jobId}@${host.origin} reused=${host.reused}; restore the original live host before rig-create job close`);
    }
    return { kind: 'stopped-store', host, finish };
  }
  refuseCloseAttach(root, binding, attachError);
}
