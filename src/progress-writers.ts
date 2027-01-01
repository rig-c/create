import { randomUUID } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { asArray, checkProject, collectItems, collectSignoffs, isObject, loadCollection, postNotPassed, type Finding } from './check.ts';
import { agentCommentClosureLines, isOpenOutputCommentFinding } from './comment-closures.ts';
import { openDirectionFeedback } from './feedback.ts';
import { assertDraftDestination, readDraftProject } from './draft-project-write.ts';
import { progressOptions, readStatusNote } from './progress-writers-input.ts';
import { advanceStepSnapshot, derivedStepKind } from './derived-plan.ts';
import { acquireAdvanceJobWrite, commitAdvance, retainAdvanceDirectionPublication } from './job-advance.ts';
import { readWriterBinding } from './job-outbox.ts';
import { acquireBoundJobWrite, beginJobProgress } from './job-writer.ts';
import { toolSubject } from './history-subjects.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { shellWord } from './shell-word.ts';
import { findingKey, newFindings, carriedRefusals } from './refusal-baseline.ts';
import { advanceArrivalInterviewStage, canonicalProjectStage, hasStageOrder, interviewStageOfGuide, isProjectStage, PAUSED_STAGE, PROJECT_STAGE_ORDER, silentInterviewItems, STAGE_VALUES, unansweredCodeReadValues } from './stages.ts';
import { furthestStageSignoff, isSignoffIdentity, signoffIdentity, statusTransitionFinding, stepStatusEntry } from './stage-progress.ts';
import { CURRENT_PARTS_CHECK_ROOT, isPartsCheckMove, newPartsCheckDestination, partsCheckLines, partsCheckRecord, recordedPartsCheck, type PendingPartsCheck } from './parts-check.ts';
import type { JsonObject } from './templates.ts';
import { collectAcceptanceOutcomes, measuredVisibleSway } from './unmeasured.ts';
import { ownerRuleRows, producerBarFinding } from './plan-bar-amendments.ts';
import { eligibleBoundPaths } from './writer-commit-paths.ts';

export const PROGRESS_HELP = `advance:
  <stage> [<project dir>] [--source <text>] [--parts-check <report> --parts <assembled dir> | --retain-parts-check <new evidence path>]
  Move the project to any stage and append advances[]. No sign-off is required; when a live
  stage-level signoff exists, the entry records its stable identity, else signoff is null.
  Routine plan completion is derived from recorded evidence.
  On the current path, accepted requires completed post steps and a live current.direction
  published with job open --current direction. If every post answer is not applicable,
  advance from motion.
  advance takes no --by or words of its own.
  parts -> rigging requires both: a passing rig-parts check-parts report written
  with --out <project>/evidence (a clone does not carry derived/) and the
  project-relative assembled root it was run on.
  Use --retain-parts-check to carry the unchanged current Parts report into evidence.
step-status:
  <step> <status> [<project dir>] --by <who> [--note-file <path>]
  Record pending -> in-progress -> done and status_history[]. A done step may run again.
  Record the output for routine rows. Use --note-file for a turn exception.
  An existing step at an old checkpoint can move to done.
  The optional note is verbatim UTF-8, 1–1,000 bytes, with no controls except newline.
  A step may change status in any stage.
Both accept --json and validate the complete candidate before writing.`;

/**
 * A stage boundary needs zero refusals except its own allowed interview arrival findings.
 * A status update preserves the refusal baseline of the record it read.
 */
