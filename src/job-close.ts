import { OWNER_CHAT_USAGE, readOwnerChat } from './owner-chat.ts';
import { prepareOwnerChatCommit } from './owner-chat-commit.ts';
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startJobHost, type JobHostOptions, type JobOwnerHost } from '@rig-c/review/job-host';
import { asArray, checkProject } from './check.ts';
import { pendingActRemedy, pendingJobActs, readHostActs, shellWord } from './job-acts.ts';
import { assertJobIdentity, JOB_BINDING_FILE, pendingPublications, retireRefusedPublications, readWriterBinding, type WriterBinding } from './job-outbox.ts';
import { shortHistoryId, toolListSubject, toolSubject } from './history-subjects.ts';
import { assertCleanProjectStep, commitKeptToolWrite } from './project-step-commit.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { appendWithdrawalReceipt, buildDiscardActReceipt, reviewActFindings } from './review-act.ts';
import type { JsonObject } from './templates.ts';
import { attachCreateJobForClose, assertStoredCloseBinding, openJobForClose } from './job-close-host.ts';
import { CLOSE_LOCK_WAIT_MS, assertUnchangedBindingAndRecord, acquireJobLockWaiting } from './job-close-lock.ts';

export { failClosedCloseReadPublished, failClosedCloseEnumerate, failClosedCloseInstallBinding, closeHostOptions, attachCreateJobForClose } from './job-close-host.ts';
export { assertNoPendingJobAsk, refusePendingJobAsks } from './job-close-asks.ts';
export { CLOSE_LOCK_WAIT_MS } from './job-close-lock.ts';

function appendDiscardedJobActs(
  root: string,
  project: JsonObject,
  receipts: readonly JsonObject[],
  now: number,
): JsonObject {
  const next: JsonObject = {
    ...project,
    review_acts: [
      ...asArray(project.review_acts),
      ...receipts,
    ],
  };
  const failure = [
    ...reviewActFindings(next),
    ...newFindings(
      baselineOf(checkProject(root, project, { now, readOnly: true })),
      checkProject(root, next, { now, readOnly: true }).refusals,
    ),
  ];
  if (failure[0]) refuse(failure[0].code, failure[0].message);
  return next;
}

async function withBoundJobRecord(
  root: string,
  startHost: (options: JobHostOptions) => Promise<JobOwnerHost>,
  verb: 'close' | 'withdraw-act',
  edit: (context: {
    root: string;
    file: string;
    host: JobOwnerHost;
    binding: WriterBinding;
    project: JsonObject;
    original: Buffer;
  }) => Promise<{ next?: JsonObject | string; subject?: string; afterWrite?: () => void; ownerInput?: ReturnType<typeof prepareOwnerChatCommit> }>,
  beforeAttach?: (root: string) => void,
  lockWaitMs = 0,
): Promise<void> {
  root = realpathSync(root);
  const release = await acquireJobLockWaiting(root, lockWaitMs, verb, holder => {
    process.stderr.write(`job: waiting up to ${Math.ceil(lockWaitMs / 1000)} s for ${holder === null ? 'another rig-create process' : `process ${holder}`} to release the job write lock\n`);
  });
  try {
    beforeAttach?.(root);
    const binding = readWriterBinding(root);
    if (!binding) refuse('JOB_BINDING_INVALID', 'project.json: no writer-owned job binding; open the live job first');
    const host = await attachCreateJobForClose(root, binding, startHost);
    const file = join(root, 'project.json');
    const temporary = join(root, '.rig-create-job-record.tmp');
    try {
      try {
        host.session.authorize('consumer', `Bearer ${binding.fetchCapability}`);
      } catch {
        refuse('JOB_BINDING_INVALID', `project.json: writer binding fetchCapability is not authorized for the bound live job; restore the writer-owned binding before rig-create job ${verb}`);
      }
      const original = readFileSync(file);
      const project = JSON.parse(original.toString('utf8')) as JsonObject;
      const { next, subject, afterWrite, ownerInput } = await edit({ root, file, host, binding, project, original });
      assertUnchangedBindingAndRecord(root, file, binding, original, verb, next !== undefined);
      if (next !== undefined) {
        assertCleanProjectStep(root, ['project.json']);
        const ownerAsset = ownerInput?.path;
        if (ownerAsset) assertCleanProjectStep(root, [ownerAsset], true);
        writeFileSync(temporary, typeof next === 'string' ? next : `${JSON.stringify(next, null, 2)}\n`, { flag: 'wx' });
        renameSync(temporary, file);
        const warning = commitKeptToolWrite(
          root,
          `job ${verb}`,
          ownerAsset ? ['project.json', ownerAsset] : ['project.json'],
          'the Review act disposition was recorded against the bound live job',
          subject!,
        );
        if (warning !== undefined) process.stderr.write(`${warning}\n`);
      }
      afterWrite?.();
    } finally {
      rmSync(temporary, { force: true });
      host.stop();
    }
  } finally {
    release();
  }
}

