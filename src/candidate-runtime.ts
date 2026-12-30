import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { JobOwnerHost, JobReviewerBinding } from '@rig-c/review/job-host';
import { candidateBatchPath, candidateBatchPaths, candidateOptionKey, candidateStorage, candidateStorageBytes, assertCandidateStorage, CANDIDATE_STORAGE_PATH, CANDIDATE_OPTION_RESERVATION_BYTES, CANDIDATE_COMPOSE_DISK_RESERVE_BYTES, CANDIDATE_JOB_STATE_RESERVATION_BYTES, readCandidateBatchIdentity, type CandidateBatchIdentity } from './candidate-storage.ts';
import { openCandidateHost } from './candidate-host.ts';
import type { CandidatePick } from './candidate-command.ts';
import { candidateSubmitMessage, CANDIDATE_SUBMIT_REFUSED } from './candidate-submit.ts';
import { writeCandidatePackage } from './candidate-package.ts';
import { invalidCandidate, readCandidateProof } from './candidate-proof.ts';
import { composeCandidate, prepareCandidateScene, resolveCandidateSet } from './candidate.ts';
import { compositionOptionLabel } from './choices.ts';
import { agentCall } from './job-acts.ts';
import { acquireJobLock, tryJobDirectoryLock, writePrivateJson } from './job-outbox.ts';
import { jobOwnerUrl } from './job-owner-url.ts';
import { requireOwnerLanguage } from './owner-language.ts';
import { formatRefusal, Refusal, refuse } from './refusal.ts';
import { asRelative, importComment, listCandidateActs, readProject } from './candidate-runtime-acts.ts';
import { batchSubmitRefusals, candidateSourceChanged, pickPreflight, retireCandidateBatch, reusable, sweep } from './candidate-runtime-batches.ts';

export { listCandidateActs };

interface Request {
  root: string;
  question?: string;
  setId?: string;
  reviewer?: JobReviewerBinding;
  actId?: string;
  jobId?: string;
  now: number;
  pick?: CandidatePick;
  json?: boolean;
}

function assertBatchStorage(storage: string, currentPath: string, batch: CandidateBatchIdentity,
  reserve: number, diskReserve: number, option?: string): void {
  let reclaim = { ...batch, path: currentPath, bytes: candidateStorageBytes(currentPath) };
  for (const path of candidateBatchPaths(storage)) {
    if (path === currentPath || !lstatSync(join(path, 'ready.json'), { throwIfNoEntry: false })) continue;
    const candidate = readCandidateBatchIdentity(storage, path);
    const bytes = candidateStorageBytes(path);
    if (candidate && bytes > reclaim.bytes) reclaim = { ...candidate, path, bytes };
  }
  assertCandidateStorage(storage, reclaim, reserve, diskReserve, option);
}

async function openBatch(root: string, storage: string, request: Request, owned: JobOwnerHost[]): Promise<void> {
  const { question, setId, reviewer, now } = request as Request & { question: string; setId: string; reviewer: JobReviewerBinding };
  await sweep(root, storage, now);
  const project = readProject(root);
  requireOwnerLanguage(project);
  const selection = resolveCandidateSet(root, project, question, setId, now);
  const batch = { question, setId, setSha256: String(selection.binding.sha256) };
  const path = candidateBatchPath(storage, batch);
  if (lstatSync(path, { throwIfNoEntry: false })) {
    const cached = await reusable(root, path, batch, selection.options, reviewer, project);
    if (cached?.length) {
      for (const item of cached) console.log(`${item.label.replace(/[\r\n]+/g, ' ')} ${jobOwnerUrl(item.url, project)}`);
      return;
    }
    const finalized = new Set<string>();
    let [outstanding] = await batchSubmitRefusals(path, batch, project, finalized);
    if (!outstanding) [outstanding] = await retireCandidateBatch(root, path, now, [], { batch, project, finalized });
    if (outstanding) refuse(CANDIDATE_SUBMIT_REFUSED, candidateSubmitMessage(outstanding));
  }
  if (!selection.options.length) refuse('COMPOSE_VALUE_INVALID', 'project.json: select a pending post set with a concrete compose option');
  mkdirSync(path, { mode: 0o700 });
  writePrivateJson(join(path, 'batch.json'), batch);
  try {
    let snapshotReserve = 0;
    let optionReserve = CANDIDATE_OPTION_RESERVATION_BYTES;
    for (const option of selection.options) {
      assertBatchStorage(storage, path, batch, snapshotReserve + optionReserve,
        CANDIDATE_COMPOSE_DISK_RESERVE_BYTES + snapshotReserve, option.optionId);
      const row = join(path, candidateOptionKey(option.askId, option.optionId));
      mkdirSync(row, { mode: 0o700 });
      const snapshots = new Map<string, Buffer>();
      const scene = prepareCandidateScene(root, project, option, asRelative(root, join(row, 'camera-free.scene.json')), snapshots);
      const { input, output } = await composeCandidate(root, project, asRelative(root, join(row, 'compose')), scene, snapshots,
        { question, optionId: option.optionId });
      const label = question === 'post_composition'
        ? compositionOptionLabel(project, option.label, input.keyed, output.duration) : option.label;
      writeCandidatePackage(root, row, batch, { ...option, label }, input, output, project);
      rmSync(join(row, 'compose'), { recursive: true });
      rmSync(join(row, 'character'), { recursive: true, force: true });
      const snapshot = candidateStorageBytes(join(row, 'package')) + CANDIDATE_JOB_STATE_RESERVATION_BYTES;
      snapshotReserve += snapshot;
      optionReserve = Math.max(optionReserve, candidateStorageBytes(row) + snapshot);
      assertBatchStorage(storage, path, batch, snapshotReserve, snapshotReserve);
    }
    const release = acquireJobLock(root)!;
    try {
      const latest = readProject(root);
      const fresh = resolveCandidateSet(root, latest, question, setId, Date.now());
      if (fresh.binding.sha256 !== batch.setSha256) {
        refuse('CANDIDATE_OPTION_SET_STALE', `project.json: ${question}/${setId} is no longer the pending post option set. Run rig-create next <dir> and use the candidate open command it shows for the current set.`);
      }
      const links: { label: string; url: string }[] = [];
      for (const option of selection.options) {
        const row = join(path, candidateOptionKey(option.askId, option.optionId));
        const proof = readCandidateProof(root, row, batch);
        if (candidateSourceChanged(root, latest, proof)) {
          invalidCandidate(asRelative(root, row), option.optionId);
        }
        const host = await openCandidateHost(row, reviewer);
        owned.push(host);
        const reply = await agentCall(host, {
          verb: 'publish', expectedGeneration: 0, idempotencyKey: proof.selector.receipt.sha256,
          freeze: { kind: 'producer-held', holdId: 'candidate', record: null }, result: { path: 'review.json', selector: proof.selector },
        });
        if (!reply.ok) refuse(reply.error?.code ?? 'JOB_PUBLISH_PENDING', 'scratch/candidates: Review refused the sealed candidate package; resolve the reported code before retrying candidate open');
        const publication = host.session.status().publication;
        if (!publication) invalidCandidate(asRelative(root, row), option.optionId);
        const link = { url: host.ownerUrl, selector: proof.selector, publicationId: publication.publicationId, sourceHash: publication.source.sourceHash };
        writePrivateJson(join(row, 'link.json'), link);
        assertBatchStorage(storage, path, batch, 0, 0);
        links.push({ label: proof.label, url: link.url });
      }
      writePrivateJson(join(path, 'ready.json'), { count: links.length });
      for (const link of links) console.log(`${link.label.replace(/[\r\n]+/g, ' ')} ${jobOwnerUrl(link.url, latest)}`);
    } finally { release(); }
  } catch (error) {
    await retireCandidateBatch(root, path, now, owned);
    throw error;
  }
}

