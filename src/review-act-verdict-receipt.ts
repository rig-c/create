/** Draft and numbered review-verdict receipt bindings inside `reviewActFindings`. */
import { isDeepStrictEqual } from 'node:util';
import { JOB_CHEST_LANDMARKS_ACT_SCHEMA, JOB_MESH_EDITS_ACT_SCHEMA } from '@rig-c/review/job-host';
import { asArray } from './check.ts';
import { jobHash } from './job-outbox.ts';
import { eligibleRigDraftModel } from './job-publication.ts';
import {
  assertMeshActCorrections, draftReviewStillEvidence, reviewActVerdict, reviewStillEvidence, rigVerdictSignoff,
} from './review-act-evidence.ts';
import {
  type DraftReviewVerdictAct, type ReviewVerdictAct, failure, file, meshReviewVerdict, object, reviewActStill,
} from './review-act-model.ts';
import { foldedTarget, matchesStillEvidence } from './review-act-verdict-binding.ts';
import { bustConfigPath, frozenBustConfigHash } from './review-bust.ts';
import type { JsonObject } from './templates.ts';

export function checkDraftVerdictBinding(
  project: JsonObject, entry: JsonObject, act: DraftReviewVerdictAct,
  byFor: (act: ReviewVerdictAct, recorded: unknown) => string,
): void {
  const id = act.source.selector.id;
  const by = byFor(act, object(entry.verdict) ? entry.verdict.by : undefined);
  const draft = asArray(project.drafts).filter(object).filter(row => row.id === id);
  const still = entry.evidence === undefined ? undefined : draftReviewStillEvidence(act);
  if (entry.kind !== 'review-verdict' || entry.draft_id !== id || draft.length !== 1 || entry.version !== undefined || entry.signoff !== undefined
    || asArray(project.signoffs).filter(object).some(row => row.source === `review act ${act.jobId}/${act.actId}`)
    || entry.version_hash !== jobHash(`${JSON.stringify(draft[0], null, 2)}\n`)
    || !isDeepStrictEqual(entry.verdict, reviewActVerdict(act, by)) || !file(entry.painting)
    || entry.evidence !== undefined && !isDeepStrictEqual(entry.evidence, still)
    || !isDeepStrictEqual(eligibleRigDraftModel(draft[0]), act.source.model)) {
    failure('REVIEW_ACT_LEDGER_INVALID', 'recorded draft verdict differs from its immutable act and reviewed draft');
  }
  if (act.schema === JOB_MESH_EDITS_ACT_SCHEMA) assertMeshActCorrections(project, act, by);
}

export function checkNumberedVerdictBinding(
  project: JsonObject, entry: JsonObject,
  act: Exclude<ReviewVerdictAct, DraftReviewVerdictAct>, targets: Set<string>,
  byFor: (act: ReviewVerdictAct, recorded: unknown) => string,
): void {
  const selector = act.source.selector;
  if (!Number.isSafeInteger(entry.verdict) || Number(entry.verdict) < 0
    || (selector?.kind !== 'rig' && selector?.kind !== 'post') || entry.version !== selector.version) {
    failure('REVIEW_ACT_LEDGER_INVALID', 'verdict receipt target is invalid');
  }
  const target = JSON.stringify([entry.version, entry.verdict]);
  if (targets.has(target)) failure('REVIEW_ACT_LEDGER_INVALID', 'multiple receipts point to one verdict');
  targets.add(target);
  const versions = asArray(project.versions).filter(object).filter(version => version.n === selector.version);
  const version = versions[0];
  if (versions.length !== 1 || !version || version.kind !== selector.kind
    || selector.kind === 'post' && version.rig_version !== undefined && version.rig_version !== selector.rigVersion) {
    failure('REVIEW_ACT_LEDGER_INVALID', 'verdict receipt target is invalid');
  }
  const verdict = asArray(version.verdicts)[Number(entry.verdict)];
  const by = byFor(act, object(verdict) ? verdict.by : undefined);
  if (!isDeepStrictEqual(verdict, reviewActVerdict(act, by))) failure('REVIEW_ACT_LEDGER_INVALID', 'recorded verdict differs from the immutable act');
  if (act.schema === JOB_CHEST_LANDMARKS_ACT_SCHEMA) {
    if (!file(entry.bust_config) || !bustConfigPath(entry.bust_config.path)
      || entry.bust_config.sha256 !== frozenBustConfigHash(version)) {
      failure('REVIEW_ACT_LEDGER_INVALID', 'working bust config binding differs from the rig registration or does not name an editable path');
    }
  }
  const meshAct = meshReviewVerdict(act);
  if (meshAct) assertMeshActCorrections(project, meshAct, by);
  const expectedSignoff = rigVerdictSignoff(act);
  const namedSignoffs = asArray(project.signoffs).filter(object).filter(row => row.source === expectedSignoff.source);
  if (entry.signoff !== undefined || namedSignoffs.length > 0) {
    const signoff = Number.isSafeInteger(entry.signoff) && Number(entry.signoff) >= 0 ? asArray(project.signoffs)[Number(entry.signoff)] : null;
    const versionIndex = asArray(project.versions).indexOf(version);
    const binding = foldedTarget(version, versionIndex);
    if (act.value.stage !== 'rig-review' || act.value.verdict !== 'approved' || act.source.selector?.kind !== 'rig'
      || !object(signoff) || namedSignoffs.length !== 1 || namedSignoffs[0] !== signoff
      || Object.entries(rigVerdictSignoff(act, byFor(act, signoff.by))).some(([key, value]) => signoff[key] !== value)
      || !object(signoff.target) || signoff.target.version !== entry.version
      || binding === null || !isDeepStrictEqual(signoff.target, { version: entry.version,
        verdict: `versions[${versionIndex}].verdicts[${entry.verdict}]`, ...binding })) {
      failure('REVIEW_ACT_LEDGER_INVALID', 'folded rig signature differs from its approved verdict');
    }
  }
  // Old receipts can omit this field. A recorded empty list denotes a deduplicated still.
  if (entry.added_evidence === undefined) return;
  const still = reviewActStill(act);
  const expected = still === null ? undefined : reviewStillEvidence(`evidence/v${entry.version}`, still);
  if (!matchesStillEvidence(version, entry.added_evidence, expected)) {
    failure('REVIEW_ACT_LEDGER_INVALID', 'recorded still differs from the immutable act');
  }
}