export async function withdrawCreateJobAct(
  root: string,
  actId: string,
  options: Record<string, string>,
  now = Date.now(),
  startHost: (options: JobHostOptions) => Promise<JobOwnerHost> = startJobHost,
): Promise<void> {
  const trimmedActId = actId.trim();
  if (!trimmedActId) {
    refuse('JOB_BINDING_INVALID', `project.json.review_acts: job withdraw-act requires <actId> and ${OWNER_CHAT_USAGE}`, USAGE_EXIT);
  }
  const by = options['--by']?.trim() ?? '';
  const chat = readOwnerChat(options, by, now, 'project.json.review_acts');
  if (!chat) {
    refuse('OWNER_CHAT_INVALID', `project.json.review_acts: job withdraw-act requires the owner’s words with ${OWNER_CHAT_USAGE}`, USAGE_EXIT);
  }
  const evidence: JsonObject = { by, at: new Date(now).toISOString(), ...chat };
  await withBoundJobRecord(root, startHost, 'withdraw-act', async ({ root, host, binding, project, original }) => {
    const recordedActs = asArray(project.review_acts);
    const recordedIndex = recordedActs.findIndex(entry =>
      typeof entry === 'object' && entry !== null && !Array.isArray(entry)
      && (entry as JsonObject).jobId === binding.jobId && (entry as JsonObject).actId === trimmedActId);
    if (recordedIndex !== -1) {
      const entry = recordedActs[recordedIndex] as JsonObject;
      if (entry.kind === 'discarded') {
        refuse('REVIEW_ACT_DISCARDED', `project.json.review_acts[${recordedIndex}]: Review act ${trimmedActId} was already withdrawn or discarded`);
      }
      refuse('REVIEW_ACT_REPLAY_CONFLICT', `project.json.review_acts[${recordedIndex}]: Review act ${trimmedActId} is already ingested and cannot be withdrawn`);
    }
    if (asArray(project.signoffs).some(row => typeof row === 'object' && row !== null && !Array.isArray(row) && (row as JsonObject).source === `review act ${binding.jobId}/${trimmedActId}`)) {
      refuse('REVIEW_ACT_REPLAY_CONFLICT', `project.json.signoffs: Review act ${trimmedActId} is already ingested and cannot be withdrawn`);
    }
    const acts = pendingJobActs(project, await readHostActs(host), root);
    if (!acts.some(act => act.actId === trimmedActId)) {
      const prefixMatches = acts.filter(act => act.actId.startsWith(trimmedActId)).map(act => act.actId);
      if (prefixMatches.length === 1) {
        refuse('JOB_ACT_NOT_PENDING', `project.json.review_acts: act ${trimmedActId} is a prefix of pending act ${prefixMatches[0]} on bound job ${binding.jobId}; pass the full act id ${prefixMatches[0]} to rig-create job withdraw-act`);
      }
      if (prefixMatches.length > 1) {
        refuse('JOB_ACT_NOT_PENDING', `project.json.review_acts: act ${trimmedActId} matches multiple pending acts (${prefixMatches.join(', ')}) on bound job ${binding.jobId}; pass the full act id from rig-create job acts to rig-create job withdraw-act`);
      }
      refuse('JOB_ACT_NOT_PENDING', `project.json.review_acts: act ${trimmedActId} is not pending on bound job ${binding.jobId}; run rig-create job acts to list pending finalized acts`);
    }
    if (project.review_acts !== undefined && !Array.isArray(project.review_acts)) {
      refuse('REVIEW_ACT_LEDGER_INVALID', 'project.json.review_acts: expected a replay ledger array; restore the original act receipts before withdrawing an act');
    }
    const receipt = buildDiscardActReceipt(binding.jobId, trimmedActId, evidence);
    appendDiscardedJobActs(root, project, [receipt], now);
    return {
      next: appendWithdrawalReceipt(original, receipt),
      subject: toolSubject('job withdraw-act', `act ${shortHistoryId(trimmedActId)}`),
      ownerInput: prepareOwnerChatCommit(root, options['--owner-chat'], chat),
    };
  });
}

