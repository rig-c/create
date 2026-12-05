import { listCandidateActs } from './candidate-runtime.ts';
import { CANDIDATE_STORAGE_PATH } from './candidate-storage.ts';
/** Private stdin transport for synchronous writers. Capabilities never enter argv. */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startJobHost, type JobHostOptions } from '@rig-c/review/job-host';
import { assertNoPendingJobAsk, attachCreateJobForClose, closeCreateJob, withdrawCreateJobAct } from './job-close.ts';
import { assertRequestedCurrent, assertRequestedDraft, assertRequestedRig, listCreateJobActs, openCreateJob, openCurrentPublication, openDraftPublication, openRecordPublication, requestedRecordResult, publishPending, reconcileCreateJob, type JobOpenGitState } from './job-host.ts';
import { failPublication, pendingPublications, readWriterBinding, reconcilePublication } from './job-outbox.ts';
import { jobOwnerUrl } from './job-owner-url.ts';
import { postJobProgress, type JobProgressUpdate } from './job-progress.ts';
import { CURRENT_RIG_CONFIG_UNAVAILABLE } from './job-publication.ts';
import { jobActsJson, jobActsText, shellWord, type JobWriteAskTarget } from './job-acts.ts';
import { projectCommandRenderer } from './project-command.ts';
import { Refusal, refuse } from './refusal.ts';
import { replacedRootRefusal } from './job-host-state.ts';
import { requireOwnerLanguage } from './owner-language.ts';
import type { JsonObject } from './templates.ts';

const ATTACH_REASONS = new Set(['missing', 'closed', 'incarnation-missing', 'replaced', 'read', 'probe', 'stopped', 'race']);
const ATTACH_PHASES = new Set(['input', 'state', 'record', 'probe', 'adoption', 'acceptance']);

/** Preserve this known producer refusal without printing an uncontrolled producer message. */
export function publicationFailure(error: unknown, root: string): Refusal | undefined {
  if (error instanceof Refusal) return error;
  if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'JOB_ROOT_REPLACED') {
    try { replacedRootRefusal(root); } catch (failure) { return failure as Refusal; }
  }
  return undefined;
}

/** Map Review's candidate attach refusal under job acts without printing its raw message. */
export function candidateAttachFailure(error: unknown, root: string): Refusal | undefined {
  if (error instanceof Refusal) return error;
  if (typeof error !== 'object' || error === null || (error as { code?: unknown }).code !== 'JOB_HOST_ATTACH_REFUSED') {
    return undefined;
  }
  const { reason, phase } = error as { reason?: unknown; phase?: unknown };
  const detail = typeof reason === 'string' && ATTACH_REASONS.has(reason)
    && typeof phase === 'string' && ATTACH_PHASES.has(phase)
    ? ` (reason=${reason}, phase=${phase})`
    : '';
  return new Refusal(
    'JOB_HOST_ATTACH_REFUSED',
    `scratch/candidates: candidate host attach refused${detail}; restore the private candidate binding, or run rig-create candidate close ${shellWord(root)} --question <id> or reopen the candidate with rig-create candidate open`,
  );
}

