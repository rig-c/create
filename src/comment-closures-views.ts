/** Project `comments[]` status views and option-set comment guidance. */
import { isDeepStrictEqual as equal } from 'node:util';
import { asArray, isObject } from './check-context.ts';
import { collectItems } from './check-interview.ts';
import { optionFile } from './choices.ts';
import { requiresNoChangeOwnerReply } from './comment-closure-reply.ts';
import {
  type NextComment, clock, commentReceipt, commentStatus, hex64, nonblank, receiptSource, usesCurrentComments,
  verifiedCommentProjection,
} from './comment-closures-evidence.ts';
import { optionSetCommentGuidance, type OptionSetCommentGuidance } from './comment-closures-moves.ts';
import { INTAKE_QUESTION, intakeItem } from './intake.ts';
import { matchesOwnerChatQuote } from './owner-chat.ts';
import type { JsonObject } from './templates.ts';

function optionSetGuidance(
  dir: string, project: JsonObject, entry: JsonObject, receipt: JsonObject,
): OptionSetCommentGuidance | undefined {
  const source = receiptSource(receipt);
  const selection = source?.selection;
  const file = source?.optionSetFile;
  if (!isObject(selection) || selection.kind !== 'option-set' || !nonblank(selection.questionId) || !nonblank(selection.setId)
    || !isObject(file) || !nonblank(file.path) || !hex64(file.sha256) || !verifiedCommentProjection(entry, receipt)) return;

  const { questionId, setId } = selection;
  const binding = { path: file.path, sha256: file.sha256 };
  const intake = questionId === INTAKE_QUESTION;
  const item = intake ? intakeItem(project) : collectItems(project, { collection: null }).find(row => row.id === questionId);
  const relayedOther = [item?.raw, ...asArray(item?.record.history)].some(answer => {
    if (!isObject(answer) || !(clock(answer.at) >= clock(entry.at)) || !isObject(answer.choice)
      || !equal(answer.choice.set, binding)) return false;
    return asArray(answer.choice.picks).some(pick => isObject(pick) && nonblank(pick.other_text)
      && matchesOwnerChatQuote(answer, pick.other_text));
  });
  const guidance = { replyOptional: !requiresNoChangeOwnerReply(entry), relayedOther };
  if (relayedOther || (intake && project.stage !== 'parts') || !equal(item?.record.pending_options, binding)) return guidance;
  try {
    const { set } = optionFile(dir, binding);
    const asks = asArray(set.asks);
    const [ask] = asks;
    if (set.id === setId && set.question === questionId && asks.length === 1 && isObject(ask) && ask.id === questionId
      && asArray(ask.options).some(option => isObject(option) && option.id === 'other' && option.kind === 'other')) {
      return { ...guidance, relay: { ...binding, questionId } };
    }
  } catch { /* The option-file check supplies the repair. */ }
  return guidance;
}

/** Project `comments[]` views with live `current` / `earlier` status and closure state. */
export function projectCommentViews(
  dir: string,
  project: JsonObject,
  closed: ReadonlySet<number>,
  enabled = usesCurrentComments(project),
): NextComment[] {
  if (!enabled || !Array.isArray(project.comments) || project.comments.length === 0) return [];
  return project.comments.flatMap((raw, index): NextComment[] => {
    if (!isObject(raw)) return [];
    const receipt = commentReceipt(project, index);
    const saw = asArray(raw.saw).filter(isObject)
      .filter(item => typeof item.path === 'string' && typeof item.sha256 === 'string')
      .map(item => ({ path: String(item.path), sha256: String(item.sha256) }));
    const view: NextComment = {
      comment: index,
      act_sha256: typeof receipt?.sha256 === 'string' ? receipt.sha256 : null,
      source: raw.source ?? null,
      ...(isObject(raw.subject) ? { subject: raw.subject } : {}),
      at: raw.at ?? null,
      by: raw.by ?? null,
      status: commentStatus(dir, raw),
      closed: closed.has(index),
      saw,
      comments: asArray(raw.comments),
    };
    if (!view.closed && receipt) {
      const guidance = optionSetGuidance(dir, project, raw, receipt);
      if (guidance) optionSetCommentGuidance.set(view, guidance);
    }
    return [view];
  });
}
