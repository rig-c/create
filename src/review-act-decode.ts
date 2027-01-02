import {
  JOB_CHEST_LANDMARKS_ACT_SCHEMA, JOB_COMMENT_CONTEXT_ACT_SCHEMA, JOB_COMMENT_ONLY_ACT_SCHEMA,
  JOB_COMMENTS_ACT_SCHEMA, JOB_MESH_EDITS_ACT_SCHEMA, parseChestLandmarksAct, parseCommentOnlyAct, parseCommentsAct,
  parseContextCommentsAct, parseMeshEditsAct, parseRecordAct, type JobChestLandmarksAct, type JobMeshEditsAct,
} from '@rig-c/review/job-host';
import { jobHash } from './job-outbox.ts';
import { DRAFT_ID } from './draft-reuse.ts';
import { asArray } from './check-context.ts';
import { commentEntryFinding, type CommentOnlyAct } from './comment-record.ts';
import { type Json, type JsonObject } from './templates.ts';
import {
  type CommentAct, type ReopenAct, type ReviewActKind, type DecodedReviewAct, type InterviewPicksAct,
  type CommentsPartsVerdictAct, type PartsVerdictAct, type CommentsReviewVerdictAct, type MeshReviewVerdictAct,
  type ChestReviewVerdictAct, type DraftReviewVerdictAct, type ReviewVerdictAct, type CheckpointAct,
  type SignoffAct, PLAN_BOUND_SIGNOFF_STAGES, partsActIssues, object, sha, id, file, failure,
} from './review-act-model.ts';
import { reviewActBy } from './review-act-evidence.ts';

function oneOf(value: unknown, choices: readonly string[]): boolean {
  return typeof value === 'string' && choices.includes(value);
}

const RETIRED_IMAGE_REVIEW_STAGE = 'image-review';

