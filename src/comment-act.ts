/** Ingest a Review comment-only act (rig-review/act@10, #982) into project.json `comments[]`. */
import { candidateRuntimeCommand } from './candidate-command.ts';
import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { asArray, isObject } from './check-context.ts';
import { commentEntry, commentSource, type CommentOnlyAct } from './comment-record.ts';
import { isOpenOutputCommentFinding, prepareCommentClosure } from './comment-closures.ts';
import { assertNewReviewMeshCorrectionAllowed, stageReviewMeshDeltaCorrections } from './correction-writers.ts';
import { discardReviewActOutputs, retainReviewSidecar } from './feedback.ts';
import { jobHash } from './job-outbox.ts';
import { publicationFile } from './job-publication.ts';
import { CHANGED_FILES_USAGE, NO_CHANGE_USAGE, commentUsage, parseCloseCommentArgs, parseCommentArgs } from './comment-act-options.ts';
import { assertCurrentChestSource, checkedCommentCommit, gitShowProject, type CommentFinding, type CommentHooks } from './comment-act-provenance.ts';
import { readReviewWriteInput } from './review-write-input.ts';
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

export { checkedCommentCommit, type CommentFinding, type CommentHooks } from './comment-act-provenance.ts';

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

function closeCommentCommand(args: string[], now: number): { stdout: string; exit: number; stderr?: string } {
  const { root, json, input } = parseCloseCommentArgs(args);
  const release = acquireBoundJobWrite(root, undefined, true);
  const temporary = join(root, `.rig-create-comment-close-${randomUUID()}.tmp`);
  try {
    const { file, project, bytes: original, assertUnchanged } = readReviewWriteInput(root);
    const { row, index, replay } = prepareCommentClosure(root, project, now, input);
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
    replaceCommentRecord(temporary, file, next, () => assertUnchanged('comment closure'));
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
  const { actId, config, candidateJob, json, root } = parseCommentArgs(args);
  if (candidateJob !== undefined) {
    if (config !== undefined) return commentUsage();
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

function matchesCurrentChestModel(root: string, project: JsonObject, source: { readonly path: string; readonly sha256: string }): boolean {
  const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
  return model !== undefined && model.path === source.path && model.sha256 === source.sha256
    && jobHash(publicationFile(root, model.path)) === model.sha256;
}

function replaceCommentRecord(temporary: string, file: string, next: JsonObject, assertUnchanged: () => void): void {
  const fd = openSync(temporary, 'wx', 0o600);
  try { writeFileSync(fd, `${JSON.stringify(next, null, 2)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
  assertUnchanged();
  renameSync(temporary, file);
}

/** Record a fetched comment using the same immutable receipt and project writer for every job source. */
export function ingestReviewComment(root: string, { actId, config, json }: { actId: string; config?: string; json: boolean },
  now: number, hooks: CommentHooks = {}, route?: CommentRoute): { stdout: string; exit: number } {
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
    const { file, project, bytes: original, assertUnchanged } = readReviewWriteInput(root);
    const invalid = reviewActFindings(project)[0];
    if (invalid) refuse(invalid.code, invalid.message);
    const receipts = asArray(project.review_acts);
    const existing = receipts.findIndex(row => isObject(row) && row.jobId === act.jobId && row.actId === act.actId);
    const receipt = existing >= 0 ? receipts[existing] as JsonObject : undefined;
    const mesh = receipt ? undefined : commentMeshAct(act);
    if (mesh) assertNewReviewMeshCorrectionAllowed(mesh, now);
    const hasChest = act.value.carriers?.some(carrier => carrier.kind === 'chest-landmarks');
    if (!hasChest && config !== undefined) commentUsage();
    if (receipt) {
      if (receipt.kind !== 'comments' || receipt.bytes !== bytes) refuse('REVIEW_ACT_REPLAY_CONFLICT', `project.json.review_acts[${existing}]: act ${act.jobId}/${act.actId} is already recorded with other bytes; restore the original receipt`);
      if (isObject(receipt.bust_config) || config === undefined) {
        let commands;
        if (isObject(receipt.bust_config)) {
          const chest = commentChestAct(act)!;
          if (chest.source.selector.kind === 'current') {
            assertCurrentChestSource(root, project, original, act, hooks.gitShow ?? gitShowProject, matchesCurrentChestModel);
            const binding = prepareCurrentBustConfig(root, project, config, chest.value.chestLandmarks,
              () => fetchBustPublicationSeeds(root, chest));
            if (!isDeepStrictEqual(binding, receipt.bust_config)) {
              refuse('REVIEW_ACT_LEDGER_INVALID', `project.json.review_acts[${existing}].bust_config: the pre-edit config binding differs from the recorded rig; restore the original receipt`);
            }
            commands = currentBustLandmarkCommands(root, project, binding.path, String(receipt.sha256), true);
          } else {
            if (config !== undefined && config !== receipt.bust_config.path) commentUsage();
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
      assertCurrentChestSource(root, project, original, act, hooks.gitShow ?? gitShowProject, matchesCurrentChestModel);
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
    replaceCommentRecord(temporary, file, next, () => assertUnchanged('comment'));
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
