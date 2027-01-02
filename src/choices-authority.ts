/** Authority, chronology, and verbatim checks for recorded interview picks. */
import type { Finding } from './check-context.ts';
import { compositionChronology } from './choices-chronology.ts';
import { badChoice, date, objects, text } from './choices-files.ts';
import { choiceVerbatim, recommendedValueOption, type Selection } from './choices-selection.ts';
import { OWNER_CHAT_SOURCE, ownerChatAuthorityFinding } from './owner-chat.ts';
import { asArray, isObject } from './review-versions.ts';
import { currentStepPlan } from './stages.ts';
import type { JsonObject } from './templates.ts';

/** Validate the transition allowance independently of the decision being replaced. */
export function refusalBaseline(answer: JsonObject): JsonObject[] {
  if (answer.refusal_baseline !== undefined) {
    if (!Array.isArray(answer.refusal_baseline)) {
      badChoice('refusal_baseline must contain only code, path and positive integer count');
    }
    for (let i = 0; i < answer.refusal_baseline.length; i++) {
      if (!Object.hasOwn(answer.refusal_baseline, i)) {
        badChoice('refusal_baseline must contain only code, path and positive integer count');
      }
      const entry = answer.refusal_baseline[i];
      if (!isObject(entry) || Object.keys(entry).length !== 3 || !text(entry.code) || !text(entry.path)
        || !Number.isSafeInteger(entry.count) || Number(entry.count) <= 0) {
        badChoice('refusal_baseline must contain only code, path and positive integer count');
      }
    }
  }
  return (answer.refusal_baseline ?? []) as JsonObject[];
}

export function interviewPickTimeFinding(answer: JsonObject, set: JsonObject, path: string): Finding | undefined {
  if (answer.source !== OWNER_CHAT_SOURCE) return;
  const field = `${path}.said_at`;
  const saidAt = date(answer.said_at);
  const draftedAt = date(set.drafted_at);
  if (!Number.isFinite(saidAt) || !Number.isFinite(draftedAt) || saidAt < draftedAt) {
    return { code: 'INTERVIEW_PICK_PREDATES_OPTIONS', path: field,
      message: `${field}: ${String(answer.said_at)} precedes drafted_at ${String(set.drafted_at)} of option set ${String(set.id)}. Show the retained options and relay a pick the owner made after seeing them, with the actual --said-at.` };
  }
  const publication = isObject(answer.choice) && isObject(answer.choice.publication) ? answer.choice.publication : undefined;
  const publishedAt = publication ? date(publication.published_at) : undefined;
  if (publication && publication.published_at !== undefined && (!Number.isFinite(publishedAt) || saidAt < publishedAt!)) {
    return { code: 'INTERVIEW_PICK_PREDATES_PUBLICATION', path: field,
      message: `${field}: ${String(answer.said_at)} precedes ${String(publication.published_at)} of cited Review publication ${String(publication.publication_id)}. Relay the owner's pick for that publication with the actual --said-at.` };
  }
}

export function checkInterviewPickTime(answer: JsonObject, set: JsonObject, path: string, warnings: Finding[], refusals?: Finding[]): void {
  const finding = interviewPickTimeFinding(answer, set, path);
  if (!finding) return;
  if (answer.relay_chronology_checked !== undefined) (refusals ?? warnings).push(finding);
  else warnings.push({ ...finding,
    message: `${finding.path}: this pick was relayed by an earlier release without this chronology check. The pick stands; no action is needed.` });
}

export function compositionPickTimeFinding(project: JsonObject, answer: JsonObject, set: JsonObject, path: string, writing = false): Finding | undefined {
  if (set.question !== 'post_composition' || answer.source !== OWNER_CHAT_SOURCE || !isObject(answer.choice)) return;
  return compositionChronology(project, answer, set, answer.choice, path, writing, {
    date, currentStepPlan, text, asArray, isObject, objects,
  });
}

export function ownerDelegationValid(itemId: string, set: JsonObject, answer: JsonObject, projected: Selection): boolean {
  const choice = isObject(answer.choice) ? answer.choice : undefined;
  if (!Object.hasOwn(answer, 'owner_delegated')) return choice?.delegation_reason === undefined;
  const ask = objects(set.asks)[0];
  const recommended = recommendedValueOption(objects(ask?.options));
  const pick = objects(choice?.picks)[0];
  return itemId === 'post_composition' && answer.owner_delegated === true && !projected.delegated && projected.pending.length === 0
    && text(answer.owner_words) && text(answer.said_at) && text(answer.relayed_by)
    && !ownerChatAuthorityFinding(answer, 'interview.post.items[post_composition].guide', answer.owner_words)
    && recommended !== undefined && pick !== undefined && pick.option_id === recommended.id
    && (choice?.registered_at === undefined || choice.delegation_reason === recommended.reason);
}

export function matchesChoiceVerbatim(question: string, answer: JsonObject, choice: JsonObject, projected: Selection, path: string): boolean {
  // A relay of options registered by interview-options keeps the owner's exact words.
  if (question === 'post_composition' && answer.source === OWNER_CHAT_SOURCE && choice.registered_at !== undefined) {
    return text(answer.owner_words) && answer.verbatim === answer.owner_words;
  }
  // Older relays stored the displayed contributions here, including Auto.
  if (answer.verbatim === choiceVerbatim(objects(choice.picks), choice.note)) return true;
  return (projected.autos.length > 0 || answer.owner_delegated === true)
    && answer.source === OWNER_CHAT_SOURCE && text(answer.owner_words) && text(answer.said_at) && text(answer.relayed_by)
    && answer.verbatim === answer.owner_words
    && !ownerChatAuthorityFinding(answer, path, answer.verbatim);
}
