import { resolve } from 'node:path';
import { readFileSync } from './check-reads.ts';
import { COMMENT_NO_CHANGE_RELAY } from './comment-closures.ts';
import { OWNER_CHAT_FLAGS } from './owner-chat.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';

const CLOSE_USAGE = 'rig-create comment --close <index> [<dir>] --act-sha256 <sha256> [--replaces <closure-index>]';
export const CHANGED_FILES_USAGE = `${CLOSE_USAGE} --after <path>=<sha256>... [--reason <text> | --reason-file <file>] [--by agent] [--json]`;
export const NO_CHANGE_USAGE = `${CLOSE_USAGE} --no-change (--reason <text> | --reason-file <file>) [${COMMENT_NO_CHANGE_RELAY}] [--json]`;

export function commentUsage(): never {
  return refuse('COMMENT_OPTION_INVALID', 'project.json.comments: usage: rig-create comment --from-review <actId> [<dir>] [--config <path>] [--json]', USAGE_EXIT);
}

function readReasonFile(path: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
  } catch {
    refuse('COMMENT_CLOSURE_INVALID', `project.json.comment_closures: --reason-file ${path} must be readable UTF-8`);
  }
}

export function parseCloseCommentArgs(args: string[]) {
  let closeRaw: string | undefined;
  let actSha256: string | undefined;
  let replaces: number | undefined;
  let by: string | undefined;
  let reason: string | undefined;
  let reasonFile: string | undefined;
  let json = false;
  let noChange = false;
  const afterSpecs: string[] = [];
  const ownerOptions: Record<string, string> = {};
  const positional: string[] = [];
  const usage = (): never => refuse(
    'COMMENT_OPTION_INVALID',
    `project.json.comment_closures: usage: ${CHANGED_FILES_USAGE} or ${NO_CHANGE_USAGE}`,
    USAGE_EXIT,
  );
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--json') { if (json) usage(); json = true; }
    else if (arg === '--close') { if (closeRaw !== undefined) usage(); closeRaw = args[++i]; if (!closeRaw || closeRaw.startsWith('--')) usage(); }
    else if (arg === '--act-sha256') { if (actSha256 !== undefined) usage(); actSha256 = args[++i]; if (!actSha256 || actSha256.startsWith('-')) usage(); }
    else if (arg === '--replaces') {
      const value = args[++i];
      if (replaces !== undefined || !value || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) usage();
      replaces = Number(value);
    }
    else if (arg === '--after') { const val = args[++i]; if (!val || val.startsWith('-')) usage(); afterSpecs.push(val); }
    else if (arg === '--no-change') { if (noChange) usage(); noChange = true; }
    else if (arg === '--by') { if (by !== undefined) usage(); by = args[++i]; if (!by || by.startsWith('-')) usage(); }
    else if (arg === '--answers-comment' || OWNER_CHAT_FLAGS.includes(arg)) {
      const value = args[++i];
      if (arg in ownerOptions || value === undefined || value.startsWith('--')) usage();
      ownerOptions[arg] = value!;
    }
    else if (arg === '--reason') { if (reason !== undefined || reasonFile !== undefined) usage(); reason = args[++i]; if (reason === undefined) usage(); }
    else if (arg === '--reason-file') { if (reason !== undefined || reasonFile !== undefined) usage(); reasonFile = args[++i]; if (!reasonFile || reasonFile.startsWith('-')) usage(); }
    else if (arg === '--from-review' || arg === '--config' || arg.startsWith('-')) usage();
    else positional.push(arg);
  }
  if (closeRaw === undefined || positional.length > 1) usage();
  const commentIndex = /^\d+$/.test(closeRaw!) ? Number(closeRaw!) : -1;
  const resolvedReason = reasonFile !== undefined ? readReasonFile(reasonFile) : reason;
  const root = resolve(positional[0] ?? process.cwd());
  return { root, json, input: {
    comment: commentIndex,
    actSha256: actSha256 ?? '',
    by: by ?? 'agent',
    afterSpecs,
    noChange,
    ownerOptions,
    ...(replaces === undefined ? {} : { replaces }),
    ...(resolvedReason === undefined ? {} : { reason: resolvedReason }),
  } };
}

export function parseCommentArgs(args: string[]) {
  let actId: string | undefined;
  let config: string | undefined;
  let candidateJob: string | undefined;
  let json = false;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--json') { if (json) commentUsage(); json = true; }
    else if (arg === '--from-review') { if (actId !== undefined) commentUsage(); actId = args[++i]; if (!actId || actId.startsWith('-')) commentUsage(); }
    else if (arg === '--config') { if (config !== undefined) commentUsage(); config = args[++i]; if (!config || config.startsWith('-')) commentUsage(); }
    else if (arg === '--candidate-job') { if (candidateJob !== undefined) commentUsage(); candidateJob = args[++i]; if (!candidateJob || candidateJob.startsWith('-')) commentUsage(); }
    else if (arg.startsWith('-')) commentUsage();
    else positional.push(arg);
  }
  if (actId === undefined || positional.length > 1) return commentUsage();
  const root = resolve(positional[0] ?? process.cwd());
  return { actId, config, candidateJob, json, root };
}