function validateProgress(
  dir: string,
  project: JsonObject,
  now: number,
  { before, advance }: { before?: JsonObject; advance?: { beforeAcceptance?: JsonObject; pendingPartsCheck?: PendingPartsCheck } },
): Finding[] {
  const forwardWrite = advance !== undefined;
  const cursor = canonicalProjectStage(project.stage);
  if (cursor !== undefined) project.stage = cursor;
  project.stage_values = [...STAGE_VALUES];
  const allowed = before === undefined ? new Map<string, number>() : carriedRefusals(dir, before, { now, forwardWrite });
  const arrival = forwardWrite && isProjectStage(project.stage) ? advanceArrivalInterviewStage(project.stage) : undefined;
  if (arrival !== undefined) {
    const items = collectItems(project, { collection: loadCollection(dir) });
    for (const item of silentInterviewItems(project, items, arrival)) {
      const key = findingKey({ code: 'INTERVIEW_INCOMPLETE', path: item.path });
      allowed.set(key, (allowed.get(key) ?? 0) + 1);
    }
    const splitOrder = hasStageOrder(project);
    for (const item of unansweredCodeReadValues(project, items, arrival)) {
      if (interviewStageOfGuide(item.id, item.kind === 'post', splitOrder) !== arrival) continue;
      const key = findingKey({ code: 'INTERVIEW_VALUE_UNANSWERED', path: item.path });
      allowed.set(key, (allowed.get(key) ?? 0) + 1);
    }
  }
  const checked = checkProject(dir, project, {
    now, forwardWrite, pendingPartsCheck: advance?.pendingPartsCheck, beforeAcceptance: advance?.beforeAcceptance,
  });
  if (forwardWrite && project.stage === 'accepted') {
    const open = openDirectionFeedback(checked);
    if (open.length > 0) {
      const exits = open.map(row => `${row.verdict}: record a take that answers it with --answers-feedback ${row.version}:${row.index} or relay the owner's withdrawal with rig-create feedback withdraw ${row.version}:${row.index}`);
      refuse('ADVANCE_DIRECTION_FEEDBACK_OPEN', `project.json.stage: existing direction feedback is still open.\n  ${exits.join('\n  ')}`);
    }
  }
  const first = newFindings(allowed, checked.refusals)[0];
  if (first !== undefined) refuse(first.code, first.message);
  return checked.warnings;
}

function writeStepStatus(dir: string, read: ReturnType<typeof readDraftProject>, subject: string): void {
  const { file, project, bytes } = read;
  assertCleanProjectStep(dir, ['project.json']);
  const tmp = join(dirname(file), `.step-status-${process.pid}-${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, `${JSON.stringify(project, null, 2)}\n`, { flag: 'wx' });
    assertDraftDestination(read);
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
  commitToolWrite(dir, 'step-status', ['project.json'], bytes, subject);
}

export function advanceCommand(args: string[], now: number): { stdout: string; exit: number; stderr?: string } {
  const { positional, opts, json } = progressOptions(args, 'advance');
  if (positional.length < 1 || positional.length > 2) refuse('PROGRESS_OPTION_INVALID', 'stage: advance needs a target and optional project directory; see help', USAGE_EXIT);
  const target = positional[0];
  if (!isProjectStage(target)) refuse('STAGE_UNKNOWN', `stage: ${String(target)} is not a current project stage; use ${STAGE_VALUES.join(', ')}`, USAGE_EXIT);
  if (target === PAUSED_STAGE) refuse('PROGRESS_OPTION_INVALID', 'stage: use rig-create pause to enter paused', USAGE_EXIT);
  const dir = resolve(positional[1] ?? process.cwd());
  readDraftProject(dir);
  const releaseJob = acquireAdvanceJobWrite(dir, target);
  // The first milestone waits for the job gate: a refused write leaves the project untouched.
  const progress = beginJobProgress(dir, 'other', 'Preparing to advance the project stage');
  try {
    const read = readDraftProject(dir);
    const { file, project, bytes: original } = read;
    const beforeAcceptance = target === 'accepted' ? structuredClone(project) : undefined;
    const recordedFrom = String(project.stage);
    const from = canonicalProjectStage(project.stage);
    if (from === undefined) refuse('STAGE_UNKNOWN', `stage: ${recordedFrom} is unknown; restore the recorded project stage`);
    if (from === PAUSED_STAGE) refuse('PROGRESS_OPTION_INVALID', 'stage: use rig-create resume before advancing from paused');
    const history: Finding[] = [];
    const reopens = collectReopens(project, history);
    const latest = furthestStageSignoff(collectSignoffs(project, history).filter(s => liveSignoff(reopens, s.stage, s.at) && Number.isFinite(s.at)));
    // The entry records the signoff it rests on and no person's words: the authority is that signature.
    const entry: JsonObject = { stage: target, from_stage: from, at: new Date(now).toISOString(),
      post_not_passed: postNotPassed({ items: collectItems(project, { collection: loadCollection(dir) }) }),
      order: PROJECT_STAGE_ORDER, signoffs_before: asArray(project.signoffs).filter(isObject).map(signoffIdentity).filter(isSignoffIdentity), signoff: latest === undefined ? null : signoffIdentity(latest.record),
      steps_before: advanceStepSnapshot(dir, project, now, target === 'accepted') };
    if (opts['--source'] !== undefined) entry.source = opts['--source'];
    if (project.advances !== undefined && !Array.isArray(project.advances)) refuse('ADVANCE_MALFORMED', 'advances: must be a list; preserve existing history');
    const checkPath = `advances[${asArray(project.advances).length}].parts_check`;
    const pending = attachPartsCheck(dir, project, entry, opts, checkPath);
    if (target === 'accepted') recordAcceptanceEvidence(dir, project, entry, now);
    project.advances = [...asArray(project.advances), entry];
    project.stage = target;
    progress?.('Checking the stage boundary');
    const assets = isObject(entry.parts_check) && typeof entry.parts_check.path === 'string'
      ? eligibleBoundPaths([entry.parts_check.path])
      : [];
    const warnings = validateProgress(dir, project, now, { advance: { beforeAcceptance, pendingPartsCheck: pending } });
    commitAdvance(dir, file, project, (temp, target, bytes) => {
      writeFileSync(temp, bytes, { flag: 'wx' });
      assertDraftDestination(read);
      renameSync(temp, target);
    }, assets, original, pending);
    const open = target === 'direction' ? warnings.find(isOpenOutputCommentFinding) : undefined;
    progress?.('Project stage advanced');
    const lines = isObject(entry.parts_check) ? partsCheckLines(entry.parts_check, checkPath) : [];
    if (target === 'accepted') lines.push(...agentCommentClosureLines(project));
    // The acceptance's citation does not need the job; an open job is read again by every check.
    const close = target === 'accepted' && boundReviewJob(dir)
      ? `next: rig-create job close ${shellWord(dir)} ends the Review job; the acceptance's direction publication citation stays valid. Then run rig-create handoff ${shellWord(dir)}.`
      : undefined;
    return {
      stdout: json ? JSON.stringify(entry, null, 2) : [`advance: ${recordedFrom} -> ${String(entry.stage)}`, ...lines].join('\n'),
      exit: 0,
      ...(open ? { stderr: `WARN ${open.code}: ${open.message}` } : close ? { stderr: close } : {}),
    };
  } finally {
    releaseJob();
  }
}

