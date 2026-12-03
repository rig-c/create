/** Relayed words retain their own clock; at remains the writer's clock. */
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Finding } from './check.ts';
import { readVerbatim } from './record-input.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { trackableBoundPaths } from './structure.ts';
import type { JsonObject } from './templates.ts';
import { afterWriteTime } from './write-time.ts';

export const OWNER_CHAT_SOURCE = 'owner chat, relayed';
export const OWNER_CHAT_FLAGS = ['--owner-chat', '--said-at', '--relayed-by'];
export const OWNER_CHAT_USAGE = '--by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>';
export const REOPEN_RESTART_OWNER_CHAT_SINCE = '2026-11-19T00:00:00Z';
const nonblank = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const blankValue = (value: unknown): boolean => value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
const ISO_SAID_AT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;

function ownerWordsField(record: JsonObject, path: string): string {
  if (record.owner_words !== undefined) return 'owner_words';
  if (record.verbatim !== undefined) return 'verbatim';
  if (record.reason !== undefined) return 'reason';
  if (/\brestarts(?:\b|\[)/.test(path)) return 'reason';
  if (/\b(?:signoffs|reopens|amendments)(?:\b|\[)/.test(path)) return 'verbatim';
  return 'owner_words';
}

export function ownerChatFinding(record: JsonObject, path: string, words = record.owner_words ?? record.verbatim): Finding | undefined {
  if (record.source !== OWNER_CHAT_SOURCE && record.said_at === undefined && record.relayed_by === undefined && record.owner_words === undefined) return;
  const problems: string[] = [];
  if (record.source !== OWNER_CHAT_SOURCE) {
    problems.push(`\`source\` must be ${JSON.stringify(OWNER_CHAT_SOURCE)}; record relayed chat with --owner-chat --said-at --relayed-by`);
  }
  if (!nonblank(words)) {
    problems.push(`\`${ownerWordsField(record, path)}\` is missing or blank; pass nonblank owner words with --owner-chat <file>`);
  }
  if (!nonblank(record.by)) {
    problems.push('`by` is missing or blank; a person must be named with --by <owner>');
  } else if (record.by.toLowerCase() === 'agent') {
    problems.push('`by` is agent; a person must be named with --by <owner>');
  }
  if (!nonblank(record.relayed_by)) {
    problems.push('`relayed_by` is missing or blank; name the relaying operator with --relayed-by <operator>');
  }
  const said = record.said_at;
  const saidValid = typeof said === 'string' && ISO_SAID_AT.test(said) && Number.isFinite(Date.parse(said));
  if (!saidValid) {
    problems.push(blankValue(said)
      ? '`said_at` is missing or blank; pass an ISO timestamp with timezone to --said-at <ISO>'
      : `\`said_at\` ${JSON.stringify(said)} is not a valid ISO timestamp with timezone; pass --said-at <ISO>`);
  }
  const atText = String(record.at);
  const atMs = Date.parse(atText);
  const atValid = Number.isFinite(atMs);
  if (!atValid) {
    problems.push(blankValue(record.at)
      ? '`at` is missing or blank; keep the write timestamp `at` on the record'
      : `\`at\` ${JSON.stringify(record.at)} is not a valid timestamp; keep the write timestamp \`at\` on the record`);
  }
  if (saidValid && atValid) {
    const future = afterWriteTime('said_at', said, atText);
    if (future) problems.push(`${future}; pass the time the owner spoke with --said-at, not a later one`);
  }
  const actFields = (['actId', 'act_id'] as const).filter(key => record[key] !== undefined);
  if (actFields.length > 0) {
    problems.push(`${actFields.map(key => `\`${key}\``).join(' and ')} must be absent on relayed owner chat; omit Review act ids`);
  }
  if (problems.length > 0) {
    return { code: 'OWNER_CHAT_INVALID', path, message: `${path}: ${problems.join('. ')}` };
  }
}

/** Reopen and restart need attributed owner authority; only reopen can carry a Review receipt. */
export function ownerChatAuthorityFinding(record: JsonObject, path: string, words: JsonObject[string], viaReview = false): Finding | undefined {
  return ownerChatFinding(record, path, words) ?? (viaReview || record.source === OWNER_CHAT_SOURCE ? undefined : {
    code: 'OWNER_CHAT_REQUIRED', path,
    message: `${path}: missing owner authority; relay the owner's exact words with --by --owner-chat --said-at --relayed-by`,
  });
}

