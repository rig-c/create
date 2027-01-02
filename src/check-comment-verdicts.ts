/** Review acts, comment closures, standing comments, and legacy Parts verdict checks. */
import { type Amendment } from './amend.ts';
import { asArray, isObject, type Ctx } from './check-context.ts';
import { checkStandingReviewComments } from './check-review-comments.ts';
import { checkCommentClosures, openOutputCommentFinding, projectCommentViews } from './comment-closures.ts';
import { checkInterviewCommentClosures } from './interview-comment-closures.ts';
import { partsActFindings } from './parts-act.ts';
import { PARTS_VERDICT_LATEST_SINCE, latestPartsVerdictFinding, partsReadFindings } from './parts-verdict-record.ts';
import { liveSignoff } from './reopen.ts';
import { reviewActFindings, type VerifiedInterviewPick } from './review-act.ts';
import { isCurrentPartsSignoff } from './signoff-target.ts';
import { PARTS_REVIEW } from './stages.ts';
import type { JsonObject } from './templates.ts';

export function runCommentAndVerdictChecks(
  ctx: Ctx,
  currentPath: boolean,
  amendments: Amendment[],
  options: {
    now: number;
    forwardWrite?: boolean;
    recordPublication?: boolean;
    includeRoutedAnswerWarnings?: boolean;
    includeLiveReviewComments?: boolean;
    beforeAcceptance?: JsonObject;
    verifyingCommentClosure?: number;
  },
): {
  comments: ReturnType<typeof projectCommentViews>;
  closedWarnings: ReadonlySet<string> | undefined;
} {
  const { dir, project, refusals, warnings, stage } = ctx;
  const picks: VerifiedInterviewPick[] | undefined = project.interview_comment_closures === undefined ? undefined : [];
  refusals.push(
    ...reviewActFindings(project, warnings, options.includeRoutedAnswerWarnings ? warnings : undefined, picks),
    ...partsActFindings(dir, project),
    ...(options.recordPublication ? [] : partsReadFindings(dir, project)),
  );
  const closures = picks && checkInterviewCommentClosures(dir, project, picks, options.now);
  if (closures) refusals.push(...closures.findings);
  const commentClosures = checkCommentClosures(dir, project, options.now, options.verifyingCommentClosure);
  refusals.push(...commentClosures.findings);
  warnings.push(...commentClosures.warnings);
  const comments = options.recordPublication ? []
    : projectCommentViews(dir, project, commentClosures.closed, currentPath);
  const open = openOutputCommentFinding(dir, comments, commentClosures.repairable);
  if (open) {
    if (stage === 'accepted') {
      const acceptance = asArray(project.advances).findLast(entry => isObject(entry) && entry.stage === 'accepted');
      if (options.forwardWrite || (isObject(acceptance) && Object.hasOwn(acceptance, 'comment_dispositions'))) refusals.unshift(open);
      else warnings.push({ ...open,
        message: `project.json.${open.path}: an earlier release recorded this acceptance with comment dispositions optional, so check and handoff only warn; a new rig-create advance accepted is refused until each open comment has a disposition.` });
    } else warnings.push(open);
  }
  if (currentPath && stage === 'accepted' && (options.includeLiveReviewComments || options.beforeAcceptance)) {
    checkStandingReviewComments(dir, options.beforeAcceptance ?? project, refusals, warnings, options.beforeAcceptance !== undefined);
  }
  const draftAmendments = amendments.filter(amendment => amendment.target.kind === 'draft');
  for (const [index, raw] of asArray(project.signoffs).entries()) {
    if (!isObject(raw) || raw.stage !== PARTS_REVIEW || isCurrentPartsSignoff(raw) || typeof raw.draft_id !== 'string') continue;
    const at = typeof raw.at === 'string' ? Date.parse(raw.at) : NaN;
    if (!Number.isFinite(at)) {
      const finding = latestPartsVerdictFinding(project, raw.draft_id, `signoffs[${index}].draft_id`);
      if (finding) warnings.push(finding);
      continue;
    }
    if (!liveSignoff(draftAmendments, PARTS_REVIEW, at)) continue;
    const finding = latestPartsVerdictFinding(project, raw.draft_id, `signoffs[${index}].draft_id`);
    if (finding) (at < Date.parse(PARTS_VERDICT_LATEST_SINCE) ? warnings : refusals).push(finding);
  }
  return { comments, closedWarnings: closures?.closed };
}
