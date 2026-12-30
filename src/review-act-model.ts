import {
  JOB_CHEST_LANDMARKS_ACT_SCHEMA, JOB_COMMENT_CONTEXT_ACT_SCHEMA, JOB_COMMENT_ONLY_ACT_SCHEMA,
  JOB_COMMENTS_ACT_SCHEMA, JOB_MESH_EDITS_ACT_SCHEMA, JOB_RECORD_ACT_SCHEMA, projectComments, type JobAct,
  type JobChestLandmarksAct, type JobCommentPartsAnchor, type JobCommentsAct, type JobContextCommentsAct,
  type JobMeshEdit, type JobModelSourceBinding, type JobOptionSource, type JobRigStill, type RecordAct,
} from '@rig-c/review/job-host';
import { type BustWorkingConfig } from './review-bust.ts';
import { refuse } from './refusal.ts';
import { type CommentOnlyAct } from './comment-record.ts';
import { type JsonObject } from './templates.ts';

export type PartsIssue = {
  readonly id: string;
  readonly summary: string;
  readonly parts: readonly { readonly name: string; readonly imageHash: string }[];
  readonly sourceHash: string;
  readonly rigRegion: JsonObject | JobCommentPartsAnchor['rigRegion'];
  readonly imageRegion: JsonObject | JobCommentPartsAnchor['imageRegion'] | null;
  readonly view: JsonObject | JobCommentPartsAnchor['view'];
  readonly crop: JsonObject | JobCommentPartsAnchor['crop'];
  readonly nativeCrop: JsonObject | JobCommentPartsAnchor['nativeCrop'] | null;
};
/** The older scalar verdicts retain their original source adapters. */
type LegacyJobAct = Exclude<JobAct, { schema: CommentAct['schema'] | typeof JOB_MESH_EDITS_ACT_SCHEMA | typeof JOB_CHEST_LANDMARKS_ACT_SCHEMA | typeof JOB_COMMENT_ONLY_ACT_SCHEMA }>;
export type CommentAct = JobCommentsAct | JobContextCommentsAct;
export type ReopenAct = Extract<RecordAct, { kind: 'reopen' }>;
export type ReviewActKind = 'review-verdict' | 'parts-verdict' | 'interview-picks' | 'checkpoint' | 'signoff' | 'reopen' | 'comments';
export type DecodedReviewAct = ReviewVerdictAct | PartsVerdictAct | InterviewPicksAct | CheckpointAct | SignoffAct | ReopenAct | CommentOnlyAct;
/** act@6 picks: the survey value plus ordered owner comments (Review #646). */
type CommentsPicksAct = Extract<JobCommentsAct, { kind: 'interview-picks' }>;
export type InterviewPicksAct = Extract<LegacyJobAct | RecordAct, { kind: 'interview-picks' }> | CommentsPicksAct;
/** Record-route picks: act@4, or act@6 on the same option-set record source. */
export function isRecordPicksAct<Act extends { readonly schema: string; readonly kind: string; readonly source: object }>(act: Act):
  act is Act & { readonly kind: 'interview-picks'; readonly source: JobOptionSource } {
  return act.kind === 'interview-picks' && (act.schema === JOB_RECORD_ACT_SCHEMA || act.schema === JOB_COMMENTS_ACT_SCHEMA && 'record' in act.source);
}
/** Owner comments an act@6 answer carries. Older picks carry only the survey value. */
export function picksActComments(act: InterviewPicksAct): CommentsPicksAct['value']['comments'] {
  return act.schema === JOB_COMMENTS_ACT_SCHEMA ? act.value.comments : [];
}

/** The interview feedback route is a projection of the decoded receipt, in submitted order. */
export function interviewFeedbackRoute(act: InterviewPicksAct):
  { question: string; comments: { order: number; text: string; anchor?: JsonObject }[] } | undefined {
  const comments = picksActComments(act);
  if (!comments.length) return;
  return {
    question: act.value.questionId,
    comments: comments.map(({ text, anchor }, index) => ({
      order: index + 1,
      text,
      // Keep the full Review anchor in the JSON representation shared with project.json.
      ...(anchor === undefined ? {} : { anchor: JSON.parse(JSON.stringify(anchor)) as JsonObject }),
    })),
  };
}

