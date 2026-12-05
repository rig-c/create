import { activeOwnerRule, BAR_AMENDMENT_CHRONOLOGY, BAR_AMENDMENT_OWNER_CHAT_REQUIRED, BAR_AMENDMENT_SUBJECT_GONE, BAR_AMENDMENT_CONFLICT, BAR_AMENDMENT_SUPERSEDES_INVALID, BAR_AMENDMENT_V1, BAR_AMENDMENT_V2, barRuleOutput, collectBarAmendments, entryReference, parseReferenceArgument, readBarPolicy, referenceArgument, type EntryReference } from './plan-bar-amendments.ts';
import { derivedPlanFields, derivedStatusReader, isCompactPlanStep } from './derived-plan.ts';
import { checkpointGeneration, planStepCompleted } from './plan-history.ts';
import { readVerbatim } from './record-input.ts';
import { OWNER_CHAT_FLAGS, OWNER_CHAT_USAGE, readOwnerChat } from './owner-chat.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { toolSubject } from './history-subjects.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { closeSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { asArray, checkProject, collectItems, isCurrentPathProject, isObject, loadCollection } from './check.ts';
import { PHYSICS_PLAN_PATH, PHYSICS_PLAN_STEP, PLANNED_RIG_PHYSICS_MISSING, PLANNED_RIG_PHYSICS_UNAVAILABLE } from './current.ts';
import { readProject } from './feedback.ts';
import { Refusal, refuse, USAGE_EXIT } from './refusal.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import { applyRigPhysicsDeclaration } from './rig-physics-plan.ts';
import { approvalStageOfStep, hasStageOrder } from './stages.ts';
import { shellWord } from './shell-word.ts';
import { stepHash } from './step-hash.ts';
import type { JsonObject } from './templates.ts';
import { STEP_PLAN_HELP, stepPlanCommand } from './step-plans.ts';
import { readVisibleSwayRule } from './visible-sway.ts';
import { CURRENT_POST_QUESTION } from './waypoints.ts';

export const PLAN_HELP = `plan add|revise|remove|replace <id> [<project dir>] --by <drafter> [--json]
  --phase rig|post --order <number> --does <text> --produces <text>
  --rests-on <id,id,...> --bar <text>
  --physics-required | --no-physics-required (declare true or false on the rig constraints row)
  bar-amend <id> [<project dir>] --by <operator> --reason-file <file> --quote-file <file> --bar-file <file> [--rule-file <json>]
  bar-amend <id> [<project dir>] ${OWNER_CHAT_USAGE} --reason-file <file> --bar-file <file>
    --supersedes <step>:<sha256>:<generation>:<at> (--rule-file <json> | --withdraw)
  Amend one execution bar without changing the signed step. An optional rule cites a bound Parts reading.
  An owner rule stays with the step through revisions; --supersedes names it to replace it with a new rule file,
  or with --withdraw to withdraw it, both with the owner's words.
  For routine rows in newly created projects use plan add or replace <id> [<dir>] --by <drafter>.
  Routine rows omit status. For authored rows, add and replace require the phase, order, does, produces, rests-on and bar fields.
  Revise preserves the id and can update individual authored fields, including --bar on authored rows.
  For a derived routine row (such as constraints), revise refuses --does, --produces and --bar.
  Use plan bar-amend to record owner changes to a derived routine row's execution bar.
  Replace removes the current step and adds its new definition with the same id and phase in one write.
  Revise also accepts --reason <text> alone to re-date the same definition after reviewing its answers.
  Write --does, --produces, --bar and --reason in the owner's declared language.
  Add and revise stamp the current step's drafted_at. Revise/remove/replace retain the full previous step in plan.replaced[].
  Any step may be revised, removed or replaced, signed or completed; no amendment is required
  except for the physics declaration after rigging feedback as described below.
  After rigging plan feedback, propose a typed rigging plan and tell the owner before changing
  its physics declaration. Relay actual feedback if the owner replies. Removing the declaration is refused.
  Dates follow approval ownership: parts/legacy rig update drafted_at and drafted_by,
  production rigging updates rigging_drafted_at, and post preserves plan dates.
  Each candidate passes check's refusal delta before writing.
${STEP_PLAN_HELP}`;

const FIELDS = ['phase', 'order', 'does', 'produces', 'rests_on', 'bar'];
const AUTHORED_TEXT_FLAGS = new Set(['--by', '--does', '--produces', '--bar', '--reason']);
const UNFILLED_PLACEHOLDER = /^<[^<>]+>$/;

export function planCommand(args: string[], now: number): { stdout: string; exit: number; stderr?: string } {
  const action = args[0];
  if (action === 'help' || args.includes('--help')) return { stdout: PLAN_HELP, exit: 0 };
  if (action === 'propose' || action === 'feedback') return stepPlanCommand(args, now);
  const opts: Record<string, string> = {};
  const positional: string[] = [];
  let json = false;
  let physicsRequired: boolean | undefined;
  let withdraw = false;
  const usage = (why: string): never => refuse('PLAN_OPTION_INVALID', `plan.steps: ${why}; see plan help`, USAGE_EXIT);
  if (action === 'checkpoint-withdraw') usage('checkpoint-withdraw was removed; continue the step with step-status');
  if (!['add', 'revise', 'remove', 'replace', 'bar-amend'].includes(action ?? '')) usage('expected propose, feedback, add, revise, remove, replace or bar-amend');
  const flags = ['--by', '--reason', '--reason-file', '--quote-file', '--bar-file', '--rule-file', '--supersedes', ...OWNER_CHAT_FLAGS, ...FIELDS.map(field => `--${field.replaceAll('_', '-')}`)];
  for (let index = 1; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--checkpoint-proposed' || arg.startsWith('--checkpoint-proposed=')) {
      usage('--checkpoint-proposed was removed; author the plan row without a checkpoint flag and record progress with step-status');
    }
    if (arg === '--json') json = true;
    else if (arg === '--withdraw') {
      if (withdraw) usage('--withdraw is given once');
      withdraw = true;
    } else if (arg === '--physics-required' || arg === '--no-physics-required') {
      if (physicsRequired !== undefined) usage('supply one physics requirement flag at most');
      physicsRequired = arg === '--physics-required';
    } else if (flags.includes(arg)) {
      const value = args[++index];
      if (opts[arg] !== undefined || value === undefined || !value.trim() || value.startsWith('--')) usage(`${arg} needs one nonempty value`);
      if ((action === 'replace' || action === 'revise') && AUTHORED_TEXT_FLAGS.has(arg) && UNFILLED_PLACEHOLDER.test(value.trim())) {
        usage(`${arg} needs authored text, not placeholder ${value}`);
      }
      opts[arg] = value;
    } else if (arg.startsWith('-')) usage(`unsupported option ${arg}`);
    else positional.push(arg);
  }
  const id = positional[0];
  if (!id?.trim() || positional.length > 2 || !opts['--by']) usage('supply an id, --by and one optional project directory');
  const patch: JsonObject = {};
  for (const field of FIELDS) {
    const value = opts[`--${field.replaceAll('_', '-')}`];
    if (value !== undefined) patch[field] = value;
  }
  if (physicsRequired !== undefined) {
    if (id !== PHYSICS_PLAN_STEP) usage('physics requirement flags belong to the rig constraints row');
    patch.physics_required = physicsRequired;
  }
  const amendingBar = action === 'bar-amend';
  if (opts['--reason'] && action !== 'revise') usage('--reason belongs only to revise');
  if (amendingBar && (Object.keys(patch).length || !opts['--reason-file'])) usage('bar-amend needs reason-file and takes no authored step fields');
  if (amendingBar !== (opts['--bar-file'] !== undefined)) usage('bar-amend requires bar-file; other actions do not accept it');
  const amendFlag = ['--reason-file', '--quote-file', '--rule-file', '--supersedes', ...OWNER_CHAT_FLAGS, ...(withdraw ? ['--withdraw'] : [])].find(flag => flag === '--withdraw' || opts[flag]);
  if (!amendingBar && amendFlag) usage(`${amendFlag.slice(2)} belongs only to bar-amend`);
  if (withdraw && (!opts['--supersedes'] || opts['--rule-file'])) usage('--withdraw needs --supersedes naming the owner rule and takes no rule file');
  if (opts['--supersedes'] && !withdraw && !opts['--rule-file']) usage('--supersedes needs a replacement --rule-file or --withdraw');
  let supersedes: EntryReference | undefined;
  if (opts['--supersedes']) {
    supersedes = parseReferenceArgument(opts['--supersedes']);
    if (!supersedes) usage('--supersedes needs <step>:<sha256>:<generation>:<at>');
  }
  const dir = resolve(positional[1] ?? process.cwd());
  const barPath = 'plan.bar_amendments';
  const hasOwnerChat = OWNER_CHAT_FLAGS.some(flag => opts[flag] !== undefined);
  if (supersedes) {
    if (hasOwnerChat && opts['--quote-file']) usage('remove --quote-file when using --owner-chat with --supersedes');
    if (OWNER_CHAT_FLAGS.some(flag => opts[flag] === undefined)) {
      const operation = withdraw ? '--withdraw' : `--rule-file ${shellWord(opts['--rule-file']!)}`;
      const command = `rig-create plan bar-amend ${shellWord(id!)} ${shellWord(dir)} --supersedes ${shellWord(referenceArgument(supersedes))}`
        + ` --reason-file ${shellWord(opts['--reason-file']!)} --bar-file ${shellWord(opts['--bar-file']!)} ${operation}`
        + " --by '<owner>' --owner-chat '<words file>' --said-at '<ISO>' --relayed-by '<operator>'";
      refuse(BAR_AMENDMENT_OWNER_CHAT_REQUIRED, `${barPath}: Relay the owner's exact words with this command.\n${command}`, USAGE_EXIT);
    }
  } else if (amendingBar && (hasOwnerChat || !opts['--quote-file'])) {
    usage('use --quote-file for an initial amendment. Owner relay flags belong to --supersedes');
  }
  const by = supersedes ? opts['--by']!.trim() : opts['--by']!;
  const wordsFlag = supersedes ? '--owner-chat' : '--quote-file';
  const inputFlags = amendingBar ? ['--reason-file', wordsFlag, '--bar-file', ...(opts['--rule-file'] ? ['--rule-file'] : [])] : [];
  if (inputFlags.some(flag => opts[flag] === '-')) usage('bar-amend needs retained files, not shared stdin');
  const chat = supersedes ? readOwnerChat(opts, by, now, barPath, true)! : undefined;
  const inputs = inputFlags.map(flag => ({ file: opts[flag]!, text: flag === '--owner-chat' ? String(chat!.owner_words) : readVerbatim(opts[flag]!) }));
  if (inputs.some(input => !input.text.trim())) usage('journal input files must contain nonempty text');
  const reason = inputs[0]?.text ?? '';
  const verbatim = inputs[1]?.text ?? '';
  const amendedBar = inputs[2]?.text ?? '';
  let rule: ReturnType<typeof readVisibleSwayRule>;
  if (inputs[3]) {
    try { rule = readVisibleSwayRule(JSON.parse(inputs[3].text)); } catch { /* Refuse with the same named remedy. */ }
    if (!rule) refuse('BAR_AMENDMENT_RULE_INVALID', 'plan.bar_amendments.rule: supply a supported Parts visible sway rule with an exact subject and threshold via --rule-file');
  }
  if (action === 'remove' && Object.keys(patch).length) usage('remove takes no step fields');
  const completeRow = action === 'add' || action === 'replace';
  const authoredRow = ['does', 'produces', 'bar'].some(field => patch[field] !== undefined);
  if (completeRow && FIELDS.some(field => patch[field] === undefined)) {
    let compact = false;
    if (!authoredRow) {
      try { compact = derivedPlanFields(readProject(dir).project, id) !== undefined; }
      catch (error) { if (!(error instanceof Refusal)) throw error; }
    }
    if (!compact) usage(`${action} needs every step field`);
  }
  if (action === 'revise' && Object.keys(patch).length === 0 && !opts['--reason']) usage('revise needs at least one step field or --reason');
  if (patch.phase !== undefined && patch.phase !== 'rig' && patch.phase !== 'post') usage('--phase is rig or post');
  if (patch.order !== undefined) {
    const order = Number(patch.order);
    if (!Number.isFinite(order)) usage('--order needs a finite number');
    patch.order = order;
  }
  if (patch.rests_on !== undefined) {
    const ids = String(patch.rests_on).split(',');
    if (ids.some(value => !value.trim()) || new Set(ids).size !== ids.length) usage('--rests-on needs distinct nonempty answer ids');
    patch.rests_on = ids;
  }
  // Validate the target before creating a lock, then reload under the lock.
  readProject(dir);
  const releaseJob = acquireBoundJobWrite(dir, undefined, true);
  const lock = join(dir, '.plan.lock');
  let descriptor: number;
  try { descriptor = openSync(lock, 'wx'); }
  catch { releaseJob(); refuse('PLAN_WRITE_CONFLICT', 'project.json: cannot acquire its plan writer lock; finish or recover the active plan write before retrying'); }
  try {
    const { file, project } = readProject(dir);
    const original = readFileSync(file);
    if (amendingBar && inputs.some(input => readVerbatim(input.file) !== input.text)) refuse('PLAN_WRITE_CONFLICT', 'plan.bar_amendments: input files changed while acquiring locks; restore the intended files and retry');
    if (!isObject(project.plan) || !Array.isArray(project.plan.steps)) refuse('PLAN_STEP_INVALID', 'plan.steps: must be a list in a plan object; restore the plan before drafting');
    if (project.plan.replaced !== undefined && !Array.isArray(project.plan.replaced)) refuse('PLAN_REPLACED_INVALID', 'plan.replaced: must be an append-only list; restore its original history');
    const next = structuredClone(project);
    const plan = next.plan as JsonObject;
    const steps = plan.steps as JsonObject[];
    const matches = steps.filter(step => isObject(step) && step.id === id);
    const previous = matches[0];
    const derived = (completeRow ? !authoredRow : previous?.does === undefined && previous?.produces === undefined)
      ? derivedPlanFields(project, id) : undefined;
    if (derived && ['add', 'replace', 'revise'].includes(action!)) {
      if (['does', 'produces', 'bar'].some(field => patch[field] !== undefined)) usage('routine work comes from the step plan; record owner policy with plan bar-amend');
      if (Object.entries(derived).some(([field, value]) => patch[field] !== undefined && JSON.stringify(patch[field]) !== JSON.stringify(value))) {
        usage('phase, order and answer links are derived for this row');
      }
      if (action !== 'revise') Object.assign(patch, derived);
      if (action === 'replace' && physicsRequired === undefined && previous?.physics_required === true) patch.physics_required = true;
    } else if (completeRow && FIELDS.some(field => patch[field] === undefined)) {
      usage(`${action} needs every step field`);
    }
    if (action === 'add' ? matches.length !== 0 : matches.length !== 1) refuse('PLAN_STEP_INVALID', `plan.steps[${id}]: ${action === 'add' ? 'id already exists' : 'no unique current step'}; use a distinct id for add or an existing id for revise/remove/replace`);
    const at = new Date(now).toISOString();
    let carriedLine: string | undefined;
    let physicsRebuild = false;
    if (amendingBar) {
      const findings: import('./check.ts').Finding[] = [];
      const policy = readBarPolicy(project, findings, now);
      if (findings[0]) refuse(findings[0].code, findings[0].message);
      const journal = policy.entries;
      const generation = checkpointGeneration(project, id!);
      const typed = rule !== undefined || withdraw;
      const atIdentity = (entry: JsonObject): boolean => isObject(entry.step) && entry.step.id === id
        && entry.sha256 === stepHash(previous!) && entry.generation === generation;
      const replay = journal.findLast(atIdentity);
      const sameEntry = (entry: JsonObject): boolean => entry.by === by && entry.reason === reason && entry.verbatim === verbatim
        && entry.amended_bar === amendedBar && JSON.stringify(entry.rule === null ? null : readVisibleSwayRule(entry.rule) ?? null) === JSON.stringify(withdraw ? null : rule ?? null)
        && JSON.stringify(entry.supersedes ?? null) === JSON.stringify(supersedes ?? null) && (entry.schema === BAR_AMENDMENT_V2) === typed
        && entry.source === chat?.source && entry.said_at === chat?.said_at && entry.relayed_by === chat?.relayed_by;
      // An exact replay of a recorded command appends nothing, even when a later entry replaced or withdrew it.
      const recorded = journal.findLast(entry => (typed ? entry.schema === BAR_AMENDMENT_V2 && isObject(entry.step) && entry.step.id === id : atIdentity(entry)) && sameEntry(entry));
      if (recorded) {
        const by = policy.superseded.get(recorded);
        const state = by ? `; ${by.rule === null ? 'withdrawn' : 'replaced'} by ${referenceArgument(entryReference(by))}` : '';
        return { stdout: json ? JSON.stringify(recorded, null, 2) : `plan: bar ${id} already recorded as ${referenceArgument(entryReference(recorded))}${state}`, exit: 0 };
      }
      const active = previous && activeOwnerRule(project, previous, now, policy);
      if (supersedes) {
        const current = active && entryReference(active);
        if (!current || referenceArgument(supersedes) !== referenceArgument(current)) {
          refuse(BAR_AMENDMENT_SUPERSEDES_INVALID, `plan.bar_amendments: --supersedes ${opts['--supersedes']!} is not the active owner rule of ${id}; ${current ? `name ${referenceArgument(current)}` : 'the step has no active owner rule'}`);
        }
        if (Date.parse(at) <= Date.parse(String(active!.at))) {
          refuse(BAR_AMENDMENT_CHRONOLOGY, `plan.bar_amendments: the owner's words must be recorded after the rule they replace or withdraw (${String(active!.at)}); record them after that time`);
        }
      } else if (replay && rule !== undefined && !withdraw && !active && replay.schema === BAR_AMENDMENT_V2 && replay.rule === null) {
        // The owner withdrew the rule; new words start a new chain in the same generation.
        if (Date.parse(at) <= Date.parse(String(replay.at))) {
          refuse(BAR_AMENDMENT_CHRONOLOGY, `plan.bar_amendments: the owner's words must be recorded after the withdrawal (${String(replay.at)}); record them after that time`);
        }
      } else if (replay) {
        refuse(BAR_AMENDMENT_CONFLICT, `plan.bar_amendments: ${id} already has a different amendment; retain its original policy entry`);
      } else if (active) {
        const current = entryReference(active);
        refuse(BAR_AMENDMENT_CONFLICT, `plan.bar_amendments: ${id} has an active owner rule; replace or withdraw it with plan bar-amend ${id} --supersedes ${referenceArgument(current)} and ${OWNER_CHAT_USAGE}`);
      }
      const authoredDone = !!previous && planStepCompleted(project, previous);
      const finished = authoredDone || (!!previous && derivedStatusReader(dir, project, now)(previous) === 'done');
      if (!previous || !['rig', 'post'].includes(String(previous.phase)) || typeof previous.bar !== 'string' || !previous.bar.trim()) {
        refuse('BAR_AMENDMENT_SCOPE', `plan.steps[${id}]: amendment needs one unfinished step with a bar; use the matching step`);
      }
      // A finished step takes the owner's withdrawal; a new rule waits until the step is reopened.
      if (finished && typed && !withdraw) {
        const reopen = authoredDone
          ? `rig-create plan replace ${id} ${dir} --by <drafter> with every step field`
          : `rig-create plan revise ${id} ${dir} --by <operator> --reason <text>`;
        refuse('BAR_AMENDMENT_SCOPE', `plan.steps[${id}]: the step is finished; a finished step takes a withdrawal of the owner's rule but not a new rule. Reopen it with ${reopen}, then record the rule`);
      }
      if (finished && !typed) {
        refuse('BAR_AMENDMENT_SCOPE', `plan.steps[${id}]: amendment needs one unfinished step with a bar; use the matching step`);
      }
      if (typed && (!hasStageOrder(project) || !barRuleOutput(previous))) {
        refuse('BAR_AMENDMENT_SCOPE', `plan.steps[${id}]: choose a current-path unfinished rig, motion or post step with a bound-check producer`);
      }
      plan.bar_amendments = [...journal, { schema: typed ? BAR_AMENDMENT_V2 : BAR_AMENDMENT_V1, step: structuredClone(previous),
        ...(typed ? { rule: withdraw ? null : rule! } : {}), ...(supersedes ? { supersedes } : {}),
        sha256: stepHash(previous), generation, amended_bar: amendedBar, by, at, reason, verbatim,
        ...(chat ? { owner_chat_required: true, source: chat.source!, said_at: chat.said_at!, relayed_by: chat.relayed_by! } : {}) }];
    } else {
      // An owner rule stays with the step id: revise and replace carry it, and nothing here may drop its subject.
      const ownerRule = previous && activeOwnerRule(project, previous, now);
      const subjectGone = (detail: string, remedy?: string): never => {
        const reference = entryReference(ownerRule!);
        const subject = Object.values((ownerRule!.rule as JsonObject).subject as JsonObject).join('/');
        return refuse(BAR_AMENDMENT_SUBJECT_GONE, `plan.steps[${id}]: the owner's rule names ${subject} on the ${String(barRuleOutput(ownerRule!.step as JsonObject))} output; ${detail}. ${remedy ?? `Replace or withdraw it first with plan bar-amend ${id} --supersedes ${referenceArgument(reference)} and ${OWNER_CHAT_USAGE}`}`);
      };
      if (ownerRule && action === 'remove') {
        subjectGone('removing the step drops it', `Withdraw first with the owner's words: rig-create plan bar-amend ${shellWord(id!)} ${shellWord(dir)} ${OWNER_CHAT_USAGE} --reason-file <file> --bar-file <file> --supersedes ${shellWord(referenceArgument(entryReference(ownerRule)))} --withdraw`);
      }
      if (previous !== undefined) {
        if (previous.phase !== 'rig' && previous.phase !== 'post') refuse('PLAN_STEP_INVALID', `plan.steps[${id}].phase: restore rig or post before drafting`);
        if (action === 'replace' && patch.phase !== previous.phase) refuse('PLAN_STEP_INVALID', `plan.steps[${id}].phase: replace keeps the phase ${String(previous.phase)}; use the same phase`);
      }
      if (previous !== undefined) {
        const revisionReason = opts['--reason'] ?? (Object.entries(patch).some(([key, value]) => JSON.stringify(value) !== JSON.stringify(previous[key]))
          ? 'Revise the authored step fields.' : 'Recheck the step against its recorded answers.');
        plan.replaced = [...asArray(plan.replaced), { step: structuredClone(previous), sha256: stepHash(previous),
          action: action === 'revise' ? 'revised' : 'removed', at, by: opts['--by']!, ...(action === 'revise' ? { reason: revisionReason } : {}) }];
        const index = steps.indexOf(previous);
        if (action === 'revise') {
          // Keep checkpoint bytes and execution history, including the status of explicitly tracked rows.
          const revised: JsonObject = { ...previous, ...patch, drafted_at: at };
          if (isCompactPlanStep(next, revised)) delete revised.status;
          steps[index] = revised;
        } else steps.splice(index, 1);
      }
      if (action === 'add' || action === 'replace') {
        steps.push({ id: id!, ...patch, ...(derived ? {} : { status: 'pending' }), drafted_at: at });
      }
      if (action === 'add' || action === 'replace' || (action === 'revise' && patch.order !== undefined)) {
        steps.sort((a, b) => Number(a.order) - Number(b.order));
      }
      const updated = steps.find(step => isObject(step) && step.id === id);
      if (ownerRule && updated) {
        if (barRuleOutput(updated) !== barRuleOutput(ownerRule.step as JsonObject)) subjectGone(`the ${action}d step reads ${String(barRuleOutput(updated) ?? 'no Parts check')} instead`);
        const reference = entryReference(ownerRule);
        plan.bar_carries = [...asArray(plan.bar_carries), { step: id!, sha256: stepHash(updated), generation: checkpointGeneration(next, id!), carries: reference }];
        const subject = Object.values((ownerRule.rule as JsonObject).subject as JsonObject).join('/');
        carriedLine = `plan: carried the owner's rule on ${subject} (threshold ${String((ownerRule.rule as JsonObject).threshold_px)} output px, ${referenceArgument(reference)}); withdrawing or replacing it takes plan bar-amend ${id} --supersedes ${referenceArgument(reference)} with ${OWNER_CHAT_USAGE}`;
      }
      if (updated && id === PHYSICS_PLAN_STEP && typeof updated.physics_required === 'boolean' && updated.phase !== 'rig') {
        usage('physics requirement flags belong to the rig constraints row');
      }
      if (id === PHYSICS_PLAN_STEP && (previous?.phase === 'rig' || updated?.phase === 'rig')) {
        const finding = applyRigPhysicsDeclaration(dir, project, plan, previous, updated);
        if (finding) refuse(finding.code, finding.message);
        // An authorized declaration can be written before its replacement rig. Do not reopen
        // a completed explicit row implicitly or waive the refusal for another operation/path.
        physicsRebuild = physicsRequired === true && previous?.physics_required !== true
          && updated?.phase === 'rig' && isObject(project.current) && isObject(project.current.rig)
          && previous?.status !== 'done';
      }
      const changedSteps = [previous, updated].filter(isObject);
      const ownerships = new Set(changedSteps.map(step => approvalStageOfStep(step.phase as 'rig' | 'post', id!, hasStageOrder(project))));
      if (ownerships.has('plan-approved')) {
        plan.drafted_by = opts['--by']!;
        plan.drafted_at = at;
      }
      if (ownerships.has('rigging-interview')) plan.rigging_drafted_at = at;
    }

    const amendmentFindings: import('./check.ts').Finding[] = [];
    collectBarAmendments(next, amendmentFindings, now);
    if (amendmentFindings[0]) refuse(amendmentFindings[0].code, amendmentFindings[0].message);
    // Refusals the record already carries stay; a new code/path pair, or one more copy of a carried one, refuses.
    const fresh = newFindings(baselineOf(checkProject(dir, project, { now })), checkProject(dir, next, { now }).refusals)
      .find(finding => !(physicsRebuild && finding.path === PHYSICS_PLAN_PATH
        && (finding.code === PLANNED_RIG_PHYSICS_MISSING || finding.code === PLANNED_RIG_PHYSICS_UNAVAILABLE)));
    if (fresh !== undefined) refuse(fresh.code, fresh.message);
    let stderr: string | undefined = json ? carriedLine : undefined;
    if (action === 'add' && id === 'composition' && patch.phase === 'post' && asArray(patch.rests_on).includes(CURRENT_POST_QUESTION)) {
      const items = collectItems(project, { collection: loadCollection(dir, project) });
      const basis = items.find(item => item.kind === 'post' && item.id === CURRENT_POST_QUESTION);
      if (basis?.state.state === 'silent' && isCurrentPathProject(project, items)) {
        stderr = `rig-create: WARN PLAN_STEP_ANSWER_PENDING: plan.steps[composition]: ${basis.path} is unanswered. `
          + `Record the owner's answer with rig-create interview-answer ${CURRENT_POST_QUESTION}, then review the row and run `
          + 'rig-create plan revise composition --by <drafter> --reason <text> before direction work.';
      }
    }
    assertCleanProjectStep(dir, ['project.json']);
    const temporary = join(dirname(file), `.plan-${process.pid}-${crypto.randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { flag: 'wx' });
      if (!readFileSync(file).equals(original)) refuse('PLAN_WRITE_CONFLICT', 'project.json: changed while drafting; reload it and retry the plan command');
      if (amendingBar && inputs.some(input => readVerbatim(input.file) !== input.text)) refuse('PLAN_WRITE_CONFLICT', 'plan.bar_amendments: input files changed before commit; restore the intended files and retry');
      renameSync(temporary, file);
    } finally { rmSync(temporary, { force: true }); }
    commitToolWrite(dir, `plan ${action}`, ['project.json'], original, toolSubject(`plan ${action}`, `row ${id!}`));
    return { stdout: json ? JSON.stringify(plan, null, 2) : `plan: ${action} ${id} by ${opts['--by']} at ${at}${carriedLine ? `\n${carriedLine}` : ''}`,
      exit: 0, ...(stderr === undefined ? {} : { stderr }) };
  } finally {
    closeSync(descriptor);
    rmSync(lock);
    releaseJob();
  }
}