/** The shared decoder validates grammar; Create separately admits its existing source adapters. */
function decodeCommentsReviewAct(raw: JsonObject, kind: ReviewActKind): ReviewVerdictAct | PartsVerdictAct | InterviewPicksAct | CheckpointAct | SignoffAct {
  // Review's parsers own the grammar: picks decode at act@6 only, and later versions refuse them.
  let act: CommentAct | JobMeshEditsAct | JobChestLandmarksAct;
  try {
    act = raw.schema === JOB_CHEST_LANDMARKS_ACT_SCHEMA ? parseChestLandmarksAct(raw)
      : raw.schema === JOB_MESH_EDITS_ACT_SCHEMA ? parseMeshEditsAct(raw)
      : raw.schema === JOB_COMMENT_CONTEXT_ACT_SCHEMA ? parseContextCommentsAct(raw) : parseCommentsAct(raw);
  }
  catch { return failure('REVIEW_ACT_INVALID', 'comments act or its declared source binding is malformed', kind); }
  if (act.kind !== kind) failure('REVIEW_ACT_KIND_MISMATCH', `kind ${act.kind} does not match ${kind}`, kind);
  if (act.schema === JOB_MESH_EDITS_ACT_SCHEMA
    && (act.kind !== 'review-verdict' || !act.value.meshEdits?.length)) {
    failure('REVIEW_ACT_INVALID', 'Review emits act@8 for a rig verdict with mesh edits', kind);
  }
  const source = act.source as unknown as JsonObject;
  if ('record' in source) {
    if (act.kind === 'interview-picks' && source.subject === 'option-set') return act;
    if (act.kind !== 'checkpoint' || source.subject !== 'plan') failure('REVIEW_ACT_KIND_MISMATCH', 'this record-source kind has no Create writer mapping', kind);
    return act as CheckpointAct;
  }
  const rawStage = object(raw.value) && typeof raw.value.stage === 'string' ? raw.value.stage : undefined;
  if (source.subject === 'image-set' || act.kind === 'review-verdict' && rawStage === RETIRED_IMAGE_REVIEW_STAGE) {
    failure('REVIEW_ACT_KIND_MISMATCH', `${RETIRED_IMAGE_REVIEW_STAGE} has no rig/post writer mapping`, kind);
  }
  const parts = source.parts;
  const selector = source.selector;
  const composedPost = act.kind === 'review-verdict' && object(selector) && selector.kind === 'post' && parts === null;
  if (!composedPost) {
    const version = object(parts) && typeof parts.enumeratorVersion === 'string' ? parts.enumeratorVersion : '';
    const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(version);
    if (!match || !match.slice(1).every(piece => Number.isSafeInteger(Number(piece))) || (Number(match[1]) === 2 ? Number(match[2]) < 25 : Number(match[1]) !== 3)) {
      failure('REVIEW_PARTS_ENUMERATOR_UNSUPPORTED', `parts enumerator ${version || 'absent'} is outside >=2.25.0 <4.0.0`, kind);
    }
  }
  if (!sha(source.projectHash) || !object(source.package) || !id(source.package.id)
    || typeof source.package.revision !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(act.at)) {
    failure('REVIEW_ACT_INVALID', 'comments act lacks the existing package/project identity', kind);
  }
  if (act.kind === 'checkpoint') {
    const plan = source.plan;
    if (!object(plan) || !Array.isArray(plan.steps) || !plan.steps.length
      || !plan.steps.some(step => object(step) && step.id === act.value.planStepId)) {
      failure('REVIEW_ACT_INVALID', 'comments checkpoint has no displayed plan step', kind);
    }
    return act as CheckpointAct;
  }
  if (act.kind === 'signoff') return act as SignoffAct;
  if (act.kind === 'interview-picks') return act;
  if (!composedPost && (!object(parts) || !file(parts.manifest) || !Array.isArray(parts.images)
    || parts.images.some(image => !file(image) || typeof image.role !== 'string'))) {
    failure('REVIEW_ACT_INVALID', 'comments act has no admitted parts binding', kind);
  }
  if (act.kind === 'parts-verdict') {
    if (!object(selector) || selector.kind !== 'draft' || !id(selector.id)) failure('REVIEW_ACT_KIND_MISMATCH', 'parts comments require the existing draft source', kind);
    const issues = partsActIssues(act as CommentsPartsVerdictAct)!;
    if (issues.some(issue => issue.parts.some(part => !((parts as JsonObject).images as Json[]).some(image => object(image)
      && image.role === 'part' && image.path === `parts/${part.name}.png` && image.sha256 === part.imageHash)))) {
      failure('REVIEW_ACT_INVALID', 'comments issue part is outside the bound parts manifest', kind);
    }
    return act as CommentsPartsVerdictAct;
  }
  if (act.kind === 'review-verdict' && object(selector) && selector.kind === 'draft') {
    if (act.schema === JOB_CHEST_LANDMARKS_ACT_SCHEMA) failure('REVIEW_ACT_KIND_MISMATCH', 'chest landmark edits require a live rig version', kind);
    if (act.value.stage !== 'rig-review' || typeof selector.id !== 'string' || !DRAFT_ID.test(selector.id)
      || !file(source.model) || source.direction !== null) {
      failure('REVIEW_ACT_KIND_MISMATCH', 'draft comments verdict needs rig-review, one model and no direction', kind);
    }
    return act as unknown as DraftReviewVerdictAct;
  }
  if (act.kind !== 'review-verdict' || !object(selector) || !oneOf(selector.kind, ['rig', 'post'])
    || !Number.isSafeInteger(selector.version) || Number(selector.version) < 1 || !file(source.model)
    || act.value.stage !== (selector.kind === 'rig' ? 'rig-review' : 'direction-review')
    || selector.kind === 'rig' && source.direction !== null
    || selector.kind === 'post' && (!Number.isSafeInteger(selector.rigVersion) || Number(selector.rigVersion) < 1 || !file(source.direction))) {
    failure('REVIEW_ACT_KIND_MISMATCH', 'comments verdict has no existing rig/post source mapping', kind);
  }
  return act as CommentsReviewVerdictAct | MeshReviewVerdictAct | ChestReviewVerdictAct;
}

