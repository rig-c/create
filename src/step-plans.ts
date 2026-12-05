/**
 * Step plans (docs/INTERVIEW.md § Step plans): one plan document per user step,
 * proposed at once, bound by content hash, with feedback attached as discussion.
 * Feedback is never a gate: nothing here refuses a record for having none.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from './check-reads.ts';
import { isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { acceptedPlanFindingStep, acceptedPlanRebindableInputs } from './accepted-plan-evidence.ts';
import { answered, asArray, checkProject, collectItems, isObject, loadCollection, type Finding, type Item } from './check.ts';
import { literalFile } from './choices.ts';
import { PHYSICS_PLAN_PATH } from './current.ts';
import { staleSignoffAnswer } from './signoff-answers.ts';
import { readProject } from './feedback.ts';
import { tryJobDirectoryLock } from './job-outbox.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { MOTION_PLAN_FACTS_SINCE, stepPlanProposalHash, validMotionPlanFacts } from './motion-plan.ts';
import { OWNER_CHAT_SOURCE, ownerChatFinding } from './owner-chat.ts';
import { shortHistoryId, toolSubject } from './history-subjects.ts';
import { assertCleanProjectStep, BASELINE_PATHS, commitToolWrite, trackedProjectStepPaths } from './project-step-commit.ts';
import { readVerbatim, writeRecord } from './record-input.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import { PLAN_PHYSICS_DECLARATION_MISMATCH, STEP_PLAN_PHYSICS_FEEDBACK_UNTYPED, STEP_PLAN_PHYSICS_REQUIRED_INVALID, attachRigPhysicsFeedbackToDeclaration, hasRigPhysicsIntent, physicsFeedbackCommand, physicsProposalCommand, rigPhysicsDeclarationFindings, rigPhysicsPolicy, stepPlanPhysicsFeedbackFinding } from './rig-physics-plan.ts';
import { PLAN_STEPS, STEP_PLAN_SCHEMA, STEP_PLAN_SOURCE, currentStepPlan, isUnansweredCodeReadValue, planStepOfGuide, stepPlanValue, unansweredCodeReadValues, type PlanStep } from './stages.ts';
import type { JsonObject } from './templates.ts';

export const REVIEW_COMMENT_SOURCE = 'review comment';
export const INTERVIEW_VALUE_UNANSWERED_SINCE = '2026-12-03T00:00:00Z';
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;
const HEX = /^[a-f0-9]{64}$/;
const nonblank = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const iso = (value: unknown): value is string => typeof value === 'string' && ISO.test(value) && Number.isFinite(Date.parse(value));
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** A project-relative path that stays inside the project folder. */
function insidePath(value: unknown): value is string {
  return nonblank(value) && !isAbsolute(value) && normalize(value) === value
    && value !== '..' && !value.startsWith(`..${sep}`) && !value.startsWith('../');
}

function fileHash(dir: string, path: string): string | undefined {
  const file = join(dir, path);
  try { return statSync(file).isFile() ? sha256(readFileSync(file)) : undefined; } catch { return undefined; }
}

export function feedbackFinding(entry: JsonObject, path: string): Finding | undefined {
  if (entry.source === OWNER_CHAT_SOURCE) return ownerChatFinding(entry, path, entry.owner_words);
  const said = entry.said_at;
  if (entry.source !== REVIEW_COMMENT_SOURCE || !nonblank(entry.words) || !nonblank(entry.comment_id)
    || !nonblank(entry.by) || entry.by.toLowerCase() === 'agent' || !nonblank(entry.relayed_by)
    || !iso(said) || !iso(entry.at) || Date.parse(said) > Date.parse(String(entry.at))) {
    return { code: 'STEP_PLAN_FEEDBACK_INVALID', path, message: `${path}: feedback is relayed owner chat {source, owner_words, by, said_at, relayed_by, at} or a Review comment {source: "${REVIEW_COMMENT_SOURCE}", words, comment_id, by, said_at, relayed_by, at}; record it with plan feedback` };
  }
}

