/** Interview-picks act receipt validation inside `reviewActFindings`. */
import { isDeepStrictEqual } from 'node:util';
import { asArray, type Finding, type Item } from './check.ts';
import { jobHash } from './job-outbox.ts';
import {
  type InterviewPicksAct, type VerifiedInterviewPick, failure, interviewFeedbackRoute, object,
} from './review-act-model.ts';
import type { JsonObject } from './templates.ts';

export function checkInterviewReceipt(
  entry: JsonObject, act: InterviewPicksAct, path: string,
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