/** act@10 answers no ask: only the comments route reads it, and that route reads nothing else (#982). */
function decodeCommentOnlyAct(raw: JsonObject, kind: ReviewActKind): CommentOnlyAct {
  if (raw.schema !== JOB_COMMENT_ONLY_ACT_SCHEMA) failure('REVIEW_ACT_SCHEMA_UNSUPPORTED', `act schema ${String(raw.schema)} is not a comment-only act; comments are read from ${JOB_COMMENT_ONLY_ACT_SCHEMA} only`, 'comments');
  if (kind !== 'comments') failure('REVIEW_ACT_KIND_MISMATCH', `a ${JOB_COMMENT_ONLY_ACT_SCHEMA} act carries comments and answers no ${kind} ask; ingest it with rig-create comment --from-review`, 'comments');
  let act: CommentOnlyAct;
  try { act = parseCommentOnlyAct(raw); }
  catch { return failure('REVIEW_ACT_INVALID', 'comment-only act or its declared source binding is malformed, or it carries no comment and no carrier', 'comments'); }
  if (!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(act.at)) failure('REVIEW_ACT_INVALID', 'comment-only act time is malformed', 'comments');
  return act;
}

/** Latest retained owner act whose displayed source explicitly names the Parts manifest. */
export function reviewedPartsAct(project: JsonObject, path: string, accept?: (act: CommentOnlyAct) => boolean): CommentOnlyAct | undefined {
  let latest: CommentOnlyAct | undefined;
  for (const entry of asArray(project.review_acts).filter(object)) {
    if (entry.schema !== 'rig-create/review-act@1' || entry.kind !== 'comments'
      || typeof entry.bytes !== 'string' || jobHash(entry.bytes) !== entry.sha256
      || !Number.isSafeInteger(entry.comment) || Number(entry.comment) < 0) continue;
    const comment = asArray(project.comments)[Number(entry.comment)];
    if (!object(comment)) continue;
    try {
      const act = decodeReviewAct(entry.bytes, 'comments');
      const selector = act.source.selector;
      if (act.jobId !== entry.jobId || act.actId !== entry.actId || act.authority.actor !== 'human' || reviewActBy(act) !== 'user'
        || selector?.kind !== 'current' || selector.output !== 'parts'
        || act.source.parts?.manifest.path !== path || commentEntryFinding(comment, act, reviewActBy(act))) continue;
      if ((!accept || accept(act)) && (latest === undefined || Date.parse(act.at) >= Date.parse(latest.at))) latest = act;
    } catch { /* A malformed act is reported by the ledger check. */ }
  }
  return latest;
}

/** Also used by check on the retained, explicitly encoded act bytes. */
export function decodeReviewAct(bytes: string): ReviewVerdictAct;
export function decodeReviewAct(bytes: string, kind: 'interview-picks'): InterviewPicksAct;
export function decodeReviewAct(bytes: string, kind: 'parts-verdict'): PartsVerdictAct;
export function decodeReviewAct(bytes: string, kind: 'checkpoint'): CheckpointAct;
export function decodeReviewAct(bytes: string, kind: 'signoff'): SignoffAct;
export function decodeReviewAct(bytes: string, kind: 'reopen'): ReopenAct;
export function decodeReviewAct(bytes: string, kind: 'comments'): CommentOnlyAct;
export function decodeReviewAct(bytes: string, kind: ReviewActKind): DecodedReviewAct;

