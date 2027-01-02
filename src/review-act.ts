/** Finalized semantic acts. This reader never opens Review's private state. */
import { isDeepStrictEqual } from 'node:util';
import { JOB_CHEST_LANDMARKS_ACT_SCHEMA } from '@rig-c/review/job-host';
import { asArray, collectItems, type Finding } from './check.ts';
import { INTAKE_QUESTION, intakeItem } from './intake.ts';
import { jobHash } from './job-outbox.ts';
import { draftPackageIdentity } from './job-publication.ts';
import { isRiggingDraftAct, partsCarryAmendment } from './parts-act.ts';
import { PARTS_CLI_RECEIPT, partsReceiptDraftId } from './parts-verdict-record.ts';
import { Refusal, refuse } from './refusal.ts';
import { checkDerivedPickSignoffs } from './review-act-answer-binding.ts';
import { checkCommentReceipt } from './review-act-comment-receipt.ts';
import { decodeReviewAct } from './review-act-decode.ts';
import {
  SIGNOFF_TARGET_KINDS, checkpointActSignoff, isRecordDirectionSignoff, partsVerdictSignoff, retainedActBy,
  reviewActSignoff, reviewFeedbackComment, signoffActIdentity, signoffActVersion,
} from './review-act-evidence.ts';
import { checkInterviewReceipt } from './review-act-interview-receipt.ts';
import {
  type DecodedReviewAct, type FetchedReviewAct, type InterviewPicksAct, type VerifiedInterviewPick,
  failure, file, id, isDraftReviewVerdict, object, sha,
} from './review-act-model.ts';
import { receiptKind, unambiguousActJson } from './review-act-receipt.ts';
import { checkDraftVerdictBinding, checkNumberedVerdictBinding } from './review-act-verdict-receipt.ts';
import { isDiscardReceipt, validateDiscardReceipt } from './review-act-withdrawal.ts';
import { PICK_SIGNOFF_STAGES } from './stages.ts';
import { type JsonObject } from './templates.ts';

export type { CommentOnlyAct } from './comment-record.ts';
export {
  type PartsIssue, type ReopenAct, type ReviewActKind, type DecodedReviewAct, type InterviewPicksAct,
  isRecordPicksAct, picksActComments, interviewFeedbackRoute, type VerifiedInterviewPick, type PartsVerdictActV2,
  type PartsVerdictActV5, type PartsVerdictAct, type MeshReviewVerdictAct, type ChestReviewVerdictAct,
  type DraftMeshVerdictAct, type DraftReviewVerdictAct, type ReviewVerdictAct, isDraftReviewVerdict,
  type CheckpointAct, type SignoffAct, PLAN_BOUND_SIGNOFF_STAGES, isRecordInterviewSignoff, type FetchedReviewAct,
  meshReviewVerdict, type CommentMeshAct, commentMeshAct, commentChestAct, reviewActVerbatim, reviewActStill,
  partsActIssues,
} from './review-act-model.ts';
export {
  isDiscardReceipt, buildDiscardActReceipt, appendWithdrawalReceipt, matchesActProjectSource,
  DISCARD_ACT_ACTOR_SINCE,
} from './review-act-withdrawal.ts';
export { reviewedPartsAct, decodeReviewAct, decodeReviewResponse } from './review-act-decode.ts';
export {
  REVIEW_ACT_FETCH_TIMEOUT_MS, setReviewActFetchTimeoutMs, type ReviewActTransport, type BustPublicationQuery,
  fetchReviewActRuntime, fetchBustPublicationSeeds, fetchReviewActBytes, reviewActTransport, fetchReviewAct,
} from './review-act-transport.ts';
export {
  reviewActVersionHash, reviewActPublicationWarning, assertReviewActSource, assertVersionReviewActSource,
  assertDraftReviewActSource,
} from './review-act-source.ts';
export {
  reviewActVerdict, reviewFeedbackComment, reviewStillEvidence, draftReviewStillEvidence, REVIEW_ACT_ACTOR_SINCE,
  agentUnderOwner, reviewActBy, retainedActBy, checkpointActSignoff, reviewActSignoff, partsVerdictSignoff,
  rigVerdictSignoff, assertActSubjectDeclared, SIGNOFF_TARGET_KINDS, signoffActVersion, isRecordDirectionSignoff,
  recordSignoffActVersion, signoffActIdentity,
} from './review-act-evidence.ts';

