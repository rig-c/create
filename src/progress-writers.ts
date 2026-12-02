import { createHash, randomUUID } from 'node:crypto';
import { checkpointRequired } from './plan-history.ts';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { liveRecordedSignoff } from './amend.ts';
import { asArray, checkProject, collectItems, collectSignoffs, isObject, loadCollection, postNotPassed, type Finding } from './check.ts';
import { openDirectionFeedback, readProject } from './feedback.ts';
import { acquireAdvanceJobWrite, commitAdvance } from './job-advance.ts';
import { acquireBoundJobWrite, beginJobProgress } from './job-writer.ts';
import { toolSubject } from './history-subjects.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { findingKey, newFindings, carriedRefusals } from './refusal-baseline.ts';
import { advanceArrivalInterviewStage, canonicalProjectStage, isProjectStage, PARTS_REVIEW_SINCE, PAUSED_STAGE, PROJECT_STAGE_ORDER, silentInterviewItems, STAGE_VALUES, stageOfStep } from './stages.ts';
import { furthestStageSignoff, isSignoffIdentity, nextStepStatus, signoffIdentity, statusTransitionFinding, stepStatusFollows, STEP_STATUSES } from './stage-progress.ts';
import { isPartsCheckMove, partsCheckLines, partsCheckRecord } from './parts-check.ts';
import type { JsonObject } from './templates.ts';
import { eligibleBoundPaths } from './writer-commit-paths.ts';

export const PROGRESS_HELP = `advance:
  <stage> [<project dir>] [--source <text>] [--parts-check <report> --parts <assembled dir>]
  Move the project to any stage and append advances[]. No sign-off is required; when a live
  stage-level signoff exists, the entry records its stable identity, else signoff is null.
  On the current path, accepted requires completed post steps and a live current.direction
  at direction. If every post answer is not applicable, advance from motion.
  advance takes no --by or words of its own.
  parts -> rigging requires both: a passing rig-parts check-parts report written
  with --out <project>/evidence (a clone does not carry derived/) and the
  project-relative assembled root it was run on.
step-status:
  <step> <status> [<project dir>] --by <who> [--note-file <path>]
  Record pending -> in-progress -> at-checkpoint -> done and status_history[];
  a step without a checkpoint may go from in-progress straight to done.
  The optional note is verbatim UTF-8, 1–1,000 bytes, with no controls except newline.
  A step may change status in any stage; no checkpoint signature is required.
Both accept --json and validate the complete candidate before writing.`;

function options(args: string[], command: string): { positional: string[]; opts: Record<string, string>; json: boolean } {
  const positional: string[] = [];
  const opts: Record<string, string> = {};
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--json') json = true;
    else if (command === 'advance' && (arg === '--by' || arg === '--verbatim-file')) {
      refuse('ADVANCE_WORDS_REMOVED', `advances: advance no longer takes ${arg}; the move records the live stage signoff it rests on, so record the person's approval with signoff --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator> and advance without words`, USAGE_EXIT);
    } else if ((command === 'advance' ? ['--source', '--parts-check', '--parts'] : ['--by', '--note-file']).includes(arg)) {
      const value = args[++i];
      if (arg in opts || value === undefined || value.trim() === '') refuse('PROGRESS_OPTION_INVALID', `${command}: ${arg} needs one value; see help`, USAGE_EXIT);
      opts[arg] = value;
    } else if (arg.startsWith('-')) refuse('UNKNOWN_OPTION', `${command}: unsupported ${arg}; see help`, USAGE_EXIT);
    else positional.push(arg);
  }
  if (command !== 'advance' && opts['--by'] === undefined) refuse('PROGRESS_OPTION_INVALID', `${command}: supply --by; see help`, USAGE_EXIT);
  return { positional, opts, json };
}

/**
 * Validate the complete candidate, then write. `advance` passes no baseline: a stage boundary needs 0 refusals
 * (only the arrival's own INTERVIEW_INCOMPLETE is allowed). `step-status` passes the record as read, and only a
 * refusal that record did not already carry blocks its write.
 */