export function decodeReviewAct(bytes: string, kind: ReviewActKind = 'review-verdict'): DecodedReviewAct {
  let act: JsonObject;
  try { const parsed: unknown = JSON.parse(bytes); if (!object(parsed)) throw Error(); act = parsed; }
  catch { return failure('REVIEW_ACT_INVALID', 'act is not a JSON object', kind); }
  if (kind === 'reopen' && act.schema !== 'rig-review/act@4') failure('REVIEW_ACT_SCHEMA_UNSUPPORTED', 'reopen requires a record act@4', kind);
  if (act.schema === 'rig-review/act@4' && act.kind === 'reopen' && kind !== 'reopen') {
    failure('REVIEW_ACT_KIND_MISMATCH', 'record reopen acts are retained for historical ledger validation', kind);
  }
  if (act.schema === JOB_COMMENT_ONLY_ACT_SCHEMA || kind === 'comments') return decodeCommentOnlyAct(act, kind);
  if (act.schema === JOB_COMMENTS_ACT_SCHEMA || act.schema === JOB_COMMENT_CONTEXT_ACT_SCHEMA
    || act.schema === JOB_MESH_EDITS_ACT_SCHEMA || act.schema === JOB_CHEST_LANDMARKS_ACT_SCHEMA) {
    return decodeCommentsReviewAct(act, kind);
  }
  if (['checkpoint', 'interview-picks', 'signoff', 'reopen'].includes(kind) && act.schema === 'rig-review/act@4') {
    try {
      const recordAct = parseRecordAct(act);
      if (recordAct.kind !== kind) return failure('REVIEW_ACT_KIND_MISMATCH', 'record act kind differs from requested kind', kind);
      return recordAct as CheckpointAct | InterviewPicksAct | SignoffAct | ReopenAct;
    } catch { return failure('REVIEW_ACT_INVALID', 'record act or its sealed source is malformed', kind); }
  }
  if (act.schema !== 'rig-review/act@2' && !(kind === 'review-verdict' && act.schema === 'rig-review/act@3')
    && !(kind === 'parts-verdict' && act.schema === 'rig-review/act@5')) failure('REVIEW_ACT_SCHEMA_UNSUPPORTED', `act schema ${String(act.schema)} is unsupported, including legacy rig-review/act@1`, kind);
  const source = act.source;
  const parts = object(source) ? source.parts : null;
  const composedPost = kind === 'review-verdict' && act.kind === 'review-verdict'
    && object(source) && object(source.selector) && source.selector.kind === 'post' && source.parts === null;
  const version = object(parts) && typeof parts.enumeratorVersion === 'string' ? parts.enumeratorVersion : '';
  // Only stable releases in the frozen range are accepted. Prereleases are outside it.
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(version);
  if (!composedPost && (!match || !match.slice(1).every(piece => Number.isSafeInteger(Number(piece))) || (Number(match[1]) === 2 ? Number(match[2]) < 25 : Number(match[1]) !== 3))) failure('REVIEW_PARTS_ENUMERATOR_UNSUPPORTED', `parts enumerator ${version || 'absent'} is outside >=2.25.0 <4.0.0`, kind);
  if (act.kind !== kind) failure('REVIEW_ACT_KIND_MISMATCH', `kind ${String(act.kind)} does not match ${kind}`, kind);
  const authority = act.authority;
  const reviewer = object(authority) ? authority.reviewer : null;
  const value = act.value;
  if (!id(act.actId) || !id(act.jobId) || !id(act.askId) || !id(act.publicationId)
    || typeof act.at !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(act.at) || !Number.isFinite(Date.parse(act.at))
    || !object(authority) || authority.actor !== 'human' || authority.channel !== 'review-ui'
    || !object(reviewer) || typeof reviewer.id !== 'string' || !reviewer.id.trim() || !oneOf(reviewer.role, ['owner', 'delegate'])
    || !object(source) || !sha(source.sourceHash) || !sha(source.projectHash)
    || !object(source.package) || !id(source.package.id) || typeof source.package.revision !== 'string'
    || !object(value) || kind !== 'interview-picks' && kind !== 'checkpoint' && kind !== 'signoff' && (typeof value.words !== 'string' || !oneOf(value.verdict, ['pending', 'approved', 'changes-requested']))) {
    failure('REVIEW_ACT_INVALID', 'act identity, authority, source or verdict is malformed', kind);
  }
  if (kind === 'interview-picks') {
    if (!object(source.optionSet) || !id(source.optionSet.id) || !sha(source.optionSet.sha256)
      || !id(value.questionId) || typeof value.note !== 'string' || !Array.isArray(value.selections)
      || !value.selections.length || value.selections.some(row => !object(row) || !id(row.itemId) || !id(row.optionId)
        || row.otherText !== null && typeof row.otherText !== 'string')
      || new Set(value.selections.map(row => (row as JsonObject).itemId)).size !== value.selections.length) {
      failure('REVIEW_ACT_INVALID', 'interview question, option set or selections are malformed', kind);
    }
    return act as unknown as InterviewPicksAct;
  }
  if (kind === 'checkpoint') {
    // Review copies planStepId from the validated ask; Create derives the stage from its own plan.
    const steps = object(source.plan) && Array.isArray(source.plan.steps) ? source.plan.steps : [];
    if (!steps.length || steps.some(step => !object(step) || !id(step.id) || !sha(step.hash))
      || !id(value.checkpointId) || !id(value.planStepId) || !oneOf(value.outcome, ['pass', 'fail'])
      || typeof value.words !== 'string' || !steps.some(step => (step as JsonObject).id === value.planStepId)) {
      failure('REVIEW_ACT_INVALID', 'checkpoint plan, step identity, outcome or words are malformed', kind);
    }
    return act as unknown as CheckpointAct;
  }
  if (kind === 'signoff') {
    // The stage is the writer's to validate; a plan-bound stage carries the displayed step identities.
    const plan = source.plan;
    if (!id(value.stage) || value.decision !== 'approved' || typeof value.words !== 'string'
      || Object.keys(value).some(key => !['stage', 'decision', 'words'].includes(key))
      || plan !== null && plan !== undefined && (!object(plan) || !Array.isArray(plan.steps)
        || plan.steps.some(step => !object(step) || !id(step.id) || !sha(step.hash)))
      || PLAN_BOUND_SIGNOFF_STAGES.includes(value.stage) && (!object(plan) || !Array.isArray(plan.steps) || !plan.steps.length)) {
      failure('REVIEW_ACT_INVALID', 'signoff stage, decision, words or displayed plan is malformed', kind);
    }
    return act as unknown as SignoffAct;
  }
  if (kind === 'parts-verdict') {
    const selector = source.selector;
    if (!object(selector) || selector.kind !== 'draft' || !id(selector.id) || !object(parts) || !file(parts.manifest)
      || !Array.isArray(parts.images) || parts.images.some(row => !file(row) || typeof row.role !== 'string')
      || source.model !== null && !file(source.model) || source.direction !== null && !file(source.direction)
      || source.plan !== null && (!object(source.plan) || !Array.isArray(source.plan.steps)
        || source.plan.steps.some(step => !object(step) || !id(step.id) || !sha(step.hash)))) failure('REVIEW_ACT_INVALID', 'parts verdict source or rows are malformed', kind);
    if (act.schema === 'rig-review/act@5') {
      if (!oneOf(value.verdict, ['approved', 'changes-requested']) || !Array.isArray(value.issues)
        || value.parts !== undefined) failure('REVIEW_ACT_INVALID', 'parts verdict source or issues are malformed', kind);
      const issueIds = new Set<string>();
      for (const issue of value.issues) {
        if (!object(issue) || !id(issue.id) || issueIds.has(issue.id)
          || typeof issue.summary !== 'string' || !issue.summary.trim()
          || !Array.isArray(issue.parts) || !issue.parts.length
          || !sha(issue.sourceHash) || !object(issue.rigRegion)
          || !('imageRegion' in issue) || (issue.imageRegion !== null && !object(issue.imageRegion))
          || !object(issue.view) || !object(issue.crop)
          || !('nativeCrop' in issue) || (issue.nativeCrop !== null && !object(issue.nativeCrop))) {
          failure('REVIEW_ACT_INVALID', 'parts verdict issue is malformed', kind);
        }
        issueIds.add(issue.id);
        const partNames = new Set<string>();
        for (const part of issue.parts) {
          if (!object(part) || !id(part.name) || !sha(part.imageHash) || partNames.has(part.name)
            || !parts.images.some(img => object(img) && img.role === 'part' && img.path === `parts/${part.name}.png` && img.sha256 === part.imageHash)) {
            failure('REVIEW_ACT_INVALID', 'parts verdict issue part is invalid, duplicated or outside the bound parts manifest', kind);
          }
          partNames.add(part.name);
        }
      }
      if ((value.verdict === 'approved') !== (value.issues.length === 0)) failure('REVIEW_ACT_INVALID', 'parts verdict contradicts its issues', kind);
      return act as unknown as PartsVerdictAct;
    }
    if (!Array.isArray(value.parts) || !value.parts.length) failure('REVIEW_ACT_INVALID', 'parts verdict source or rows are malformed', kind);
    const rows = value.parts as JsonObject[];
    const ids = new Set<string>();
    for (const row of rows) {
      if (!object(row) || !id(row.partId) || ids.has(row.partId)) failure('REVIEW_ACT_INVALID', 'part identities are invalid or duplicated', kind);
      ids.add(row.partId);
      for (const outcome of [row.part, row.mesh]) {
        if (!object(outcome) || !oneOf(outcome.outcome, ['pending', 'clean', 'flagged']) || typeof outcome.note !== 'string'
          || outcome.outcome === 'flagged' && !outcome.note.trim()) failure('REVIEW_ACT_INVALID', 'part or mesh outcome is malformed', kind);
      }
    }
    const outcomes = rows.flatMap(row => [(row.part as JsonObject).outcome, (row.mesh as JsonObject).outcome]);
    if (value.verdict === 'approved' && outcomes.some(outcome => outcome !== 'clean')
      || value.verdict === 'changes-requested' && !outcomes.includes('flagged')) failure('REVIEW_ACT_INVALID', 'parts verdict contradicts its outcomes', kind);
    return act as unknown as PartsVerdictAct;
  }
  const stage = typeof value.stage === 'string' ? value.stage : undefined;
  if (source.subject === 'image-set' || stage === RETIRED_IMAGE_REVIEW_STAGE) {
    failure('REVIEW_ACT_KIND_MISMATCH', `${RETIRED_IMAGE_REVIEW_STAGE} has no rig/post writer mapping`, kind);
  }
  const selector = source.selector;
  if (!object(selector) || !oneOf(selector.kind, ['rig', 'post']) || !Number.isSafeInteger(selector.version) || Number(selector.version) < 1
    || selector.kind === 'post' && (!Number.isSafeInteger(selector.rigVersion) || Number(selector.rigVersion) < 1)
    || value.stage !== (selector.kind === 'rig' ? 'rig-review' : 'direction-review') || !file(source.model)
    || selector.kind === 'post' && !file(source.direction) || selector.kind === 'rig' && source.direction !== null
    || !composedPost && (!object(parts) || !file(parts.manifest) || !Array.isArray(parts.images)
      || parts.images.some(row => !file(row) || typeof row.role !== 'string'))
    || source.plan !== null && (!object(source.plan) || !Array.isArray(source.plan.steps)
      || source.plan.steps.some(step => !object(step) || !id(step.id) || !sha(step.hash)))) {
    failure('REVIEW_ACT_INVALID', 'rig/post source binding is malformed or contradicts the review stage', kind);
  }
  if (act.schema === 'rig-review/act@3') {
    const still = act.still;
    if (value.stage !== 'rig-review' || !file(still) || still.path !== `${still.sha256}.png`
      || still.camera !== 'fixed' || !(still.frame === 'setup' && still.animation === undefined
        || typeof still.frame === 'number' && Number.isFinite(still.frame) && still.frame >= 0
          && typeof still.animation === 'string' && still.animation.length > 0)) {
      failure('REVIEW_ACT_INVALID', 'rig-review still identity, camera, frame or animation is malformed', kind);
    }
  }
  return act as unknown as ReviewVerdictAct;
}

