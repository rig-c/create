/** Finalized semantic acts. This reader never opens Review's private state. */
import { PARTS_CLI_RECEIPT, partsReceiptDraftId } from './parts-verdict-record.ts';
import { isDeepStrictEqual } from 'node:util';
import { JOB_CHEST_LANDMARKS_ACT_SCHEMA, JOB_MESH_EDITS_ACT_SCHEMA } from '@rig-c/review/job-host';
import { isRiggingDraftAct, partsCarryAmendment } from './parts-act.ts';
import { jobHash } from './job-outbox.ts';
import { draftPackageIdentity, eligibleRigDraftModel } from './job-publication.ts';
import { bustConfigPath, editableBustConfigPath, frozenBustConfigHash } from './review-bust.ts';
import { Refusal, refuse } from './refusal.ts';
import { INTAKE_QUESTION, intakeItem } from './intake.ts';
import { collectItems, asArray, isObject, type Finding, type Item } from './check.ts';
import { PICK_SIGNOFF_STAGES } from './stages.ts';
import { commentEntryFinding, commentSource } from './comment-record.ts';
import { type JsonObject } from './templates.ts';
import {
  type InterviewPicksAct, type VerifiedInterviewPick, type DecodedReviewAct, type ReviewVerdictAct, type DraftReviewVerdictAct,
  meshReviewVerdict, reviewActStill, interviewFeedbackRoute,
  isDraftReviewVerdict, type FetchedReviewAct, commentMeshAct, commentChestAct,
  object, sha, id, file, failure,
} from './review-act-model.ts';
import { isDiscardReceipt, validateDiscardReceipt } from './review-act-withdrawal.ts';
import { decodeReviewAct } from './review-act-decode.ts';
import { checkDerivedPickSignoffs } from './review-act-answer-binding.ts';
import { foldedTarget, matchesStillEvidence } from './review-act-verdict-binding.ts';
import { receiptKind, unambiguousActJson } from './review-act-receipt.ts';
import {
  reviewActVerdict, reviewFeedbackComment, assertMeshActCorrections, assertCommentMeshCorrections,
  reviewStillEvidence, draftReviewStillEvidence, reviewActBy, retainedActBy, checkpointActSignoff, reviewActSignoff,
  partsVerdictSignoff, rigVerdictSignoff, SIGNOFF_TARGET_KINDS, signoffActVersion, isRecordDirectionSignoff,
  signoffActIdentity,
} from './review-act-evidence.ts';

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
        const act = decodeReviewAct(entry.bytes, 'comments');
        if (!unambiguousActJson(entry.bytes)) failure('REVIEW_ACT_INVALID', 'act is not a JSON object', 'comments');
        if (entry.jobId !== act.jobId || entry.actId !== act.actId) failure('REVIEW_ACT_LEDGER_INVALID', 'receipt identity differs from its act', 'comments');
        const key = JSON.stringify([act.jobId, act.actId]);
        if (seen.has(key)) failure('REVIEW_ACT_REPLAY_CONFLICT', 'duplicate act receipt', 'comments');
        seen.add(key);
        const comments = asArray(project.comments);
        const at = Number.isSafeInteger(entry.comment) && Number(entry.comment) >= 0 ? comments[Number(entry.comment)] : undefined;
        if (Object.keys(entry).some(field => !['schema', 'kind', 'jobId', 'actId', 'bytes', 'sha256', 'comment', 'bust_config'].includes(field))
          || !object(at) || asArray(project.comments).filter(object).filter(row => row.source === commentSource(act)).length !== 1) {
          failure('REVIEW_ACT_LEDGER_INVALID', 'comment receipt must name exactly one comments[] entry made from its act', 'comments');
        }
        const problem = commentEntryFinding(at as JsonObject, act, reviewActBy(act));
        if (problem) failure('REVIEW_ACT_LEDGER_INVALID', `comments[${String(entry.comment)}]: ${problem}`, 'comments');
        if (Object.hasOwn(entry, 'bust_config')) {
          const chest = commentChestAct(act);
          if (!chest || !file(entry.bust_config) || !bustConfigPath(entry.bust_config.path)) {
            failure('REVIEW_ACT_LEDGER_INVALID', 'comment working bust config must record an editable path and its pre-edit SHA-256', 'comments');
          }
          const selector = chest.source.selector;
          if (selector.kind === 'current') {
            if (!editableBustConfigPath(entry.bust_config.path)) {
              failure('REVIEW_ACT_LEDGER_INVALID', 'current rig bust config must be outside the output trees', 'comments');
            }
          } else {
            const version = asArray(project.versions).filter(isObject)
              .find(row => row.kind === 'rig' && row.n === selector.version);
            if (!version || entry.bust_config.sha256 !== frozenBustConfigHash(version)) {
              failure('REVIEW_ACT_LEDGER_INVALID', 'comment working bust config binding differs from the rig registration', 'comments');
            }
          }
        }
        const mesh = commentMeshAct(act);
        if (mesh) assertCommentMeshCorrections(project, mesh);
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
        // Older separate approvals have no folded mapping and keep their original route.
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
        // This act must name a single source-bound checkpoint signoff.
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
          // A target stage's signature belongs to the version the person was shown.
          || act.value.stage in SIGNOFF_TARGET_KINDS && (target === null || shown === null || target.version !== shown)) {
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

function checkInterviewReceipt(entry: JsonObject, act: InterviewPicksAct, path: string,
  findItem: (question: string) => Pick<Item, 'raw' | 'record'> | undefined,
  byFor: (act: InterviewPicksAct, recorded: unknown) => string,
  ownerPickActs: Map<string, InterviewPicksAct>, warnings?: Finding[],
  routedAnswerWarnings?: Finding[], verifiedPicks?: VerifiedInterviewPick[],
): void {
  const route = interviewFeedbackRoute(act);
  const hasRoute = Object.hasOwn(entry, 'feedback_route');
  if (hasRoute && (route === undefined || !isDeepStrictEqual(entry.feedback_route, route))) {
    failure('REVIEW_FEEDBACK_ROUTE_INVALID', 'feedback_route must match the question and all ordered comments, including their anchors, from the retained interview act and be absent for an answer without comments', 'interview-picks');
  }
  const item = findItem(act.value.questionId);
  const retained = item ? [item.raw, ...asArray(item.record.history)].filter(object) : [];
  const matches = (answer: JsonObject) => answer.at === act.at && object(answer.choice)
    && jobHash(JSON.stringify(answer.choice)) === entry.version_hash;
  const answer = retained.find(matches);
  const choice = object(answer?.choice) ? answer.choice : null;
  const picks = choice && Array.isArray(choice.picks) ? choice.picks : [];
  if (entry.question !== act.value.questionId || !answer || answer.by !== byFor(act, answer.by)
    || !choice || !object(choice.set) || choice.set.sha256 !== act.source.optionSet.sha256
    || (choice.note ?? '') !== act.value.note || !isDeepStrictEqual(picks.map(raw => object(raw)
      ? { itemId: raw.ask, optionId: raw.option_id, otherText: raw.other_text ?? null } : null), act.value.selections)) {
    failure('REVIEW_ACT_LEDGER_INVALID', 'recorded interview answer differs from the immutable act', 'interview-picks');
  }
  if (route && !hasRoute) {
    const count = route.comments.length;
    warnings?.push({ code: 'REVIEW_ANSWER_COMMENTS_UNROUTED', path, message: `project.json.${path}: ${count} owner comment${count === 1 ? '' : 's'} on interview answer ${route.question} retained, not routed; read them in ${path}.bytes (value.comments) and preserve the receipt` });
  } else if (route && routedAnswerWarnings) {
    for (const [commentIndex, { order, text, anchor }] of route.comments.entries()) {
      const commentPath = `${path}.feedback_route.comments[${commentIndex}]`;
      const anchorText = anchor === undefined ? '' : `\nAnchor: ${JSON.stringify(anchor)}`;
      routedAnswerWarnings.push({ code: 'REVIEW_ANSWER_COMMENT_ROUTED', path: commentPath,
        message: `project.json.${commentPath}: interview answer ${route.question}, owner comment ${order}\n${text}${anchorText}` });
    }
  }
  ownerPickActs.set(JSON.stringify([act.jobId, act.actId]), act);
  verifiedPicks?.push({ act, path, answers: retained.filter(matches), route: hasRoute ? route : undefined });
}

function checkDraftVerdictBinding(project: JsonObject, entry: JsonObject, act: DraftReviewVerdictAct,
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

function checkNumberedVerdictBinding(project: JsonObject, entry: JsonObject,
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
  const verdict = asArray(version?.verdicts)[Number(entry.verdict)];
  const by = byFor(act, object(verdict) ? verdict.by : undefined);
  if (!isDeepStrictEqual(verdict, reviewActVerdict(act, by))) failure('REVIEW_ACT_LEDGER_INVALID', 'recorded verdict differs from the immutable act');
  if (versions.length !== 1 || version.kind !== selector.kind
    || selector.kind === 'post' && version.rig_version !== undefined && version.rig_version !== selector.rigVersion) {
    failure('REVIEW_ACT_LEDGER_INVALID', 'verdict receipt target is invalid');
  }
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