function save(
  dir: string,
  file: string,
  project: JsonObject,
  now: number,
  forwardWrite = false,
  before?: JsonObject,
  original?: Buffer,
  assets: readonly string[] = [],
  stepSubject?: string,
): void {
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
  }
  const checked = checkProject(dir, project, { now, forwardWrite });
  if (forwardWrite && project.stage === 'accepted') {
    const open = openDirectionFeedback(checked);
    if (open.length > 0) {
      const exits = open.map(row => `${row.verdict}: record a take that answers it with --answers-feedback ${row.version}:${row.index} or relay the owner's withdrawal with rig-create feedback withdraw ${row.version}:${row.index}`);
      refuse('ADVANCE_DIRECTION_FEEDBACK_OPEN', `project.json.stage: existing direction feedback is still open.\n  ${exits.join('\n  ')}`);
    }
  }
  const first = newFindings(allowed, checked.refusals)[0];
  if (first !== undefined) refuse(first.code, first.message);
  if (forwardWrite) { commitAdvance(dir, file, project, undefined, assets, original); return; }
  assertCleanProjectStep(dir, ['project.json']);
  const preWrite = original ?? readFileSync(file);
  const tmp = join(dirname(file), `.step-status-${process.pid}-${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, `${JSON.stringify(project, null, 2)}\n`, { flag: 'wx' });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
  commitToolWrite(dir, 'step-status', ['project.json'], preWrite, stepSubject!);
}

export function advanceCommand(args: string[], now: number): { stdout: string; exit: number; stderr?: string } {
  const { positional, opts, json } = options(args, 'advance');
  if (positional.length < 1 || positional.length > 2) refuse('PROGRESS_OPTION_INVALID', 'stage: advance needs a target and optional project directory; see help', USAGE_EXIT);
  const target = positional[0];
  if (!isProjectStage(target)) refuse('STAGE_UNKNOWN', `stage: ${String(target)} is not a current project stage; use ${STAGE_VALUES.join(', ')}`, USAGE_EXIT);
  if (target === PAUSED_STAGE) refuse('PROGRESS_OPTION_INVALID', 'stage: use rig-create pause to enter paused', USAGE_EXIT);
  const dir = resolve(positional[1] ?? process.cwd());
  readProject(dir);
  const releaseJob = acquireAdvanceJobWrite(dir, target);
  // The first milestone waits for the job gate: a refused write leaves the project untouched.
  const progress = beginJobProgress(dir, 'other', 'Preparing to advance the project stage');
  try {
    const { file, project, bytes: original } = readProject(dir);
    const from = canonicalProjectStage(project.stage);
    if (from === undefined) refuse('STAGE_UNKNOWN', `stage: ${String(project.stage)} is unknown; restore the recorded project stage`);
    if (from === PAUSED_STAGE) refuse('PROGRESS_OPTION_INVALID', 'stage: use rig-create resume before advancing from paused');
    const history: Finding[] = [];
    const reopens = collectReopens(project, history);
    const latest = furthestStageSignoff(collectSignoffs(project, history).filter(s => liveSignoff(reopens, s.stage, s.at) && Number.isFinite(s.at)));
    const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject);
    // The entry records the signoff it rests on and no person's words: the authority is that signature.
    const entry: JsonObject = { stage: target, from_stage: from, at: new Date(now).toISOString(),
      post_not_passed: postNotPassed({ items: collectItems(project, { collection: loadCollection(dir) }) }),
      order: PROJECT_STAGE_ORDER, signoffs_before: asArray(project.signoffs).filter(isObject).map(signoffIdentity).filter(isSignoffIdentity), signoff: latest === undefined ? null : signoffIdentity(latest.record),
      steps_before: steps.map(s => ({ id: s.id ?? null, phase: s.phase ?? null, ...(s.status === undefined ? {} : { status: s.status }) })) };
    if (opts['--source'] !== undefined) entry.source = opts['--source'];
    if (project.advances !== undefined && !Array.isArray(project.advances)) refuse('ADVANCE_MALFORMED', 'advances: must be a list; preserve existing history');
    const checkPath = `advances[${asArray(project.advances).length}].parts_check`;
    const report = opts['--parts-check'];
    const root = opts['--parts']?.replace(/\/+$/, '');
    if (!isPartsCheckMove(entry) && (report !== undefined || root !== undefined)) {
      refuse('PROGRESS_OPTION_INVALID', `${checkPath}: --parts-check and --parts are accepted only on the move from parts to rigging; see help`, USAGE_EXIT);
    }
    if ((report === undefined) !== (root === undefined)) {
      refuse('PROGRESS_OPTION_INVALID', `${checkPath}: supply --parts-check and --parts together; see help`, USAGE_EXIT);
    }
    // Without both flags the check refuses the move as PARTS_CHECK_MISSING, in check order.
    if (report !== undefined && root !== undefined) {
      const read = partsCheckRecord(dir, report, root, checkPath);
      if ('refusal' in read) refuse(read.refusal.code, read.refusal.message);
      entry.parts_check = read.record;
    }
    project.advances = [...asArray(project.advances), entry];
    project.stage = target;
    progress?.('Checking the stage boundary');
    const assets = isObject(entry.parts_check) && typeof entry.parts_check.path === 'string'
      ? eligibleBoundPaths([entry.parts_check.path])
      : [];
    save(dir, file, project, now, true, undefined, original, assets);
    progress?.('Project stage advanced');
    const lines = isObject(entry.parts_check) ? partsCheckLines(entry.parts_check, checkPath) : [];
    return {
      stdout: json ? JSON.stringify(entry, null, 2) : [`advance: ${String(entry.from_stage)} -> ${String(entry.stage)}`, ...lines].join('\n'),
      exit: 0,
    };
  } finally {
    releaseJob();
  }
}

export function stepStatusCommand(args: string[], now: number): { stdout: string; exit: number; stderr?: string } {
  const { positional, opts, json } = options(args, 'step-status');
  if (positional.length < 2 || positional.length > 3) refuse('PROGRESS_OPTION_INVALID', 'plan.steps: step-status needs step, status and optional project directory; see help', USAGE_EXIT);
  const dir = resolve(positional[2] ?? process.cwd());
  readProject(dir);
  const release = acquireBoundJobWrite(dir, undefined, true);
  try {
    const { file, project, bytes: original } = readProject(dir);
    const before = structuredClone(project);
    const matches = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter((s): s is JsonObject => isObject(s) && s.id === positional[0]);
    const step = matches[0];
    if (matches.length !== 1 || step === undefined || (step.phase !== 'rig' && step.phase !== 'post')) refuse('STEP_STATUS_TRANSITION', `plan.steps[${positional[0]}]: no unique executable step; restore the plan before step-status`);
    const enabled = checkpointRequired(project, step, now);
    const entry: JsonObject = { from_status: step.status ?? 'pending', status: positional[1]!, by: opts['--by']!, at: new Date(now).toISOString(), checkpoint_required: enabled, signoff: null };
    if (opts['--note-file'] !== undefined) {
      const notePath = opts['--note-file'];
      try {
        const bytes = readFileSync(notePath);
        if (bytes.length === 0 || bytes.length > 1000) throw new Error('invalid size');
        // Keep a leading BOM too: the stored text and digest bind the original UTF-8 bytes.
        entry.note = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        entry.note_sha256 = createHash('sha256').update(bytes).digest('hex');
      } catch {
        refuse('PROGRESS_OPTION_INVALID', `plan.steps[${positional[0]}].status_history: ${notePath}: supply a readable non-empty UTF-8 --note-file of at most 1,000 bytes`, USAGE_EXIT);
      }
    }
    const from = STEP_STATUSES.indexOf(entry.from_status as typeof STEP_STATUSES[number]);
    if (from >= 0 && !stepStatusFollows(entry.from_status, entry.status, enabled)) {
      const next = nextStepStatus(String(entry.from_status), enabled);
      refuse('STEP_STATUS_TRANSITION', next === undefined
        ? `plan.steps[${positional[0]}].status: ${String(entry.status)} cannot follow ${String(entry.from_status)}; record a known status`
        : `plan.steps[${positional[0]}].status: ${String(entry.status)} cannot follow ${String(entry.from_status)}; statuses move one at a time through ${STEP_STATUSES.join(' → ')}${enabled ? '' : ' (a step without a checkpoint may go from in-progress straight to done)'} and a done step may return to in-progress, so record rig-create step-status ${String(step.id)} ${next} next`);
    }
    const invalid = statusTransitionFinding(entry, `plan.steps[${positional[0]}].status_history`);
    if (invalid !== null) refuse(invalid.code, invalid.message);
    if (entry.status === 'done' && enabled) {
      // A live checkpoint signoff, when one exists, is recorded; done no longer waits for one (#981).
      const reopens = collectReopens(project, []);
      const legacy = collectSignoffs(project, []).some(s => s.stage === 'plan-approved' && s.checkpoint === null && s.at < Date.parse(PARTS_REVIEW_SINCE) && s.at <= now);
      const stages = [stageOfStep(step.phase, String(step.id)), ...(legacy ? [stageOfStep(step.phase, '')] : [])];
      const signature = collectSignoffs(project, []).filter(s => s.checkpoint === step.id && stages.includes(s.stage)
        && typeof s.record.by === 'string' && s.record.by.toLowerCase() !== 'agent'
        && liveRecordedSignoff(reopens, s) && s.at <= now).sort((a, b) => b.at - a.at || b.index - a.index)[0];
      if (signature !== undefined) entry.signoff = signoffIdentity(signature.record);
    }
    if (step.status_history !== undefined && !Array.isArray(step.status_history)) refuse('STEP_STATUS_TRANSITION', `plan.steps[${positional[0]}].status_history: must be a list; preserve existing history`);
    step.status_history = [...asArray(step.status_history), entry];
    step.status = entry.status!;
    const subject = toolSubject('step-status', `${positional[0]!} ${String(entry.from_status)} -> ${String(entry.status)}`);
    save(dir, file, project, now, false, before, original, [], subject);
    return {
      stdout: json ? JSON.stringify(entry, null, 2) : `step-status: ${positional[0]} ${String(entry.status)}`,
      exit: 0,
    };
  } finally {
    release();
  }
}
