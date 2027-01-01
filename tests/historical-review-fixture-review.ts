import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_CHEST_LANDMARKS_ACT_SCHEMA } from '@rig-c/review/job-host';
import { asArray, checkProject, isObject } from '../src/check.ts';
import { jobHash, readAcknowledgedPublication } from '../src/job-outbox.ts';
import { baselineOf, newFindings } from '../src/refusal-baseline.ts';
import { refuse, USAGE_EXIT } from '../src/refusal.ts';
import {
  agentUnderOwner, assertReviewActSource, decodeReviewAct, fetchBustPublicationSeeds, matchesActProjectSource,
  meshReviewVerdict, reviewActBy, reviewActFindings, reviewActPublicationWarning, reviewActVerdict, reviewActVersionHash,
  rigVerdictSignoff,
} from '../src/review-act.ts';
import { bustLandmarkCommands, prepareBustConfig, retainedRigActPath } from '../src/review-bust.ts';
import { assertCorrectionApproval, stageReviewMeshDeltaCorrections } from '../src/correction-writers.ts';
import { discardReviewActOutputs, retainReviewSidecar } from '../src/feedback.ts';
import { rigVerdictIngestible } from '../src/signable.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import { signoffPairFinding } from '../src/signoff-pair.ts';
import { selectSignoffTarget } from '../src/signoff-target.ts';
import type { JsonObject } from '../src/templates.ts';
import { assertHistoricalRigReviewSignable, checkHistoricalDirectionTarget } from './historical-review-fixture-signoff.ts';

export type ReviewVerdictOptions = { now?: number; foldSignoff?: boolean; bustConfigPath?: string; checkAck?: boolean; checkProjectHash?: boolean };

