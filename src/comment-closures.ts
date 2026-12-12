/**
 * Current-output comment status, `next` moves, and `comment_closures[]` (#1064).
 *
 * Why `(comment, act_sha256)` is the comment identifier:
 * - `comments[i]` is re-derived byte-for-byte from its immutable `rig-review/act@10` receipt
 *   (`commentEntryFinding`), so it carries no synthetic `id` field inside `comments[i]`,
 *   and `actId` alone is scoped to a Review `jobId` rather than globally unique or indexed.
 * - Binding `comment` (the 0-based `comments[]` index) together with `act_sha256` (the 64-hex
 *   SHA-256 of the retained `review_acts[]` comment receipt bytes) names the exact `comments[N]`
 *   slot shown in `next` ("Read comment N and act on it") while cryptographically pinning the
 *   full act (`jobId`, `actId`, `saw[]`, words and pins).
 */
import { join, posix } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { candidateHostBinding } from './candidate-host.ts';
import { CANDIDATE_PROOF_FILE, type CandidateProof } from './candidate-proof.ts';
import { candidateBatchPaths, candidateOptionKey, CANDIDATE_STORAGE_PATH, readCandidateBatchIdentity } from './candidate-storage.ts';
import { existsSync, lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { asArray, collectItems, isObject, type Finding } from './check.ts';
import { optionFile } from './choices.ts';
import { commentEntryFinding } from './comment-record.ts';
import { isCurrentProject, outputRoot, sha256 } from './current.ts';
import { intakeItem, INTAKE_QUESTION } from './intake.ts';
import { jobHash, privateJson, type CurrentPublicationOutput } from './job-outbox.ts';
import { matchesOwnerChatQuote, OWNER_CHAT_USAGE, ownerChatAuthorityFinding, readOwnerChat } from './owner-chat.ts';
import { Refusal, refuse } from './refusal.ts';
import { decodeReviewAct, reviewActBy } from './review-act.ts';
import { shellWord } from './shell-word.ts';
import { PAUSED_STAGE } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';

const fieldName = 'comment_closures';
const invalidCode = 'COMMENT_CLOSURE_INVALID';
const unrelatedCode = 'COMMENT_CLOSURE_AFTER_UNRELATED';
const unattestedCode = 'COMMENT_CLOSURE_RESPONSE_UNATTESTED';
const outputUnchangedCode = 'COMMENT_CLOSURE_OUTPUT_UNCHANGED';
const COMMENT_OTHER_GUIDANCE = "If the comment asks for a change, relay the owner's words as the Other answer for that question";
export const COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED = 'COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED';
export const COMMENT_NO_CHANGE_RELAY = `--answers-comment <act-sha256> ${OWNER_CHAT_USAGE}`;

export type CommentStatus = 'current' | 'earlier';

export interface CommentFileBinding {
  readonly path: string;
  readonly sha256: string;
}

export interface CommentClosure {
  readonly comment: number;
  readonly act_sha256: string;
  readonly by: string;
  readonly at: string;
  readonly after: CommentFileBinding[];
  readonly response_scope_required?: true;
  readonly replaces?: number;
  readonly no_change?: true;
  readonly reason?: string;
}

export interface NextComment {
  subject?: JsonObject;
  readonly comment: number;
  readonly act_sha256: string | null;
  readonly source: Json;
  readonly at: Json;
  readonly by: Json;
  readonly status: CommentStatus;
  readonly closed: boolean;
  readonly saw: CommentFileBinding[];
  readonly comments: Json[];
}

const hex64 = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const nonblank = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const literalPath = (path: unknown): path is string => typeof path === 'string' && path.length > 0
  && !path.startsWith('/') && !path.includes('\\') && !path.includes(':')
  && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');

function clock(value: unknown): number {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    ? Date.parse(value) : NaN;
}

function regularProjectFile(dir: string, rel: string): string | undefined {
  if (!literalPath(rel)) return undefined;
  try {
    const file = join(dir, rel);
    if (!existsSync(file)) return undefined;
    if (realpathSync(file) !== join(realpathSync(dir), rel) || !lstatSync(file).isFile()) return undefined;
    return file;
  } catch { return undefined; }
}

function diskFileSha256(dir: string, rel: string): string | undefined {
  const file = regularProjectFile(dir, rel);
  if (!file) return undefined;
  try { return sha256(readFileSync(file)); }
  catch { return undefined; }
}

function readSawBindings(entry: JsonObject): CommentFileBinding[] | undefined {
  if (!Array.isArray(entry.saw) || entry.saw.length === 0) return undefined;
  const rows: CommentFileBinding[] = [];
  for (const row of entry.saw) {
    if (!isObject(row) || !literalPath(row.path) || !hex64(row.sha256)) return undefined;
    rows.push({ path: row.path, sha256: row.sha256 });
  }
  return rows;
}

/** Match the attested receipt and the original job before interpreting package-relative paths. */
function candidateCommentBase(dir: string, subject: JsonObject, source: Json | undefined): string | undefined {
  const { set_sha256, ask_id, option_id, receipt_sha256 } = subject;
  if (!hex64(set_sha256) || !hex64(receipt_sha256) || typeof ask_id !== 'string'
    || typeof option_id !== 'string' || typeof source !== 'string') return undefined;
  try {
    const storage = join(realpathSync(dir), CANDIDATE_STORAGE_PATH);
    for (const path of candidateBatchPaths(storage)) {
      if (!lstatSync(join(path, 'ready.json'), { throwIfNoEntry: false })?.isFile()) continue;
      const batch = readCandidateBatchIdentity(storage, path);
      if (batch?.setSha256 !== set_sha256) continue;
      const row = join(path, candidateOptionKey(ask_id, option_id));
      const pkg = join(row, 'package');
      if (!lstatSync(pkg, { throwIfNoEntry: false })?.isDirectory() || realpathSync(pkg) !== pkg) continue;
      const host = candidateHostBinding(row);
      if (typeof host?.jobId !== 'string' || !source.startsWith(`review act ${host.jobId}/`)) continue;
      const { selector } = privateJson(join(row, CANDIDATE_PROOF_FILE)) as CandidateProof;
      if (selector.kind === 'candidate' && selector.setSha256 === set_sha256
        && selector.askId === ask_id && selector.optionId === option_id && selector.receipt.sha256 === receipt_sha256
        && diskFileSha256(pkg, selector.receipt.path) === receipt_sha256) return pkg;
    }
  } catch { /* An absent or invalid candidate package is earlier. */ }
  return undefined;
}

/**
 * Compute status `current` / `earlier` for one `comments[]` entry against the files now on disk
 * (docs/CURRENT-DATA.md §302-308). Never throws and never raises a refusal.
 */
export function commentStatus(dir: string, entry: JsonObject): CommentStatus {
  const saw = readSawBindings(entry);
  if (!saw) return 'earlier';
  const subject = entry.subject;
  const base = isObject(subject) && subject.kind === 'candidate' ? candidateCommentBase(dir, subject, entry.source) : dir;
  return base && saw.every(row => diskFileSha256(base, row.path) === row.sha256) ? 'current' : 'earlier';
}

/**
 * Current-output comment status and moves apply only to current projects and unnumbered projects.
 * Numbered legacy projects without `current` stay on the numbered path.
 */
export function usesCurrentComments(project: JsonObject): boolean {
  if (isCurrentProject(project)) return true;
  return ![project.drafts, project.versions, project.scenes].some(entries => asArray(entries).length > 0);
}

function commentReceipt(project: JsonObject, index: number): JsonObject | undefined {
  const matches = asArray(project.review_acts).filter((row): row is JsonObject => isObject(row)
    && row.kind === 'comments' && row.comment === index && hex64(row.sha256)
    && typeof row.bytes === 'string' && jobHash(row.bytes) === row.sha256);
  return matches.length === 1 ? matches[0] : undefined;
}

function receiptSource(receipt: JsonObject): JsonObject | undefined {
  try {
    const { source } = JSON.parse(String(receipt.bytes)) as JsonObject;
    if (isObject(source)) return source;
  } catch { /* The ledger reports malformed receipt bytes. */ }
}

function verifiedCommentProjection(entry: JsonObject, receipt: JsonObject): boolean {
  try {
    const act = decodeReviewAct(String(receipt.bytes), 'comments');
    return receipt.jobId === act.jobId && receipt.actId === act.actId
      && commentEntryFinding(entry, act, reviewActBy(act)) === null;
  } catch { return false; }
}

function viewedCurrentOutput(source: JsonObject | undefined): CurrentPublicationOutput | undefined {
  const selector = source?.selector;
  if (!isObject(selector) || selector.kind !== 'current') return;
  const output = selector.output;
  if (output === 'parts' || output === 'rig' || output === 'direction') return output;
}

/** An act consisting only of Parts marks covers their named layers, not the whole Parts inventory. */
function markedPartPaths(
  entry: JsonObject, source: JsonObject | undefined, sawByPath: ReadonlyMap<string, string>,
): Set<string> | undefined {
  const rows = asArray(entry.comments);
  const anchors = rows.map(row => isObject(row) && isObject(row.anchor) ? row.anchor : undefined);
  if (!anchors.length || !anchors.every(anchor => anchor && Array.isArray(anchor.parts))) return;
  const paths = new Set<string>();
  const parts = source?.parts;
  if (!isObject(parts) || !isObject(parts.manifest) || !literalPath(parts.manifest.path)) return paths;
  const base = posix.dirname(parts.manifest.path);
  for (const anchor of anchors) {
    for (const part of asArray(anchor?.parts)) {
      if (!isObject(part) || typeof part.name !== 'string') continue;
      const path = posix.join(base, 'parts', `${part.name}.png`);
      if (hex64(part.imageHash) && sawByPath.get(path) === part.imageHash) paths.add(path);
    }
  }
  return paths;
}

function isRecordedRebuild(
  project: JsonObject, kind: CurrentPublicationOutput, binding: CommentFileBinding, after: number, through: number,
): boolean {
  if (!isObject(project.current)) return false;
  const output = project.current[kind];
  if (!isObject(output) || !(clock(output.at) > after && clock(output.at) <= through)) return false;
  return asArray(output.files).some(file => isObject(file) && file.path === binding.path && file.sha256 === binding.sha256);
}

function containsBinding(rows: Json | undefined, binding: CommentFileBinding): boolean {
  return asArray(rows).some(row => isObject(row) && row.path === binding.path && row.sha256 === binding.sha256);
}

// Compare a viewed artifact, excluding producer receipts and reports which can
// change solely because of the input digest or build metadata.
function comparableArtifact(kind: CurrentPublicationOutput, path: string): boolean {
  const root = outputRoot(kind);
  // Direction publishes scene.json as a viewed artifact when it drives the idle camera.
  return path.startsWith(`${root}/`)
    && (/(?:\.(?:png|atlas)|\/(?:skeleton\.model|parts)\.json)$/.test(path)
      || (kind === 'direction' && path === `${root}/scene.json`));
}

function recordedOutputChanged(
  dir: string, project: JsonObject, kind: CurrentPublicationOutput, entry: JsonObject,
  after: readonly CommentFileBinding[], now: number,
): boolean {
  const node = isObject(project.current) ? project.current[kind] : undefined;
  if (!isObject(node) || !(clock(entry.at) < clock(node.at) && clock(node.at) <= now)
    || !after.every(binding => containsBinding(node.built_from, binding))) return false;

  const files = new Map(asArray(node.files).filter(isObject).map(file => [file.path, file.sha256]));
  return (readSawBindings(entry) ?? []).some(before => {
    if (!comparableArtifact(kind, before.path)) return false;
    const hash = files.get(before.path);
    return hex64(hash) && hash !== before.sha256 && diskFileSha256(dir, before.path) === hash;
  });
}

function invalid(path: string, detail: string): never {
  refuse(invalidCode, `project.json.${path}: ${detail}; use rig-create comment --close <index> --act-sha256 <sha256> --after <path>=<sha256> with the comment receipt hash and the changed file hashes`);
}

function invalidNoChange(path: string, detail: string): never {
  refuse(invalidCode, `project.json.${path}: ${detail}; use --no-change with a nonblank --reason or --reason-file and omit --after, or use --after for changed files and omit --no-change`);
}

function closeCommand(dir: string, comment: number, digest: string, replaces?: number, quote = shellWord): string {
  return `rig-create comment --close ${comment} ${quote(dir)} --act-sha256 ${digest}${replaces === undefined ? '' : ` --replaces ${replaces}`}`;
}

function closureCommands(command: string, digest: string): [string, string] {
  return [
    `${command} --after '<path>=<sha256>'`,
    `${command} --no-change --reason '<reason>' --answers-comment ${digest} --by '<owner>' --owner-chat '<file>' --said-at '<ISO>' --relayed-by '<operator>'`,
  ];
}

function noChangeOwnerMessage(path: string, detail: string, close: string): string {
  return `project.json.${path}: ${detail}; relay the owner's answer with ${close} --no-change --reason '<reason>' ${COMMENT_NO_CHANGE_RELAY}`;
}

const ownerReplyFields = ['answers_comment', 'owner_words', 'said_at', 'relayed_by', 'source'];

function requiresNoChangeOwnerReply(entry: JsonObject): boolean {
  // A Review pin is meaningful even without a carrier or explicit correction.
  // A correction in anchor.context also makes the anchor non-empty.
  return asArray(entry.carriers).length > 0 || asArray(entry.comments).some(row =>
    isObject(row) && isObject(row.anchor) && Object.keys(row.anchor).length > 0);
}

function isAgentNoChange(row: JsonObject): boolean {
  return row.no_change === true && row.by === 'agent' && ownerReplyFields.every(key => !(key in row));
}

/** Text for active agent closures, resolved from the same rows the acceptance references. */
export function agentCommentClosureLines(project: JsonObject): string[] {
  const closures = asArray(project.comment_closures).filter(isObject);
  const superseded = new Set(closures.map(row => row.replaces));
  return asArray(project.comment_closures).flatMap((row, index) => {
    if (!isObject(row) || !isAgentNoChange(row) || superseded.has(index) || typeof row.comment !== 'number') return [];
    const entry = asArray(project.comments)[row.comment];
    if (!isObject(entry) || requiresNoChangeOwnerReply(entry)) return [];
    const words = asArray(entry.comments).filter(isObject)
      .flatMap(comment => typeof comment.text === 'string' ? [JSON.stringify(comment.text)] : []);
    return [`  comments[${row.comment}] closed by agent: ${words.join(', ')} — ${String(row.reason)}`];
  });
}

function noChangeOwnerProblem(row: JsonObject, comment: JsonObject): string | undefined {
  if (ownerChatAuthorityFinding(row, 'owner reply', row.owner_words) || String(row.by).trim().toLowerCase() === 'agent') {
    return 'no-change needs the owner’s attributed reply';
  }
  if (!(clock(row.said_at) > clock(comment.at))) return 'the owner must answer after the comment was made';
  if (row.answers_comment !== row.act_sha256) return 'the owner reply must name the same retained comment receipt';
}

function closureBindings(row: JsonObject, path: string): CommentFileBinding[] {
  if (row.no_change === undefined) return parseAfterArray(row.after, path);
  if (row.no_change !== true || !Array.isArray(row.after) || row.after.length !== 0 || !nonblank(row.reason)) {
    invalidNoChange(path, 'a no-change closure requires no_change: true, after: [] and a nonblank reason');
  }
  return [];
}

function parseAfterArray(value: unknown, path: string): CommentFileBinding[] {
  if (!Array.isArray(value) || value.length === 0) {
    invalid(path, 'after must be a non-empty array of { path, sha256 } bindings for the files changed in response');
  }
  const out: CommentFileBinding[] = [];
  let previous = '';
  for (const [index, entry] of value.entries()) {
    const itemPath = `${path}.after[${index}]`;
    if (!isObject(entry) || Object.keys(entry).length !== 2 || !literalPath(entry.path) || !hex64(entry.sha256)) {
      invalid(itemPath, 'expected { path, sha256 } with a literal project-relative path and a 64-hex sha256');
    }
    if (!(previous < entry.path)) {
      invalid(itemPath, 'after bindings must sort by path with no duplicate');
    }
    previous = entry.path;
    out.push({ path: entry.path, sha256: entry.sha256 });
  }
  return out;
}

function replacesClosure(row: JsonObject, raw: Json | undefined, previous: number | undefined): boolean {
  return previous !== undefined && row.replaces === previous
    && isObject(raw) && raw.response_scope_required === true && raw.no_change === undefined
    && row.act_sha256 === raw.act_sha256 && clock(row.at) >= clock(raw.at);
}

interface CommentClosureCheck {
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

  const latest = new Map<number, number>();
  const previous = new Map<number, number>();
  const superseded = new Set<number>();
  for (const [index, row] of raw.entries()) {
    if (!isObject(row) || typeof row.comment !== 'number' || !Number.isSafeInteger(row.comment)) continue;
    const prior = latest.get(row.comment);
    if (prior !== undefined) {
      previous.set(index, prior);
      if (replacesClosure(row, raw[prior], prior)) superseded.add(prior);
    }
    latest.set(row.comment, index);
  }

  const comments = asArray(project.comments);
  for (const [index, row] of raw.entries()) {
    const path = `${fieldName}[${index}]`;
    let repair: { comment: number; digest: string } | undefined;
    collect(path, () => {
      if (!isObject(row)) invalid(path, 'expected a closure object');
      const allowed = new Set(['comment', 'act_sha256', 'by', 'at', 'after', 'reason', 'no_change', 'response_scope_required', 'replaces', ...ownerReplyFields]);
      if (Object.keys(row).some(key => !allowed.has(key))
        || typeof row.comment !== 'number' || !Number.isSafeInteger(row.comment) || row.comment < 0
        || !hex64(row.act_sha256) || !(clock(row.at) <= now)
        || ('response_scope_required' in row && (row.response_scope_required !== true || row.no_change !== undefined))
        || (row.no_change === undefined && (row.by !== 'agent' || ownerReplyFields.some(key => key in row)))
        || (row.no_change === undefined && row.reason !== undefined && !nonblank(row.reason))) {
        invalid(path, 'invalid closure identity, actor, reason or clock');
      }
      const entry = comments[row.comment];
      const receipt = commentReceipt(project, row.comment);
      if (!isObject(entry) || !receipt || row.act_sha256 !== receipt.sha256) {
        invalid(path, `comment ${row.comment} and act_sha256 ${row.act_sha256} do not match a verified comments[] entry and its retained act receipt`);
      }
      if (!(clock(entry.at) <= clock(row.at))) {
        invalid(path, 'closure must not predate its source comment');
      }
      const prior = previous.get(index);
      if ((prior !== undefined || 'replaces' in row) && !replacesClosure(row, prior === undefined ? undefined : raw[prior], prior)) {
        invalid(path, `comments[${row.comment}] already has a closure or the replacement does not name its preceding stamped closure`);
      }
      if (prior !== undefined && row.no_change === undefined && row.response_scope_required !== true) {
        invalid(path, 'a changed-file replacement must carry response_scope_required: true');
      }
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
          if (writing || prior !== undefined || row.by !== 'agent' || ownerReplyFields.some(key => key in row)) refuse(code, message);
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

export function parseAfterFlag(spec: string): CommentFileBinding {
  const eq = spec.lastIndexOf('=');
  if (eq <= 0 || eq === spec.length - 1) {
    invalid(fieldName, `expected <path>=<sha256> for --after, got ${JSON.stringify(spec)}`);
  }
  const path = spec.slice(0, eq);
  const hash = spec.slice(eq + 1);
  if (!literalPath(path) || !hex64(hash)) {
    invalid(fieldName, `--after ${JSON.stringify(spec)} must name a literal project-relative path and a 64-hex sha256`);
  }
  return { path, sha256: hash };
}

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
  if (!input.noChange && input.by !== 'agent') invalid(fieldName, 'name the agent with --by agent');
  if (!input.noChange && Object.keys(input.ownerOptions).length) invalid(fieldName, 'owner reply flags are for --no-change');
  if (!Number.isSafeInteger(input.comment) || input.comment < 0 || !hex64(input.actSha256)) {
    invalid(fieldName, 'supply a non-negative comment index and a 64-hex --act-sha256');
  }
  if (input.noChange && input.afterSpecs.length !== 0) {
    invalidNoChange(fieldName, '--no-change cannot be combined with --after');
  }
  if (input.noChange && !nonblank(input.reason)) invalidNoChange(fieldName, 'a no-change closure needs a nonblank reason');
  if (!input.noChange && input.reason !== undefined && !nonblank(input.reason)) {
    invalid(fieldName, 'closure reason must not be blank');
  }
  if (!input.noChange && input.afterSpecs.length === 0) {
    invalid(fieldName, 'supply at least one --after <path>=<sha256> binding for the files changed in response');
  }

  const parsed = input.afterSpecs.map(parseAfterFlag).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  for (let i = 1; i < parsed.length; i++) {
    if (parsed[i - 1]!.path === parsed[i]!.path) {
      invalid(fieldName, `duplicate --after path ${parsed[i]!.path}`);
    }
  }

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

  const responseScopeRequired = !input.noChange && (!replay || existing.response_scope_required === true);
  const semantic = {
    comment: input.comment,
    act_sha256: input.actSha256,
    by: input.by,
    ...relay,
    after: parsed,
    ...(input.replaces === undefined ? {} : { replaces: input.replaces }),
    ...(responseScopeRequired ? { response_scope_required: true as const } : {}),
    ...(input.noChange ? { no_change: true as const } : {}),
    ...(input.reason === undefined ? {} : { reason: input.reason }),
  };

  if (replay) {
    const { at, ...previous } = existing;
    if (!equal(previous, semantic)) {
      invalid(`${fieldName}[${existingIndex}]`, `comments[${input.comment}] already has a different closure`);
    }
    const verifyProblem = checkCommentClosures(dir, project, now, existingIndex, input.noChange === true).findings
      .find(finding => input.replaces === undefined || finding.path === existingPath);
    if (verifyProblem) refuse(verifyProblem.code, verifyProblem.message);
    return { row: { ...semantic, at: String(at) }, index: existingIndex, replay: true };
  }

  const row: CommentClosure = { ...semantic, at: new Date(now).toISOString() };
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

interface OptionSetCommentGuidance {
  readonly replyOptional: boolean;
  readonly relayedOther: boolean;
  readonly relay?: CommentFileBinding & { readonly questionId: string };
}

// Shared by the open warning and next without adding fields to the comment view.
const optionSetCommentGuidance = new WeakMap<NextComment, OptionSetCommentGuidance>();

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

export interface CommentActMove {
  readonly role: 'agent';
  readonly field: string;
  readonly awaits: string;
  readonly command: string;
  readonly act: string;
}

function commentCloseMoves(
  dir: string, view: NextComment, quote: (value: string) => string, replaces?: number, replyOptional = false,
): CommentActMove[] {
  if (view.closed || view.act_sha256 === null) return [];
  if (view.status === 'earlier' && view.subject?.kind === 'candidate') return [];
  const optionSet = optionSetCommentGuidance.get(view);
  const canKeepAsAgent = optionSet?.replyOptional ?? replyOptional;
  const field = `comments[${view.comment}]`;
  const close = closeCommand(dir, view.comment, view.act_sha256, replaces, quote);
  const [changed, kept] = closureCommands(close, view.act_sha256);
  const move = { role: 'agent' as const, field, awaits: field };
  const output = optionSet ? 'displayed options' : 'output';
  const reason = optionSet ? 'why the displayed options were kept' : 'why the output was kept';
  const keep = {
    ...move,
    command: canKeepAsAgent ? `${close} --no-change --reason '<reason>'` : kept,
    act: canKeepAsAgent
      ? `If the comment asks for no change, record ${reason}. An owner reply can be added with ${COMMENT_NO_CHANGE_RELAY}.`
      : `If the owner answers comment ${view.comment} (project.json.${field}) and asks to keep the ${output}, relay their exact reply to close it. For --reason, write a brief explanation of ${reason}, based on that reply. Put the exact reply in the --owner-chat file.`,
  };
  if (optionSet) {
    if (optionSet.relay) {
      const { questionId, path, sha256 } = optionSet.relay;
      const answer = `rig-create interview-answer ${quote(questionId)} ${quote(dir)} --set ${quote(path)} --sha256 ${quote(sha256)} --pick ${quote(`${questionId}=other`)} --other ${quote(`${questionId}=<words file>`)} --by '<owner>' --owner-chat '<words file>' --said-at '<ISO>' --relayed-by '<operator>'`;
      return [{ ...keep, act: `${keep.act} ${COMMENT_OTHER_GUIDANCE}. Use the same file of exact words for --other and --owner-chat. Then run next for this project's redraft. After the redraft, use the keep command above and explain in --reason that the owner's words went to Other.\n${answer}` }];
    }
    const followUp = optionSet.relayedOther
      ? "An Other answer is already recorded for this option set. Follow next for any remaining redraft, then use the keep command above. If that answer carried this comment, explain in --reason that the owner's words went to Other."
      : 'Use the current interview guidance in next for any change the comment requests.';
    return [{ ...keep, act: `${keep.act} ${followUp}` }];
  }
  // Candidate saw paths identify files inside the published package. Changed
  // closures require project-relative evidence from the viewed output.
  if (view.subject?.kind === 'candidate') {
    return [{
      ...keep,
      act: `${keep.act} ${COMMENT_OTHER_GUIDANCE} with rig-create interview-answer <question> … --pick '<question>=other' --other …, then run next for the redraft. Answering retires this candidate and marks this comment earlier.`,
    }];
  }

  const action = view.status === 'earlier'
    ? `Check the current output against comment ${view.comment} (project.json.${field}).`
    : `Read comment ${view.comment} and act on it (project.json.${field}).`;
  const after = "For --after, use a changed project-relative file from the comment's saw list with its current SHA-256, or a file and SHA-256 bound by a later recorded rebuild of the same output. Omit project.json and review-live.json. For a Parts mark-only comment, use the marked layer files from saw. Repeat --after for each file.";
  const physics = ' For a request to change physics motion, tune inertia, strength, damping, mass, wind, gravity or mix on the affected physics constraints in the rig config.';
  return [{
    ...move,
    command: changed,
    act: `${action} ${after}${physics}`,
  }, keep];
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
    ? commentCloseMoves(dir, view, shellWord, repairable.get(view.comment)) : []);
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
    return commentCloseMoves(dir, view, quote, checked.repairable.get(view.comment), isObject(entry) && !requiresNoChangeOwnerReply(entry));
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
