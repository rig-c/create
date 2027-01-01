import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asArray, checkProject, collectItems, isObject, loadCollection, type Finding } from '../src/check.ts';
import { jobHash } from '../src/job-outbox.ts';
import { latestPartsVerdictFinding, recordedPartsVerdict } from '../src/parts-verdict-record.ts';
import { baselineOf, newFindings } from '../src/refusal-baseline.ts';
import { refuse } from '../src/refusal.ts';
import {
  agentUnderOwner, assertActSubjectDeclared, decodeReviewAct, isRecordDirectionSignoff, matchesActProjectSource,
  recordSignoffActVersion, reviewActBy, reviewActFindings, reviewActSignoff, SIGNOFF_TARGET_KINDS, signoffActIdentity,
  signoffActVersion,
} from '../src/review-act.ts';
import { checkDirections } from '../src/direction.ts';
import { collectReopens, liveSignoff } from '../src/reopen.ts';
import { latestAccepted, readVersions, type RigVersion } from '../src/review.ts';
import { assertPlanSignoffCandidate } from '../src/signoff.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import { selectSignoffTarget } from '../src/signoff-target.ts';
import { stageIndex } from '../src/stages.ts';
import { checkStructure } from '../src/structure.ts';
import type { JsonObject } from '../src/templates.ts';

export function assertHistoricalRigReviewSignable(project: JsonObject, path: string): void {
  const versions = readVersions(project);
  const accepted = latestAccepted(versions);
  if (accepted !== null) {
    const latest = versions.rigs.filter(r => r.live).reduce<RigVersion | null>((a, r) => (a === null || r.n > a.n ? r : a), null);
    if (latest !== null && latest.n !== accepted.n) {
      refuse('RIG_VERSION_UNACCEPTED', `${latest.path}: latest live rig v${latest.n} has no accepted rig-review verdict`);
    }
    return;
  }
  const lapsedRig = versions.rigs.filter(r => !r.live && r.accepted !== null).reduce<RigVersion | null>((a, r) => (a === null || r.n > a.n ? r : a), null);
  if (lapsedRig !== null && lapsedRig.accepted !== null) {
    const built = Date.parse(lapsedRig.at ?? '');
    const cutoff = collectReopens(project, []).some(r => stageIndex(r.stage) <= stageIndex('rig-review') && !(built > r.at));
    if (cutoff) refuse('RIG_VERSION_UNACCEPTED', `${path}: rig-review would be signed on a lapsed acceptance of rig v${lapsedRig.n}`);
  }
}

// The retained writer seeds still need the same direction reader and selected-post rules.
export function checkHistoricalDirectionTarget(dir: string, project: JsonObject, now: number, version?: number): void {
  const versions = asArray(project.versions).filter(isObject);
  const reopens = collectReopens(project, []);
  const latest = Math.max(0, ...versions
    .filter(row => row.kind === 'post' && liveSignoff(reopens, 'post', Date.parse(String(row.at))))
    .map(row => Number(row.n)));
  const refusals: Finding[] = [];
  checkDirections({ dir, project, refusals }, now, version ?? latest, true);
  const first = refusals[0];
  if (first) refuse(first.code, first.message);
  if (version !== undefined && version !== latest
    && (project.direction_contract !== undefined || versions.some(row => isObject(row.provenance) && row.provenance.direction !== undefined))) {
    refuse('DIRECTION_VERSION', 'versions: accept only the current post version; select the current post');
  }
}

export type SignoffActOptions = { now?: number; draftId?: string; structureFile?: string; version?: string; checkProjectHash?: boolean };