export function stepStatusCommand(args: string[], now: number): { stdout: string; exit: number; stderr?: string } {
  const { positional, opts, json } = progressOptions(args, 'step-status');
  if (positional.length < 2 || positional.length > 3) refuse('PROGRESS_OPTION_INVALID', 'plan.steps: step-status needs step, status and optional project directory; see help', USAGE_EXIT);
  const dir = resolve(positional[2] ?? process.cwd());
  readDraftProject(dir);
  const release = acquireBoundJobWrite(dir, undefined, true);
  try {
    const read = readDraftProject(dir);
    const { project } = read;
    const before = structuredClone(project);
    const matches = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter((s): s is JsonObject => isObject(s) && s.id === positional[0]);
    const step = matches[0];
    if (matches.length !== 1 || step === undefined || (step.phase !== 'rig' && step.phase !== 'post')) refuse('STEP_STATUS_TRANSITION', `plan.steps[${positional[0]}]: no unique executable step; restore the plan before step-status`);
    const kind = derivedStepKind(project, step);
    const isTurn = positional[0] === 'turn';
    if (kind && (!isTurn || opts['--note-file'] === undefined)) {
      const remedy = step.id === 'seethrough'
        ? 'Run rig-create next for the See-through preparation or binding step. If the layers are ready and still unbound, bind them with rig-create derived add <project-dir> --source <registered-source> --file <layers-folder> using the actual source of the layers. Then follow next through rig-create record parts.'
        : `Record a valid current.${kind} output with rig-create record ${kind} (see rig-create record --help for required inputs).`;
      const exception = isTurn ? ' To record a turn exception, use rig-create step-status turn <next status> --by <operator> --note-file <file>.' : '';
      refuse('STEP_STATUS_TRANSITION', `plan.steps[${positional[0]}]: routine status is derived from the recorded output. ${remedy}${exception}`);
    }
    const entry = stepStatusEntry(step, positional[1]!, opts['--by']!, now);
    if (opts['--note-file'] !== undefined) Object.assign(entry, readStatusNote(opts['--note-file'], positional[0]!));
    const invalid = statusTransitionFinding(entry, `plan.steps[${positional[0]}].status_history`);
    if (invalid !== null) refuse(invalid.code, invalid.message);
    if (step.status_history !== undefined && !Array.isArray(step.status_history)) refuse('STEP_STATUS_TRANSITION', `plan.steps[${positional[0]}].status_history: must be a list; preserve existing history`);
    if (entry.status === 'done') {
      const policy = producerBarFinding(dir, project, step, now);
      if (policy) refuse(policy.code, policy.message);
    }
    step.status_history = [...asArray(step.status_history), entry];
    step.status = entry.status!;
    const subject = toolSubject('step-status', `${positional[0]!} ${String(entry.from_status)} -> ${String(entry.status)}`);
    validateProgress(dir, project, now, { before });
    writeStepStatus(dir, read, subject);
    return {
      stdout: json ? JSON.stringify(entry, null, 2) : `step-status: ${positional[0]} ${String(entry.status)}`,
      exit: 0,
    };
  } finally {
    release();
  }
}

