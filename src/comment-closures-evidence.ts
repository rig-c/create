import { join, posix } from 'node:path';
import { candidateHostBinding } from './candidate-host.ts';
import { CANDIDATE_PROOF_FILE, type CandidateProof } from './candidate-proof.ts';
import { candidateBatchPaths, candidateOptionKey, CANDIDATE_STORAGE_PATH, readCandidateBatchIdentity } from './candidate-storage.ts';
import { existsSync, lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { asArray, isObject } from './check.ts';
import { commentEntryFinding } from './comment-record.ts';
import { isCurrentProject, outputRoot, sha256 } from './current.ts';
import { jobHash, privateJson, type CurrentPublicationOutput } from './job-outbox.ts';
import { decodeReviewAct, reviewActBy } from './review-act.ts';
import type { Json, JsonObject } from './templates.ts';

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

export const hex64 = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const nonblank = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
export const literalPath = (path: unknown): path is string => typeof path === 'string' && path.length > 0
  && !path.startsWith('/') && !path.includes('\\') && !path.includes(':')
  && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');

export function clock(value: unknown): number {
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

export function diskFileSha256(dir: string, rel: string): string | undefined {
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

export function commentReceipt(project: JsonObject, index: number): JsonObject | undefined {
  const matches = asArray(project.review_acts).filter((row): row is JsonObject => isObject(row)
    && row.kind === 'comments' && row.comment === index && hex64(row.sha256)
    && typeof row.bytes === 'string' && jobHash(row.bytes) === row.sha256);
  return matches.length === 1 ? matches[0] : undefined;
}

export function receiptSource(receipt: JsonObject): JsonObject | undefined {
  try {
    const { source } = JSON.parse(String(receipt.bytes)) as JsonObject;
    if (isObject(source)) return source;
  } catch { /* The ledger reports malformed receipt bytes. */ }
}

export function verifiedCommentProjection(entry: JsonObject, receipt: JsonObject): boolean {
  try {
    const act = decodeReviewAct(String(receipt.bytes), 'comments');
    return receipt.jobId === act.jobId && receipt.actId === act.actId
      && commentEntryFinding(entry, act, reviewActBy(act)) === null;
  } catch { return false; }
}

export function viewedCurrentOutput(source: JsonObject | undefined): CurrentPublicationOutput | undefined {
  const selector = source?.selector;
  if (!isObject(selector) || selector.kind !== 'current') return;
  const output = selector.output;
  if (output === 'parts' || output === 'rig' || output === 'direction') return output;
}

/** An act consisting only of Parts marks covers their named layers, not the whole Parts inventory. */
export function markedPartPaths(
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

export function isRecordedRebuild(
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

export function recordedOutputChanged(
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
