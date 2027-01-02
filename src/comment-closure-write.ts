/** Write-time preparation and replay checks for `comment_closures[]`. */
import { asArray, isObject } from './check-context.ts';
import {
  COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED, checkCommentClosures, noChangeOwnerMessage, outputUnchangedCode,
} from './comment-closure-check.ts';
import { closureInputBindings, closureRow } from './comment-closure-input.ts';
import { fieldName, invalid, type CommentClosure } from './comment-closures-bindings.ts';
import { commentReceipt, receiptSource, recordedOutputChanged, viewedCurrentOutput } from './comment-closures-evidence.ts';
import { closeCommand, closureCommands } from './comment-closures-moves.ts';
import { outputRoot } from './current.ts';
import { readOwnerChat } from './owner-chat.ts';
import { Refusal, refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';

export function prepareCommentClosure(
  dir: string,
  project: JsonObject,
  now: number,
  input: {
    comment: number;
    actSha256: string;
    by: string;
    afterSpecs: readonly string[];
    noChange?: boolean;
    replaces?: number;
    reason?: string;
    ownerOptions: Record<string, string>;
  },
): { row: CommentClosure; index: number; replay: boolean } {
  const parsed = closureInputBindings(input, now);

  const rows = asArray(project[fieldName]);
  const existingIndex = rows.findLastIndex(row => isObject(row) && row.comment === input.comment);
  const existing = rows[existingIndex];
  const replay = isObject(existing) && existing.replaces === input.replaces;
  const prior = checkCommentClosures(dir, project, now);
  const existingPath = existingIndex < 0 ? fieldName : `${fieldName}[${existingIndex}]`;
  if (input.replaces === undefined || replay) {
    const problem = prior.findings.find(finding => input.replaces === undefined || finding.path === existingPath);
    if (problem) refuse(problem.code, problem.message);
  } else if (prior.repairable.get(input.comment) !== input.replaces) {
    invalid(existingPath, `--replaces must name the active refused stamped closure for comments[${input.comment}]; run check for its replacement command`);
  }

  const index = replay ? existingIndex : rows.length;
  const path = `${fieldName}[${index}]`;
  const close = closeCommand(dir, input.comment, input.actSha256, input.replaces);
  let relay: JsonObject = {};
  if (input.noChange) {
    let chat: JsonObject | undefined;
    try {
      chat = readOwnerChat(input.ownerOptions, input.by, now, path);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      refuse(COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED, noChangeOwnerMessage(path, error.message, close));
    }
    if (chat) {
      const { at: _writeTime, ...record } = chat;
      relay = { ...record, answers_comment: input.ownerOptions['--answers-comment'] ?? null };
    } else if (input.by !== 'agent' || Object.keys(input.ownerOptions).length !== 0) {
      refuse(COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED, noChangeOwnerMessage(path, 'no-change needs the owner’s attributed reply', close));
    }
  }

  const row = closureRow(input, parsed, relay, replay ? existing : undefined, path, now);
  if (replay) {
    const verifyProblem = checkCommentClosures(dir, project, now, existingIndex, input.noChange === true).findings
      .find(finding => input.replaces === undefined || finding.path === existingPath);
    if (verifyProblem) refuse(verifyProblem.code, verifyProblem.message);
    return { row, index: existingIndex, replay: true };
  }

  const candidate: JsonObject = { ...project, [fieldName]: [...rows, row as unknown as Json] };
  const problem = checkCommentClosures(dir, candidate, now, index, true).findings
    .find(finding => input.replaces === undefined || finding.path === path || finding.path === existingPath);
  if (problem) refuse(problem.code, problem.message);
  const receipt = commentReceipt(project, input.comment);
  const kind = viewedCurrentOutput(receipt && receiptSource(receipt));
  const entry = asArray(project.comments)[input.comment];
  if (kind && isObject(entry) && parsed.length && parsed.every(binding => !binding.path.startsWith(`${outputRoot(kind)}/`))
    && !recordedOutputChanged(dir, project, kind, entry, parsed, now)) {
    const [changed, kept] = closureCommands(close, input.actSha256);
    refuse(outputUnchangedCode, `project.json.${path}: no verified change to the recorded output seen in comments[${input.comment}]. Rebuild and record a change that reaches the output, or relay the owner's reply.\n  ${changed}\n  ${kept}`);
  }

  return { row, index, replay: false };
}