/** Only an ingested version verdict can supply the words for a later feedback route. */
export function retainedVersionVerdict(project: JsonObject, actId: string): (FetchedReviewAct & { index: number; receipt: JsonObject }) | undefined {
  const matches = asArray(project.review_acts).flatMap((receipt, index) =>
    object(receipt) && receipt.actId === actId ? [{ receipt, index }] : []);
  // Keep the transport's existing refusal for discarded acts, even on a closed job.
  if (matches.some(({ receipt }) => isDiscardReceipt(receipt))) return;
  if (matches.length > 1) failure('REVIEW_ACT_REPLAY_CONFLICT', 'act id matches more than one retained receipt');
  const match = matches[0];
  if (!match || match.receipt.schema === PARTS_CLI_RECEIPT || match.receipt.draft_id !== undefined
    || (match.receipt.kind !== undefined && match.receipt.kind !== 'review-verdict')) return;
  const invalid = reviewActFindings(project)[0];
  if (invalid) refuse(invalid.code, invalid.message);
  const bytes = match.receipt.bytes as string;
  return { ...match, bytes, act: decodeReviewAct(bytes) };
}

/** Ledger validation checks retained evidence. Routed comment information is opt-in for next. */
export function reviewActFindings(project: JsonObject, warnings?: Finding[], routedAnswerWarnings?: Finding[], verifiedPicks?: VerifiedInterviewPick[]): Finding[] {
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const targets = new Set<string>();
  const ownerPickActs = new Map<string, InterviewPicksAct>();
  const add = (code: string, path: string, detail: string): void => { findings.push({ code, path, message: `${path}: ${detail}; restore the original act receipt and its recorded verdict` }); };
  if (project.review_acts !== undefined && !Array.isArray(project.review_acts)) { add('REVIEW_ACT_LEDGER_INVALID', 'review_acts', 'expected a replay ledger array'); return findings; }
  const reviewActs = asArray(project.review_acts);
  Array.from(reviewActs).forEach((entry, index) => {
    const path = `review_acts[${index}]`;
    const byFor = (act: DecodedReviewAct, recorded: unknown) => retainedActBy(act, recorded, path, warnings);
    if (object(entry) && entry.schema === PARTS_CLI_RECEIPT) return;
    try {
      if (isDiscardReceipt(entry)) {
        validateDiscardReceipt(entry, path, warnings);
        const key = JSON.stringify([entry.jobId, entry.actId]);
        if (seen.has(key)) failure('REVIEW_ACT_REPLAY_CONFLICT', 'duplicate act receipt');
        seen.add(key);
        if (asArray(project.signoffs).filter(object).some(row => row.source === `review act ${entry.jobId}/${entry.actId}`)) {
          failure('REVIEW_ACT_LEDGER_INVALID', 'discarded act receipt cannot also sign a stage or checkpoint');
        }
        return;
      }
      const entryKind = object(entry) ? receiptKind(entry.kind) : undefined;
      if (!object(entry) || entry.schema !== 'rig-create/review-act@1' || typeof entry.bytes !== 'string'
        || (entry.kind !== undefined && entryKind === undefined)
        || !sha(entry.sha256) || jobHash(entry.bytes) !== entry.sha256 || entryKind !== 'comments' && !sha(entry.version_hash)) {
        failure('REVIEW_ACT_LEDGER_INVALID', 'receipt shape or bytes hash is invalid', entryKind);
      }
      if (entry.kind === 'comments') {
        checkCommentReceipt(project, entry, seen);
        return;
      }
      const act = decodeReviewAct(entry.bytes, entryKind ?? 'review-verdict');
      if (!unambiguousActJson(entry.bytes)) failure('REVIEW_ACT_INVALID', 'act is not a JSON object', entryKind);
      if (act.kind === 'comments') failure('REVIEW_ACT_LEDGER_INVALID', 'a comment act needs a receipt of kind comments', 'comments');
      if (entry.jobId !== act.jobId || entry.actId !== act.actId) failure('REVIEW_ACT_LEDGER_INVALID', 'receipt identity differs from its act', act.kind);
      if (act.kind !== 'interview-picks' && entry.feedback_route !== undefined) {
        const route = entry.feedback_route;
        const comment = act.kind === 'review-verdict' ? reviewFeedbackComment(act) : undefined;
        if (!object(route) || !comment || typeof route.item !== 'string' || !route.item || typeof route.at !== 'string'
          || !Number.isFinite(Date.parse(route.at)) || Date.parse(route.at) < Date.parse(act.at)
          || !isDeepStrictEqual(route, { by: 'agent', at: route.at, item: route.item, ...comment })) {
          failure('REVIEW_FEEDBACK_ROUTE_INVALID', 'feedback_route must name the agent, waypoint, routing time and exact page-level comment from the retained owner act', act.kind);
        }
      }
      if (entry.bust_config !== undefined && act.schema !== JOB_CHEST_LANDMARKS_ACT_SCHEMA) {
        failure('REVIEW_ACT_LEDGER_INVALID', 'only a chest landmark verdict carries a working bust config', act.kind);
      }
      const key = JSON.stringify([act.jobId, act.actId]);
      if (seen.has(key)) failure('REVIEW_ACT_REPLAY_CONFLICT', 'duplicate act receipt', act.kind);
      seen.add(key);
      if (act.kind === 'parts-verdict') {
        if (entry.draft_id !== act.source.selector.id || !file(entry.evidence) || entry.evidence.sha256 !== entry.sha256) failure('REVIEW_ACT_LEDGER_INVALID', 'parts receipt target differs from its act', 'parts-verdict');
        const source = `review act ${act.jobId}/${act.actId}`;
        const named = asArray(project.signoffs).filter(object).filter(row => row.source === source);
        const amendment = entry.signoff_amendment;
        if (amendment !== undefined || entry.signoff !== undefined || named.length > 0) {
          if (act.source.package.id !== draftPackageIdentity(act.source.selector.id).id && !(amendment !== undefined && isRiggingDraftAct(act))) {
            failure('REVIEW_ACT_LEDGER_INVALID', 'a parts signature must bind the parts-review package', 'parts-verdict');
          }
          const signoff = Number.isSafeInteger(entry.signoff) && Number(entry.signoff) >= 0 ? asArray(project.signoffs)[Number(entry.signoff)] : null;
          if (amendment !== undefined && (!object(amendment) || typeof amendment.signed_at !== 'string'
            || (amendment.draft_id !== undefined && !id(amendment.draft_id)))) {
            failure('REVIEW_ACT_LEDGER_INVALID', 'carried parts signature has an invalid amendment, target draft or write clock', 'parts-verdict');
          }
          const at = amendment === undefined ? act.at : String(amendment.signed_at);
          const draftId = partsReceiptDraftId(entry)!;
          const expected = partsVerdictSignoff(act, at, draftId, byFor(act, object(signoff) ? signoff.by : undefined));
          if (act.value.verdict !== 'approved' || !object(signoff) || named.length !== 1 || named[0] !== signoff
            || Object.entries(expected).some(([key, value]) => signoff[key] !== value)
            || !object(signoff.evidence) || signoff.evidence.kind !== 'parts-verdict'
            || signoff.evidence.path !== entry.evidence.path || signoff.evidence.sha256 !== entry.sha256
            || signoff.evidence.spec !== act.schema) {
            failure('REVIEW_ACT_LEDGER_INVALID', 'parts signature differs from its approved verdict', 'parts-verdict');
          }
          if (amendment !== undefined && amendment.index !== partsCarryAmendment(project, draftId, act, entry, Date.parse(at))) {
            failure('REVIEW_ACT_LEDGER_INVALID', 'carried parts signature differs from its owner amendment', 'parts-verdict');
          }
        }
        return;
      }
      if (act.kind === 'interview-picks') {
        checkInterviewReceipt(entry, act, path, question => question === INTAKE_QUESTION ? intakeItem(project)
          : collectItems(project, { collection: null }).find(item => item.id === question),
        byFor, ownerPickActs, warnings, routedAnswerWarnings, verifiedPicks);
        return;
      }
      if (act.kind === 'reopen') {
        const recorded = Number.isSafeInteger(entry.reopen) && Number(entry.reopen) >= 0 ? asArray(project.reopens)[Number(entry.reopen)] : null;
        if (!object(recorded) || entry.version_hash !== jobHash(JSON.stringify(recorded))
          || recorded.stage !== act.value.stage || recorded.by !== act.authority.reviewer.id
          || recorded.at !== act.at || recorded.verbatim !== act.value.words
          || recorded.source !== `review act ${act.jobId}/${act.actId}`) {
          failure('REVIEW_ACT_LEDGER_INVALID', 'recorded reopen differs from the immutable act', 'reopen');
        }
        return;
      }
      if (act.kind === 'checkpoint') {
        const signoffs = Array.isArray(project.signoffs) ? project.signoffs : [];
        const signoff = Number.isSafeInteger(entry.signoff) && Number(entry.signoff) >= 0 ? signoffs[Number(entry.signoff)] : undefined;
        const displayed = act.source.plan.steps.find(step => step.id === act.value.planStepId);
        const expected = checkpointActSignoff(act, byFor(act, object(signoff) ? signoff.by : undefined));
        const matchingSources = signoffs.filter(row => object(row) && row.source === expected.source);
        if (matchingSources.length !== 1 || act.value.outcome !== 'pass' || act.value.checkpointId !== act.value.planStepId || entry.checkpoint !== act.value.planStepId
          || entry.version_hash !== displayed?.hash || !object(signoff) || signoff.checkpoint !== act.value.planStepId
          || signoff.by !== expected.by || signoff.at !== expected.at || signoff.verbatim !== expected.verbatim || signoff.source !== expected.source) {
          failure('REVIEW_ACT_LEDGER_INVALID', 'recorded checkpoint sign-off differs from the immutable passed act', 'checkpoint');
        }
        return;
      }
      if (act.kind === 'signoff') {
        const source = `review act ${act.jobId}/${act.actId}`;
        const recorded = asArray(project.signoffs).filter(object).filter(signoff => signoff.source === source);
        const expected = reviewActSignoff(act, byFor(act, recorded.length === 1 ? recorded[0]!.by : undefined));
        const target = recorded.length === 1 && object(recorded[0]!.target) ? recorded[0]!.target : null;
        const recordDirection = isRecordDirectionSignoff(act);
        const shown = recordDirection
          ? Number.isSafeInteger(entry.target_version) && Number(entry.target_version) > 0
            && entry.record_sha256 === act.source.projectHash
            && 'record' in act.source && act.source.record?.sha256 === entry.record_sha256 ? Number(entry.target_version) : null
          : signoffActVersion(act);
        if (entry.stage !== act.value.stage || entry.version_hash !== jobHash(JSON.stringify(signoffActIdentity(act))) || recorded.length !== 1
          || Object.entries(expected).some(([key, value]) => recorded[0]![key] !== value)
          || recordDirection && (typeof entry.verdict !== 'string' || target?.verdict !== entry.verdict)
          || Object.hasOwn(SIGNOFF_TARGET_KINDS, act.value.stage) && (target === null || shown === null || target.version !== shown)) {
          failure('REVIEW_ACT_LEDGER_INVALID', 'recorded signoff differs from the immutable act', 'signoff');
        }
        return;
      }
      if (isDraftReviewVerdict(act)) {
        checkDraftVerdictBinding(project, entry, act, byFor);
        return;
      }
      checkNumberedVerdictBinding(project, entry, act, targets, byFor);
    } catch (error) { add(error instanceof Refusal ? error.code : 'REVIEW_ACT_LEDGER_INVALID', path, error instanceof Refusal ? error.message : 'invalid act receipt'); }
  });
  // Every comment is made from exactly one retained comment act (#982).
  if (project.comments !== undefined && !Array.isArray(project.comments)) add('REVIEW_ACT_LEDGER_INVALID', 'comments', 'expected a list of comments made from Review comment acts');
  asArray(project.comments).forEach((_, index) => {
    const named = reviewActs.filter(entry => object(entry) && entry.kind === 'comments' && entry.comment === index).length;
    if (named !== 1) add('REVIEW_ACT_LEDGER_INVALID', `comments[${index}]`, `is named by ${named} comment act receipts; each comment is made from exactly one`);
  });
  checkDerivedPickSignoffs(project, ownerPickActs, PICK_SIGNOFF_STAGES, add);
  return findings;
}
