import { isDeepStrictEqual } from 'node:util';
import { type JobRigStill } from '@rig-c/review/job-host';
import { readAcknowledgedPublication } from './job-outbox.ts';
import { refuse } from './refusal.ts';
import { asArray, type Finding } from './check.ts';
import { recordDirectionTarget } from './record-direction-target.ts';
import { commentSource } from './comment-record.ts';
import { type JsonObject } from './templates.ts';
import {
  type InterviewPicksAct, type PartsVerdictAct, type MeshReviewVerdictAct, type DraftMeshVerdictAct,
  type DraftReviewVerdictAct, type ReviewVerdictAct, type CheckpointAct, type SignoffAct, type CommentMeshAct,
  reviewActVerbatim, reviewActStill, object, failure,
} from './review-act-model.ts';
import { matchesActProjectSource } from './review-act-withdrawal.ts';

/** A verdict record carries the act's attribution, so an agent's verdict under an owner host is never the owner's. */
export function reviewActVerdict(act: ReviewVerdictAct, by = reviewActBy(act)): JsonObject {
  return { by, at: act.at,
    review: act.value.stage, verdict: { approved: 'accepted', 'changes-requested': 'bounced', pending: 'provisional' }[act.value.verdict],
    verbatim: reviewActVerbatim(act), source: `review act ${act.jobId}/${act.actId}`, on_items: [] };
}

/** A route can quote the unique unanchored comment in an owner's bounced rig verdict. */
export function reviewFeedbackComment(act: ReviewVerdictAct): { comment_index: number; verbatim: string } | undefined {
  if (act.source.selector?.kind !== 'rig' || act.value.stage !== 'rig-review' || act.value.verdict !== 'changes-requested'
    || act.authority.reviewer.role !== 'owner' || !('comments' in act.value)) return undefined;
  const general = act.value.comments.flatMap((comment, comment_index) => comment.anchor === undefined
    ? [{ comment_index, verbatim: comment.text }] : []);
  return general.length === 1 ? general[0] : undefined;
}

export function assertMeshActCorrections(project: JsonObject, act: MeshReviewVerdictAct | DraftMeshVerdictAct, by: string): void {
  const verdict = reviewActVerdict(act, by);
  const corrections = asArray(project.corrections).filter(object).filter(record => record.source === verdict.source);
  if (corrections.length !== act.value.meshEdits.length || act.value.meshEdits.some(({ edit, sha256 }, i) => {
    const record = corrections[i];
    const on = record?.on;
    const artifact = record?.artifact;
    const selector = act.source.selector;
    return !object(on) || (selector.kind === 'draft' ? on.kind !== 'draft' || on.id !== selector.id : on.n !== selector.version)
      || !isDeepStrictEqual(on.model, act.source.model)
      || !isDeepStrictEqual(artifact, { kind: 'mesh-delta', actId: act.actId, sourceHash: act.source.sourceHash,
        payloadSha256: sha256, skin: edit.skin, slot: edit.slot, attachment: edit.attachment })
      || record?.by !== verdict.by || record.at !== act.at || record.verbatim !== (verdict.verbatim || null);
  })) failure('REVIEW_ACT_LEDGER_INVALID', 'recorded mesh corrections differ from the immutable act');
}

/** A comment's mesh corrections name the comment act and its words, and no verdict. */
export function assertCommentMeshCorrections(project: JsonObject, act: CommentMeshAct): void {
  const source = commentSource(act);
  const words = reviewActVerbatim(act);
  const corrections = asArray(project.corrections).filter(object).filter(record => record.source === source);
  const selector = act.source.selector;
  if (corrections.length !== act.value.meshEdits.length || act.value.meshEdits.some(({ edit, sha256 }, i) => {
    const record = corrections[i];
    const on = record?.on;
    return !object(on) || (selector.kind === 'draft' ? on.kind !== 'draft' || on.id !== selector.id : on.n !== selector.version)
      || !isDeepStrictEqual(on.model, act.source.model)
      || !isDeepStrictEqual(record?.artifact, { kind: 'mesh-delta', actId: act.actId, sourceHash: act.source.sourceHash,
        payloadSha256: sha256, skin: edit.skin, slot: edit.slot, attachment: edit.attachment })
      || record?.by !== reviewActBy(act) || record.at !== act.at || record.verbatim !== (words || null);
  })) failure('REVIEW_ACT_LEDGER_INVALID', 'recorded mesh corrections differ from the immutable comment act');
}

export function reviewStillEvidence(base: string, still: JobRigStill) {
  return { kind: 'still', path: `${base}/${still.path}`, sha256: still.sha256,
    camera: still.camera, frame: still.frame,
    what: still.frame === 'setup' ? 'Review displayed setup pose' : `Review displayed animation ${JSON.stringify(still.animation)} at ${still.frame} seconds` };
}

export function draftReviewStillEvidence(act: DraftReviewVerdictAct) {
  const still = reviewActStill(act);
  return still === null ? undefined : reviewStillEvidence(`evidence/drafts/${act.source.selector.id}`, still);
}

/** Review declares who a host was opened for; it does not authenticate who pressed the button. */
export const REVIEW_ACT_ACTOR_SINCE = '2026-11-22T00:00:00Z';
type ActAuthor = { readonly authority: { readonly reviewer: { readonly id: string; readonly role: string } }; readonly at: string };

/** An owner-role host opened for the agent declares the agent, which is not the owner. */
export function agentUnderOwner(act: ActAuthor): boolean {
  return act.authority.reviewer.role === 'owner' && act.authority.reviewer.id.trim().toLowerCase() === 'agent';
}

