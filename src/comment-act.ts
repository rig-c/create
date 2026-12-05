import { candidateRuntimeCommand } from './candidate-command.ts';
/** Ingest a Review comment-only act (rig-review/act@10, #982) into project.json `comments[]`. */
import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from './check-reads.ts';
import { asArray, isObject } from './check.ts';
import { commentEntry, commentSource, type CommentOnlyAct } from './comment-record.ts';
import { COMMENT_NO_CHANGE_RELAY, isOpenOutputCommentFinding, prepareCommentClosure } from './comment-closures.ts';
import { assertNewReviewMeshCorrectionAllowed, stageReviewMeshDeltaCorrections } from './correction-writers.ts';
import { discardReviewActOutputs, readProject, retainReviewSidecar } from './feedback.ts';
import { gitSpawnError, spawnGitSync } from './git-spawn.ts';
import { jobHash } from './job-outbox.ts';
import { publicationFile } from './job-publication.ts';
import { OWNER_CHAT_FLAGS } from './owner-chat.ts';
import { acquireBoundJobWrite, beginJobProgress } from './job-writer.ts';
import { shortHistoryId, toolListSubject, toolSubject } from './history-subjects.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { newRefusals } from './refusal-baseline.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { assertVersionReviewActSource, commentChestAct, commentMeshAct, decodeReviewAct, fetchBustPublicationSeeds, fetchReviewActBytes,
  reviewActBy, reviewActFindings, reviewActTransport, type ReviewActTransport } from './review-act.ts';
import { projectCommandRenderer } from './project-command.ts';
import { bustLandmarkCommands, currentBustLandmarkCommands, currentUsesBustVersion, prepareBustConfig, prepareCurrentBustConfig,
  retainedCurrentRigActPath, retainedRigActPath } from './review-bust.ts';
import { currentRigFileBinding } from './current.ts';
import { readVersions } from './review.ts';
import type { Json, JsonObject } from './templates.ts';
import { eligibleBoundPaths } from './writer-commit-paths.ts';

const CLOSE_USAGE = 'rig-create comment --close <index> [<dir>] --act-sha256 <sha256> [--replaces <closure-index>]';
const CHANGED_FILES_USAGE = `${CLOSE_USAGE} --after <path>=<sha256>... [--reason <text> | --reason-file <file>] [--by agent] [--json]`;
const NO_CHANGE_USAGE = `${CLOSE_USAGE} --no-change (--reason <text> | --reason-file <file>) [${COMMENT_NO_CHANGE_RELAY}] [--json]`;

export const COMMENT_HELP = `comment:
  rig-create comment --from-review <actId> [<dir>] [--config <path> | --candidate-job <id>] [--json]
    Records a Review comment-only act (rig-review/act@10) as one comments[] entry: the words and pins,
    the files that were on screen (saw), and the publication's record hash and commit. A mesh-edits
    carrier is applied through Parts like a Request changes mesh edit, with no verdict. A chest-landmarks
    carrier on a current rig defaults to that rig's recorded config and accepts only that path as --config.
    A numbered rig carrier requires a project-relative working --config on first application. Both return two Parts commands. A comment pins
    nothing. WARN COMMENT_COMMIT_MISMATCH when the declared commit does not hold the declared record;
    the comment is kept with record.commit null.
  ${CHANGED_FILES_USAGE}
    Records a comment_closures[] entry binding comments[<index>], its retained act sha256, and the
    content hashes of the files changed in response. Use --replaces to replace a refused stamped closure.
  ${NO_CHANGE_USAGE}
    Records why the output was kept. Relay the owner's reply for any pin, edit or correction in the comment act.`;

export interface CommentHooks {
  /** Test adapter for the finalized act fetch; decoding and identity checks still apply. */
  fetch?: (transport: ReviewActTransport) => { bytes: string };
  /** Reads `<commit>:project.json` from the project's repository; null when git cannot. */
  gitShow?: (root: string, commit: string) => Buffer | null;
}

export interface CommentFinding { code: string; path: string; message: string }

function gitShowProject(root: string, commit: string): Buffer | null {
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

function readReasonFile(path: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
  } catch {
    refuse('COMMENT_CLOSURE_INVALID', `project.json.comment_closures: --reason-file ${path} must be readable UTF-8`);
  }
}

