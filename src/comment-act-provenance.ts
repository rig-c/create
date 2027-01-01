import { isDeepStrictEqual } from 'node:util';
import { isObject } from './check-context.ts';
import type { CommentOnlyAct } from './comment-record.ts';
import { gitSpawnError, spawnGitSync } from './git-spawn.ts';
import { jobHash } from './job-outbox-storage.ts';
import { decodeRecordObject } from './record-json.ts';
import { refuse } from './refusal.ts';
import type { ReviewActTransport } from './review-act.ts';
import type { JsonObject } from './templates.ts';

export interface CommentHooks {
  /** Test adapter for the finalized act fetch; decoding and identity checks still apply. */
  fetch?: (transport: ReviewActTransport) => { bytes: string };
  /** Reads `<commit>:project.json` from the project's repository; null when git cannot. */
  gitShow?: (root: string, commit: string) => Buffer | null;
}

export interface CommentFinding { code: string; path: string; message: string }

export function gitShowProject(root: string, commit: string): Buffer | null {
  // `./` resolves the path against the project folder, so a collection member reads its own record.
  const child = spawnGitSync(['show', `${commit}:./project.json`], { cwd: root });
  const spawnErr = gitSpawnError(child);
  if (spawnErr) {
    refuse('PROJECT_COMMIT_FAILED', `project.json: cannot read ${commit}:./project.json from Git (${spawnErr}); repair the project Git work tree and retry`);
  }
  return child.status === 0 ? child.stdout : null;
}

/**
 * The commit a comment keeps. Absent commit or absent record hash: null, no WARN.
 * A commit whose project.json does not hash to `source.projectHash`: null, WARN COMMENT_COMMIT_MISMATCH.
 */
export function checkedCommentCommit(root: string, act: CommentOnlyAct, path: string,
  gitShow: CommentHooks['gitShow'] = gitShowProject): { commit: string | null; warning?: CommentFinding } {
  const commit = act.source.commit;
  const projectHash = act.source.projectHash;
  if (commit === undefined || typeof projectHash !== 'string') return { commit: null };
  const bytes = gitShow(root, commit);
  if (bytes !== null && jobHash(bytes) === projectHash) return { commit };
  return { commit: null, warning: { code: 'COMMENT_COMMIT_MISMATCH', path,
    message: `project.json.${path}.record.commit: commit ${commit} ${bytes === null ? 'has no project.json in this repository' : 'holds a project.json that does not hash to the publication\'s projectHash'}; the comment is kept with commit null and stays bound by saw and record.sha256. Commit the record before publishing so later comments carry a commit` } };
}

export function assertCurrentChestSource(root: string, project: JsonObject, original: Buffer, act: CommentOnlyAct,
  gitShow: NonNullable<CommentHooks['gitShow']>,
  matchesModel: (root: string, project: JsonObject, source: { readonly path: string; readonly sha256: string }) => boolean): void {
  const stale = (): never => refuse('REVIEW_ACT_SOURCE_STALE',
    'project.json.current.rig: chest carrier belongs to a different current rig record or model; publish the current rig and request a new edit');
  const source = act.source;
  if (!('model' in source) || !source.model) return stale();
  const reviewed = jobHash(original) === source.projectHash ? original
    : source.commit === undefined ? null : gitShow(root, source.commit);
  if (reviewed === null || jobHash(reviewed) !== source.projectHash) return stale();
  let record: JsonObject;
  try { record = decodeRecordObject(reviewed); }
  catch { return stale(); }
  const recordedRig = isObject(record.current) ? record.current.rig : undefined;
  const liveRig = isObject(project.current) ? project.current.rig : undefined;
  if (!isObject(recordedRig) || !isDeepStrictEqual(recordedRig, liveRig)) return stale();
  let matches: boolean;
  try { matches = matchesModel(root, project, source.model); }
  catch { return stale(); }
  if (!matches) return stale();
}