type CloseResult =
  | { status: 'closed' }
  | { status: 'kept-open'; retired: number; pending: number };

export async function closeCreateJob(
  root: string,
  startHost: (options: JobHostOptions) => Promise<JobOwnerHost> = startJobHost,
  retireRefused = false,
  discardActs?: Record<string, string>,
  now = Date.now(),
  lockWaitMs = CLOSE_LOCK_WAIT_MS,
): Promise<CloseResult> {
  let discardEvidence: JsonObject | undefined;
  let chat: JsonObject | undefined;
  if (discardActs) {
    const by = discardActs['--by']?.trim() ?? '';
    const reason = discardActs['--discard-acts']?.trim();
    chat = readOwnerChat(discardActs, by, now, 'project.json.review_acts');
    if (!chat && (by !== 'agent' || !reason)) {
      refuse('JOB_BINDING_INVALID', 'project.json.review_acts: use --discard-acts <reason> --by agent or relay the owner’s words with --by <owner> --owner-chat --said-at --relayed-by', USAGE_EXIT);
    }
    discardEvidence = { by, at: new Date(now).toISOString(), ...chat, ...(reason ? { reason } : {}) };
  }
  root = realpathSync(root);
  const release = await acquireJobLockWaiting(root, lockWaitMs, 'close', holder => {
    process.stderr.write(`job: waiting up to ${Math.ceil(lockWaitMs / 1000)} s for ${holder === null ? 'another rig-create process' : `process ${holder}`} to release the job write lock\n`);
  });
  try {
    const pending = pendingPublications(root);
    const failed = pending.filter(entry => entry.failure);
    const unfailed = pending.filter(entry => !entry.failure);
    if (pending.length && !retireRefused) {
      refuse('JOB_PUBLISH_PENDING', 'project.json: a committed publication remains pending; run rig-create job reconcile, or use job close --retire-refused to archive failed publications');
    }
    if (unfailed.length > 0 && failed.length === 0) {
      refuse('JOB_PUBLISH_PENDING', 'project.json: unfailed publications remain pending; run rig-create job reconcile before closing');
    }
    if (unfailed.length > 0 && discardEvidence) {
      refuse('JOB_PUBLISH_PENDING', `project.json.review_acts: unfailed publications prevent closing with --discard-acts; run rig-create job close ${shellWord(root)} --retire-refused by itself, then run rig-create job reconcile ${shellWord(root)} before closing with --discard-acts`);
    }
    const binding = readWriterBinding(root);
    if (!binding) refuse('JOB_BINDING_INVALID', 'project.json: no writer-owned job binding; open the live job first');
    if (unfailed.length > 0) {
      // Reconcile still needs this binding. Only a full close inspects or discards acts.
      assertStoredCloseBinding(root, binding);
      for (const entry of unfailed) {
        if (entry.jobId !== binding.jobId || entry.origin !== binding.origin) {
          refuse('JOB_HOST_REUSE_MISMATCH', `project.json: pending publication ${entry.id} belongs to a different job; restore its writer-owned binding before rig-create job reconcile`);
        }
        assertJobIdentity(entry.identity, binding.identity);
      }
      retireRefusedPublications(root, failed);
      return { status: 'kept-open', retired: failed.length, pending: unfailed.length };
    }
    const attachment = await openJobForClose(root, binding, startHost);
    const file = join(root, 'project.json');
    if (attachment.kind === 'absent-store') {
      const original = readFileSync(file);
      assertUnchangedBindingAndRecord(root, file, binding, original, 'close', false);
      if (retireRefused) retireRefusedPublications(root, failed);
      rmSync(join(root, JOB_BINDING_FILE));
      return { status: 'closed' };
    }
    const { host } = attachment;
    const temporary = join(root, '.rig-create-job-record.tmp');
    try {
      try {
        host.session.authorize('consumer', `Bearer ${binding.fetchCapability}`);
      } catch {
        refuse('JOB_BINDING_INVALID', 'project.json: writer binding fetchCapability is not authorized for the bound live job; restore the writer-owned binding before rig-create job close');
      }
      const original = readFileSync(file);
      const project = JSON.parse(original.toString('utf8')) as JsonObject;
      // Close at the generation the act scan saw: a finalized act bumps it, so an act
      // submitted after the scan makes Review refuse the close instead of dropping it.
      const inspectedGeneration = host.session.status().generation;
      const acts = pendingJobActs(project, await readHostActs(host), root);
      let next: JsonObject | undefined;
      if (acts.length > 0) {
        if (!discardEvidence) {
          const listed = acts.map(act => `${act.actId} (${pendingActRemedy(act)})`).join('; ');
          const discard = `rig-create job close --discard-acts <reason> --by agent${failed.length > 0 ? ' --retire-refused' : ''}`;
          const action = attachment.kind === 'stopped-store'
            ? `the bound host has stopped across a pin or hook change and cannot serve --from-review, so run ${discard} to record and discard them`
            : `ingest each act before closing, or run ${discard} to record and discard them`;
          refuse('JOB_ACTS_PENDING', `project.json.review_acts: un-ingested finalized review act(s) ${listed}; ${action}`);
        }
        next = appendDiscardedJobActs(root, project, acts.map(act => buildDiscardActReceipt(binding.jobId, act.actId, discardEvidence)), now);
      }
      assertUnchangedBindingAndRecord(root, file, binding, original, 'close');
      const ownerInput = next === undefined ? undefined : prepareOwnerChatCommit(root, discardActs?.['--owner-chat'], chat);
      if (next !== undefined) {
        assertCleanProjectStep(root, ['project.json']);
        if (ownerInput) assertCleanProjectStep(root, [ownerInput.path], true);
      }
      const response = await host.ports.handleJobApi(new Request(`${host.origin}/jobs/${binding.jobId}/api`, {
        method: 'POST',
        headers: { authorization: `Bearer ${host.session.hostCredentials().agent}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          schema: binding.identity.apiSchema,
          verb: 'close',
          jobId: binding.jobId,
          requestId: 'create-close',
          idempotencyKey: 'create-close',
          expectedGeneration: inspectedGeneration,
          reason: 'producer-close',
        }),
      }));
      const result = await response.json() as { ok: boolean };
      if (!result.ok) refuse('JOB_BINDING_INVALID', 'project.json: review refused close; restore the bound live host and retry rig-create job close');
      assertUnchangedBindingAndRecord(root, file, binding, original, 'close', next !== undefined);
      if (next !== undefined) {
        writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { flag: 'wx' });
        renameSync(temporary, file);
        const closeSubject = toolListSubject('job close', `job ${shortHistoryId(binding.jobId)} discard `,
          acts.map(act => shortHistoryId(act.actId)));
        const keepReason = 'the live Review job was already closed';
        const warning = ownerInput && !ownerInput.unchanged()
          ? `rig-create: WARN PROJECT_COMMIT_FAILED: ${ownerInput.path}: owner chat file changed after reading; kept the saved changes because ${keepReason} — restore the relayed words and review the evidence and saved record before committing`
          : commitKeptToolWrite(root, 'job close', ownerInput ? ['project.json', ownerInput.path] : ['project.json'], keepReason, closeSubject);
        if (warning !== undefined) process.stderr.write(`${warning}\n`);
      }
      if (retireRefused) retireRefusedPublications(root, failed);
      rmSync(join(root, JOB_BINDING_FILE));
      return { status: 'closed' };
    } finally {
      rmSync(temporary, { force: true });
      if (attachment.kind === 'stopped-store') attachment.finish();
      else host.stop();
    }
  } finally {
    release();
  }
}
