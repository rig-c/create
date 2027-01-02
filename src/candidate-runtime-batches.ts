import { lstatSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { JobOwnerHost, JobReviewerBinding } from '@rig-c/review/job-host';
import { candidateBatchPaths, candidateOptionKey, CANDIDATE_STORAGE_PATH, candidateOptionPaths, readCandidateBatchIdentity, type CandidateBatchIdentity } from './candidate-storage.ts';
import { attachCandidateHost, candidateHostBinding, closeCandidateHost, awaitCandidateListenerStop } from './candidate-host.ts';
import type { CandidatePick } from './candidate-command.ts';
import { candidateSubmitMessage, CANDIDATE_SUBMIT_REFUSED, hasFinalizedCandidateResend, readCandidateSubmit, type CandidateSubmitRefusal } from './candidate-submit.ts';
import { CANDIDATE_PROOF_FILE, invalidCandidate, readCandidateProof, type CandidateProof } from './candidate-proof.ts';
import { currentRigFileBinding, sha256 } from './current.ts';
import { adoptedComposeBindings, COMPOSE_CHECK_PATH } from './current-direction.ts';
import { directionJson, objects } from './direction.ts';
import { privateJson } from './job-outbox.ts';
import { refuse } from './refusal.ts';
import { sceneBytes } from './scene.ts';
import { asArray, isObject } from './check-context.ts';
import { collectionAnswer, collectItems, loadCollection } from './check-interview.ts';
import { isDeepStrictEqual as equal } from 'node:util';
import type { JsonObject } from './templates.ts';
import { asRelative, ingestFromCandidate, readLink, readProject } from './candidate-runtime-acts.ts';

export async function retireCandidateBatch(root: string, batch: string, now: number, owned: readonly JobOwnerHost[] = [],
  guard?: { batch: CandidateBatchIdentity; project: JsonObject; finalized: Set<string> }): Promise<CandidateSubmitRefusal[]> {
  for (const path of candidateOptionPaths(batch)) {
    const binding = candidateHostBinding(path);
    if (!binding) continue;
    const original = owned.find(host => host.session.jobId === binding.jobId);
    const host = original ?? await attachCandidateHost(path, binding, true);
    if (!host) { await awaitCandidateListenerStop(binding); continue; }
    try {
      let held: CandidateSubmitRefusal | undefined;
      const closed = await closeCandidateHost(host, async acts => {
        const link = readLink(path);
        if (acts.length && !link) invalidCandidate(asRelative(root, path), 'preview');
        const project = readProject(root);
        const stored = new Set(Array.isArray(project.review_acts) ? project.review_acts.filter(isObject)
          .map(act => JSON.stringify([act.jobId, act.actId])) : []);
        for (const act of acts) {
          if (act.kind !== 'comments' || stored.has(JSON.stringify([act.jobId, act.actId]))) continue;
          await ingestFromCandidate(root, host, link!, act.actId, Math.max(now, Date.now()));
        }
      }, guard && (async () => {
        held = await outstandingCandidateSubmit(path, guard.batch, guard.project, guard.finalized, host);
        return held === undefined;
      }));
      if (!closed && held) return [held];
    } finally { host.stop(); }
    await awaitCandidateListenerStop({ ...binding, origin: host.origin });
  }
  rmSync(batch, { recursive: true });
  return [];
}

function pendingMatches(project: JsonObject, root: string, batch: CandidateBatchIdentity): boolean {
  const item = collectItems(project, { collection: loadCollection(root, project) }).find(item => item.kind === 'post' && item.id === batch.question);
  const pending = item?.record.pending_options;
  return isObject(pending) && pending.sha256 === batch.setSha256;
}

export function candidateSourceChanged(root: string, project: JsonObject, proof: CandidateProof): boolean {
  const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
  const current = isObject(project.current) ? project.current : {};
  const rig = isObject(current.rig) ? current.rig : {};
  const motion = isObject(current.motion) ? current.motion : undefined;
  if (proof.rigSha256 !== model?.sha256 || proof.motionSha256 !== motion?.files_sha256) return true;
  const run = sceneBytes(root, proof.run.path, 'CANDIDATE_RECEIPT_MISMATCH');
  if (sha256(run) !== proof.run.sha256) invalidCandidate(proof.run.path, proof.selector.optionId);
  const [character] = objects(directionJson(run, proof.run.path).characters);
  return objects(character?.files).some(file => {
    if (typeof file.path !== 'string') return false;
    if (file.path === COMPOSE_CHECK_PATH && isObject(rig.adopted) && typeof rig.adopted.version === 'number') {
      const report = adoptedComposeBindings(project, rig.adopted.version).get(COMPOSE_CHECK_PATH);
      return !report || report.sha256 !== file.sha256
        || sha256(sceneBytes(root, report.path, 'CANDIDATE_RECEIPT_MISMATCH')) !== report.sha256;
    }
    const binding = currentRigFileBinding(project, file.path)
      ?? (file.path.startsWith('rig/') ? currentRigFileBinding(project, file.path.slice('rig/'.length)) : undefined);
    if (binding) return binding.sha256 !== file.sha256;
    // A standalone or numbered build can hold these inputs outside the rig inventory.
    if (file.path === 'parts.json') return false;
    return true;
  });
}

function hasSupersededSource(root: string, path: string, project: JsonObject): boolean {
  return candidateOptionPaths(path).some(row => {
    try {
      // Older batches already seal these sources in the option proof and producer receipt.
      const proof = privateJson(join(row, CANDIDATE_PROOF_FILE)) as CandidateProof;
      const link = readLink(row);
      if (!link || !equal(link.selector, proof.selector)) return false;
      if (typeof proof.rigSha256 !== 'string' || typeof proof.motionSha256 !== 'string') return false;
      return candidateSourceChanged(root, project, proof);
    } catch { return false; }
  });
}

async function outstandingCandidateSubmit(row: string, batch: CandidateBatchIdentity, project: JsonObject,
  finalized: Set<string>, attached?: JobOwnerHost): Promise<CandidateSubmitRefusal | undefined> {
  const link = readLink(row);
  const binding = link && candidateHostBinding(row);
  if (!link || !binding) return;
  const refusal = readCandidateSubmit(row, binding.jobId, link.publicationId);
  if (!refusal || finalized.has(refusal.id)) return;
  const answer = collectionAnswer(project, batch.question);
  const discards = isObject(answer) ? asArray(answer.candidate_submit_discards).filter(isObject) : [];
  if (discards.some(discard => discard.id === refusal.id && discard.job_id === refusal.job_id
    && discard.publication_id === refusal.publication_id)) return;
  let host: JobOwnerHost | undefined;
  let cleared = false;
  try {
    host = attached ?? await attachCandidateHost(row, binding);
    cleared = host !== undefined && await hasFinalizedCandidateResend(host, refusal);
  } catch { /* Keep the refusal if the bound job cannot be inspected. */ }
  finally { if (!attached) host?.stop(); }
  // A second refusal may have been observed during the event read.
  const latest = readCandidateSubmit(row, binding.jobId, link.publicationId);
  if (!latest) return;
  if (cleared && latest.id === refusal.id) {
    finalized.add(refusal.id);
    return;
  }
  return {
    ...latest, question: batch.question, set: batch.setId, ask: link.selector.askId, option: link.selector.optionId,
  };
}

export async function batchSubmitRefusals(path: string, batch: CandidateBatchIdentity, project: JsonObject,
  finalized: Set<string>): Promise<CandidateSubmitRefusal[]> {
  const outstanding: CandidateSubmitRefusal[] = [];
  for (const row of candidateOptionPaths(path)) {
    const refusal = await outstandingCandidateSubmit(row, batch, project, finalized);
    if (refusal) outstanding.push(refusal);
  }
  return outstanding;
}

export async function pickPreflight(root: string, pick: CandidatePick) {
  const finalized = new Set<string>();
  const storage = join(root, CANDIDATE_STORAGE_PATH);
  for (const path of candidateBatchPaths(storage)) {
    const batch = readCandidateBatchIdentity(storage, path);
    if (batch?.question === pick.question && batch.setSha256 === pick.setSha256) {
      const outstanding = await batchSubmitRefusals(path, batch, readProject(root), finalized);
      return { outstanding, finalized: [...finalized] };
    }
  }
  return { outstanding: [], finalized: [] };
}

export async function sweep(root: string, storage: string, now: number, closeQuestion?: string, pick?: CandidatePick): Promise<void> {
  const project = readProject(root);
  for (const path of candidateBatchPaths(storage)) {
    const batch = readCandidateBatchIdentity(storage, path);
    if (!batch || batch.question === closeQuestion || !pendingMatches(project, root, batch)
      || !lstatSync(join(path, 'ready.json'), { throwIfNoEntry: false }) || hasSupersededSource(root, path, project)) {
      const late = pick !== undefined && pick.question === batch?.question && pick.setSha256 === batch.setSha256;
      // A finalized act read at preflight is durable. Match the exact refusal ID so a new refusal still holds.
      const finalized = new Set(late ? pick.finalized : []);
      let refusals = batch ? await batchSubmitRefusals(path, batch, project, finalized) : [];
      if (!refusals.length) refusals = await retireCandidateBatch(root, path, now, [], batch && { batch, project, finalized });
      for (const row of refusals) {
        if (closeQuestion === row.question) refuse(CANDIDATE_SUBMIT_REFUSED, candidateSubmitMessage(row, 'close'));
        if (late) console.error(`WARN ${CANDIDATE_SUBMIT_REFUSED}: ${candidateSubmitMessage(row, 'late')}`);
      }
    }
  }
}

export async function reusable(root: string, path: string, batch: CandidateBatchIdentity, options: { askId: string; optionId: string }[], reviewer: JobReviewerBinding, project: JsonObject): Promise<{ label: string; url: string }[] | undefined> {
  try {
    const rows = options.map(option => join(path, candidateOptionKey(option.askId, option.optionId)));
    if (candidateOptionPaths(path).length !== rows.length) return;
    const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
    const motion = isObject(project.current) && isObject(project.current.motion) ? project.current.motion : undefined;
    const links: { label: string; url: string }[] = [];
    for (const row of rows) {
      const proof = readCandidateProof(root, row, batch);
      if (proof.rigSha256 !== model?.sha256 || proof.motionSha256 !== motion?.files_sha256) return;
      const link = readLink(row);
      const binding = candidateHostBinding(row);
      if (!link || !binding || !equal(reviewer, binding.binding.reviewer) || !equal(link.selector, proof.selector)) return;
      const host = await attachCandidateHost(row, binding);
      if (!host) return;
      try {
        const current = host.session.status().publication;
        if (current?.publicationId !== link.publicationId || current.source.sourceHash !== link.sourceHash) return;
      } finally { host.stop(); }
      links.push({ label: proof.label, url: link.url });
    }
    return links;
  } catch { return; }
}
