/** Validation of `project.json.comment_closures[]` and owner-reply rules. */
import { asArray, isObject, type Finding } from './check-context.ts';
import { assertClosureIdentity, checkClosureLink, closureHistory, unambiguousReceipt } from './comment-closure-history.ts';
import { isAgentNoChange, requiresNoChangeOwnerReply } from './comment-closure-reply.ts';
import { closureBindings, fieldName, invalid, invalidCode } from './comment-closures-bindings.ts';
import {
  clock, commentReceipt, diskFileSha256, isRecordedRebuild, markedPartPaths, receiptSource,
  verifiedCommentProjection, viewedCurrentOutput,
} from './comment-closures-evidence.ts';
import { closeCommand, closureCommands } from './comment-closures-moves.ts';
import { outputRoot } from './current.ts';
import { OWNER_CHAT_USAGE, ownerChatAuthorityFinding } from './owner-chat.ts';
import { Refusal, refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

export const unrelatedCode = 'COMMENT_CLOSURE_AFTER_UNRELATED';
export const unattestedCode = 'COMMENT_CLOSURE_RESPONSE_UNATTESTED';
export const outputUnchangedCode = 'COMMENT_CLOSURE_OUTPUT_UNCHANGED';

export const COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED = 'COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED';
export const COMMENT_NO_CHANGE_RELAY = `--answers-comment <act-sha256> ${OWNER_CHAT_USAGE}`;

export function noChangeOwnerMessage(path: string, detail: string, close: string): string {
  return `project.json.${path}: ${detail}; relay the owner's answer with ${close} --no-change --reason '<reason>' ${COMMENT_NO_CHANGE_RELAY}`;
}

export function noChangeOwnerProblem(row: JsonObject, comment: JsonObject): string | undefined {
  if (ownerChatAuthorityFinding(row, 'owner reply', row.owner_words) || String(row.by).trim().toLowerCase() === 'agent') {
    return 'no-change needs the owner’s attributed reply';
  }
  if (!(clock(row.said_at) > clock(comment.at))) return 'the owner must answer after the comment was made';
  if (row.answers_comment !== row.act_sha256) return 'the owner reply must name the same retained comment receipt';
}

export interface CommentClosureCheck {
  findings: Finding[];
  warnings: Finding[];
  closed: Set<number>;
  repairable: Map<number, number>;
}

/**
 * Validate `project.json.comment_closures[]`. Shared by `check` and the `comment --close` writer
 * (AGENTS.md invariant 6). When `verifyingCommentClosure` names a candidate index at write time,
 * every `after` entry in that closure must also match the file bytes currently on disk.
 */
export function checkCommentClosures(
  dir: string,
  project: JsonObject,
  now: number,
  verifyingCommentClosure?: number,
  writingNewClosure = false,
): CommentClosureCheck {
  const findings: Finding[] = [];
  const warnings: Finding[] = [];
  const closed = new Set<number>();
  const repairable = new Map<number, number>();
  const raw = project[fieldName];
  if (raw === undefined) return { findings, warnings, closed, repairable };

  const collect = (path: string, validate: () => void, remedy?: () => string | undefined): void => {
    try { validate(); }
    catch (error) {
      if (!(error instanceof Refusal) || ![invalidCode, unrelatedCode, unattestedCode, COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED].includes(error.code)) throw error;
      const command = remedy?.();
      findings.push({ code: error.code, path, message: command ? `${error.message}\n${command}` : error.message });
    }
  };

  if (!Array.isArray(raw)) {
    collect(fieldName, () => invalid(fieldName, 'expected an array of comment closures'));
    return { findings, warnings, closed, repairable };
  }

  const { latest, previous, superseded } = closureHistory(raw);

  const comments = asArray(project.comments);
  for (const [index, row] of raw.entries()) {
    const path = `${fieldName}[${index}]`;
    let repair: { comment: number; digest: string } | undefined;
    collect(path, () => {
      assertClosureIdentity(row, path, now);
      const entry = comments[row.comment];
      const receipt = commentReceipt(project, row.comment);
      if (!isObject(entry) || !receipt || row.act_sha256 !== receipt.sha256 || !unambiguousReceipt(receipt.bytes)) {
        invalid(path, `comment ${row.comment} and act_sha256 ${row.act_sha256} do not match a verified comments[] entry and its retained act receipt`);
      }
      const prior = previous.get(index);
      checkClosureLink(row, entry, path, raw, prior);
      // Keep the retired identity and link checks. Only the active closure attests evidence.
      if (superseded.has(index)) return;
      if (row.response_scope_required === true && latest.get(row.comment) === index && index !== verifyingCommentClosure) {
        repair = { comment: row.comment, digest: row.act_sha256 };
      }
      const after = closureBindings(row, path);
      const writing = writingNewClosure && verifyingCommentClosure === index;
      if (writing && !verifiedCommentProjection(entry, receipt)) {
        invalid(path, `comments[${row.comment}] differs from its retained Review act; restore the bound comment and its retained act`);
      }
      const sawByPath = new Map(asArray(entry.saw).filter(isObject)
        .filter(item => typeof item.path === 'string' && typeof item.sha256 === 'string')
        .map(item => [String(item.path), String(item.sha256)]));
      const candidate = isObject(entry.subject) && entry.subject.kind === 'candidate';
      const source = after.length === 0 ? undefined : receiptSource(receipt);
      const marked = markedPartPaths(entry, source, sawByPath);
      const kind = marked ? undefined : viewedCurrentOutput(source);
      const closureAt = clock(row.at);
      const legacyWarnings: Finding[] = [];
      if (row.no_change === true && !(isAgentNoChange(row) && !requiresNoChangeOwnerReply(entry))) {
        const detail = noChangeOwnerProblem(row, entry);
        if (detail) {
          const code = COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED;
          const message = noChangeOwnerMessage(path, detail, closeCommand(dir, row.comment, row.act_sha256, prior));
          // An earlier agent-only closure that needs a reply still warns unless it replaced a stamped closure.
          if (writing || prior !== undefined || !isAgentNoChange(row)) refuse(code, message);
          legacyWarnings.push({ code, path, message });
        }
      }
      for (const [bindingIndex, binding] of after.entries()) {
        const beforeSha = sawByPath.get(binding.path);
        if (beforeSha !== undefined && binding.sha256 === beforeSha) {
          invalid(path, `${binding.path} still carries its unchanged saw sha256 ${beforeSha.slice(0, 12)}; bind the content hashes after the change`);
        }
        if (verifyingCommentClosure === index) {
          const actual = diskFileSha256(dir, binding.path);
          if (actual === undefined) {
            invalid(path, `${binding.path} is missing or is not a regular project-relative file`);
          }
          if (actual !== binding.sha256) {
            invalid(path, `${binding.path} hashes to ${actual.slice(0, 12)} on disk, not ${binding.sha256.slice(0, 12)}`);
          }
        }
        // Candidate paths are relative to their published package, not the project.
        const inOutput = kind !== undefined && binding.path.startsWith(`${outputRoot(kind)}/`);
        // Only the write can check the rebuild's inventory. A later record may replace it.
        const rebuilt = inOutput && (!writing || isRecordedRebuild(project, kind, binding, clock(entry.at), closureAt));
        const shown = !candidate && beforeSha !== undefined
          && binding.path !== 'project.json' && binding.path !== 'review-live.json'
          && (!marked || marked.has(binding.path));
        if (shown || rebuilt) continue;
        const bindingPath = `${path}.after[${bindingIndex}]`;
        const unattested = binding.path.startsWith('evidence/comments/');
        const code = unattested ? unattestedCode : unrelatedCode;
        const detail = unattested ? 'has only an evidence/comments/ path as closure evidence for' : 'is unrelated to';
        const message = `project.json.${bindingPath}: ${binding.path} ${detail} comments[${row.comment}]; bind a changed file shown in its view or from a later recorded rebuild of the same output, or relay the owner's answer before closing without a change`;
        if (writing || row.response_scope_required === true) refuse(code, message);
        legacyWarnings.push({ code, path: bindingPath,
          message: `project.json.${bindingPath}: an earlier release recorded ${binding.path} as closure evidence for comments[${row.comment}]. Nothing needs doing.` });
      }
      warnings.push(...legacyWarnings);
      if (latest.get(row.comment) === index) closed.add(row.comment);
    }, () => {
      if (!repair) return;
      repairable.set(repair.comment, index);
      const [changed, kept] = closureCommands(closeCommand(dir, repair.comment, repair.digest, index), repair.digest);
      return `Replace project.json.${path} with one of:\n  ${changed}\n  ${kept}`;
    });
  }
  return { findings, warnings, closed, repairable };
}
