/**
 * Current-output comment status, `next` moves, and `comment_closures[]` (#1064).
 */
import { isObject, type Finding } from './check-context.ts';
import {
  COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED, COMMENT_NO_CHANGE_RELAY, checkCommentClosures, unattestedCode, unrelatedCode,
} from './comment-closure-check.ts';
import { requiresNoChangeOwnerReply } from './comment-closure-reply.ts';
import { type NextComment, clock, usesCurrentComments } from './comment-closures-evidence.ts';
import { commentCloseMoves } from './comment-closures-moves.ts';
import { projectCommentViews } from './comment-closures-views.ts';
import { shellWord } from './shell-word.ts';
import { PAUSED_STAGE } from './stages.ts';
import type { JsonObject } from './templates.ts';

export { type CommentStatus, type CommentFileBinding, type CommentClosure, type NextComment, commentStatus, usesCurrentComments } from './comment-closures-evidence.ts';
export { parseAfterFlag } from './comment-closure-input.ts';
export { agentCommentClosureLines } from './comment-closure-reply.ts';
export { COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED, COMMENT_NO_CHANGE_RELAY, checkCommentClosures };
export { prepareCommentClosure } from './comment-closure-write.ts';
export { projectCommentViews };

export interface CommentActMove {
  readonly role: 'agent';
  readonly field: string;
  readonly awaits: string;
  readonly command: string;
  readonly act: string;
}

export function isOpenOutputCommentFinding(finding: Finding): boolean {
  return finding.code === 'OUTPUT_COMMENT_OPEN';
}

export function isCommentClosureWarning(finding: Finding): boolean {
  return finding.code === unrelatedCode || finding.code === unattestedCode || finding.code === COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED;
}

export function openOutputCommentFinding(
  dir: string, comments: readonly NextComment[], repairable: ReadonlyMap<number, number>,
): Finding | undefined {
  const moves = comments.flatMap(view => view.subject?.kind !== 'candidate' && Number.isFinite(clock(view.at))
    ? commentCloseMoves(COMMENT_NO_CHANGE_RELAY, dir, view, shellWord, repairable.get(view.comment)) : []);
  if (moves.length === 0) return;
  const remedies = moves.map(move => `  project.json.${move.field}: ${move.command}`);
  return { code: 'OUTPUT_COMMENT_OPEN', path: moves[0]!.field,
    message: `Open recorded-output comments need a disposition. Run one close command for each comment:\n${remedies.join('\n')}` };
}

/**
 * Attach `comments` status views and moves for open output comments beside `next`'s progression moves.
 * Never removes or reorders advance or producer moves, and adds no human gate.
 */
export function withCurrentComments<Report extends {
  stage: string;
  awaits: string[];
  moves: { role: 'agent' | 'producer' | 'human'; field: string; awaits: string; command: string | null; act: string }[];
  comments?: NextComment[];
}>(
  dir: string,
  project: JsonObject,
  next: Report,
  quote: (value: string) => string,
  now: number,
  enabled = usesCurrentComments(project),
): Report {
  if (!enabled || !Array.isArray(project.comments) || project.comments.length === 0) return next;
  const checked = checkCommentClosures(dir, project, now);
  const comments = projectCommentViews(dir, project, checked.closed, true);
  if (comments.length === 0) return next;

  const entries = project.comments;
  const actMoves = next.stage === PAUSED_STAGE ? [] : comments.flatMap(view => {
    const entry = entries[view.comment];
    return commentCloseMoves(COMMENT_NO_CHANGE_RELAY, dir, view, quote, checked.repairable.get(view.comment), isObject(entry) && !requiresNoChangeOwnerReply(entry));
  });

  const awaits = [...next.awaits];
  for (const move of actMoves) {
    if (!awaits.includes(move.awaits)) awaits.push(move.awaits);
  }
  return {
    ...next,
    comments,
    awaits,
    moves: [...next.moves, ...actMoves],
  };
}