export interface VerifiedInterviewPick {
  act: InterviewPicksAct;
  path: string;
  answers: readonly JsonObject[];
  route?: NonNullable<ReturnType<typeof interviewFeedbackRoute>>;
}
export type PartsVerdictActV2 = Extract<LegacyJobAct, { kind: 'parts-verdict' }>;
export type PartsVerdictActV5 = Omit<PartsVerdictActV2, 'schema' | 'value'> & {
  readonly schema: 'rig-review/act@5';
  readonly value: {
    readonly verdict: 'approved' | 'changes-requested';
    readonly issues: readonly PartsIssue[];
    readonly words: string;
  };
};
export type CommentsPartsVerdictAct = Extract<CommentAct, { kind: 'parts-verdict' }> & { source: PartsVerdictActV2['source'] };
export type PartsVerdictAct = PartsVerdictActV2 | PartsVerdictActV5 | CommentsPartsVerdictAct;
type LegacyReviewVerdictAct = Extract<LegacyJobAct, { kind: 'review-verdict' }> & { source: JobModelSourceBinding };
export type CommentsReviewVerdictAct = Extract<CommentAct, { kind: 'review-verdict' }> & {
  source: JobModelSourceBinding; value: { stage: 'rig-review' | 'direction-review' };
};
export type MeshReviewVerdictAct = Extract<JobAct, { schema: typeof JOB_MESH_EDITS_ACT_SCHEMA }>
  & { source: { readonly parts: NonNullable<JobModelSourceBinding['parts']> } };
export type ChestReviewVerdictAct = JobChestLandmarksAct
  & { source: { readonly parts: NonNullable<JobModelSourceBinding['parts']> } };
type DraftVerdictSource = Omit<JobModelSourceBinding, 'selector' | 'model' | 'parts' | 'direction' | 'projectHash'> & {
  selector: { kind: 'draft'; id: string }; model: NonNullable<JobModelSourceBinding['model']>;
  parts: NonNullable<JobModelSourceBinding['parts']>; direction: null; projectHash: string;
};
type WithDraftSource<Act> = Act extends { source: unknown } ? Omit<Act, 'source'> & { source: DraftVerdictSource } : never;
export type DraftMeshVerdictAct = WithDraftSource<MeshReviewVerdictAct>;
export type DraftReviewVerdictAct = WithDraftSource<CommentsReviewVerdictAct> | DraftMeshVerdictAct;
export type ReviewVerdictAct = LegacyReviewVerdictAct | CommentsReviewVerdictAct | MeshReviewVerdictAct | ChestReviewVerdictAct | DraftReviewVerdictAct;
export const isDraftReviewVerdict = (act: ReviewVerdictAct): act is DraftReviewVerdictAct => act.source.selector?.kind === 'draft';
type LegacyCheckpointAct = Extract<LegacyJobAct | RecordAct, { kind: 'checkpoint' }>;
export type CheckpointAct = LegacyCheckpointAct | (Extract<CommentAct, { kind: 'checkpoint' }> & { source: LegacyCheckpointAct['source'] });
type LegacySignoffAct = Extract<LegacyJobAct | RecordAct, { kind: 'signoff' }>;
export type SignoffAct = LegacySignoffAct | (Extract<CommentAct, { kind: 'signoff' }> & { source: LegacySignoffAct['source'] });
/** Review requires a displayed plan before it creates a signoff act for these stages (job-contract JOB_PLAN_BOUND_SIGNOFF_STAGES). */
export const PLAN_BOUND_SIGNOFF_STAGES: readonly string[] = ['plan-approved', 'rigging-interview', 'post-interview'];
/** Interview is plan-bound only on the record route; legacy package acts keep their contract. */
export function isRecordInterviewSignoff(act: SignoffAct): boolean {
  return act.schema === 'rig-review/act@4' && String(act.value.stage) === 'interview';
}
export interface FetchedReviewAct { act: ReviewVerdictAct; bytes: string; bustConfig?: BustWorkingConfig }

/** The existing mesh writer consumes act@8's fields. The original act stays intact in the ledger. */
export function meshReviewVerdict(act: ReviewVerdictAct): MeshReviewVerdictAct | undefined {
  if (isDraftReviewVerdict(act)) return undefined;
  if (act.schema === JOB_MESH_EDITS_ACT_SCHEMA) return act;
  if (act.schema !== JOB_CHEST_LANDMARKS_ACT_SCHEMA || !act.value.meshEdits) return undefined;
  const { chestLandmarks: _, ...value } = act.value;
  return { ...act, schema: JOB_MESH_EDITS_ACT_SCHEMA, value: { ...value, meshEdits: act.value.meshEdits } };
}