function assertCandidateScratchIgnored(root: string): void {
  const git = (args: string[]) => Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'ignore' });
  if (git(['rev-parse', '--is-inside-work-tree']).exitCode !== 0) return;
  const tracked = git(['ls-files', '-z', '--', CANDIDATE_STORAGE_PATH]);
  if (tracked.exitCode !== 0 || tracked.stdout.length !== 0
    || git(['check-ignore', '--quiet', '--no-index', '--', `${CANDIDATE_STORAGE_PATH}/batch.json`]).exitCode !== 0) {
    refuse('JOB_PRIVATE_STORAGE_INVALID', 'scratch/candidates: keep the candidate directories untracked and ignored before running candidate open');
  }
}

async function run() {
  const request = JSON.parse(readFileSync(0, 'utf8')) as Request;
  const root = realpathSync(resolve(request.root));
  const verb = process.argv[2];
  if (verb === 'pick-preflight') {
    console.log(JSON.stringify(await pickPreflight(root, request.pick!)));
    return;
  }
  if (verb === 'list') {
    console.log(JSON.stringify(await listCandidateActs(root, readProject(root))));
    return;
  }
  if (verb === 'comment') {
    const result = await importComment(root, request.jobId!, request.actId!, request.now, request.json === true);
    console.log(result.stdout);
    return;
  }
  if (verb !== 'open' && !lstatSync(join(root, CANDIDATE_STORAGE_PATH), { throwIfNoEntry: false })) return;
  if (verb === 'open') assertCandidateScratchIgnored(root);
  const storage = candidateStorage(root);
  const release = tryJobDirectoryLock(join(storage, '.lock'));
  if (!release) refuse('JOB_WRITE_BUSY', 'scratch/candidates: wait for the current candidate operation to finish, then retry');
  const owned: JobOwnerHost[] = [];
  try {
    if (verb === 'open') await openBatch(root, storage, request, owned);
    else await sweep(root, storage, request.now, request.question, request.pick);
  } catch (error) {
    for (const host of owned) host.stop();
    throw error;
  } finally { release(); }

  if (!owned.length) return;
  const stop = () => {
    clearInterval(timer);
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    for (const host of owned) host.stop();
  };
  const timer = setInterval(() => {
    if (owned.every(host => {
      try { return host.session.status().status === 'closed'; }
      catch { return true; }
    })) stop();
  }, 1000);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (import.meta.main) {
  try { await run(); }
  catch (error) {
    console.error(error instanceof Refusal ? formatRefusal(error) : error instanceof Error
      ? formatRefusal(new Refusal(String((error as { code?: string }).code ?? 'JOB_PUBLISH_PENDING'), error.message))
      : 'rig-create: JOB_PUBLISH_PENDING: scratch/candidates: retry candidate open or candidate close');
    process.exitCode = error instanceof Refusal ? error.exitCode : 1;
  }
}