function feedbackChronologyFinding(entry: JsonObject, planAt: unknown, path: string): Finding | undefined {
  const saidAt = entry.said_at;
  if (entry.source === OWNER_CHAT_SOURCE && iso(saidAt) && iso(planAt) && Date.parse(saidAt) < Date.parse(planAt)) {
    return {
      code: 'STEP_PLAN_FEEDBACK_PREDATES_PLAN', path,
      message: `${path}: owner chat said_at ${saidAt} predates the selected plan's at ${planAt}. Relay the actual --said-at against the plan the owner answered. Use --sha256 to select an earlier plan when those words answer it.`,
    };
  }
}

/** Invalid shapes and new chronology violations refuse; legacy chronology and stale plans warn. */
export function checkStepPlans(
  dir: string,
  project: JsonObject,
  refusals: Finding[],
  warnings: Finding[],
  items: readonly Item[] = [],
  effectiveStage = '',
  checkedAcceptedPlans = false,
  unstampedAcceptance = false,
): void {
  const interview = isObject(project.interview) ? project.interview : {};
  rigPhysicsDeclarationFindings(dir, project, refusals);
  if (interview.step_plans === undefined) return;
  if (!Array.isArray(interview.step_plans)) {
    refusals.push({ code: 'STEP_PLAN_INVALID', path: 'interview.step_plans', message: 'interview.step_plans: must be a list of step plans; restore it or record plans with plan propose' });
    return;
  }
  const physicsIndicated = hasRigPhysicsIntent(project);
  interview.step_plans.forEach((entry, index) => {
    const path = `interview.step_plans[${index}]`;
    const inputs = isObject(entry) ? entry.inputs : undefined;
    if (!isObject(entry) || entry.schema !== STEP_PLAN_SCHEMA || !PLAN_STEPS.includes(entry.step as PlanStep)
      || !insidePath(entry.path) || typeof entry.sha256 !== 'string' || !HEX.test(entry.sha256)
      || typeof entry.bytes !== 'number' || !nonblank(entry.by) || !iso(entry.at)
      || !Array.isArray(inputs) || !inputs.every(input => isObject(input) && insidePath(input.path) && typeof input.sha256 === 'string' && HEX.test(input.sha256))
      || !Array.isArray(entry.feedback)) {
      refusals.push({ code: 'STEP_PLAN_INVALID', path, message: `${path}: a step plan is {schema: "${STEP_PLAN_SCHEMA}", step (${PLAN_STEPS.join(', ')}), path inside the project, sha256, bytes, inputs [{path, sha256}], by, at, feedback []}; restore the writer's record or propose the plan again with plan propose` });
      return;
    }
    if (entry.motion_facts !== undefined && (entry.step !== 'motion' || !validMotionPlanFacts(entry.motion_facts))) {
      (Date.parse(entry.at) < Date.parse(MOTION_PLAN_FACTS_SINCE) ? warnings : refusals).push({
        code: 'STEP_PLAN_MOTION_FACTS_INVALID', path: `${path}.motion_facts`,
        message: `${path}.motion_facts: expected a motion proposal with finite idle fps of at least 1, positive ordered period bounds, or both; restore the proposal or use plan propose motion with the idle flags`,
      });
    }
    if (entry.physics_required !== undefined && (entry.step !== 'rigging' || typeof entry.physics_required !== 'boolean')) {
      refusals.push({ code: STEP_PLAN_PHYSICS_REQUIRED_INVALID, path: `${path}.physics_required`,
        message: `${path}.physics_required: only a rigging proposal can declare a boolean physics requirement; restore the retained proposal or use ${physicsProposalCommand(dir, true)} or ${physicsProposalCommand(dir, false)} for a new rigging plan.` });
    }
    entry.feedback.forEach((feedback, index) => {
      const feedbackPath = `${path}.feedback[${index}]`;
      if (!isObject(feedback)) {
        refusals.push({ code: 'STEP_PLAN_FEEDBACK_INVALID', path: feedbackPath, message: `${feedbackPath}: feedback is an object; record it with plan feedback` });
        return;
      }
      const invalid = feedbackFinding(feedback, feedbackPath);
      if (invalid) {
        refusals.push(invalid);
        return;
      }
      const chronology = feedbackChronologyFinding(feedback, entry.at, feedbackPath);
      if (chronology) {
        if (feedback.relay_chronology_checked !== undefined) refusals.push(chronology);
        else warnings.push({ ...chronology,
          message: `${feedbackPath}: this plan feedback was relayed by an earlier release without this chronology check. The feedback stands; no action is needed.` });
      }
      const physics = stepPlanPhysicsFeedbackFinding(dir, entry, feedback, feedbackPath);
      if (physics) refusals.push(physics);
      else if (entry.step === 'rigging' && typeof entry.physics_required !== 'boolean' && physicsIndicated) {
        warnings.push({ code: STEP_PLAN_PHYSICS_FEEDBACK_UNTYPED, path: feedbackPath,
          message: `${feedbackPath}: this earlier feedback did not bind a machine-readable physics requirement. The feedback stands as discussion but does not authorize a new or changed declaration. Run rig-create next to propose the typed plan and relay actual feedback before writing the value.` });
      }
    });
  });
  for (const step of checkedAcceptedPlans ? [] : PLAN_STEPS) {
    const current = currentStepPlan(project, step);
    if (!current || !insidePath(current.path)) continue;
    const index = interview.step_plans.indexOf(current);
    const changed = [{ path: current.path, sha256: current.sha256 }, ...asArray(current.inputs).filter(isObject)]
      .filter(bound => insidePath(bound.path) && fileHash(dir, bound.path) !== bound.sha256).map(bound => String(bound.path));
    if (changed.length > 0) warnings.push({ code: 'STEP_PLAN_STALE', path: `interview.step_plans[${index}]`,
      message: `interview.step_plans[${index}] (${step}): ${changed.join(', ')} no longer match${changed.length === 1 ? 'es' : ''} the bytes the plan was proposed against; propose the plan again with plan propose ${step} so feedback binds the current content${unstampedAcceptance ? '. An earlier release recorded the acceptance without a plan stamp, so the acceptance stands.' : ''}` });
  }
  for (const item of unansweredCodeReadValues(project, items, effectiveStage)) {
    const step = planStepOfGuide(item.id, item.kind === 'post');
    const current = currentStepPlan(project, step);
    const at = Date.parse(String(current?.at));
    const legacy = Number.isFinite(at) && at < Date.parse(INTERVIEW_VALUE_UNANSWERED_SINCE);
    (legacy ? warnings : refusals).push({
      code: 'INTERVIEW_VALUE_UNANSWERED',
      path: item.path,
      message: `${item.path}: ${item.id} is read by code and remains unanswered under the ${step} plan${legacy ? ` (proposed before ${INTERVIEW_VALUE_UNANSWERED_SINCE})` : ''}; state the value in plain words in the ${step} plan and record it with rig-create interview-decision ${item.id} --by agent --reasoning-file <why.md> --value-file <value.json> --plan-quote-file <plan sentence>`,
    });
  }
  for (const item of items) {
    if (item.state.state !== 'delegated' || !stepPlanValue(project, item, item.state.answer)) continue;
    const step = planStepOfGuide(item.id, item.kind === 'post');
    const current = currentStepPlan(project, step);
    const binding = item.state.answer.step_plan;
    if ((effectiveStage === 'rigging' || effectiveStage === 'rigging-interview')
      && step === 'rigging' && (item.id === 'meshes' || item.id === 'turn')
      && isObject(binding) && typeof current?.sha256 === 'string' && binding.sha256 !== current.sha256) {
      const path = `${item.path}.step_plan`;
      warnings.push({ code: 'STEP_PLAN_VALUE_SUPERSEDED', path,
        message: `${path}: the ${item.id} decision cites an earlier rigging proposal. Review the value against the current plan. To record a current decision and retain the earlier one in history, run rig-create interview-decision ${item.id} <project-dir> --by agent --reasoning-file <why.md> --value-file <value.json> --plan-quote-file <plan sentence>` });
    }
    const quote = typeof item.state.answer.plan_quote === 'string' ? collapseWhitespace(item.state.answer.plan_quote) : '';
    const text = current && insidePath(current.path) ? planText(dir, current.path) : undefined;
    // Only whitespace is normalized. The substring must match case and punctuation.
    if (quote !== '' && text !== undefined && collapseWhitespace(text).includes(quote)) continue;
    warnings.push({ code: 'STEP_PLAN_VALUE_UNSAID', path: item.path,
      message: `${item.path}: the ${item.id} value's plan_quote does not match text in the current ${step} plan${current ? ` (${String(current.path)})` : ''}. Copy the plan's wording with the same case and punctuation into --plan-quote-file when re-recording with interview-decision ${item.id}. If the value is missing, state it in the plan and propose the plan again first.` });
  }
}