async function run(): Promise<void> {
  const input = JSON.parse(readFileSync(0, 'utf8')) as { root: string; id?: string; actId?: string; askTarget?: JobWriteAskTarget; reviewer?: string; role?: 'owner' | 'delegate'; draft?: string; rig?: string; current?: string; question?: Parameters<typeof requestedRecordResult>[1]; plan?: boolean; now: number; retireRefused?: boolean; discardActs?: Record<string, string>; json?: boolean; omitImages?: boolean; timeoutMs?: number; jobId?: string; listenerIncarnation?: string; update?: JobProgressUpdate; projectHash?: string; seeded?: JobHostOptions['seeded'] };
  const root = resolve(input.root);
  switch (process.argv[2]) {
    case 'progress': {
      process.exitCode = 1;
      try {
        const canonical = realpathSync(root);
        const binding = readWriterBinding(canonical);
        if (!input.update || !binding || binding.jobId !== input.jobId || binding.listenerIncarnation !== input.listenerIncarnation) break;
        const host = await attachCreateJobForClose(canonical, binding, startJobHost);
        try {
          if (await postJobProgress(canonical, host, input.update)) process.exitCode = 0;
        } finally { host.stop(); }
      } catch { /* This private verb reports unavailability only to its caller. */ }
      break;
    }
    case 'check-ask': {
      if (!input.askTarget) refuse('JOB_PUBLICATION_INVALID', 'project.json: checking pending asks requires a writer target; restore the writer result');
      const head = await assertNoPendingJobAsk(root, input.askTarget);
      if (head !== null) console.log(head);
      break;
    }
    case 'publish': {
      const entry = pendingPublications(root).find(entry => entry.id === input.id);
      if (!entry) refuse('JOB_OUTBOX_INVALID', 'project.json: pending writer receipt is absent; restore the private outbox');
      let update: { publicationId: string; replaced: boolean } | undefined;
      try {
        await reconcilePublication(root, entry, async item => {
          await publishPending(item, undefined, undefined, undefined, published => { update = published; });
        });
      }
      catch (error) {
        const named = publicationFailure(error, root);
        const failure = named ? { code: named.code, message: named.message }
          : { code: 'JOB_PUBLISH_PENDING', message: 'project.json: host publication failed; restore the bound host before rig-create job reconcile' };
        failPublication(root, entry, failure);
        throw new Refusal('JOB_PUBLISH_PENDING', 'project.json: committed publication is pending; run rig-create job reconcile');
      }
      if (update?.replaced) {
        console.log(`job: updated the open page: publication ${update.publicationId}`);
      }
      break;
    }
    case 'standing-acts': {
      const attach = input.seeded === undefined ? undefined
        : (options: JobHostOptions) => startJobHost({ ...options, seeded: input.seeded });
      const { acts } = await listCreateJobActs(root, attach, undefined, { projectHash: input.projectHash });
      console.log(JSON.stringify(acts.map(({ actId, at, command, runnable_command, recordedOutput }) => ({
        actId, at, command, runnable_command, recordedOutput,
      }))));
      break;
    }
    case 'acts': {
      const controller = new AbortController();
      const interrupt = () => controller.abort();
      process.on('SIGINT', interrupt);
      process.on('SIGTERM', interrupt);
      try {
        const wait = input.timeoutMs === undefined ? undefined : { timeoutMs: input.timeoutMs, signal: controller.signal };
        const hasCandidateStorage = existsSync(join(root, CANDIDATE_STORAGE_PATH));
        const candidateWait = hasCandidateStorage && wait && !readWriterBinding(root) ? wait : undefined;
        const candidates = hasCandidateStorage
          ? await listCandidateActs(realpathSync(root), JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject,
            candidateWait).catch(error => {
            if (candidateWait || !readWriterBinding(root)) throw candidateAttachFailure(error, root) ?? error;
            console.error('WARN JOB_ACTS_READ_REFUSED: scratch/candidates: restore the candidate job before reading its comments');
            return undefined;
          }) : undefined;
        const standing = !candidates?.jobId || (!candidateWait && readWriterBinding(root))
          ? await listCreateJobActs(root, undefined, candidates?.acts.length ? undefined : wait)
          : { jobId: candidates.jobId, acts: [], ingested: [], asked: 0 };
        const render = projectCommandRenderer(root);
        const acts = [...standing.acts, ...(candidates?.acts ?? [])].map(act => act.runnable_command === undefined
          ? act : { ...act, runnable_command: render(act.runnable_command) });
        const result = { ...standing, acts };
        console.log(input.json ? jobActsJson(result, input.omitImages) : jobActsText(result, render));
      } catch (error) {
        if (!controller.signal.aborted) throw error;
        process.exitCode = 1;
      } finally {
        process.off('SIGINT', interrupt);
        process.off('SIGTERM', interrupt);
      }
      break;
    }
    case 'reconcile': console.log(`job: reconciled ${await reconcileCreateJob(root, undefined, input.now)} publication(s)`); break;
    case 'withdraw-act': {
      await withdrawCreateJobAct(root, input.actId ?? '', input.discardActs ?? {}, input.now);
      console.log(`job: withdrew act ${input.actId}`);
      break;
    }
    case 'close': {
      const result = await closeCreateJob(root, undefined, input.retireRefused, input.discardActs, input.now);
      console.log(result.status === 'closed' ? 'job: closed'
        : `job: retired ${result.retired} failed publication(s); kept the job open with ${result.pending} pending publication(s). Run rig-create job reconcile ${shellWord(root)}`);
      break;
    }
    case 'open': {
      if (!input.reviewer || !input.role) refuse('JOB_BINDING_INVALID', 'project.json: job open needs --reviewer and --role owner|delegate');
      const record = requestedRecordResult(root, input.question, input.plan, input.now);
      const current = assertRequestedCurrent(root, input.current, input.draft, input.rig);
      const rig = assertRequestedRig(root, input.rig, input.draft);
      const { bytes, draftId } = current
        ? { bytes: readFileSync(join(root, 'project.json')), draftId: undefined }
        : assertRequestedDraft(root, input.draft, input.now);
      const project = JSON.parse(bytes.toString('utf8')) as JsonObject;
      if (rig || draftId !== undefined) requireOwnerLanguage(project);
      const target = record ?? current ?? rig ?? (draftId !== undefined ? { kind: 'draft' as const, id: draftId } : undefined);
      // Refuse before attaching or writing; openRecordPublication/openCurrentPublication/openDraftPublication repeat it under the job lock (#737, #740).
      if (target) await assertNoPendingJobAsk(root, target);
      let stopping = false;
      let stopHost: (() => void) | null = null;
      const onSignal = () => {
        stopping = true;
        stopHost?.();
      };
      process.on('SIGINT', onSignal);
      process.on('SIGTERM', onSignal);
      const git: JobOpenGitState = current ? { current: current.output } : {};
      const host = await openCreateJob(root, { id: input.reviewer, role: input.role }, input.now, undefined, record !== undefined, git);
      if (stopping) {
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
        host.stop();
        break;
      }
      const waitForCurrentPublication = current?.output === 'direction' || current?.output === 'parts';
      const ownerUrl = jobOwnerUrl(host.ownerUrl, project);
      if (!waitForCurrentPublication) console.log(ownerUrl);
      // The page shows the record's current draft and its asks. A refused publish or ask is
      // named here; a foreground host keeps serving so `job reconcile` and `job open` can retry.
      try {
        const lines = await (record
          ? openRecordPublication(root, host, input.question, Boolean(input.plan), input.now, git)
          : current
            ? openCurrentPublication(root, host, current.output, input.now, git)
            : openDraftPublication(root, host, input.now, input.draft, input.rig, git));
        if (waitForCurrentPublication) console.log(ownerUrl);
        const report = lines.filter(line => {
          if (!line.startsWith(`WARN ${CURRENT_RIG_CONFIG_UNAVAILABLE}:`)) return true;
          console.error(line);
          return false;
        });
        console.log(report.join('\n'));
      }
      catch (error) {
        if (host.reused) {
          process.off('SIGINT', onSignal);
          process.off('SIGTERM', onSignal);
          host.stop();
          throw error;
        }
        const named = publicationFailure(error, root);
        console.error(named ? `${named.code}: ${named.message}` : 'JOB_PUBLISH_PENDING: project.json: draft publication failed; run rig-create job reconcile');
        process.exitCode = 1;
      }
      if (host.reused || stopping) {
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
        host.stop();
      } else {
        const timer = setInterval(() => {
          let closed: boolean;
          // Review 4.5.0+ disposes its own host session shortly after a close (job-front subscribe),
          // so a status read on a disposed session means the job closed.
          try { closed = host.session.status().status === 'closed'; } catch { closed = true; }
          if (closed) stopHost?.();
        }, 1000);
        stopHost = () => {
          clearInterval(timer);
          process.off('SIGINT', onSignal);
          process.off('SIGTERM', onSignal);
          host.stop();
          process.exit(process.exitCode ?? 0);
        };
      }
      break;
    }
    default: refuse('JOB_BINDING_INVALID', 'project.json: use rig-create job open|acts|reconcile|withdraw-act|close');
  }
}

if (import.meta.main) {
  try { await run(); }
  catch (error) {
    // Unexpected errors may embed producer input. Only controlled refusals leave this process.
    const named = publicationFailure(error, 'the requested project directory');
    console.error(named ? `${named.code}: ${named.message}` : 'JOB_PUBLISH_PENDING: project.json: publication operation failed; run rig-create job reconcile');
    process.exitCode = named?.exitCode ?? 1;
  }
}
