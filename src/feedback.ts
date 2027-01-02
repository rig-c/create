/**
 * Stored feedback validation (`checkFeedback`) and shared review sidecar helpers.
 * Numbered verdict writers (`review`) are retired; stored verdicts and feedback
 * references continue to validate at check time.
 */
import { validCarriedRigDraftVerdict } from './rig-draft-verdict.ts';
import { asArray, asString, isObject, type CheckReport, type Ctx, type Finding, type Item } from './check-context.ts';
import { collectItems, itemFor } from './check-interview.ts';
import { isCurrentPathProject } from './check-stage-plan.ts';
import { ownerChatAuthorityFinding } from './owner-chat.ts';
import { answersOf, askAnswers } from './provenance.ts';
import { REVIEW_ACCEPTS } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';
import {
  currentDirectionFeedbackRefs, directionFeedbackLeaveDetails, directionFeedbackRefFinding as invalidDirectionRef,
  isHuman, versionsOf, type FeedbackReaders,
} from './feedback-references.ts';
import { collectFeedbackAnswers, validateFeedbackReference } from './feedback-answers.ts';
import { checkVerdictItems, feedbackRoutes, verdictShapeProblems } from './feedback-verdict-items.ts';
import type { FeedbackSummary, OpenDirectionComment } from './feedback-report.ts';
import { collectFeedbackWithdrawals, FEEDBACK_WITHDRAWALS_FIELD } from './feedback-withdrawals.ts';

export { discardReviewActOutputs, readProject, retainReviewSidecar } from './feedback-io.ts';
export { directionFeedbackLeaveDetails, parseFeedbackPair } from './feedback-references.ts';
export { formatFeedback, type DirectionFeedbackLeave, type FeedbackSummary, type OpenDirectionComment } from './feedback-report.ts';
export { ANSWER_WAS, feedbackSource, VERDICTS } from './feedback-verdict-items.ts';
export { FEEDBACK_WITHDRAWALS_FIELD } from './feedback-withdrawals.ts';

export function openDirectionFeedback(report: Pick<CheckReport, 'warnings' | 'feedback'>): FeedbackSummary[] {
  const paths = new Set(report.warnings.filter(finding => finding.code === 'FEEDBACK_OPEN').map(finding => finding.path));
  return report.feedback.filter(row => row.review === 'direction-review' && paths.has(row.verdict));
}

// Keep dependencies on the checker here so the feedback helpers can be imported independently.
function feedbackReaders(): FeedbackReaders {
  return { asArray, asString, isObject };
}

function withdrawalChecks(json: FeedbackReaders, project: JsonObject, items: readonly Item[]) {
  return { ...json, isCurrentPath: () => isCurrentPathProject(project, items), ownerChatAuthorityFinding };
}

/** Shared reference validation. Historical records retain their original target rules. */
export function feedbackReferenceFinding(project: JsonObject, n: number, ref: Json, path: string, humanBounce = false): { code: string; path: string; message: string } | null {
  return validateFeedbackReference(feedbackReaders(), project, n, ref, path, humanBounce);
}

export function directionFeedbackRefFinding(path: string, why: string): Finding {
  return invalidDirectionRef(path, why);
}

/** Validated `<version>:<verdict>` pairs withdrawn in owner chat on the current path. */
export function withdrawnDirectionVerdicts(project: JsonObject, now = Infinity): Set<string> {
  if (project[FEEDBACK_WITHDRAWALS_FIELD] === undefined) return new Set();
  const json = feedbackReaders();
  const versions = versionsOf(json, project);
  const directionNode = isObject(project.current) ? project.current.direction : undefined;
  const direction = isObject(directionNode) ? directionNode : undefined;
  const currentRefs = currentDirectionFeedbackRefs(json, direction, []);
  const directionAt = Date.parse(asString(direction?.at) ?? '');
  const answeredBy = collectFeedbackAnswers(json, project, versions);
  const items = collectItems(project, { collection: null });
  return collectFeedbackWithdrawals(
    project, versions, answeredBy, currentRefs, directionAt, [], now, withdrawalChecks(json, project, items),
  );
}