/** Seed a historical signoff act and its review_acts[] receipt for check/reader tests. */
export function seedStoredSignoffAct(
  dir: string,
  stage: string,
  actInput: JsonObject | string,
  options: SignoffActOptions = {},
): JsonObject {
  const bytes = typeof actInput === 'string' ? actInput : JSON.stringify(actInput);
  const act = decodeReviewAct(bytes, 'signoff');
  if (act.value.stage !== stage) {
    refuse('REVIEW_ACT_INVALID', `project.json.review_acts: signoff act stage ${act.value.stage} differs from ${stage}`);
  }
  const projectPath = join(dir, 'project.json');
  const rawBytes = readFileSync(projectPath);
  const project = JSON.parse(rawBytes.toString('utf8')) as JsonObject;
  const existing = asArray(project.review_acts).filter(isObject).find(entry => entry.jobId === act.jobId && entry.actId === act.actId);
  if (existing) {
    if (existing.kind !== 'signoff' || existing.bytes !== bytes || existing.sha256 !== jobHash(bytes)) {
      refuse('REVIEW_ACT_REPLAY_CONFLICT', 'project.json.review_acts: signoff act replay bytes differ');
    }
    const ledgerFindings = reviewActFindings(project);
    if (ledgerFindings[0]) refuse(ledgerFindings[0].code, ledgerFindings[0].message);
    const source = `review act ${act.jobId}/${act.actId}`;
    return asArray(project.signoffs).filter(isObject).find(row => row.source === source)!;
  }
  const by = reviewActBy(act);
  if (agentUnderOwner(act) || by.trim().toLowerCase() === 'agent') {
    refuse('SIGNOFF_NOT_HUMAN', 'project.json.signoffs: signoff must be by a human reviewer');
  }
  const now = options.now ?? Date.now();
  if (options.checkProjectHash && !matchesActProjectSource(act, rawBytes)) {
    refuse('REVIEW_ACT_SOURCE_STALE', 'project.json.review_acts: projectHash changed');
  }
  assertActSubjectDeclared(dir, act, 'project.json.review_acts');
  if (['interview', 'plan-approved', 'rigging-interview', 'post-interview'].includes(stage)) {
    assertPlanSignoffCandidate(dir, project, stage, now);
    const items = collectItems(project, { collection: loadCollection(dir, project) });
    const stageMap: Record<string, string> = { 'plan-approved': 'interview' };
    const reaskStage = stageMap[stage] ?? stage;
    const pendingReask = items.find(candidate => {
      const itemStage = candidate.kind === 'post' ? 'post-interview'
        : ['bones', 'meshes', 'constraints', 'turn', 'motion'].includes(candidate.id) ? 'rigging-interview' : 'interview';
      return itemStage === reaskStage && isObject(candidate.record.pending_options);
    });
    if (pendingReask) refuse('SIGNOFF_REASK_PENDING', `${pendingReask.path}: pending re-ask must be answered before signing ${stage}`);
  }
  const signoff: JsonObject = reviewActSignoff(act, by);
  let extraReceipt: JsonObject = {};
  if (stage === 'parts-review') {
    const draftId = options.draftId ?? (act.source.selector?.kind === 'draft' ? String(act.source.selector.id) : '');
    const latestProblem = latestPartsVerdictFinding(project, draftId, 'signoffs.parts-review.evidence');
    if (latestProblem) refuse(latestProblem.code, latestProblem.message);
    const verdict = recordedPartsVerdict(dir, project, draftId);
    const structurePath = options.structureFile ?? `evidence/structure-${draftId}.json`;
    const structure = { path: structurePath, sha256: jobHash(readFileSync(join(dir, structurePath))) };
    const errors: Finding[] = [];
    checkStructure(dir, project, { draft_id: draftId, structure }, `signoffs[${asArray(project.signoffs).length}].structure`, errors);
    if (errors[0]) refuse(errors[0].code, errors[0].message);
    signoff.draft_id = draftId;
    signoff.evidence = verdict.evidence;
    signoff.structure = structure;
  } else if (stage in SIGNOFF_TARGET_KINDS) {
    const recordDir = isRecordDirectionSignoff(act);
    const shown = recordDir ? recordSignoffActVersion(act, rawBytes.toString('utf8')) : signoffActVersion(act);
    if (shown === null) refuse('REVIEW_ACT_SOURCE_STALE', 'project.json.review_acts: signoff target version could not be resolved');
    if (options.version !== undefined && Number(options.version) !== shown) {
      refuse('REVIEW_ACT_TARGET_MISMATCH', `project.json.signoffs: --version ${options.version} differs from act target v${shown}`);
    }
    const target = selectSignoffTarget(dir, project, stage as 'rig-review' | 'direction-review', String(shown));
    if (!target) throw Error(`Missing signoff target for ${stage} v${shown}`);
    signoff.target = target;
    if (recordDir) {
      extraReceipt = { record_sha256: act.source.projectHash, target_version: target.version, verdict: target.verdict };
    }
  }
  const answerHashes = selectAnswerHashes(dir, project, signoff);
  if (answerHashes !== undefined) signoff.answer_hashes = answerHashes;
  const candidate = structuredClone(project);
  candidate.signoffs = [...asArray(candidate.signoffs), signoff];
  const receipt: JsonObject = {
    schema: 'rig-create/review-act@1',
    kind: 'signoff',
    jobId: act.jobId,
    actId: act.actId,
    stage,
    bytes,
    sha256: jobHash(bytes),
    version_hash: jobHash(JSON.stringify(signoffActIdentity(act))),
    ...extraReceipt,
  };
  candidate.review_acts = [...asArray(candidate.review_acts), receipt];
  const beforeReport = checkProject(dir, project, { now });
  const afterReport = checkProject(dir, candidate, { now });
  const added = newFindings(baselineOf(beforeReport), afterReport.refusals);
  if (added[0]) refuse(added[0].code, added[0].message);
  writeFileSync(projectPath, `${JSON.stringify(candidate, null, 2)}\n`);
  return signoff;
}