export function readOwnerChat(opts: Record<string,string>, by: string, now: number, path: string, required = false): JsonObject | undefined {
  if (required) {
    const missing = OWNER_CHAT_FLAGS.filter(flag => !nonblank(opts[flag]));
    if (missing.length) refuse('OWNER_CHAT_REQUIRED', `${path}: missing ${missing.join(', ')}; relay the owner's approval with ${OWNER_CHAT_USAGE}`, USAGE_EXIT);
  }
  if (!OWNER_CHAT_FLAGS.some(flag => opts[flag] !== undefined)) return;
  if (OWNER_CHAT_FLAGS.some(flag => !nonblank(opts[flag]))) refuse('OWNER_CHAT_INVALID', `${path}: --owner-chat, --said-at and --relayed-by are required together; supply the words file and explicit owner clock and relay`, USAGE_EXIT);
  if (opts['--from-review'] !== undefined || opts['--verbatim-file'] !== undefined || opts['--source'] !== undefined) refuse('OWNER_CHAT_INVALID', `${path}: owner chat excludes --from-review, --verbatim-file and --source; retain the relayed source`, USAGE_EXIT);
  const record: JsonObject = {by, at:new Date(now).toISOString(), owner_words:readVerbatim(opts['--owner-chat']!),
    said_at:opts['--said-at']!,relayed_by:opts['--relayed-by']!,source:OWNER_CHAT_SOURCE};
  const finding = ownerChatFinding(record,path);
  if (finding) refuse(finding.code,finding.message);
  return record;
}

/** Scope the explicit words file to a writer commit without adding a field to the relay record. */
export function prepareOwnerChatCommit(dir: string, file: string | undefined, chat: JsonObject | undefined): {
  path: string;
  unchanged: () => boolean;
} | undefined {
  if (!file || file === '-' || typeof chat?.owner_words !== 'string') return;
  const root = resolve(dir);
  const canonicalRoot = realpathSync(root);
  const source = isAbsolute(file) ? file : `${process.cwd()}${sep}${file}`;
  const input = resolve(source);
  const local = (path: string): boolean => Boolean(path) && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
  let real: string;
  try { real = realpathSync(source); } catch { return; }
  const rel = relative(canonicalRoot, real);
  if (!local(rel)) return;
  // Accept aliases above the project root (for example /var and /private/var on macOS).
  // Below the root, a different lexical path or any symlink makes this an inline-only relay.
  for (const spelling of new Set([root, canonicalRoot])) {
    const fromRoot = relative(spelling, input);
    if (local(fromRoot) && fromRoot !== rel) return;
  }
  if (!input.endsWith(`${sep}${rel}`)) return;
  const inputRoot = resolve(input.slice(0, -rel.length));
  const path = rel.split(sep).join('/');
  const full = join(canonicalRoot, rel);
  const regular = (): boolean => {
    try {
      if (realpathSync(inputRoot) !== canonicalRoot || !lstatSync(source).isFile()) return false;
      // Inspect the original spelling so a symlink followed by '..' cannot disappear in normalization.
      for (let parent = dirname(source); parent !== dirname(parent); parent = dirname(parent)) {
        const fromRoot = relative(inputRoot, resolve(parent));
        if (local(fromRoot)) {
          if (!lstatSync(parent).isDirectory()) return false;
        } else if (fromRoot && inputRoot !== root && inputRoot !== canonicalRoot && realpathSync(parent) === canonicalRoot) {
          // A second spelling of the root reached through the project itself is a below-root link.
          return false;
        }
      }
      return true;
    } catch { return false; }
  };
  if (!regular() || trackableBoundPaths(dir, [path]).length === 0) return;
  const expected = Buffer.from(chat.owner_words, 'utf8');
  const matches = (): boolean => {
    try { return readFileSync(full).equals(expected); }
    catch { return false; }
  };
  if (!matches()) refuse('PROJECT_COMMIT_FAILED', `${path}: owner chat file changed after reading; restore the relayed words or review the file and retry`);
  return { path, unchanged: () => regular() && matches() };
}