/** act@10 mesh carrier, projected onto the fields the mesh writer reads. It carries no verdict (#982). */
export type CommentMeshAct = Omit<CommentOnlyAct, 'source' | 'value'> & {
  readonly source: CommentOnlyAct['source'] & JobModelSourceBinding & {
    readonly selector: { readonly kind: 'rig'; readonly version: number } | { readonly kind: 'draft'; readonly id: string };
    readonly model: NonNullable<JobModelSourceBinding['model']>;
    readonly parts: NonNullable<JobModelSourceBinding['parts']>;
  };
  readonly value: CommentOnlyAct['value'] & { readonly meshEdits: readonly JobMeshEdit[] };
};

/** The mesh-edits carrier of a comment act, or undefined when it has none. The writer refuses an unsupported source. */
export function commentMeshAct(act: CommentOnlyAct): CommentMeshAct | undefined {
  const carrier = act.value.carriers?.find(row => row.kind === 'mesh-edits');
  if (!carrier || carrier.kind !== 'mesh-edits') return undefined;
  return { ...act, value: { ...act.value, meshEdits: carrier.meshEdits } } as unknown as CommentMeshAct;
}

/** Keep the original act bytes for Parts and project the edit rows for config validation. */
export function commentChestAct(act: CommentOnlyAct) {
  const carrier = act.value.carriers?.find(row => row.kind === 'chest-landmarks');
  if (!carrier) return undefined;
  const source = act.source;
  const selector = source.selector;
  if ('model' in source && source.model && selector?.kind === 'current' && selector.output === 'rig'
    && selector.record === source.projectHash) {
    return { ...act, source: { ...source, model: source.model, selector }, value: { chestLandmarks: carrier.chestLandmarks } };
  }
  if (!('model' in source) || selector?.kind !== 'rig' || !source.model || !source.parts) {
    return failure('REVIEW_ACT_SOURCE_STALE', 'chest landmark carrier needs a live rig publication; publish the current rig and request a new edit');
  }
  return { ...act, source: { ...source, selector }, value: { chestLandmarks: carrier.chestLandmarks } };
}

/** The scalar consumed by the existing feedback writers and immutable replay checks. */
export function reviewActVerbatim(act: ReviewVerdictAct | PartsVerdictAct | CheckpointAct | SignoffAct | CommentOnlyAct): string {
  if (!('comments' in act.value)) return act.value.words;
  // The signed scalar projector accepts only text and anchors. The receipt retains the full act.
  return projectComments(act.value.comments.map(({ text, anchor }) => anchor === undefined ? { text } : { text, anchor }));
}

/** A still belongs to the recorded rig verdict, independently of its transport. */
export function reviewActStill(act: ReviewVerdictAct): JobRigStill | null {
  if (act.schema === 'rig-review/act@3' || act.schema === JOB_MESH_EDITS_ACT_SCHEMA || act.schema === JOB_CHEST_LANDMARKS_ACT_SCHEMA) return act.still;
  if ((act.schema === JOB_COMMENTS_ACT_SCHEMA || act.schema === JOB_COMMENT_CONTEXT_ACT_SCHEMA) && act.value.stage === 'rig-review') {
    return act.still ?? failure('REVIEW_ACT_STILL_INVALID', 'comments rig verdict has no recorded still');
  }
  return null;
}

/** Pointed parts evidence stays distinct from the overall verdict's words. */
export function partsActIssues(act: PartsVerdictAct): readonly PartsIssue[] | null {
  if ('comments' in act.value) {
    return act.value.comments.flatMap(comment => comment.anchor && 'schema' in comment.anchor
      ? [{ ...comment.anchor, summary: comment.text }] : []);
  }
  return act.schema === 'rig-review/act@5' ? act.value.issues : null;
}

export const object = (value: unknown): value is JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value);

export const sha = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const id = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
export const file = (value: unknown): value is JsonObject => object(value) && typeof value.path === 'string' && sha(value.sha256);
export function failure(code: string, detail: string, kind?: ReviewActKind): never {
  const remedy = kind === 'comments'
    ? 'restore the original act evidence, or submit a new comment in the live Review job'
    : kind === 'interview-picks'
      ? "restore the stored act, or relay the owner's words with rig-create interview-answer --owner-chat"
      : kind === 'checkpoint' || kind === 'signoff'
        ? "restore the stored act, or relay the owner's words with rig-create signoff --owner-chat"
        : 'restore the stored act';
  refuse(code, `project.json.review_acts: ${detail}; ${remedy}`);
}
