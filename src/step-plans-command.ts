/** CLI writer for plan propose and plan feedback. */
import { readFileSync } from './check-reads.ts';
import { join, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { answered, asArray, checkProject, collectItems, isObject, loadCollection, type Finding } from './check.ts';
import { literalFile } from './choices.ts';
import { readProject } from './feedback.ts';
import { shortHistoryId, toolSubject } from './history-subjects.ts';
import { tryJobDirectoryLock } from './job-outbox.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { MOTION_PLAN_FACTS_SINCE, stepPlanProposalHash, validMotionPlanFacts } from './motion-plan.ts';
import { OWNER_CHAT_SOURCE } from './owner-chat.ts';
import { BASELINE_PATHS, assertCleanProjectStep, commitToolWrite, trackedProjectStepPaths } from './project-step-commit.ts';
import { readVerbatim, writeRecord } from './record-input.ts';
import { USAGE_EXIT, refuse } from './refusal.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import { staleSignoffAnswer } from './signoff-answers.ts';
import { PLAN_STEPS, STEP_PLAN_SCHEMA, STEP_PLAN_SOURCE, currentStepPlan, isUnansweredCodeReadValue, planStepOfGuide, type PlanStep } from './stages.ts';
import { REVIEW_COMMENT_SOURCE, feedbackChronologyFinding, feedbackFinding } from './step-plans-feedback.ts';
import { STEP_PLAN_HEX, insidePath, sha256 } from './step-plans-paths.ts';
import type { JsonObject } from './templates.ts';

const idleFactFlags = ['--idle-fps', '--idle-period-min', '--idle-period-max'] as const;

export const STEP_PLAN_HELP = `plan propose <step> [<project dir>] --file <plan.md> --by <drafter> [--input <path>]... [--json]
  For motion only: [--idle-fps <fps>] [--idle-period-min <seconds> --idle-period-max <seconds>]
  Record one plan for a whole step (${PLAN_STEPS.join(', ')}): what the agent will do across the figure and why.
  The file stays in the project folder (relative paths resolve against it); the record binds its sha256
  and the sha256 of each registered input and --input.
  Core render requires at least 1 fps. The idle period bounds are inclusive.
  A changed plan, its inputs or its idle facts appends a new proposal.
plan feedback <step> [<project dir>] --words-file <file> --by <who said it> --said-at <ISO> --relayed-by <operator>
  [--comment-id <Review comment id>] [--proposal <index>:<sha256> | --sha256 <Markdown sha256>] [--json]
  Attach the person's words to the current plan or the named proposal. Use --proposal from next to identify
  an exact proposal when the same Markdown has differing idle facts. Without --comment-id the words are
  relayed owner chat; with it they are a Review comment. Feedback is discussion: no writer waits for it.`;

function feedbackProposal(project: JsonObject, step: PlanStep, plans: JsonObject[], locator?: string, markdownSha?: string): JsonObject | undefined {
  if (locator !== undefined) {
    const match = /^(0|[1-9]\d*):([a-f0-9]{64})$/.exec(locator);
    const index = Number(match?.[1]);
    if (!match || !Number.isSafeInteger(index) || markdownSha !== undefined) {
      refuse('PLAN_OPTION_INVALID', 'interview.step_plans: use --proposal <index>:<sha256> or --sha256 <Markdown sha256>', USAGE_EXIT);
    }
    const target = plans[index];
    return isObject(target) && target.schema === STEP_PLAN_SCHEMA && target.step === step
      && stepPlanProposalHash(target) === match[2] ? target : undefined;
  }
  if (markdownSha === undefined) return currentStepPlan(project, step);
  const matches = plans.filter(entry => isObject(entry) && entry.schema === STEP_PLAN_SCHEMA && entry.step === step && entry.sha256 === markdownSha);
  const latest = matches.at(-1);
  if (step === 'motion' && matches.some(entry => !isDeepStrictEqual(entry.motion_facts, latest?.motion_facts))) {
    const choices = matches.map(entry =>
      `--proposal ${plans.indexOf(entry)}:${stepPlanProposalHash(entry)} (${String(entry.at)}, ${JSON.stringify(entry.motion_facts ?? {})})`);
    refuse('STEP_PLAN_FEEDBACK_AMBIGUOUS', `interview.step_plans: Markdown sha256 ${markdownSha} names motion proposals with differing idle facts. Select the proposal shown to the owner: ${choices.join(', ')}`);
  }
  return latest;
}

/** Writer for plan propose and plan feedback; validates the candidate with check before writing. */
export function stepPlanCommand(args: string[], now: number): { stdout: string; exit: number; stderr?: string } {
  const usage = (why: string): never => refuse('PLAN_OPTION_INVALID', `interview.step_plans: ${why}; see plan help`, USAGE_EXIT);
  const action = args[0];
  if (action !== 'propose' && action !== 'feedback') usage('action must be propose or feedback');
  if (!Number.isFinite(now)) usage('expected a finite clock instant');
  const single = action === 'propose' ? ['--file', '--by', ...idleFactFlags]
    : ['--words-file', '--by', '--said-at', '--relayed-by', '--comment-id', '--proposal', '--sha256'];
  const opts: Record<string, string> = {};
  const extraInputs: string[] = [];
  const positional: string[] = [];
  let json = false;
  for (let index = 1; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--json') {
      if (json) usage('duplicate --json flag');
      json = true;
    } else if (single.includes(arg) || (action === 'propose' && arg === '--input')) {
      const value = args[++index];
      if (value === undefined || !value.trim() || value.startsWith('--') || opts[arg] !== undefined) usage(`${arg} needs one nonempty value`);
      if (arg === '--input') extraInputs.push(value!);
      else opts[arg] = value!;
    } else if (arg.startsWith('-')) usage(`unsupported option ${arg}`);
    else positional.push(arg);
  }
  const step = positional[0] as PlanStep;
  if (!PLAN_STEPS.includes(step) || positional.length > 2) usage(`name one step (${PLAN_STEPS.join(', ')}) and one optional project directory`);
  const required = action === 'propose' ? ['--file', '--by'] : ['--words-file', '--by', '--said-at', '--relayed-by'];
  const missing = required.filter(flag => opts[flag] === undefined);
  if (missing.length) usage(`${action} needs ${missing.join(', ')}`);
  const [fps, min, max] = idleFactFlags.map(flag => opts[flag]);
  let motionFacts: JsonObject | undefined;
  if (idleFactFlags.some(flag => opts[flag] !== undefined)) {
    const facts = {
      ...(fps === undefined ? {} : { idle_fps: Number(fps) }),
      ...(min === undefined && max === undefined ? {} : { idle_period_seconds: { min: Number(min), max: Number(max) } }),
    };
    if (step !== 'motion' || !validMotionPlanFacts(facts)) {
      refuse('STEP_PLAN_MOTION_FACTS_INVALID',
        'interview.step_plans: use the idle flags on plan propose motion with a finite --idle-fps of at least 1 or both finite positive and ordered --idle-period-min and --idle-period-max in seconds', USAGE_EXIT);
    }
    motionFacts = facts;
  }
  const dir = resolve(positional[1] ?? process.cwd());
  const readPlanFile = (file: string, flag: string): { path: string; bytes: Buffer } => {
    const path = relative(dir, resolve(dir, file));
    try {
      const privatePath = /^(?:scratch\/|node_modules\/|\.rig-create-|\.git(?:\/|$)|\.plan\.lock(?:\/|$))/.test(path);
      if (!insidePath(path) || privatePath || [...BASELINE_PATHS, '.gitignore', 'collection.json', 'review-live.json'].includes(path)) {
        throw new Error('expected a separate project-relative file');
      }
      return { path, bytes: readFileSync(literalFile(dir, path)) };
    } catch {
      refuse('STEP_PLAN_FILE_INVALID', `interview.step_plans: ${flag} ${file} must name a readable regular file inside the project folder; keep the file in the project so its bytes stay bound`);
    }
  };
  const words = action === 'feedback' ? readVerbatim(opts['--words-file']!) : '';
  if (action === 'feedback' && !words.trim()) usage('--words-file must contain the nonblank words');

  readProject(dir);
  const releaseJob = acquireBoundJobWrite(dir, undefined, true);
  let releasePlan: (() => void) | null = null;
  try {
    releasePlan = tryJobDirectoryLock(join(dir, '.plan.lock'));
    if (!releasePlan) refuse('PLAN_WRITE_CONFLICT', 'project.json: cannot acquire its plan writer lock; finish or recover the active plan write before retrying');
    const { file, project, bytes: original } = readProject(dir);
    const next = structuredClone(project);
    if (!isObject(next.interview)) refuse('STEP_PLAN_INVALID', 'interview: missing; restore the interview record before proposing a plan');
    const interview = next.interview as JsonObject;
    if (interview.step_plans !== undefined && !Array.isArray(interview.step_plans)) refuse('STEP_PLAN_INVALID', 'interview.step_plans: must be a list of step plans; restore it before writing');
    const plans = (interview.step_plans ??= []) as JsonObject[];
    const at = new Date(now).toISOString();
    let written: JsonObject;
    let feedbackPlanSha: string | undefined;
    const registered = new Map<string, string>();
    if (action === 'propose') {
      const { path, bytes } = readPlanFile(opts['--file']!, '--file');
      if (!bytes.toString('utf8').trim()) refuse('STEP_PLAN_FILE_INVALID', `interview.step_plans: ${path} is empty; write the plan before proposing it`);
      const planHash = sha256(bytes);
      registered.set(path, planHash);
      const bound = new Map<string, string>();
      const explicitInputs: string[] = [];
      for (const input of asArray(project.inputs)) {
        if (isObject(input) && insidePath(input.path) && typeof input.sha256 === 'string' && STEP_PLAN_HEX.test(input.sha256)) bound.set(input.path, input.sha256);
      }
      for (const input of extraInputs) {
        const { path: inputPath, bytes: inputBytes } = readPlanFile(input, '--input');
        const hash = sha256(inputBytes);
        if (inputPath === path && hash !== planHash) refuse('PLAN_WRITE_CONFLICT', `${path}: plan bytes changed while binding --input; retry with stable files`);
        bound.set(inputPath, hash);
        registered.set(inputPath, hash);
        explicitInputs.push(inputPath);
      }
      assertCleanProjectStep(dir, trackedProjectStepPaths(dir, explicitInputs));
      const inputs = [...bound].map(([inputPath, hash]) => ({ path: inputPath, sha256: hash }));
      const current = currentStepPlan(project, step);
      if (current && current.path === path && current.sha256 === planHash
        && isDeepStrictEqual(current.inputs, inputs)
        && isDeepStrictEqual(current.motion_facts, motionFacts)) {
        return { stdout: json ? JSON.stringify(current, null, 2) : `plan: ${step} plan already proposed (${path})`, exit: 0 };
      }
      const motion = isObject(project.current) ? project.current.motion : undefined;
      if (motionFacts && now >= Date.parse(MOTION_PLAN_FACTS_SINCE) && isObject(motion)
        && motion.adopted === undefined && motion.motion_plan === undefined && motion.at === at) {
        refuse('STEP_PLAN_MOTION_FACTS_SAME_TIME',
          'interview.step_plans: a typed motion proposal cannot share the timestamp of an unbound motion recording. Retry with a later clock instant');
      }
      written = { schema: STEP_PLAN_SCHEMA, step, path, sha256: planHash, bytes: bytes.length, inputs, by: opts['--by']!, at, feedback: [],
        ...(motionFacts === undefined ? {} : { motion_facts: motionFacts }) };
      plans.push(written);
    } else {
      const target = feedbackProposal(next, step, plans, opts['--proposal'], opts['--sha256']);
      if (!target) {
        const reason = opts['--proposal'] !== undefined
          ? `no ${step} proposal matches ${opts['--proposal']}. Use the retained proposal's --proposal <index>:<sha256>`
          : `no ${step} plan${opts['--sha256'] ? ` with sha256 ${opts['--sha256']}` : ''}; propose it with plan propose ${step} before attaching feedback`;
        refuse('STEP_PLAN_MISSING', `interview.step_plans: ${reason}`);
      }
      feedbackPlanSha = String(target.sha256);
      written = opts['--comment-id'] === undefined
        ? { source: OWNER_CHAT_SOURCE, owner_words: words, by: opts['--by']!, said_at: opts['--said-at']!, relayed_by: opts['--relayed-by']!, at }
        : { source: REVIEW_COMMENT_SOURCE, words, comment_id: opts['--comment-id']!, by: opts['--by']!, said_at: opts['--said-at']!, relayed_by: opts['--relayed-by']!, at };
      const index = plans.indexOf(target!);
      const feedback = asArray(target!.feedback);
      const feedbackPath = `interview.step_plans[${index}].feedback[${feedback.length}]`;
      const finding = feedbackFinding(written, feedbackPath);
      if (finding) refuse(finding.code, finding.message);
      const chronology = feedbackChronologyFinding(written, target!.at, feedbackPath);
      if (chronology) refuse(chronology.code, chronology.message);
      if (written.source === OWNER_CHAT_SOURCE) written.relay_chronology_checked = true;
      target!.feedback = [...feedback, written];
    }
    const collection = loadCollection(dir, next);
    const covered = (finding: Finding): boolean => {
      if (action === 'propose' && finding.code === 'INTERVIEW_VALUE_UNANSWERED') {
        const item = collectItems(next, { collection }).find(i => i.path === finding.path);
        return item !== undefined && planStepOfGuide(item.id, item.kind === 'post') === step && isUnansweredCodeReadValue(next, item);
      }
      const id = action === 'propose' ? staleSignoffAnswer(finding)?.id : undefined;
      const item = id === undefined ? undefined : collectItems(next, { collection }).find(i => i.id === id);
      if (item === undefined || planStepOfGuide(item.id, item.kind === 'post') !== step) return false;
      return item.state.state === 'silent' || (answered(item.state) && isObject(item.raw) && item.raw.source === STEP_PLAN_SOURCE);
    };
    const fresh = newFindings(baselineOf(checkProject(dir, project, { now })), checkProject(dir, next, { now }).refusals).filter(f => !covered(f))[0];
    if (fresh !== undefined) refuse(fresh.code, fresh.message);
    const assets = [...registered.keys()];
    assertCleanProjectStep(dir, ['project.json']);
    if (action === 'propose') {
      assertCleanProjectStep(dir, assets, true);
      for (const [path, hash] of registered) {
        const { bytes } = readPlanFile(path, 'registered file');
        if (sha256(bytes) !== hash) refuse('PLAN_WRITE_CONFLICT', `${path}: registered bytes changed while validating the plan; retry with stable files`);
      }
    }
    writeRecord(file, original, next, 'plan', 'PLAN_WRITE_CONFLICT');
    const subject = action === 'propose'
      ? toolSubject('plan propose', `${step} (${String(written.path)} ${String(written.sha256).slice(0, 8)})`)
      : opts['--comment-id'] === undefined
        ? toolSubject('plan feedback', `${step} ${feedbackPlanSha!.slice(0, 8)}`, ' (relayed)')
        : toolSubject('plan feedback', `${step} comment ${shortHistoryId(opts['--comment-id']!)}`);
    commitToolWrite(dir, `plan ${action}`, ['project.json', ...assets], original, subject);
    return { stdout: json ? JSON.stringify(written, null, 2) : `plan: ${action} ${step} by ${opts['--by']} at ${at}`, exit: 0 };
  } finally {
    try { releasePlan?.(); } finally { releaseJob(); }
  }
}
