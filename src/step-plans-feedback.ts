/** Validation for step-plan feedback entries and chronology. */
import type { Finding } from './check-context.ts';
import { OWNER_CHAT_SOURCE, ownerChatFinding } from './owner-chat.ts';
import { isIsoClock, nonblank } from './step-plans-paths.ts';
import type { JsonObject } from './templates.ts';

export const REVIEW_COMMENT_SOURCE = 'review comment';

export function feedbackFinding(entry: JsonObject, path: string): Finding | undefined {
  if (entry.source === OWNER_CHAT_SOURCE) return ownerChatFinding(entry, path, entry.owner_words);
  const said = entry.said_at;
  if (entry.source !== REVIEW_COMMENT_SOURCE || !nonblank(entry.words) || !nonblank(entry.comment_id)
    || !nonblank(entry.by) || entry.by.trim().toLowerCase() === 'agent' || !nonblank(entry.relayed_by)
    || !isIsoClock(said) || !isIsoClock(entry.at) || Date.parse(said) > Date.parse(String(entry.at))) {
    return { code: 'STEP_PLAN_FEEDBACK_INVALID', path, message: `${path}: feedback is relayed owner chat {source, owner_words, by, said_at, relayed_by, at} or a Review comment {source: "${REVIEW_COMMENT_SOURCE}", words, comment_id, by, said_at, relayed_by, at}; record it with plan feedback` };
  }
}

export function feedbackChronologyFinding(entry: JsonObject, planAt: unknown, path: string): Finding | undefined {
  const saidAt = entry.said_at;
  if (entry.source === OWNER_CHAT_SOURCE && isIsoClock(saidAt) && isIsoClock(planAt) && Date.parse(saidAt) < Date.parse(planAt)) {
    return {
      code: 'STEP_PLAN_FEEDBACK_PREDATES_PLAN', path,
      message: `${path}: owner chat said_at ${saidAt} predates the selected plan's at ${planAt}. Relay the actual --said-at against the plan the owner answered. Use --sha256 to select an earlier plan when those words answer it.`,
    };
  }
}