function closeCommentCommand(args: string[], now: number): { stdout: string; exit: number; stderr?: string } {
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
  const release = acquireBoundJobWrite(root, undefined, true);
  const temporary = join(root, `.rig-create-comment-close-${randomUUID()}.tmp`);
  try {
    const { file } = readProject(root);
    const original = readFileSync(file);
    const project = JSON.parse(original.toString('utf8')) as JsonObject;
    const { row, index, replay } = prepareCommentClosure(root, project, now, {
      comment: commentIndex,
      actSha256: actSha256 ?? '',
      by: by ?? 'agent',
      afterSpecs,
      noChange,
      ownerOptions,
      ...(replaces === undefined ? {} : { replaces }),
      ...(resolvedReason === undefined ? {} : { reason: resolvedReason }),
    });
    if (replay) {
      const result = { closure: `comment_closures[${index}]`, comment: `comments[${row.comment}]`, entry: row, replayed: true };
      return {
        stdout: json ? JSON.stringify(result, null, 2) : `comment: comments[${row.comment}] already closed at ${result.closure}`,
        exit: 0,
      };
    }
    const next: JsonObject = structuredClone(project);
    next.comment_closures = [...asArray(next.comment_closures), row as unknown as Json];
    // Closing the first comment can move the open-comment finding to the next one.
    const problem = newRefusals(root, project, next, { now, verifyingCommentClosure: index })
      .find(finding => !isOpenOutputCommentFinding(finding));
    if (problem) refuse(problem.code, problem.message);
    const changedPaths = row.after.map(entry => entry.path);
    const assets = eligibleBoundPaths(changedPaths);
    assertCleanProjectStep(root, ['project.json']);
    assertCleanProjectStep(root, assets, true);
    const fd = openSync(temporary, 'wx', 0o600);
    try { writeFileSync(fd, `${JSON.stringify(next, null, 2)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
    if (!readFileSync(file).equals(original)) {
      refuse('REVIEW_ACT_SOURCE_STALE', 'project.json: record changed during comment closure validation; retry against the current record');
    }
    renameSync(temporary, file);
    const closeSubject = row.no_change ? toolSubject('comment close', `comments[${row.comment}] (no change)`)
      : toolListSubject('comment close', `comments[${row.comment}] (`, changedPaths, ')');
    commitToolWrite(root, 'comment close', ['project.json', ...assets], original, closeSubject);
    const result = { closure: `comment_closures[${index}]`, comment: `comments[${row.comment}]`, entry: row };
    return {
      stdout: json ? JSON.stringify(result, null, 2)
        : `comment: closed comments[${row.comment}] at ${result.closure} (${row.no_change ? 'no change' : `${row.after.length} file hash(es)`})`,
      exit: 0,
    };
  } finally {
    rmSync(temporary, { force: true });
    release();
  }
}

function renderBustFollowUps(root: string, commands: readonly string[] | undefined) {
  if (!commands) return { text: [], fields: {} };
  const text = commands.map(projectCommandRenderer(root));
  return { text, fields: {
    bust_landmark_commands: commands,
    ...(text.some((line, index) => line !== commands[index]) ? { bust_landmark_runnable_commands: text } : {}),
  } };
}

export function commentCommand(args: string[], now: number, hooks: CommentHooks = {}): { stdout: string; exit: number; stderr?: string } {
  if (args.includes('--close') && !args.includes('--from-review')) return closeCommentCommand(args, now);
  let actId: string | undefined;
  let config: string | undefined;
  let candidateJob: string | undefined;
  let json = false;
  const positional: string[] = [];
  const usage = (): never => refuse('COMMENT_OPTION_INVALID', `project.json.comments: usage: rig-create comment --from-review <actId> [<dir>] [--config <path>] [--json]`, USAGE_EXIT);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--json') { if (json) usage(); json = true; }
    else if (arg === '--from-review') { if (actId !== undefined) usage(); actId = args[++i]; if (!actId || actId.startsWith('-')) usage(); }
    else if (arg === '--config') { if (config !== undefined) usage(); config = args[++i]; if (!config || config.startsWith('-')) usage(); }
    else if (arg === '--candidate-job') { if (candidateJob !== undefined) usage(); candidateJob = args[++i]; if (!candidateJob || candidateJob.startsWith('-')) usage(); }
    else if (arg.startsWith('-')) usage();
    else positional.push(arg);
  }
  if (actId === undefined || positional.length > 1) return usage();
  const root = resolve(positional[0] ?? process.cwd());
  if (candidateJob !== undefined) {
    if (config !== undefined) return usage();
    const child = Bun.spawnSync(candidateRuntimeCommand('comment'), {
      stdin: Buffer.from(JSON.stringify({ root, jobId: candidateJob, actId, now, json })), stdout: 'pipe', stderr: 'pipe',
    });
    if (child.exitCode !== 0) {
      const message = /^rig-create: ([A-Z][A-Z0-9_]*): ([\s\S]+)$/.exec(child.stderr.toString().trim());
      return refuse(message?.[1] ?? 'REVIEW_ACT_FETCH_REFUSED', message?.[2] ?? 'project.json.comments: restore the candidate job and retry comment');
    }
    return { stdout: child.stdout.toString().trimEnd(), exit: 0 };
  }
  return ingestReviewComment(root, { actId, config, json }, now, hooks);
}

interface CommentRoute {
  transport: () => ReviewActTransport;
  verify: (act: CommentOnlyAct) => void;
}

function assertCurrentChestSource(root: string, project: JsonObject, original: Buffer, act: CommentOnlyAct,
  gitShow: NonNullable<CommentHooks['gitShow']>): void {
  const stale = (): never => refuse('REVIEW_ACT_SOURCE_STALE',
    'project.json.current.rig: chest carrier belongs to a different current rig record or model; publish the current rig and request a new edit');
  const source = act.source;
  if (!('model' in source) || !source.model) return stale();
  const reviewed = jobHash(original) === source.projectHash ? original
    : source.commit === undefined ? null : gitShow(root, source.commit);
  if (reviewed === null || jobHash(reviewed) !== source.projectHash) return stale();
  const record = JSON.parse(reviewed.toString('utf8')) as JsonObject;
  const recordedRig = isObject(record.current) ? record.current.rig : undefined;
  const liveRig = isObject(project.current) ? project.current.rig : undefined;
  if (!isObject(recordedRig) || !isDeepStrictEqual(recordedRig, liveRig)) return stale();
  const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
  if (!model || model.path !== source.model.path || model.sha256 !== source.model.sha256) return stale();
  let modelHash: string;
  try { modelHash = jobHash(publicationFile(root, model.path)); }
  catch { return stale(); }
  if (modelHash !== model.sha256) return stale();
}

/** Record a fetched comment using the same immutable receipt and project writer for every job source. */
export function ingestReviewComment(root: string, { actId, config, json }: { actId: string; config?: string; json: boolean },
  now: number, hooks: CommentHooks = {}, route?: CommentRoute): { stdout: string; exit: number } {
  const usage = (): never => refuse('COMMENT_OPTION_INVALID', `project.json.comments: usage: rig-create comment --from-review <actId> [<dir>] [--config <path>] [--json]`, USAGE_EXIT);
  const release = acquireBoundJobWrite(root, undefined, true);
  const progress = route ? undefined : beginJobProgress(root, 'ingest', 'Reading the Review comment');
  const temporary = join(root, `.rig-create-comment-${randomUUID()}.tmp`);
  const created: string[] = [];
  let discardMesh: (() => void) | undefined;
  let recordWritten = false;
  let committed = false;
  try {
    const transport = { ...(route ? route.transport() : reviewActTransport(root, actId)), kind: 'comments' as const };
    const bytes = hooks.fetch ? hooks.fetch(transport).bytes : fetchReviewActBytes(transport);
    const act = decodeReviewAct(bytes, 'comments');
    if (act.jobId !== transport.jobId || act.actId !== transport.actId || act.actId !== actId) refuse('REVIEW_ACT_INVALID', 'project.json.review_acts: fetched comment act differs from the requested identity; fetch the correct act');
    route?.verify(act);
    if (Date.parse(act.at) > now) refuse('REVIEW_ACT_INVALID', 'project.json.review_acts: act is dated in the future; restore the clock before recording');
    const { file } = readProject(root);
    const original = readFileSync(file);
    const project = JSON.parse(original.toString('utf8')) as JsonObject;
    const invalid = reviewActFindings(project)[0];
    if (invalid) refuse(invalid.code, invalid.message);
    const receipts = asArray(project.review_acts);
    const existing = receipts.findIndex(row => isObject(row) && row.jobId === act.jobId && row.actId === act.actId);
    const receipt = existing >= 0 ? receipts[existing] as JsonObject : undefined;
    const mesh = receipt ? undefined : commentMeshAct(act);
    if (mesh) assertNewReviewMeshCorrectionAllowed(mesh, now);
    const hasChest = act.value.carriers?.some(carrier => carrier.kind === 'chest-landmarks');
    if (!hasChest && config !== undefined) usage();
    if (receipt) {
      if (receipt.kind !== 'comments' || receipt.bytes !== bytes) refuse('REVIEW_ACT_REPLAY_CONFLICT', `project.json.review_acts[${existing}]: act ${act.jobId}/${act.actId} is already recorded with other bytes; restore the original receipt`);
      if (isObject(receipt.bust_config) || config === undefined) {
        let commands;
        if (isObject(receipt.bust_config)) {
          const chest = commentChestAct(act)!;
          if (chest.source.selector.kind === 'current') {
            assertCurrentChestSource(root, project, original, act, hooks.gitShow ?? gitShowProject);
            const binding = prepareCurrentBustConfig(root, project, config, chest.value.chestLandmarks,
              () => fetchBustPublicationSeeds(root, chest));
            if (!isDeepStrictEqual(binding, receipt.bust_config)) {
              refuse('REVIEW_ACT_LEDGER_INVALID', `project.json.review_acts[${existing}].bust_config: the pre-edit config binding differs from the recorded rig; restore the original receipt`);
            }
            commands = currentBustLandmarkCommands(root, project, binding.path, String(receipt.sha256), true);
          } else {
            if (config !== undefined && config !== receipt.bust_config.path) usage();
            if (!currentUsesBustVersion(project, chest.source.selector.version)) {
              refuse('REVIEW_ACT_SOURCE_STALE', 'project.json.current.rig: chest carrier belongs to a replaced rig; publish the current rig and request a new edit');
            }
            assertVersionReviewActSource(root, project, chest.source);
            const n = chest.source.selector.version;
            const version = asArray(project.versions).filter(isObject).find(row => row.n === n)!;
            commands = bustLandmarkCommands(root, project, version, String(receipt.bust_config.path), String(receipt.sha256), true);
          }
        }
        const followUps = renderBustFollowUps(root, commands);
        const result = { comment: `comments[${String(receipt.comment)}]`, replayed: true, ...followUps.fields };
        return { stdout: json ? JSON.stringify(result, null, 2)
          : [`comment: ${act.actId} already recorded at ${result.comment}`, ...followUps.text].join('\n'), exit: 0 };
      }
    }
    const index = receipt ? Number(receipt.comment) : asArray(project.comments).length;
    const path = `comments[${index}]`;
    const checked = checkedCommentCommit(root, act, path, hooks.gitShow);
    const by = reviewActBy(act);
    const entry = commentEntry(act, by, checked.commit);
    const sha256 = jobHash(bytes);
    const chest = commentChestAct(act);
    let evidence, bustConfig, commands;
    if (chest?.source.selector.kind === 'current') {
      assertCurrentChestSource(root, project, original, act, hooks.gitShow ?? gitShowProject);
      bustConfig = prepareCurrentBustConfig(root, project, config, chest.value.chestLandmarks,
        () => fetchBustPublicationSeeds(root, chest));
      commands = currentBustLandmarkCommands(root, project, bustConfig.path, sha256);
      evidence = { path: retainedCurrentRigActPath(sha256), bytes: Buffer.from(bytes) };
    } else if (chest) {
      if (!config) refuse('REVIEW_OPTION_MISSING', 'project.json.review_acts: chest landmark edits require --config <project-relative working config>', USAGE_EXIT);
      const n = chest.source.selector.version;
      const latest = Math.max(...readVersions(project).rigs.filter(rig => rig.live).map(rig => rig.n));
      const version = asArray(project.versions).filter(isObject).find(row => row.kind === 'rig' && row.n === n);
      if (!version || latest !== n || !currentUsesBustVersion(project, n)) {
        refuse('REVIEW_ACT_SOURCE_STALE', 'project.json.versions: chest carrier does not name the latest live rig; publish it and request a new edit');
      }
      assertVersionReviewActSource(root, project, chest.source);
      bustConfig = prepareBustConfig(root, version, { source: { selector: { version: n } }, value: chest.value },
        config, fetchBustPublicationSeeds(root, chest));
      commands = bustLandmarkCommands(root, project, version, config, sha256);
      evidence = { path: retainedRigActPath(n, sha256), bytes: Buffer.from(bytes) };
    }
    const followUps = renderBustFollowUps(root, commands);
    const next: JsonObject = structuredClone(project);
    const nextReceipts = asArray(next.review_acts);
    if (receipt) nextReceipts[existing] = { ...receipt, bust_config: bustConfig! };
    else {
      next.comments = [...asArray(next.comments), entry];
      nextReceipts.push({ schema: 'rig-create/review-act@1', kind: 'comments', jobId: act.jobId, actId: act.actId,
        bytes, sha256, comment: index, ...(bustConfig ? { bust_config: bustConfig } : {}) });
    }
    next.review_acts = nextReceipts;
    const priorCorrections = asArray(project.corrections).length;
    if (mesh) discardMesh = stageReviewMeshDeltaCorrections(root, project, next, mesh, now);
    // A valid arriving comment must be retained even when it makes an accepted output need disposition.
    const problem = reviewActFindings(next)[0]
      ?? newRefusals(root, project, next, { now }).find(finding => !isOpenOutputCommentFinding(finding));
    if (problem) refuse(problem.code, problem.message);
    const meshPaths = asArray(next.corrections).slice(priorCorrections).filter(isObject).flatMap(row =>
      isObject(row.outcome) ? asArray(row.outcome.written).filter(isObject).flatMap(file =>
        typeof file.path === 'string' ? [file.path] : []) : []);
    const assets = eligibleBoundPaths([
      ...(evidence ? [evidence.path] : []),
      ...(bustConfig ? [bustConfig.path] : []),
      ...meshPaths,
    ]);
    assertCleanProjectStep(root, ['project.json']);
    assertCleanProjectStep(root, assets, true);
    if (evidence) retainReviewSidecar(root, evidence, created, 'version');
    const fd = openSync(temporary, 'wx', 0o600);
    try { writeFileSync(fd, `${JSON.stringify(next, null, 2)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
    if (!readFileSync(file).equals(original)) refuse('REVIEW_ACT_SOURCE_STALE', 'project.json: record changed during comment validation; retry against the current record');
    renameSync(temporary, file);
    recordWritten = true;
    const ingestSubject = receipt
      ? toolSubject('comment ingest', `${path} bust-config ${String(bustConfig!.path)}`)
      : toolSubject('comment ingest', `${path} (${shortHistoryId(act.actId)})`);
    commitToolWrite(root, 'comment ingest', ['project.json', ...assets], original, ingestSubject);
    committed = true;
    const corrections = asArray(next.corrections).filter(row => isObject(row) && row.source === commentSource(act)).length;
    const warnings: CommentFinding[] = checked.warning ? [checked.warning] : [];
    progress?.('Review comment recorded');
    const result = { comment: path, entry: receipt ? asArray(next.comments)[index] : entry, corrections,
      ...(warnings.length ? { warnings } : {}), ...followUps.fields };
    return { stdout: json ? JSON.stringify(result, null, 2)
      : [...warnings.map(w => `WARN ${w.code}: ${w.message}`),
        `comment: ${act.actId} recorded at ${path} (${act.value.comments.length} comment(s), ${corrections} mesh correction(s), commit ${checked.commit ?? 'null'})`,
        ...followUps.text].join('\n'), exit: 0 };
  } finally {
    if (!committed) {
      if (!recordWritten) discardReviewActOutputs(created, discardMesh);
      else discardMesh?.();
    }
    rmSync(temporary, { force: true });
    release();
  }
}
