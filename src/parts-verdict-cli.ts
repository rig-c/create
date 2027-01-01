import { isAbsolute, posix } from 'node:path';
import { PARTS_COMMENTS_VERDICT_SCHEMA, parseCommentsPartsVerdict } from '@rig-c/review/job-host';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

const hasInvalidIdentityCharacter = (value: string): boolean => value.includes('\0') || /[\uD800-\uDFFF]/u.test(value);
const identity = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && !hasInvalidIdentityCharacter(value);

export const isPartsObject = (value: unknown): value is JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value);
export const isPartsSha256 = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const failPartsReceipt = (code: string, detail: string): never => refuse(code, `project.json.review_acts: ${detail}; numbered parts verdicts are historical — restore the retained parts-verdict receipt and response, or record current parts with rig-create record parts and relay any owner chat sign-off`);

/** Decode retained Review CLI stdout without consulting Review's private saved verdict. */
export function decodePartsRead(bytes: Buffer): JsonObject {
  let value: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    value = JSON.parse(text);
    checkNoDuplicateKeys(text);
  } catch { return failPartsReceipt('PARTS_REVIEW_CLI_INVALID', 'CLI stdout must be a UTF-8 JSON object'); }
  if (isPartsObject(value) && value.schema === PARTS_COMMENTS_VERDICT_SCHEMA) {
    try { return parseCommentsPartsVerdict(value) as unknown as JsonObject; }
    catch { return failPartsReceipt('PARTS_REVIEW_CLI_INVALID', 'comments verdict or its declared parts binding is malformed'); }
  }
  if (!isPartsObject(value) || (value.schema !== 'rig-review-parts-verdict/1' && value.schema !== 'rig-review-parts-verdict/2' && value.schema !== 'rig-review-parts-verdict/4')
    || (value.status !== 'approved' && value.status !== 'changes-requested' && value.status !== 'pending')
    || !isPartsObject(value.tool) || !identity(value.tool.name) || !identity(value.tool.version)
    || !isPartsObject(value.source) || !isPartsSha256(value.source.sha256) || !Array.isArray(value.source.files) || !value.source.files.length
    || !value.source.files.every(file => isPartsObject(file) && isPartsSha256(file.sha256))) {
    return failPartsReceipt('PARTS_REVIEW_CLI_INVALID', 'CLI response needs a supported schema, status, tool, source hashes and per-part outcomes');
  }
  if (value.schema === 'rig-review-parts-verdict/4') {
    if (!identity(value.mode) || !identity(value.updatedAt)
      || value.status === 'pending' || !Array.isArray(value.issues)
      || (value.status === 'approved') !== (value.issues.length === 0)) {
      return failPartsReceipt('PARTS_REVIEW_CLI_INVALID', 'CLI response needs a supported schema, status, tool, source hashes and issues');
    }
    for (const issue of value.issues) {
      if (!isPartsObject(issue) || !identity(issue.id) || typeof issue.summary !== 'string' || !issue.summary.trim()
        || !Array.isArray(issue.parts) || !issue.parts.length
        || !issue.parts.every(part => isPartsObject(part) && identity(part.name) && isPartsSha256(part.imageHash))
        || new Set(issue.parts.map(part => (part as JsonObject).name)).size !== issue.parts.length) {
        return failPartsReceipt('PARTS_REVIEW_CLI_INVALID', 'each CLI issue needs id, summary and unique part bindings');
      }
    }
    return value;
  }
  if (!isPartsObject(value.parts)) {
    return failPartsReceipt('PARTS_REVIEW_CLI_INVALID', 'CLI response needs a supported schema, status, tool, source hashes and per-part outcomes');
  }
  for (const [name, part] of Object.entries(value.parts)) {
    if (hasInvalidIdentityCharacter(name) || !isPartsObject(part) || (part.outcome !== 'clean' && part.outcome !== 'flagged' && part.outcome !== 'pending')
      || typeof part.note !== 'string') {
      return failPartsReceipt('PARTS_REVIEW_CLI_INVALID', 'each CLI part needs its outcome and note');
    }
  }
  return value;
}

export function partsVerdictNames(verdict: JsonObject): { flagged: string[]; noted: string[] } {
  if (verdict.schema === PARTS_COMMENTS_VERDICT_SCHEMA) {
    const parsed = parseCommentsPartsVerdict(verdict);
    const names = [...new Set(parsed.comments.flatMap(comment => comment.anchor && 'schema' in comment.anchor
      ? comment.anchor.parts.map(part => part.name) : []))];
    return { flagged: names, noted: [...names] };
  }
  if (Array.isArray(verdict.issues)) {
    const names = [...new Set(verdict.issues.flatMap(issue => isPartsObject(issue) && Array.isArray(issue.parts)
      ? issue.parts.filter(isPartsObject).map(part => String(part.name)) : []))];
    return { flagged: names, noted: [...names] };
  }
  const entries = Object.entries(verdict.parts as JsonObject);
  return {
    flagged: entries.filter(([, part]) => (part as JsonObject).outcome === 'flagged').map(([name]) => name),
    noted: entries.filter(([, part]) => (part as JsonObject).note !== '').map(([name]) => name),
  };
}

export function assertPartsCliArgs(args: string[]): void {
  const invalid = (): never => refuse('PARTS_REVIEW_CLI_ARGUMENT_INVALID', 'project.json.review_acts.argv: pass project-relative CLI arguments without escapes and let create supply --format json');
  for (const arg of args) {
    if (typeof arg !== 'string' || hasInvalidIdentityCharacter(arg)) invalid();
    const value = arg.startsWith('--') && arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : arg;
    const normalized = posix.normalize(value.replaceAll('\\', '/'));
    if (arg === '--' || arg === '--format' || arg.startsWith('--format=') || isAbsolute(value) || /^[A-Za-z]:/.test(value)
      || normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) {
      invalid();
    }
  }
}