function collapseWhitespace(text: string): string { return text.replace(/\s+/g, ' ').trim(); }
function planText(dir: string, path: string): string | undefined {
  try { return readFileSync(join(dir, path), 'utf8'); } catch { return undefined; }
}

const idleFactFlags = ['--idle-fps', '--idle-period-min', '--idle-period-max'] as const;

export const STEP_PLAN_HELP = `plan propose <step> [<project dir>] --file <plan.md> --by <drafter> [--input <path>]... [--json]
  For rigging only: [--physics-required | --no-physics-required]; state the same value in the plan Markdown.
  For motion only: [--idle-fps <fps>] [--idle-period-min <seconds> --idle-period-max <seconds>]
  Record one plan for a whole step (${PLAN_STEPS.join(', ')}): what the agent will do across the figure and why.
  The file stays in the project folder (relative paths resolve against it); the record binds its sha256
  and the sha256 of each registered input and --input.
  Core render requires at least 1 fps. The idle period bounds are inclusive.
  A changed plan, its inputs or its declared facts appends a new proposal.
plan feedback <step> [<project dir>] --words-file <file> --by <who said it> --said-at <ISO> --relayed-by <operator>
  [--comment-id <Review comment id>] [--proposal <index>:<sha256> | --sha256 <Markdown sha256>] [--json]
  Attach the person's words to the current plan or the named proposal. Use --proposal from next to identify
  an exact proposal when the same Markdown has differing facts. Without --comment-id the words are
  relayed owner chat (--owner-chat is an alias for --words-file); with it they are a Review comment.
  When physics is on the rigging plan, new feedback binds an explicit declaration in the proposal. Feedback is optional;
  after feedback, a new or changed declaration needs matching feedback on the typed proposal.`;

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
  const facts = (entry: JsonObject | undefined) => {
    const value = entry?.motion_facts;
    return validMotionPlanFacts(value) ? value : undefined;
  };
  if (step === 'motion' && matches.some(entry => !isDeepStrictEqual(facts(entry), facts(latest)))) {
    const choices = matches.map(entry =>
      `--proposal ${plans.indexOf(entry)}:${stepPlanProposalHash(entry)} (${String(entry.at)}, ${JSON.stringify(entry.motion_facts ?? {})})`);
    refuse('STEP_PLAN_FEEDBACK_AMBIGUOUS', `interview.step_plans: Markdown sha256 ${markdownSha} names motion proposals with differing idle facts. Select the proposal shown to the owner: ${choices.join(', ')}`);
  }
  if (step === 'rigging' && matches.some(entry => entry.physics_required !== latest?.physics_required)) {
    const choices = matches.map(entry =>
      `--proposal ${plans.indexOf(entry)}:${stepPlanProposalHash(entry)} (${String(entry.at)}, physics_required=${String(entry.physics_required)})`);
    refuse('STEP_PLAN_FEEDBACK_AMBIGUOUS', `interview.step_plans: Markdown sha256 ${markdownSha} names rigging proposals with differing physics requirements. Select the proposal shown to the owner: ${choices.join(', ')}`);
  }
  return latest;
}

