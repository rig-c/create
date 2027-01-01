import { JOB_COMMENT_ONLY_ACT_SCHEMA, type ActV3, type PendingAskV3, type JobSelector, type SourceV3 } from '@rig-c/review/job-host';
import { isDeepStrictEqual } from 'node:util';

export interface PendingTargetAsk {
  label: string;
  version: number | null;
  interview: boolean;
  staleInterviewActId?: string;
}

export function actMatchesAsk(act: ActV3, ask: PendingAskV3): boolean {
  // A comment-only act has no askId and answers no ask; narrow by schema before reading askId.
  if (act.schema === JOB_COMMENT_ONLY_ACT_SCHEMA) return false;
  const selector = sourceTargetInfo(ask.source).selector;
  if (ask.subject.kind === 'review-verdict' && selector?.kind === 'draft') {
    return act.kind === 'review-verdict' && act.publicationId === ask.publicationId && act.value.stage === ask.subject.stage
      && isDeepStrictEqual(act.source.selector, selector) && act.source.sourceHash === ask.source.sourceHash;
  }
  if (ask.subject.kind === 'interview-picks') {
    return act.kind === 'interview-picks' && act.publicationId === ask.publicationId
      && act.value.questionId === ask.subject.questionId && act.source.optionSet.id === ask.subject.setId;
  }
  if (act.askId === ask.askId) return true;
  if (act.publicationId !== ask.publicationId || act.kind !== ask.subject.kind) return false;
  switch (ask.subject.kind) {
    case 'review-verdict': return act.kind === 'review-verdict' && act.value.stage === ask.subject.stage;
    case 'parts-verdict': return act.kind === 'parts-verdict' && 'selector' in act.source && act.source.selector?.kind === 'draft' && act.source.selector.id === ask.subject.draftId;
    case 'checkpoint': return act.kind === 'checkpoint' && act.value.checkpointId === ask.subject.checkpointId;
    case 'signoff': return act.kind === 'signoff' && act.value.stage === ask.subject.stage;
    case 'reopen': return false;
  }
}

function sameTarget(source: SourceV3, target: { readonly kind: string }): boolean {
  if (target.kind === 'record-only') return false;
  if ('selector' in source && source.selector) return isDeepStrictEqual(source.selector, target);
  if ('selection' in source && source.selection) return isDeepStrictEqual(source.selection, target);
  return false;
}

function sourceTargetInfo(source: SourceV3): { label: string; selector: Exclude<JobSelector, { kind: 'candidate' }> | null; version: number | null } {
  if ('selector' in source && source.selector) {
    const selector = source.selector as Exclude<JobSelector, { kind: 'candidate' }>;
    if (selector.kind === 'draft') return { label: `draft ${selector.id}`, selector, version: null };
    if (selector.kind === 'current') return { label: `current ${selector.output}`, selector, version: null };
    return { label: `${selector.kind} v${selector.version}`, selector, version: selector.version };
  }
  if ('selection' in source && source.selection) {
    return source.selection.kind === 'option-set'
      ? { label: `option-set ${source.selection.questionId}/${source.selection.setId}`, selector: null, version: null }
      : { label: 'plan', selector: null, version: null };
  }
  return { label: 'record', selector: null, version: null };
}

function askSubjectText(subject: PendingAskV3['subject']): string {
  switch (subject.kind) {
    case 'parts-verdict': return `parts-verdict ${subject.draftId}`;
    case 'checkpoint': return `checkpoint ${subject.checkpointId}`;
    case 'interview-picks': return `interview-picks ${subject.questionId}/${subject.setId}`;
    default: return `${subject.kind} ${subject.stage}`;
  }
}

export function isMultiOptionSource(source: SourceV3): boolean {
  return 'optionSets' in source && Array.isArray(source.optionSets);
}

export function unresolvedTargetAsks(
  asks: readonly PendingAskV3[],
  unIngestedActs: readonly ActV3[],
  target: { readonly kind: string },
  superseded: (subject: { kind: string; stage?: string }, source: SourceV3) => boolean,
  staleInterviewAct: (act: ActV3) => string | undefined,
): PendingTargetAsk[] {
  // Retired reopens stay visible in job acts and job close, but cannot gate a new target.
  const actionableAsks = asks.filter(ask => ask.subject.kind !== 'reopen');
  const pending: PendingTargetAsk[] = [];
  for (const ask of actionableAsks) {
    // An unanswered ask is historical. Only its finalized, unresolved act can hold the target.
    const unIngestedAct = unIngestedActs.find(act => actMatchesAsk(act, ask));
    if (!unIngestedAct) continue;
    const info = sourceTargetInfo(ask.source);
    const interview = ask.subject.kind === 'interview-picks';
    const multiInterview = interview && isMultiOptionSource(ask.source);
    if (!multiInterview && sameTarget(ask.source, target)) continue;
    if (superseded(ask.subject, ask.source)) continue;
    const label = askSubjectText(ask.subject);
    const staleInterviewActId = staleInterviewAct(unIngestedAct);
    pending.push({ label: multiInterview ? label : `${label} on ${info.label}`, version: info.version, interview,
      ...(staleInterviewActId === undefined ? {} : { staleInterviewActId }) });
  }
  for (const act of unIngestedActs) {
    if (actionableAsks.some(ask => actMatchesAsk(act, ask))) continue;
    const info = sourceTargetInfo(act.source);
    if (!isMultiOptionSource(act.source) && sameTarget(act.source, target)) continue;
    if (superseded({ kind: act.kind, stage: 'stage' in act.value ? String(act.value.stage) : undefined }, act.source)) continue;
    const staleInterviewActId = staleInterviewAct(act);
    pending.push({ label: `${act.kind} (${act.actId}) on ${info.label}`, version: info.version, interview: act.kind === 'interview-picks',
      ...(staleInterviewActId === undefined ? {} : { staleInterviewActId }) });
  }
  return pending;
}
