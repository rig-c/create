import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { asArray, checkProject, isObject, type Finding } from '../src/check.ts';
import { jobHash, readAcknowledgedPublication } from '../src/job-outbox.ts';
import { assertPartsActSource, currentPartsAmendment, isRiggingDraftAct, partsActDraftHash } from '../src/parts-act.ts';
import { baselineOf, newFindings } from '../src/refusal-baseline.ts';
import { refuse } from '../src/refusal.ts';
import {
  agentUnderOwner, decodeReviewAct, matchesActProjectSource, reviewActBy, reviewActFindings, reviewActVerbatim,
} from '../src/review-act.ts';
import { checkDiffMap } from '../src/diff-map.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import { checkStructure } from '../src/structure.ts';
import type { JsonObject } from '../src/templates.ts';

export type PartsVerdictOptions = {
  now?: number;
  foldSignoff?: boolean;
  structureFile?: string;
  checkProjectHash?: boolean;
  checkAck?: boolean;
  checkArrival?: boolean;
  afterEvidence?: (path: string) => void;
};

/** Seed a historical parts-verdict act, evidence file, receipt, and optional folded parts-review signoff. */
export function seedStoredPartsVerdictAct(
  dir: string,
  actInput: JsonObject | string,
  options: PartsVerdictOptions = {},
): {
  receipt: JsonObject;
  signoff?: JsonObject;
  verbatim: string;
  by: string;
  verdict: string;
  draft_id: string;
  evidence: { path: string; sha256: string };
  warnings?: string[];
} {
  const bytes = typeof actInput === 'string' ? actInput : JSON.stringify(actInput);
  const act = decodeReviewAct(bytes, 'parts-verdict');
  const projectPath = join(dir, 'project.json');
  const rawBytes = readFileSync(projectPath);
  const project = JSON.parse(rawBytes.toString('utf8')) as JsonObject;
  const sha = jobHash(bytes);
  const evidencePath = `evidence/review-acts/${jobHash(JSON.stringify([act.jobId, act.actId]))}.json`;
  const by = reviewActBy(act);
  const verbatim = reviewActVerbatim(act);
  const draftId = act.source.selector.id;
  const existing = asArray(project.review_acts).filter(isObject).find(entry => entry.jobId === act.jobId && entry.actId === act.actId);
  if (existing) {
    if (existing.kind !== 'parts-verdict' || existing.bytes !== bytes || existing.sha256 !== sha) {
      refuse('REVIEW_ACT_REPLAY_CONFLICT', 'project.json.review_acts: parts-verdict replay bytes differ');
    }
    assertPartsActSource(dir, project, act);
    const ledgerFindings = reviewActFindings(project);
    if (ledgerFindings[0]) refuse(ledgerFindings[0].code, ledgerFindings[0].message);
    return { receipt: existing, verbatim, by, verdict: act.value.verdict, draft_id: draftId, evidence: { path: evidencePath, sha256: sha } };
  }
  if (agentUnderOwner(act) || by.trim().toLowerCase() === 'agent') {
    refuse('SIGNOFF_NOT_HUMAN', 'project.json.review_acts: parts verdict must be by a human reviewer');
  }
  const warnings: string[] = [];
  if (options.checkAck) {
    const ack = readAcknowledgedPublication(dir, act.jobId, act.publicationId);
    if (!ack) {
      warnings.push('REVIEW_ACT_VERSION_UNVERIFIED: project.json.review_acts: acknowledged publication receipt is missing');
    } else if (isRiggingDraftAct(act)) {
      if (!ack.draftSource || ack.draftSource.sourceHash !== act.source.sourceHash || ack.draftSource.projectHash !== act.source.projectHash) {
        refuse('REVIEW_ACT_SOURCE_STALE', 'project.json.review_acts: rigging draft publication source binding is missing or stale');
      }
    }
  }
  const now = options.now ?? Date.now();
  const amendment = currentPartsAmendment(project, now);
  if (amendment && Date.parse(act.at) <= amendment.at) {
    refuse('REVIEW_ACT_SOURCE_STALE', 'project.json.review_acts: parts verdict predates the current owner amendment');
  }
  assertPartsActSource(dir, project, act);
  const shouldFold = act.value.verdict === 'approved' && !isRiggingDraftAct(act) && options.foldSignoff !== false;
  const beforeReport = shouldFold ? checkProject(dir, project, { now, rawStageReport: true }) : undefined;
  const fullEvidencePath = join(dir, evidencePath);
  const hadEvidence = existsSync(fullEvidencePath);
  if (hadEvidence) {
    if (readFileSync(fullEvidencePath, 'utf8') !== bytes) {
      refuse('PARTS_REVIEW_EVIDENCE_CONFLICT', `${evidencePath}: existing evidence file differs from act ${act.actId}`);
    }
  } else {
    mkdirSync(dirname(fullEvidencePath), { recursive: true });
    writeFileSync(fullEvidencePath, bytes);
  }
  try {
    options.afterEvidence?.(fullEvidencePath);
    if (shouldFold && options.checkProjectHash && !matchesActProjectSource(act, readFileSync(projectPath))) {
      refuse('REVIEW_ACT_SOURCE_STALE', 'project.json.review_acts: projectHash changed');
    }
    const candidate = structuredClone(project);
    let signoff: JsonObject | undefined;
    if (shouldFold) {
      if (options.checkArrival) {
        const arrival = asArray(project.advances).filter(isObject).filter(move => move.stage === 'parts-review').at(-1);
        if (project.stage !== 'parts-review' || beforeReport!.effective_stage !== 'parts-review' || !arrival) {
          refuse('PARTS_REVIEW_FOLD_NOT_READY', 'project.json.stage: advance to parts-review before folding an approved parts verdict');
        }
        const arrivalAt = Date.parse(String(arrival.at));
        const diffAt = isObject(project.diff_map) ? Date.parse(String(project.diff_map.at)) : NaN;
        if (Date.parse(act.at) < arrivalAt || (Number.isFinite(diffAt) && Date.parse(act.at) < diffAt)) {
          refuse('REVIEW_ACT_SOURCE_STALE', 'project.json.review_acts: approval predates parts-review arrival or diff_map');
        }
      }
      const structurePath = options.structureFile ?? `evidence/structure-${draftId}.json`;
      let structureBytes: Buffer;
      try { structureBytes = readFileSync(join(dir, structurePath)); }
      catch { refuse('STRUCTURE_DECISIONS_MISSING', `signoffs[${asArray(candidate.signoffs).length}].structure: ${structurePath} is missing`); }
      const structure = { path: structurePath, sha256: jobHash(structureBytes!) };
      const errors: Finding[] = [];
      checkStructure(dir, candidate, { draft_id: draftId, structure }, `signoffs[${asArray(candidate.signoffs).length}].structure`, errors);
      if (errors[0]) refuse(errors[0].code, errors[0].message);
      signoff = {
        stage: 'parts-review',
        checkpoint: null,
        by,
        at: act.at,
        verbatim,
        source: `review act ${act.jobId}/${act.actId}`,
        evidence: { kind: 'parts-verdict', path: evidencePath, sha256: sha, spec: act.schema },
        draft_id: draftId,
        structure,
      };
      const answerHashes = selectAnswerHashes(dir, candidate, signoff);
      if (answerHashes !== undefined) signoff.answer_hashes = answerHashes;
      const diffErrors: Finding[] = [];
      checkDiffMap(dir, signoff, `signoffs[${asArray(candidate.signoffs).length}]`, join(dir, act.source.parts.manifest.path), diffErrors, [], candidate);
      if (diffErrors[0]) refuse(diffErrors[0].code, diffErrors[0].message);
      candidate.signoffs = [...asArray(candidate.signoffs), signoff];
    }
    const receipt: JsonObject = {
      schema: 'rig-create/review-act@1',
      kind: 'parts-verdict',
      jobId: act.jobId,
      actId: act.actId,
      draft_id: draftId,
      version_hash: partsActDraftHash(project, act),
      bytes,
      sha256: sha,
      evidence: { path: evidencePath, sha256: sha },
      ...(signoff ? { signoff: asArray(candidate.signoffs).length - 1 } : {}),
    };
    candidate.review_acts = [...asArray(candidate.review_acts), receipt];
    if (signoff) {
      const afterReport = checkProject(dir, candidate, { now });
      const added = newFindings(baselineOf(beforeReport!), afterReport.refusals);
      if (added[0]) refuse(added[0].code, added[0].message);
    }
    writeFileSync(projectPath, `${JSON.stringify(candidate, null, 2)}\n`);
    return {
      receipt,
      signoff,
      verbatim,
      by,
      verdict: act.value.verdict,
      draft_id: draftId,
      evidence: { path: evidencePath, sha256: sha },
      ...(warnings.length ? { warnings } : {}),
    };
  } catch (error) {
    if (!hadEvidence) rmSync(fullEvidencePath, { force: true });
    throw error;
  }
}