/** Writer for plan propose and plan feedback; validates the candidate with check before writing. */
export function stepPlanCommand(args: string[], now: number): { stdout: string; exit: number; stderr?: string } {
  const action = args[0] as 'propose' | 'feedback';
  const usage = (why: string): never => refuse('PLAN_OPTION_INVALID', `interview.step_plans: ${why}; see plan help`, USAGE_EXIT);
  const single = action === 'propose' ? ['--file', '--by', ...idleFactFlags]
    : ['--words-file', '--owner-chat', '--by', '--said-at', '--relayed-by', '--comment-id', '--proposal', '--sha256'];
  const opts: Record<string, string> = {};
  const extraInputs: string[] = [];
  const positional: string[] = [];
  let json = false;
  let physicsRequired: boolean | undefined;
  for (let index = 1; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--json') json = true;
    else if (action === 'propose' && (arg === '--physics-required' || arg === '--no-physics-required')) {
      if (physicsRequired !== undefined) usage('supply one physics requirement flag at most');
      physicsRequired = arg === '--physics-required';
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
  if (opts['--owner-chat'] !== undefined) {
    if (opts['--words-file'] !== undefined || opts['--comment-id'] !== undefined) usage('--owner-chat excludes --words-file and --comment-id');
    opts['--words-file'] = opts['--owner-chat'];
  }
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
  if (physicsRequired !== undefined && step !== 'rigging') {
    refuse(STEP_PLAN_PHYSICS_REQUIRED_INVALID,
      `interview.step_plans[step=rigging].physics_required: use the physics requirement flags only on ${physicsProposalCommand(dir, physicsRequired)}`, USAGE_EXIT);
  }
  const readPlanFile = (file: string, flag: string): { path: string; bytes: Buffer } => {
    const path = relative(dir, resolve(dir, file));
    try {
      const privatePath = /^(?:scratch\/|node_modules\/|\.rig-create-)/.test(path);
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
      if (step === 'rigging' && physicsRequired === undefined) {
        const policy = rigPhysicsPolicy(project);
        if (policy.current || (policy.hasFeedback && hasRigPhysicsIntent(project))) {
          refuse(STEP_PLAN_PHYSICS_REQUIRED_INVALID,
            `interview.step_plans[step=rigging].physics_required: a revised rigging plan must state the physics requirement after a typed proposal or feedback. Use ${physicsProposalCommand(dir, true)} or ${physicsProposalCommand(dir, false)}.`);
        }
      }
      const { path, bytes } = readPlanFile(opts['--file']!, '--file');
      if (!bytes.toString('utf8').trim()) refuse('STEP_PLAN_FILE_INVALID', `interview.step_plans: ${path} is empty; write the plan before proposing it`);
      const planHash = sha256(bytes);
      registered.set(path, planHash);
      const bound = new Map<string, string>();
      const explicitInputs: string[] = [];
      for (const input of asArray(project.inputs)) {
        if (isObject(input) && insidePath(input.path) && typeof input.sha256 === 'string' && HEX.test(input.sha256)) bound.set(input.path, input.sha256);
      }
      for (const input of extraInputs) {
        const { path: inputPath, bytes: inputBytes } = readPlanFile(input, '--input');
        const hash = sha256(inputBytes);
        if (inputPath === path && hash !== planHash) refuse('PLAN_WRITE_CONFLICT', `${path}: plan bytes changed while binding --input; retry with stable files`);
        bound.set(inputPath, hash);
        registered.set(inputPath, hash);
        explicitInputs.push(inputPath);
      }
      const rebindable = acceptedPlanRebindableInputs(project, step);
      assertCleanProjectStep(dir, trackedProjectStepPaths(dir, explicitInputs.filter(path => !rebindable.has(path))));
      const inputs = [...bound].map(([inputPath, hash]) => ({ path: inputPath, sha256: hash }));
      const current = currentStepPlan(project, step);
      if (current && current.path === path && current.sha256 === planHash && JSON.stringify(current.inputs) === JSON.stringify(inputs)
        && isDeepStrictEqual(current.motion_facts, motionFacts) && current.physics_required === physicsRequired) {
        return { stdout: json ? JSON.stringify(current, null, 2) : `plan: ${step} plan already proposed (${path})`, exit: 0 };
      }
      const motion = isObject(project.current) ? project.current.motion : undefined;
      if (motionFacts && now >= Date.parse(MOTION_PLAN_FACTS_SINCE) && isObject(motion)
        && motion.adopted === undefined && motion.motion_plan === undefined && motion.at === at) {
        refuse('STEP_PLAN_MOTION_FACTS_SAME_TIME',
          'interview.step_plans: a typed motion proposal cannot share the timestamp of an unbound motion recording. Retry with a later clock instant');
      }
      written = { schema: STEP_PLAN_SCHEMA, step, path, sha256: planHash, bytes: bytes.length, inputs, by: opts['--by']!, at, feedback: [],
        ...(motionFacts === undefined ? {} : { motion_facts: motionFacts }),
        ...(physicsRequired === undefined ? {} : { physics_required: physicsRequired }) };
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
      if (step === 'rigging' && (typeof target.physics_required === 'boolean' || hasRigPhysicsIntent(next))) {
        if (typeof target.physics_required !== 'boolean') {
          refuse(STEP_PLAN_PHYSICS_FEEDBACK_UNTYPED,
            `${feedbackPath}: this proposal has no machine-readable physics requirement. Propose the plan with ${physicsProposalCommand(dir, true)} or ${physicsProposalCommand(dir, false)}, show the typed proposal to the owner, and relay their actual reply with ${physicsFeedbackCommand(dir, "'<index>:<sha256>'")}.`);
        }
        written.physics_plan_sha256 = stepPlanProposalHash(target);
        const physics = stepPlanPhysicsFeedbackFinding(dir, target, written, feedbackPath);
        if (physics) refuse(physics.code, physics.message);
      }
      target!.feedback = [...feedback, written];
      if (written.physics_plan_sha256 !== undefined) attachRigPhysicsFeedbackToDeclaration(next, target);
    }
    // Refusals the record already carries stay; a new code/path pair refuses before any byte moves.
    // A revised plan is a new revision of the questions it covers: like an answer correction, it may leave
    // their sign-off bindings stale for re-signing. Actual typed rigging feedback can leave
    // the existing constraints row awaiting alignment, and a revised plan can reopen this step's acceptance;
    // otherwise neither writer moves refusals forward.
    const covered = (finding: Finding): boolean => {
      if (action === 'feedback' && step === 'rigging' && finding.code === PLAN_PHYSICS_DECLARATION_MISMATCH && finding.path === PHYSICS_PLAN_PATH) return true;
      // Reproposing the files can reopen this step's acceptance. The stage still needs a fresh advance.
      if (action === 'propose' && acceptedPlanFindingStep(finding) === step) return true;
      if (action === 'propose' && finding.code === 'INTERVIEW_VALUE_UNANSWERED') {
        const item = collectItems(next, { collection: loadCollection(dir) }).find(i => i.path === finding.path);
        return item !== undefined && planStepOfGuide(item.id, item.kind === 'post') === step && isUnansweredCodeReadValue(next, item);
      }
      const id = action === 'propose' ? staleSignoffAnswer(finding)?.id : undefined;
      const item = id === undefined ? undefined : collectItems(next, { collection: loadCollection(dir) }).find(i => i.id === id);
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
