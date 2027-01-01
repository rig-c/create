/** Parse and normalize the command's changed-file bindings before replay or append. */
import { isDeepStrictEqual as equal } from 'node:util';
import type { JsonObject } from './templates.ts';
import {
  type CommentClosure, type CommentFileBinding, fieldName, hex64, invalid, invalidNoChange, nonblank, parseAfterFlag as parseBinding,
} from './comment-closures-bindings.ts';

export function parseAfterFlag(spec: string): CommentFileBinding {
  if (typeof spec !== 'string') invalid(fieldName, 'expected a string for --after');
  return parseBinding(spec);
}

interface ClosureInput {
  comment: number;
  actSha256: string;
  by: string;
  afterSpecs: readonly string[];
  noChange?: boolean;
  replaces?: number;
  reason?: string;
  ownerOptions: Record<string, string>;
}

export function closureInputBindings(input: ClosureInput, now: number): CommentFileBinding[] {
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) invalid(fieldName, 'invalid closure clock');
  if (!Array.isArray(input.afterSpecs) || (input.noChange !== undefined && typeof input.noChange !== 'boolean')
    || !input.ownerOptions || typeof input.ownerOptions !== 'object' || Array.isArray(input.ownerOptions)) {
    invalid(fieldName, 'invalid closure flags');
  }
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

  const parsed = Array.from(input.afterSpecs, parseAfterFlag).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  for (let i = 1; i < parsed.length; i++) {
    if (parsed[i - 1]!.path === parsed[i]!.path) {
      invalid(fieldName, `duplicate --after path ${parsed[i]!.path}`);
    }
  }
  return parsed;
}

// An exact replay retains the original timestamp and any legacy absence of the scope stamp.
export function closureRow(
  input: ClosureInput, parsed: CommentFileBinding[], relay: JsonObject, existing: JsonObject | undefined,
  path: string, now: number,
): CommentClosure {
  const responseScopeRequired = !input.noChange && (!existing || existing.response_scope_required === true);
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

  if (existing) {
    const { at, ...previous } = existing;
    if (!equal(previous, semantic)) {
      invalid(path, `comments[${input.comment}] already has a different closure`);
    }
    return { ...semantic, at: String(at) };
  }
  return { ...semantic, at: new Date(now).toISOString() };
}
