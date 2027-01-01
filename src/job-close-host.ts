import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { startJobHost, type JobHostAttachFailure, type JobHostOptions, type JobHostReuseBinding, type JobOwnerHost, type JobPublicationReader } from '@rig-c/review/job-host';
import { relocatedReviewJobRemedy } from './check-review-comments.ts';
import { shellWord } from './shell-word.ts';
import { hostPortRefuses } from './job-host-state.ts';
import { reportOwnerSubmitRefusal } from './job-refusal.ts';
import { JOB_BINDING_FILE, jobHostStateRoot, type JobIdentity, type WriterBinding } from './job-outbox.ts';
import { currentJobIdentity } from './job-publication.ts';
import { refuse } from './refusal.ts';
import { closeFileObject, closeFileUnchanged, readCloseFile } from './job-close-host-files.ts';
import { retireStoppedCloseHost, type StoppedCloseAttachment } from './job-close-host-retirement.ts';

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
  storedCloseInputs(root, binding);
}

function malformedCloseBinding(): never {
  refuse('JOB_BINDING_INVALID', 'project.json: malformed private live-job binding; reopen the job through rig-create job open');
}

function changedCloseBinding(): never {
  refuse('JOB_BINDING_INVALID', 'project.json: private live-job binding changed during close; restore the writer-owned binding');
}

function unsafePathText(value: string): boolean {
  return value.includes('\0') || /[\uD800-\uDFFF]/u.test(value);
}

function storedCloseProject(root: string, binding: WriterBinding) {
  const identity = binding.identity as Partial<JobIdentity> | null | undefined;
  if (
    typeof identity !== 'object' || identity === null
    || typeof identity.root !== 'string'
    || typeof identity.stateDir !== 'string'
    || unsafePathText(identity.root) || unsafePathText(identity.stateDir)
    || typeof binding.jobId !== 'string' || unsafePathText(binding.jobId) || binding.jobId.includes('/')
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
  ) malformedCloseBinding();
  if (identity.root !== root) {
    const remedy = relocatedReviewJobRemedy(root, identity)?.message ?? 'restore the bound host configuration, then run rig-create job close';
    refuse('JOB_HOST_REUSE_MISMATCH', `project.json: root expected=${JSON.stringify(identity.root)} found=${JSON.stringify(root)}. ${remedy}`);
  }
  const projectPath = join(root, 'project.json');
  let projectFile: ReturnType<typeof readCloseFile>;
  let project: ReturnType<typeof closeFileObject>;
  try {
    projectFile = readCloseFile(projectPath);
    project = closeFileObject(projectFile);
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
  return { projectPath, projectFile };
}

function storedCloseInputs(root: string, binding: WriterBinding): () => void {
  const { projectPath, projectFile } = storedCloseProject(root, binding);
  const bindingPath = join(root, JOB_BINDING_FILE);
  let bindingFile: ReturnType<typeof readCloseFile>;
  let stored: unknown;
  try {
    bindingFile = readCloseFile(bindingPath, true);
    if (bindingFile) stored = closeFileObject(bindingFile);
  } catch { malformedCloseBinding(); }
  if (bindingFile && !isDeepStrictEqual(stored, binding)) changedCloseBinding();
  return () => {
    if (!closeFileUnchanged(bindingPath, bindingFile, true)) changedCloseBinding();
    if (!closeFileUnchanged(projectPath, projectFile)) {
      refuse('JOB_BINDING_INVALID', 'project.json: record changed during close; retry against the current record');
    }
  };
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

type CloseAttachment = { kind: 'live'; host: JobOwnerHost } | StoppedCloseAttachment;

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
  storedCloseProject(root, binding);
  let host: JobOwnerHost;
  try {
    host = await startHost(closeHostOptions(binding));
  } catch (error) {
    handleCloseStartError(root, binding, error);
  }
  return checkedLiveCloseHost(host, binding);
}

function refuseCloseIncarnation(host: JobOwnerHost, binding: WriterBinding): never {
  refuse('JOB_HOST_REUSE_MISMATCH', `project.json: host incarnation expected=${binding.jobId}@${binding.origin} found=${host.session.jobId}@${host.origin} reused=${host.reused}; restore the original live host before rig-create job close`);
}

function checkedLiveCloseHost(host: JobOwnerHost, binding: WriterBinding): JobOwnerHost {
  if (!host.reused || host.session.jobId !== binding.jobId || host.origin !== binding.origin) {
    host.stop();
    refuseCloseIncarnation(host, binding);
  }
  return host;
}

export async function openJobForClose(
  root: string,
  binding: WriterBinding,
  startHost: (options: JobHostOptions) => Promise<JobOwnerHost>,
): Promise<CloseAttachment> {
  const checkUnchanged = storedCloseInputs(root, binding);
  let attachError: Extract<JobHostAttachFailure, { code: 'JOB_HOST_ATTACH_REFUSED' }> | undefined;
  let live: JobOwnerHost | undefined;
  try {
    live = checkedLiveCloseHost(await startHost(closeHostOptions(binding)), binding);
  } catch (error) {
    if (!isAttachRefused(error)) handleCloseStartError(root, binding, error);
    attachError = error;
  }
  if (live) {
    try { checkUnchanged(); }
    catch (error) { live.stop(); throw error; }
    return { kind: 'live', host: live };
  }
  if (!attachError) throw Error('missing close attachment result');
  checkUnchanged();

  // A binding that matches the current pin and hooks can still restart its host via `job open`.
  if (!isRetiredCloseBinding(root, binding)) refuseCloseAttach(root, binding, attachError);
  if (binding.identity.fingerprint !== 'rig-create/live-review/1') {
    refuse('JOB_HOST_REUSE_MISMATCH', `project.json: fingerprint expected="rig-create/live-review/1" found=${JSON.stringify(binding.identity.fingerprint)}; restore the bound host configuration, then run rig-create job close`);
  }
  if (!/^[a-f0-9]{64}$/.test(binding.fetchCapability)) malformedCloseBinding();
  const stopped = attachError;
  const refuseAttach = () => refuseCloseAttach(root, binding, stopped);
  try {
    if (!lstatSync(root).isDirectory() || realpathSync(root) !== root) throw Error();
  } catch { refuseAttach(); }
  let port: number;
  try {
    const parsedOrigin = new URL(binding.origin);
    port = Number(parsedOrigin.port);
    if (parsedOrigin.protocol !== 'http:' || parsedOrigin.hostname !== '127.0.0.1'
      || parsedOrigin.origin !== binding.origin || !Number.isSafeInteger(port) || port <= 0 || port > 65535) {
      throw Error();
    }
  } catch { malformedCloseBinding(); }
  if (!await hostPortRefuses(port)) refuseAttach();
  checkUnchanged();

  return retireStoppedCloseHost({
    stateDir: binding.identity.stateDir,
    canonicalStateDir: () => join(jobHostStateRoot(root), 'host'),
    expected: binding,
    failure: stopped,
    start: () => startHost(stoppedCloseHostOptions(binding)),
    checkUnchanged,
    refuseAttach,
    refuseIncarnation: host => refuseCloseIncarnation(host, binding),
  });
}