export function decodeReviewResponse(text: string, jobId: string, actId: string, requestId: string, kind: ReviewActKind = 'review-verdict'): { act: DecodedReviewAct; bytes: string } {
  let response: JsonObject;
  try { const parsed: unknown = JSON.parse(text); if (!object(parsed)) throw Error(); response = parsed; }
  catch { return failure('REVIEW_ACT_INVALID', 'Review response is not JSON', kind); }
  if (response.schema !== 'rig-review/job-api@2') failure('REVIEW_API_SCHEMA_UNSUPPORTED', `API schema ${String(response.schema)} is unsupported`, kind);
  if (response.verb !== 'fetch-act' || response.jobId !== jobId || response.requestId !== requestId) failure('REVIEW_ACT_INVALID', 'fetch response identity differs from the request', kind);
  if (response.ok !== true) failure('REVIEW_ACT_FETCH_REFUSED', `Review refused fetch (${object(response.error) ? String(response.error.code) : 'invalid response'})`, kind);
  // The API exposes a semantic value, not a producer storage file. Retain this
  // encoding once, and hash its exact UTF-8 bytes without reconstructing reports.
  const bytes = JSON.stringify(response.value);
  const act = decodeReviewAct(bytes, kind);
  if (act.jobId !== jobId || act.actId !== actId) failure('REVIEW_ACT_INVALID', 'fetched act identity differs from the request', kind);
  return { act, bytes };
}