/** Seed a historical numbered review-verdict act, sidecar file, verdict row, receipt, and optional folded rig signoff. */
export function seedStoredReviewVerdictAct(
  dir: string,
  n: number,
  actInput: JsonObject | string,
  options: ReviewVerdictOptions = {},
): {
  receipt: JsonObject;
  verdict: JsonObject;
  signoff?: JsonObject;
  warnings?: string[];
  bust_landmark_commands?: [string, string];
} {
  const bytes = typeof actInput === 'string' ? actInput : JSON.stringify(actInput);
  const act = decodeReviewAct(bytes);
  if (options.bustConfigPath !== undefined && act.schema !== JOB_CHEST_LANDMARKS_ACT_SCHEMA) {
    refuse('REVIEW_OPTION_INVALID', 'review: --config applies only to a chest landmark verdict', USAGE_EXIT);
  }
  const projectPath = join(dir, 'project.json');
  const rawBytes = readFileSync(projectPath);
  const project = JSON.parse(rawBytes.toString('utf8')) as JsonObject;
  const sha = jobHash(bytes);
  const existing = asArray(project.review_acts).filter(isObject).find(entry => entry.jobId === act.jobId && entry.actId === act.actId);
  if (existing) {
    if (existing.bytes !== bytes || existing.sha256 !== sha) {
      refuse('REVIEW_ACT_REPLAY_CONFLICT', 'project.json.review_acts: review-verdict replay bytes differ');
    }
    assertReviewActSource(dir, project, act);
    if (reviewActVersionHash(project, act, Number(existing.verdict)) !== existing.version_hash) {
      refuse('REVIEW_ACT_SOURCE_STALE', 'project.json.review_acts: version metadata changed since first ingest');
    }
    const ledgerFindings = reviewActFindings(project);
    if (ledgerFindings[0]) refuse(ledgerFindings[0].code, ledgerFindings[0].message);
    const version = asArray(project.versions).filter(isObject).find(row => row.n === n)!;
    const verdict = asArray(version.verdicts)[Number(existing.verdict)] as JsonObject;
    if (isObject(existing.bust_config)) {
      const recordedPath = String(existing.bust_config.path);
      if (options.bustConfigPath !== undefined && options.bustConfigPath !== recordedPath) {
        refuse('REVIEW_OPTION_INVALID', 'review: --config differs from recorded bust_config path', USAGE_EXIT);
      }
      const replayWarnings: string[] = [];
      let currentSha: string | undefined;
      try { currentSha = jobHash(readFileSync(join(dir, recordedPath))); } catch { /* bustLandmarkCommands validates path */ }
      if (currentSha !== existing.bust_config.sha256) {
        replayWarnings.push(`REVIEW_ACT_BUST_REPLAY: ${recordedPath} changed after first ingest; commands retain the recorded working path`);
      }
      const bust_landmark_commands = bustLandmarkCommands(dir, project, version, recordedPath, sha, true);
      return {
        receipt: existing,
        verdict,
        bust_landmark_commands,
        ...(replayWarnings.length ? { warnings: replayWarnings } : {}),
      };
    }
    return { receipt: existing, verdict };
  }
  const by = reviewActBy(act);
  if (agentUnderOwner(act) || by.trim().toLowerCase() === 'agent') {
    refuse('REVIEW_NOT_HUMAN', 'project.json.versions.verdicts: review verdict must be by a human reviewer');
  }
  const now = options.now ?? Date.now();
  if (Date.parse(act.at) > now) {
    refuse('REVIEW_ACT_INVALID', 'project.json.review_acts: act timestamp is in the future');
  }
  if (options.checkProjectHash && !matchesActProjectSource(act, rawBytes)) {
    refuse('REVIEW_ACT_SOURCE_STALE', 'project.json.review_acts: projectHash changed');
  }
  if (!('version' in act.source.selector!) || act.source.selector.version !== n) {
    refuse('REVIEW_ACT_SOURCE_STALE', `project.json.review_acts: act targets version ${JSON.stringify(act.source.selector)} instead of v${n}`);
  }
  let bustBinding: { path: string; sha256: string } | undefined;
  let commands: [string, string] | undefined;
  if (act.schema === JOB_CHEST_LANDMARKS_ACT_SCHEMA) {
    if (!options.bustConfigPath) refuse('REVIEW_OPTION_MISSING', 'review: chest landmark verdict requires --config <working config>', USAGE_EXIT);
    const rigRow = asArray(project.versions).filter(isObject).find(row => row.n === n && row.kind === 'rig');
    if (!rigRow) refuse('REVIEW_ACT_SOURCE_STALE', 'project.json.versions: reviewed rig version is absent');
    bustBinding = prepareBustConfig(dir, rigRow, act, options.bustConfigPath, fetchBustPublicationSeeds(dir, act));
    assertReviewActSource(dir, project, act);
    commands = bustLandmarkCommands(dir, project, rigRow, options.bustConfigPath, sha);
  } else {
    assertReviewActSource(dir, project, act);
  }
  const warnings: string[] = [];
  if (options.checkAck) {
    const pubWarning = reviewActPublicationWarning(dir, project, act);
    if (pubWarning) warnings.push(pubWarning);
  }
  const ack = readAcknowledgedPublication(dir, act.jobId, act.publicationId);
  const canFoldRigSignoff = Boolean(options.foldSignoff)
    && Array.isArray(ack?.subjects)
    && ack.subjects.some(s => s.kind === 'review-verdict' && s.stage === 'rig-review')
    && !ack.subjects.some(s => s.kind === 'signoff' && s.stage === 'rig-review')
    && act.value.stage === 'rig-review'
    && act.value.verdict === 'approved';
  let foldBaseline: ReturnType<typeof checkProject> | undefined;
  if (canFoldRigSignoff) {
    if (!matchesActProjectSource(act, rawBytes)) {
      refuse('REVIEW_ACT_SOURCE_STALE', 'project.json: rig approval predates the current record');
    }
    foldBaseline = checkProject(dir, project, { now, rawStageReport: true });
    if (!rigVerdictIngestible(foldBaseline.effective_stage)) {
      refuse('REVIEW_ACT_TARGET_MISMATCH', 'project.json.stage: this rig approval requires effective rig-review');
    }
  }
  const candidate = structuredClone(project);
  const versionIndex = asArray(candidate.versions).findIndex(row => isObject(row) && row.n === n);
  if (versionIndex < 0) throw Error(`Missing version ${n}`);
  const version = asArray(candidate.versions)[versionIndex] as JsonObject;
  const created: string[] = [];
  let discardMesh: (() => void) | undefined;
  let committed = false;
  try {
    const verdictIndex = asArray(version.verdicts).length;
    const verdict = reviewActVerdict(act, by);
    version.verdicts = [...asArray(version.verdicts), verdict];
    if (verdict.verdict === 'accepted') {
      if (verdict.review === 'direction-review') checkHistoricalDirectionTarget(dir, candidate, now, n);
      assertCorrectionApproval(dir, candidate, String(verdict.review), now);
    }
    const receipt: JsonObject = {
      schema: 'rig-create/review-act@1',
      jobId: act.jobId,
      actId: act.actId,
      version: n,
      verdict: verdictIndex,
      version_hash: reviewActVersionHash(project, act),
      bytes,
      sha256: sha,
      ...(bustBinding ? { bust_config: bustBinding } : {}),
    };
    candidate.review_acts = [...asArray(candidate.review_acts), receipt];
    let signoff: JsonObject | undefined;
    if (canFoldRigSignoff) {
      if (!Array.isArray(candidate.signoffs)) refuse('SIGNOFF_MALFORMED', 'project.json.signoffs: expected a list');
      const createdSignoff: JsonObject = rigVerdictSignoff(act, by);
      assertCorrectionApproval(dir, candidate, 'rig-review', now, createdSignoff);
      assertHistoricalRigReviewSignable(candidate, `signoffs[${candidate.signoffs.length}]`);
      createdSignoff.target = selectSignoffTarget(dir, candidate, 'rig-review', String(n))!;
      const answerHashes = selectAnswerHashes(dir, candidate, createdSignoff);
      if (answerHashes !== undefined) createdSignoff.answer_hashes = answerHashes;
      receipt.signoff = candidate.signoffs.length;
      candidate.signoffs.push(createdSignoff);
      const pair = signoffPairFinding(candidate, createdSignoff, `signoffs[${candidate.signoffs.length - 1}]`, true);
      if (pair) refuse(pair.code, pair.message);
      signoff = createdSignoff;
    }
    const meshAct = meshReviewVerdict(act);
    if (meshAct) {
      discardMesh = stageReviewMeshDeltaCorrections(dir, project, candidate, meshAct, now);
    }
    const ledgerProblem = reviewActFindings(candidate)[0];
    if (ledgerProblem) refuse(ledgerProblem.code, ledgerProblem.message);
    if (signoff || discardMesh) {
      const beforeReport = foldBaseline ?? checkProject(dir, project, { now });
      const afterReport = checkProject(dir, candidate, { now });
      const added = newFindings(baselineOf(beforeReport), afterReport.refusals);
      if (added[0]) refuse(added[0].code, added[0].message);
    }
    assertReviewActSource(dir, project, act);
    if (act.value.stage === 'rig-review') {
      retainReviewSidecar(dir, { path: retainedRigActPath(n, sha), bytes: Buffer.from(bytes) }, created, 'version');
    }
    if (!readFileSync(projectPath).equals(rawBytes)) {
      refuse('REVIEW_ACT_SOURCE_STALE', 'project.json: record changed during verdict validation; retry against the current record');
    }
    writeFileSync(projectPath, `${JSON.stringify(candidate, null, 2)}\n`);
    committed = true;
    return {
      receipt,
      verdict,
      ...(signoff ? { signoff } : {}),
      ...(warnings.length ? { warnings } : {}),
      ...(commands ? { bust_landmark_commands: commands } : {}),
    };
  } finally {
    if (!committed) discardReviewActOutputs(created, discardMesh);
  }
}