/** The record's `by` for a pick or sign-off act: the declared agent by its own id, otherwise the role's authority. */
export function reviewActBy(act: ActAuthor): string {
  if (agentUnderOwner(act)) return act.authority.reviewer.id;
  return act.authority.reviewer.role === 'owner' ? 'user' : 'delegate';
}

/**
 * The `by` a retained receipt's record must carry. Before REVIEW_ACT_ACTOR_SINCE Create
 * recorded an agent's act under an owner host as `user`; the ledger keeps that with a WARN.
 */
export function retainedActBy(act: ActAuthor, recorded: unknown, path = 'review_acts', warnings?: Finding[]): string {
  if (recorded !== 'user' || !agentUnderOwner(act) || !(Date.parse(act.at) < Date.parse(REVIEW_ACT_ACTOR_SINCE))) return reviewActBy(act);
  warnings?.push({ code: 'REVIEW_ACT_ACTOR_LEGACY', path, message: `project.json.${path}: this act predates actor attribution and records the agent's act under an owner host as user; preserve the receipt, and open hosts for the owner with --reviewer naming the owner` });
  return 'user';
}

/** The sign-off fields a passed checkpoint act supplies; the writer and check share them. */
export function checkpointActSignoff(act: CheckpointAct, by = reviewActBy(act)): { by: string; at: string; verbatim: string; source: string } {
  return { by, at: act.at,
    verbatim: reviewActVerbatim(act), source: `review act ${act.jobId}/${act.actId}` };
}

/** The human values a signoff act records. The act names itself in source; the stage is the writer's, never Review's. */
export function reviewActSignoff(act: SignoffAct, by = reviewActBy(act)): JsonObject {
  return { stage: act.value.stage, checkpoint: null, by,
    at: act.at, verbatim: reviewActVerbatim(act), source: `review act ${act.jobId}/${act.actId}` };
}

/** An approved parts verdict carries the same person's authority for its stage signature. */
export function partsVerdictSignoff(act: PartsVerdictAct, at = act.at, draftId = act.source.selector.id, by = reviewActBy(act)): JsonObject {
  return { stage: 'parts-review', checkpoint: null, draft_id: draftId, by, at,
    verbatim: reviewActVerbatim(act), source: `review act ${act.jobId}/${act.actId}` };
}

/** A folded rig signature retains the verdict's exact human authority, words and clock. */
export function rigVerdictSignoff(act: ReviewVerdictAct, by = reviewActBy(act)): JsonObject {
  return { stage: 'rig-review', checkpoint: null, by,
    at: act.at, verbatim: reviewActVerbatim(act), source: `review act ${act.jobId}/${act.actId}` };
}

/**
 * create's own check that the act answers a subject its publication declared. The
 * acknowledged receipt keeps the subjects create published; a receipt that predates
 * them, or none (a clone), leaves only Review's own ask binding to vouch for it.
 */
export function assertActSubjectDeclared(root: string, act: SignoffAct | CheckpointAct | InterviewPicksAct, path: string): void {
  const receipt = readAcknowledgedPublication(root, act.jobId, act.publicationId);
  if (receipt?.subjects === undefined) return;
  const subject = act.kind === 'interview-picks' ? { kind: 'interview-picks', questionId: act.value.questionId, setId: act.source.optionSet.id } : act.kind === 'signoff' ? { kind: 'signoff', stage: act.value.stage } : { kind: 'checkpoint', checkpointId: act.value.checkpointId };
  if (receipt.subjects.some(declared => isDeepStrictEqual(declared, subject))) return;
  const named = act.kind === 'interview-picks' ? `answers ${act.value.questionId}` : act.kind === 'signoff' ? `signs ${act.value.stage}` : `passes checkpoint ${act.value.checkpointId}`;
  refuse('REVIEW_ACT_SUBJECT_UNDECLARED', `${path}: act ${act.jobId}/${act.actId} ${named}, which its publication ${act.publicationId} did not declare; Review pick, signoff and checkpoint acts are historical — relay owner choices with rig-create interview-answer --owner-chat and optional signoffs with rig-create signoff --owner-chat`);
}

/** Stages whose sign-off names a reviewed version, and the version kind each one signs. */
export const SIGNOFF_TARGET_KINDS: Readonly<Record<string, 'rig' | 'post'>> = { 'rig-review': 'rig', 'direction-review': 'post' };

/** The version a target-stage signoff act displayed, or null when its selector names no version of that stage's kind. */
export function signoffActVersion(act: SignoffAct): number | null {
  const kind = Object.hasOwn(SIGNOFF_TARGET_KINDS, act.value.stage) ? SIGNOFF_TARGET_KINDS[act.value.stage] : undefined;
  const selector = act.source.selector;
  if (kind === undefined || !object(selector) || selector.kind !== kind) return null;
  return Number.isSafeInteger(selector.version) && Number(selector.version) >= 1 ? Number(selector.version) : null;
}

/** The Review wire shape stays unchanged; Create resolves record targets before ingest. */
export function isRecordDirectionSignoff(act: SignoffAct): boolean {
  return act.schema === 'rig-review/act@4' && String(act.value.stage) === 'direction-review';
}

export function recordSignoffActVersion(act: SignoffAct, recordBytes: string): number | null {
  if (!isRecordDirectionSignoff(act) || !matchesActProjectSource(act, recordBytes)) return null;
  if (!('record' in act.source) || !act.source.record || act.source.record.sha256 !== act.source.projectHash) return null;
  try {
    const project: unknown = JSON.parse(recordBytes);
    return object(project) ? recordDirectionTarget(project, Date.parse(act.at)) : null;
  } catch { return null; }
}

/** The stable { stage, checkpoint, at } identity its receipt binds. */
export function signoffActIdentity(act: SignoffAct): JsonObject {
  return { stage: act.value.stage, checkpoint: null, at: act.at };
}