function boundReviewJob(dir: string): boolean {
  try { return readWriterBinding(dir) !== null; }
  catch { return false; }
}

function attachPartsCheck(
  dir: string,
  project: JsonObject,
  entry: JsonObject,
  opts: Record<string, string>,
  checkPath: string,
): PendingPartsCheck | undefined {
  const report = opts['--parts-check'];
  const root = opts['--parts']?.replace(/\/+$/, '');
  const retain = opts['--retain-parts-check'];
  if (!isPartsCheckMove(entry) && (report !== undefined || root !== undefined || retain !== undefined)) {
    refuse('PROGRESS_OPTION_INVALID', `${checkPath}: Parts check options are accepted only on the move from parts to rigging; see help`, USAGE_EXIT);
  }
  if ((report === undefined) !== (root === undefined)) {
    refuse('PROGRESS_OPTION_INVALID', `${checkPath}: supply --parts-check and --parts together; see help`, USAGE_EXIT);
  }
  let pending: PendingPartsCheck | undefined;
  if (retain !== undefined) {
    if (report !== undefined || !newPartsCheckDestination(dir, retain) ||
      asArray(project.advances).filter(isObject).some(move => isObject(move.parts_check) && move.parts_check.path === retain)) {
      refuse('PROGRESS_OPTION_INVALID', `${checkPath}: supply --retain-parts-check with a fresh evidence report path and no other Parts flags; run next`, USAGE_EXIT);
    }
    const bytes = recordedPartsCheck(dir, project);
    if (!Buffer.isBuffer(bytes)) refuse(bytes.code, bytes.message);
    pending = { path: retain, bytes };
  }
  // Without either report route the check refuses as PARTS_CHECK_MISSING, in check order.
  const reportPath = pending?.path ?? report;
  if (reportPath !== undefined) {
    const bytes = pending?.bytes;
    const read = partsCheckRecord(dir, reportPath, pending ? CURRENT_PARTS_CHECK_ROOT : root!, checkPath, bytes && (() => bytes));
    if ('refusal' in read) refuse(read.refusal.code, read.refusal.message);
    entry.parts_check = read.record;
  }
  return pending;
}

function recordAcceptanceEvidence(dir: string, project: JsonObject, entry: JsonObject, now: number): void {
  retainAdvanceDirectionPublication(dir, project, entry);
  const { unmeasured, notApplicable } = collectAcceptanceOutcomes(dir, project, entry.post_not_passed === true);
  if (unmeasured !== undefined) entry.unmeasured = unmeasured;
  const sway = measuredVisibleSway(dir, project, entry.post_not_passed !== true);
  if (sway.length > 0) entry.measured = sway;
  const ownerRules = ownerRuleRows(dir, project, now);
  if (ownerRules.length > 0) entry.owner_rules = ownerRules;
  if (notApplicable.length > 0) entry.not_applicable = notApplicable;
  // Always stamp the acceptance, even when there are no comment dispositions to retain.
  const closures = asArray(project.comment_closures);
  const superseded = new Set(closures.filter(isObject).map(closure => closure.replaces));
  const dispositions = closures.flatMap((closure, index) => isObject(closure) && !superseded.has(index)
    ? [{ comment: closure.comment!, act_sha256: closure.act_sha256!, closure: index,
      disposition: closure.no_change === true ? 'no-change' : 'changed' }]
    : []);
  entry.comment_dispositions = dispositions;
}