/** Feedback refusals and warnings, appended to the context; returns one summary per human bounced verdict. */
export function checkFeedback(ctx: Ctx, now = Infinity): FeedbackSummary[] {
  const json = feedbackReaders();
  const versions = versionsOf(json, ctx.project);
  const directionNode = isObject(ctx.project.current) ? ctx.project.current.direction : undefined;
  const direction = isObject(directionNode) ? directionNode : undefined;
  const adopted = isObject(direction?.adopted) ? direction.adopted.version : undefined;
  const currentRefs = currentDirectionFeedbackRefs(json, direction, ctx.refusals);
  const currentLeaves = adopted === undefined ? asArray(direction?.leaves_feedback).filter(isObject) : [];
  const directionAt = Date.parse(asString(direction?.at) ?? '');
  const summaries: FeedbackSummary[] = [];
  const push = (code: string, path: string, message: string): void => {
    ctx.refusals.push({ code, path, message });
  };
  const routes = feedbackRoutes(json, ctx.project);
  const verdictReaders = { ...json, answersOf, askAnswers, itemFor };
  const answeredBy = collectFeedbackAnswers(json, ctx.project, versions, ctx.refusals);
  const withdrawnByRelay = collectFeedbackWithdrawals(
    ctx.project, versions, answeredBy, currentRefs, directionAt, ctx.refusals, now, withdrawalChecks(json, ctx.project, ctx.items),
  );

  for (const v of versions) {
    const verdicts = asArray(v.record.verdicts);
    for (const [index, d] of verdicts.entries()) {
      const path = `${v.path}.verdicts[${index}]`;
      if (!isObject(d)) {
        push('VERDICT_MALFORMED', path, `${path}: a verdict is { by, at, review, verdict, verbatim, source, on_items[] }`);
        continue;
      }
      if ((d.carried_from_draft !== undefined || typeof d.source === 'string' && d.source.startsWith('carried from draft review act '))
        && !validCarriedRigDraftVerdict(ctx.dir, ctx.project, v.record, d)) {
        push('REVIEW_ACT_LEDGER_INVALID', path, `${path}: carried approval differs from its draft act or registered inputs; restore the original act and bindings or review the version again`);
      }
      const preInterview = v.record.pre_interview === true;
      // Imported verdict shape is checked by checkPreInterview, also at handoff.
      if (!preInterview) {
        const problems = verdictShapeProblems(json, d, REVIEW_ACCEPTS);
        if (problems.length > 0) push('VERDICT_MALFORMED', path, `${path}: ${problems.join('; ')}`);
      }
      const key = `${v.n}:${index}`;
      const counts = checkVerdictItems(verdictReaders, ctx, v.n, d, path, preInterview, routes.get(key) ?? []);

      if (d.verdict !== 'bounced' || !isHuman(asString(d.by))) continue;
      // The last human verdict of a review decides: a later acceptance on the same version withdraws the bounce.
      const withdrawnByAcceptance = verdicts
        .slice(index + 1)
        .some((later) => isObject(later) && later.review === d.review && later.verdict === 'accepted' && isHuman(asString(later.by)));
      const withdrawnByOwner = withdrawnByRelay.has(key);
      const withdrawn = withdrawnByAcceptance || withdrawnByOwner;
      const by = answeredBy.get(key) ?? [];
      const unresolved = !withdrawn && by.length === 0;
      const later = unresolved ? versions.filter((x) => x.n > v.n).map((x) => `v${x.n}`) : [];
      const openDirection = unresolved && later.length === 0 && v.record.kind === 'post' && d.review === 'direction-review';
      const answeredByCurrent = v.record.kind === 'post' && d.review === 'direction-review' && currentRefs.has(key)
        && versions.filter(version => version.n === v.n).length === 1
        && Date.parse(asString(d.at) ?? '') <= directionAt;
      if (answeredByCurrent) currentRefs.delete(key);
      const matchingLeaves = openDirection && !answeredByCurrent && Date.parse(asString(d.at) ?? '') <= directionAt
        && versions.filter(version => version.n === v.n).length === 1
        ? currentLeaves.filter(row => row.version === v.n && row.verdict === index) : [];
      const leave = matchingLeaves.length === 1 ? matchingLeaves[0] : undefined;
      const details = directionFeedbackLeaveDetails(leave?.next, leave?.reason);
      const leftOpen = details && { version: v.n, verdict: index, ...details };
      const openDirectionComment: OpenDirectionComment | undefined =
        openDirection && !answeredByCurrent && v.n === adopted && typeof d.verbatim === 'string'
          ? { field: 'current.direction', verdict: path, by: asString(d.by), at: asString(d.at),
            source: d.source ?? null, verbatim: d.verbatim, on_items: asArray(d.on_items) }
          : undefined;
      summaries.push({
        verdict: path,
        version: v.n,
        index,
        review: asString(d.review),
        by: asString(d.by),
        at: asString(d.at),
        items: counts,
        answered_by: by,
        ...(answeredByCurrent ? { answered_by_current_direction: true } as const : {}),
        ...(leftOpen ? { left_open_by_current_direction: leftOpen } : {}),
        withdrawn,
        ...(withdrawnByOwner ? { withdrawn_by_owner: true } as const : {}),
        ...(openDirectionComment ? { open_direction_comment: openDirectionComment } : {}),
      });
      if (!unresolved || answeredByCurrent) continue;
      if (later.length > 0) {
        push(
          'FEEDBACK_UNANSWERED',
          path,
          `${path}: v${v.n} was bounced, and ${later.join(', ')} ${later.length === 1 ? 'was' : 'were'} built since without listing it in answers_feedback ({ "version": ${v.n}, "verdict": ${index} }); the next version answers the feedback it was built from`,
        );
      } else {
        const message = leftOpen
          ? `${path}: the current take leaves this verdict open for the ${leftOpen.next}. Agent's reason: ${JSON.stringify(leftOpen.reason)}`
          : openDirectionComment
          ? `${path}: current.direction uses bounced v${v.n}. Open comment from ${openDirectionComment.by}: ${JSON.stringify(openDirectionComment.verbatim)}. Use this feedback when rebuilding current.direction.`
          : `${path}: v${v.n} was bounced and no later version is built yet; the next version lists { "version": ${v.n}, "verdict": ${index} } in answers_feedback`;
        ctx.warnings.push({ code: 'FEEDBACK_OPEN', path, message });
        if (openDirection && ctx.stage === 'accepted') {
          ctx.warnings.push({ code: 'DIRECTION_FEEDBACK_OPEN_AT_ACCEPTED', path,
            message: `${path}: the recorded stage is accepted with this verdict still open. Record a take that answers it with --answers-feedback ${key}, or relay the owner's withdrawal with rig-create feedback withdraw ${key}` });
        }
      }
    }
  }
  for (const [key, path] of currentRefs) {
    ctx.refusals.push(directionFeedbackRefFinding(path, `${key} does not identify a retained human direction-review bounce at or before the current output`));
  }
  return summaries;
}
