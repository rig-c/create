/** Public record writers; validation precedes every project write. */
import { acquireCandidateRecordWrite, candidatePickPreflight, retireSupersededCandidates, type CandidatePick } from './candidate-command.ts';
import { candidateSubmitMessage, CANDIDATE_SUBMIT_REFUSED, DISCARD_CANDIDATE_SUBMIT } from './candidate-submit.ts';
import { OWNER_CHAT_FLAGS, readOwnerChat } from './owner-chat.ts';
import { prepareOwnerChatCommit } from './owner-chat-commit.ts';
import { validateCameraOptions, validateOtherCameraFragments } from './camera-choice.ts';
import { prepareInterviewCommentClosure } from './interview-comment-closures.ts';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { acquireBoundJobWrite } from './job-writer.ts';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { asArray, checkProject, collectItems, isObject, loadCollection, type Item } from './check.ts';
import { currentStepPlan, planStepOfGuide, STEP_PLAN_SOURCE, stepPlanValue, VALUE_QUESTIONS } from './stages.ts';
import { stepPlanQuoteFinding } from './step-plans.ts';
import { CURRENT_POST_QUESTION, SECTIONLESS_POST_ITEMS, WAYPOINT_ASKS } from './waypoints.ts';
import { readProject } from './feedback.ts';
import { shortHistoryId, toolListSubject, toolSubject } from './history-subjects.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { assertStepPlanMeshesValue } from './meshes-bust.ts';
import { readVerbatim } from './record-input.ts';
import { assertTurnBody } from './rig-version.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { baselineOf, findingKey, newFindings, stoppedEarly } from './refusal-baseline.ts';
import { CHOICE_ORDER_SPEC, ChoiceError, assembleFragments, choiceAdoption, literalFile, optionFile, postCompositionWindFindings, refusalBaseline, selection, sha256, validateChoice, validateContext, validateSet } from './choices.ts';
import { trackableBoundPaths } from './structure.ts';
import type { Json, JsonObject } from './templates.ts';
import { eligibleBoundPaths, isEligibleBoundPath } from './writer-commit-paths.ts';
import { type Args, usage, parse, itemAt, readText, jsonFile, run, checkNewAnswer } from './choice-writer-input.ts';
import { validateTiledTiming, offeredPostValues } from './choice-writer-timing.ts';
import { prepareInterviewAnswer, applyInterviewAnswer, INTERVIEW_OWNER_CHAT_REMEDY, refusePostOwnerChoice } from './choice-answer-draft.ts';

export { CHOICE_HELP } from './choice-writer-input.ts';

/** Partial interviews may retain unrelated pre-existing refusals, but a writer cannot add a new one. */
export function save(file: string, dir: string, original: JsonObject, candidate: JsonObject, now: number, baseline: JsonObject[] = [],
  recordedAnswers: readonly { id: string; correction: boolean }[] = [], originalBytes?: Buffer, beforeWrite?: () => void): void {
  const asRead = checkProject(dir,original,{now,rawStageReport:true});
  const counts = baselineOf(asRead);
  // A pending answer's stored baseline widens the record's own; it never stands in for a check that stopped early.
  if (!stoppedEarly(asRead)) for (const f of baseline) {
    const k = findingKey({ code: String(f.code), path: String(f.path) });
    counts.set(k,Math.max(counts.get(k) ?? 0,Number(f.count)));
  }
  const findings = newFindings(counts,checkProject(dir,candidate,{now}).refusals);
  const staleBinding = (finding: (typeof findings)[number], id: string): boolean =>
    finding.code === 'SIGNOFF_ANSWERS_STALE' && finding.path.endsWith(`.answer_hashes[${id}]`);
  const unsignedAnswers = recordedAnswers.filter(({ id, correction }) => correction && findings.some(finding => staleBinding(finding, id))).map(({ id }) => id);
  const stepsToRevise = new Set<string>();
  if (recordedAnswers.length && isObject(candidate.plan)) {
    for (const step of asArray(candidate.plan.steps).filter(isObject)) {
      const basis = asArray(step.rests_on);
      const stepPath = `plan.steps[${String(step.id)}]`;
      if (recordedAnswers.some(({ id }) => basis.includes(id))) stepsToRevise.add(stepPath);
    }
  }
  // A guide correction can also require its already-run steps to be re-signed.
  // Record an answer before asking for additions or revisions to steps that depend on it.
  const recordsTurn = asRead.effective_stage === 'rigging-interview' && recordedAnswers.some(({ id }) => id === 'turn');
  const first = findings.find(finding => !unsignedAnswers.some(id => staleBinding(finding, id))
    && !(finding.code === 'PLAN_STEP_PREDATES_ANSWER' && stepsToRevise.has(finding.path))
    && !(finding.code === 'RIG_DEPTH_PLAN_MISSING' && finding.path === 'plan.steps[turn]' && recordsTurn));
  if (first) refuse(first.code,first.message);
  if (originalBytes && !readFileSync(file).equals(originalBytes)) refuse('REVIEW_ACT_SOURCE_STALE', 'project.json: record changed during interview validation; retry against the current job');
  beforeWrite?.();
  const tmp = join(dirname(file), `.interview-${process.pid}-${crypto.randomUUID()}.tmp`);
  writeFileSync(tmp,`${JSON.stringify(candidate,null,2)}\n`, { flag: 'wx' }); renameSync(tmp,file);
}

export function interviewOptionsCommand(args: string[], now: number): string { return run(() => {
  const opts = parse(args,['--file','--adopt']);
  if (opts.adopt) {
    if (opts.positional.length > 1 || Object.keys(opts.one).length) usage('--adopt takes only a project folder');
  } else if (opts.positional.length > 2 || !opts.one['--file']) usage('question and --file required');
  const dir = resolve(opts.positional[opts.adopt ? 0 : 1] ?? process.cwd());
  const release = acquireBoundJobWrite(dir, { kind: 'record-only', writer: 'interview' }, true);
  let changedPostSet = false;
  try {
    const {file,project,bytes} = readProject(dir); const next = structuredClone(project);
    const persist = (output: string, subject: string, assets: readonly string[] = [], revalidate?: () => void): string => {
      const recordPaths = ['project.json'];
      save(file, dir, project, next, now, [], [], undefined, () => {
        assertCleanProjectStep(dir, recordPaths);
        if (!readFileSync(file).equals(bytes)) refuse('INTERVIEW_OPTIONS_STALE', 'project.json: record changed during interview validation; retry against the current record');
        if (assets.length) assertCleanProjectStep(dir, assets, true);
        revalidate?.();
      });
      const paths = [...recordPaths, ...assets];
      commitToolWrite(dir, 'interview-options', paths, bytes, subject);
      return output;
    };
    if (opts.adopt) {
      const interview = isObject(next.interview) ? next.interview : null;
      if (interview && interview.order === undefined && isObject(interview.post)) {
        const atPostInterview = project.stage === 'post-interview' || (project.stage === 'direction'
          && checkProject(dir,project,{now,rawStageReport:true}).effective_stage === 'post-interview');
        if (!atPostInterview) refuse('INTERVIEW_CHOICE_INVALID', 'interview.post: for post-only choices, advance to direction before interview-options --adopt; for full adoption, first adopt the split stage order with a fresh parts/rigging interview (docs/INTERVIEW.md)');
        if (interview.post.choices_adopted_at !== undefined) {
          if (!Number.isFinite(Date.parse(String(interview.post.choices_adopted_at)))) refuse('INTERVIEW_CHOICE_INVALID', 'interview.post: restore the original valid choices_adopted_at');
          return 'interview: post choices already adopted; original date preserved';
        }
        interview.post.choices_adopted_at = new Date(now).toISOString();
        return persist('interview: post choices adopted; stage order and earlier answers preserved',
          toolSubject('interview-options', 'adopt post choices'));
      }
      if (!interview || !isObject(interview.order) || !['rig-create/stage-order@1', CHOICE_ORDER_SPEC].includes(String(interview.order.spec))) refuse('INTERVIEW_CHOICE_INVALID','interview.order: first adopt the split stage order with a fresh parts/rigging interview; then adopt choices');
      if (interview.order.spec === CHOICE_ORDER_SPEC) return 'interview: choices already adopted; original dates preserved';
      interview.order = {...interview.order,spec:CHOICE_ORDER_SPEC,choices_adopted_at:new Date(now).toISOString()};
      return persist('interview: choices adopted; earlier answers preserved',
        toolSubject('interview-options', `adopt ${CHOICE_ORDER_SPEC}`));
    }
    const item = itemAt(next,dir,opts.positional[0]); const path = opts.one['--file'];
    if (!isEligibleBoundPath(path)) {
      refuse('INTERVIEW_OPTIONS_FILE', `${item.path}: retain the option set under evidence/interview/ (outside scratch/ and reserved paths) before registering it`);
    }
    let binding: { path: string; sha256: string };
    try { binding = {path,sha256:sha256(readFileSync(literalFile(dir,path)))}; } catch (e) { throw new ChoiceError('INTERVIEW_OPTIONS_FILE',String(e)); }
    const {set} = optionFile(dir,binding); validateSet(next,item,set,loadCollection(dir)); validateContext(dir,next,set,now,true);
    const validateWind = (): string[] => {
      const paths = new Set<string>();
      const [finding] = postCompositionWindFindings(dir, next, set, binding.path, now, paths);
      if (finding) refuse(finding.code, finding.message);
      return [...paths];
    };
    const windEvidence = validateWind();
    const cameraScenes = validateCameraOptions(dir, set);
    const validateTiming = () => validateTiledTiming(dir, next, item.id, offeredPostValues(set, binding.path), now, true);
    validateTiming();
    const contextStructure = isObject(set.context) && set.context.kind === 'current-parts'
      && isObject(set.context.structure) && typeof set.context.structure.path === 'string' && typeof set.context.structure.sha256 === 'string'
      ? [{ path: set.context.structure.path, sha256: set.context.structure.sha256 }]
      : [];
    if (choiceAdoption(next, item) === null) refuse('INTERVIEW_CHOICE_REQUIRED',`${item.path}: adopt choices before drafting a new question`);
    // A retained path/id may never be reused with a different hash, even after answer replacement.
    for (const other of [...collectItems(next,{collection:loadCollection(dir)}), ...(item.path === 'intake.choice.answer' ? [item] : [])]) {
      const bindings = [other.record.pending_options, ...[other.raw,...asArray(other.record.history)].filter(isObject).map(a => isObject(a.choice) ? a.choice.set : undefined)];
      for (const old of bindings) if (isObject(old)) {
        if (old.path === path && !equal(old,binding)) refuse('INTERVIEW_OPTIONS_FILE',`${item.path}: option path is already bound to other bytes; retain the original and use a new set id/path`);
        const retained = optionFile(dir,old).set;
        if (retained.id === set.id && !equal(old,binding)) refuse('INTERVIEW_OPTIONS_FILE',`${item.path}: option id is already retained; use a new id/path for a redraft`);
      }
    }
    if (equal(item.record.pending_options, binding)
      && (item.id !== CURRENT_POST_QUESTION || item.record.pending_options_registered_at !== undefined)) return JSON.stringify(binding);
    item.record.pending_options = binding;
    if (item.id === CURRENT_POST_QUESTION) item.record.pending_options_registered_at = new Date(now).toISOString();
    const assets = [
      ...eligibleBoundPaths([binding.path]),
      ...trackableBoundPaths(dir, [...cameraScenes.map(scene => scene.path), ...contextStructure.map(entry => entry.path), ...windEvidence]),
    ];
    const output = persist(JSON.stringify(binding), toolSubject('interview-options', `${item.id} (${String(set.id)})`), assets, () => {
      optionFile(dir, binding);
      validateCameraOptions(dir, set);
      validateWind();
      validateTiming();
      for (const entry of contextStructure) {
        let actual: string | undefined;
        try { actual = sha256(readFileSync(literalFile(dir, entry.path))); } catch { actual = undefined; }
        if (actual !== entry.sha256) throw new ChoiceError('INTERVIEW_OPTIONS_STALE', `${entry.path}: context file changed or escaped; redraft against current retained context`);
      }
    });
    changedPostSet = item.kind === 'post';
    return output;
  } finally {
    release();
    if (changedPostSet) retireSupersededCandidates(dir, now);
  }
}); }

function closeInterviewComment(args: string[], now: number): string {
  if (args.indexOf('--close-comment') !== args.lastIndexOf('--close-comment')) usage('duplicate --close-comment');
  const { positional, one } = parse(args.filter(arg => arg !== '--close-comment'),
    ['--job', '--act', '--order', '--by', '--reason-file', '--resolved-by-answer']);
  const [question, directory] = positional;
  const jobId = one['--job'];
  const actId = one['--act'];
  const orderText = one['--order'];
  const reasonFile = one['--reason-file'];
  if (!question || positional.length > 2 || !jobId || !actId || !orderText || !one['--by'] || !reasonFile) {
    usage('--close-comment requires a source question, --job, --act, --order, --by agent and --reason-file');
  }
  if (one['--by'] !== 'agent') refuse('INTERVIEW_COMMENT_CLOSURE_INVALID', 'project.json.interview_comment_closures: name the agent with --by agent');
  const order = /^[1-9]\d*$/.test(orderText) ? Number(orderText) : NaN;
  const reason = readVerbatim(reasonFile);
  const dir = resolve(directory ?? process.cwd());
  const release = acquireBoundJobWrite(dir, { kind: 'record-only', writer: 'interview' }, true);
  try {
    const { file, project, bytes } = readProject(dir);
    const { row, replay } = prepareInterviewCommentClosure(dir, project, now, { jobId, actId, question, order }, reason, one['--resolved-by-answer']);
    if (!replay) {
      const next = { ...project, interview_comment_closures: [...asArray(project.interview_comment_closures), row] };
      save(file, dir, project, next, now, [], [], bytes, () => assertCleanProjectStep(dir, ['project.json']));
      commitToolWrite(dir, 'interview-answer', ['project.json'], bytes,
        toolSubject('interview-answer', `close comment ${question} ${shortHistoryId(actId)}#${order}`));
    }
    return JSON.stringify(row);
  } finally { release(); }
}

export function interviewAnswerCommand(args: string[], now: number): string { return run(() => {
  if (args.some(arg => arg === '--batch' || arg.startsWith('--batch='))) {
    refuse('SIGNOFF_FROM_REVIEW_REMOVED', `project.json.interview: interview-answer --batch and --from-review were removed; relay the owner's answer with ${INTERVIEW_OWNER_CHAT_REMEDY}`, USAGE_EXIT);
  }
  if (args.some(arg => arg === '--from-review' || arg.startsWith('--from-review='))) {
    refuse('SIGNOFF_FROM_REVIEW_REMOVED', `project.json.interview: interview-answer --from-review was removed; relay the owner's answer with ${INTERVIEW_OWNER_CHAT_REMEDY}`, USAGE_EXIT);
  }
  if (args.includes('--close-comment')) return closeInterviewComment(args, now);
  if (args.includes('--picks-file')) refuse('INTERVIEW_PICKS_FILE_REMOVED', `project.json: --picks-file was removed; relay the owner's answer with ${INTERVIEW_OWNER_CHAT_REMEDY}`, USAGE_EXIT);
  const opts = parse(args,['--set','--sha256','--by','--note-file','--source','--why-file','--job','--publication',DISCARD_CANDIDATE_SUBMIT,...OWNER_CHAT_FLAGS],['--pick','--other','--other-fragment']);
  if (opts.positional.length > 2 || !opts.one['--set'] || !opts.one['--sha256'] || !opts.one['--by']) usage('question and --set/--sha256/--by required');
  if (opts.one['--owner-chat'] !== undefined && opts.one['--by']?.toLowerCase() === 'agent') refuse('INTERVIEW_CHOICE_INVALID', 'project.json.interview: --by must name the owner; relay owner words without claiming agent authority');
  const chat = readOwnerChat(opts.one, opts.one['--by'], now, 'project.json.interview');
  if ((opts.one['--job'] !== undefined || opts.one['--publication'] !== undefined) && (!chat || !opts.one['--job'] || !opts.one['--publication'])) {
    refuse('INTERVIEW_PUBLICATION_INVALID', 'project.json.interview: pass both --job and --publication with an --owner-chat relay that cites Review', USAGE_EXIT);
  }
  const dir = resolve(opts.positional[1] ?? process.cwd());
  const release = acquireBoundJobWrite(dir, { kind: 'record-only', writer: 'interview' }, true);
  let answeredPostSet = false;
  let candidatePick: CandidatePick | undefined;
  let releaseCandidates: (() => void) | undefined;
  try {
    const {file,project} = readProject(dir);
    const original = readFileSync(file);
    // The parsed record and the hash must describe the same snapshot.
    let captured: unknown;
    try { captured = JSON.parse(original.toString('utf8')); } catch { /* The record changed during the read. */ }
    if (!equal(project, captured)) refuse('REVIEW_ACT_SOURCE_STALE', 'project.json: record changed during interview read; retry against the current job');
    const singleItem = itemAt(project, dir, opts.positional[0]);
    const draft = prepareInterviewAnswer(dir, project, singleItem, opts, now, chat, original);
    const discardReason = opts.one[DISCARD_CANDIDATE_SUBMIT]?.trim();
    if (opts.one[DISCARD_CANDIDATE_SUBMIT] !== undefined && (!discardReason || singleItem.kind !== 'post' || !opts.many['--pick'])) {
      usage(`${DISCARD_CANDIDATE_SUBMIT} requires a post pick and a nonblank reason`);
    }
    if (singleItem.kind === 'post' && opts.many['--pick']) {
      candidatePick = { question: singleItem.id, setSha256: opts.one['--sha256'] };
      releaseCandidates = acquireCandidateRecordWrite(dir);
      const { outstanding, finalized } = candidatePickPreflight(dir, candidatePick);
      candidatePick.finalized = finalized;
      if (outstanding.length && !discardReason) refuse(CANDIDATE_SUBMIT_REFUSED, candidateSubmitMessage(outstanding[0]!));
      if (discardReason && outstanding.length) {
        draft.answer.candidate_submit_discards = outstanding.map(row => ({
          ...row, by: chat?.relayed_by ?? opts.one['--by'], at: new Date(now).toISOString(), reason: discardReason,
        }));
      }
    }
    const next = structuredClone(project);
    assertTurnBody(draft.item.id, draft.answer, draft.item.path);
    applyInterviewAnswer(dir, next, draft);
    const assets = [...draft.assets];
    save(file,dir,project,next,now,[],[{ id: draft.item.id, correction: draft.correction }],original,() => {
      assertCleanProjectStep(dir, ['project.json']);
      const ownerInput = prepareOwnerChatCommit(dir, opts.one['--owner-chat'], chat);
      if (ownerInput) assets.push(ownerInput.path);
      if (assets.length) assertCleanProjectStep(dir, assets, true);
      if (draft.assets.length) {
        validateOtherCameraFragments(dir, draft.item.id, asArray((draft.answer.choice as JsonObject).picks).filter(isObject));
      }
      draft.validateTiming();
    });
    const picks = asArray(isObject(draft.answer.choice) ? draft.answer.choice.picks : undefined).filter(isObject);
    const pickTokens = picks.map(pick => picks.length === 1 && pick.ask === draft.item.id
      ? String(pick.option_id)
      : `${String(pick.ask)}:${String(pick.option_id)}`);
    const answerSubject = toolListSubject('interview-answer', `${draft.item.id} = `, pickTokens, chat ? ' (relayed)' : '');
    commitToolWrite(dir, 'interview-answer', ['project.json', ...assets], original, answerSubject);
    answeredPostSet = draft.item.kind === 'post';
    if (draft.warning) process.stderr.write(`rig-create: WARN ${draft.warning.code}: ${draft.warning.message}\n`);
    return JSON.stringify(draft.answer);
  } finally {
    releaseCandidates?.();
    release();
    if (answeredPostSet) retireSupersededCandidates(dir, now, candidatePick);
  }
}); }

/** Asks a waypoint's step-plan value covers, filtered as ask coverage filters them. */
function stepPlanAsks(dir: string, project: JsonObject, item: Item, value: Json): JsonObject[] | undefined {
  const asks = item.kind === 'waypoint' ? WAYPOINT_ASKS[item.id] : undefined;
  if (asks === undefined) return undefined;
  const rig = collectItems(project, { collection: loadCollection(dir) }).find(i => i.id === 'rig_type')?.state;
  const rigValue = rig?.state === 'user' ? rig.answer.value
    : rig?.state === 'delegated' && isObject(rig.answer.agent_decision) ? rig.answer.agent_decision.value : null;
  const visible = isObject(value) && value.project === 'visible';
  return asks.filter(ask => (ask.id !== 'ground' || item.id !== 'assemble' || visible)
    && (ask.required_for === undefined || (ask.required_for === 'fullscreen.game_logic' ? rigValue === 'fullscreen.game_logic' : rigValue !== 'fullscreen.game_logic')))
    .map(ask => ({ id: ask.id, state: 'delegated' }));
}

/** A value code reads, delegated under the current step plan; the plan's prose states it (STEP_PLAN_VALUE_UNSAID). */
function stepPlanDecision(opts: Args, now: number): string {
  if (opts.many['--fragment'] || !opts.one['--plan-quote-file']) usage('a step plan value takes --value-file and --plan-quote-file, without --fragment');
  const dir = resolve(opts.positional[1] ?? process.cwd());
  const release = acquireBoundJobWrite(dir, { kind: 'record-only', writer: 'interview' }, true);
  try {
    const {file,project,bytes} = readProject(dir); const next = structuredClone(project);
    const item = itemAt(next,dir,opts.positional[0]);
    if (!VALUE_QUESTIONS.includes(item.id)) usage(`${item.id}: no code reads its value; under a step plan it stays unanswered`);
    const step = planStepOfGuide(item.id, item.kind === 'post'); const plan = currentStepPlan(next, step);
    if (!plan) refuse('STEP_PLAN_MISSING', `${item.path}: propose the ${step} plan with plan propose ${step} before recording its values`);
    const prior = item.state.state === 'silent' ? undefined : isObject(item.raw) && stepPlanValue(next, item, item.raw) ? item.raw : null;
    if (prior === null) refuse('INTERVIEW_CHOICE_INVALID', `${item.path}: already answered; a step plan value fills only a silent question`);
    checkNewAnswer(dir,next,item);
    const quote = readText(opts.one['--plan-quote-file'] as string).trim(); if (!quote) usage('--plan-quote-file is empty');
    const reasoning = readText(opts.one['--reasoning-file'] as string); const value = jsonFile(opts.one['--value-file'] as string);
    const at = new Date(now).toISOString(); const by = opts.one['--by'] as string; const asks = stepPlanAsks(dir,next,item,value);
    const answer: JsonObject = { delegated: true, by, at, source: STEP_PLAN_SOURCE, step_plan: { step, sha256: plan.sha256 as string }, plan_quote: quote,
      ...(asks ? { asks } : {}), agent_decision: { by, at, reasoning, value } };
    assertTurnBody(item.id, answer, item.path);
    assertStepPlanMeshesValue(item.id, answer, item.path);
    const warning = stepPlanQuoteFinding(dir, item, step, plan, quote, true);
    if (prior) item.record.history = [...asArray(item.record.history), prior];
    item.record[item.kind === 'framing' ? 'answer' : 'guide'] = answer;
    // Like every other answer writer: steps resting on the new value are marked for revision, not refused.
    save(file,dir,project,next,now,[],[{ id: item.id, correction: false }],bytes,() => assertCleanProjectStep(dir, ['project.json']));
    commitToolWrite(dir, 'interview-decision', ['project.json'], bytes,
      toolSubject('interview-decision', `${item.id} (${step} plan ${String(plan.sha256).slice(0, 8)})`));
    if (warning) process.stderr.write(`rig-create: WARN ${warning.code}: ${warning.message}\n`);
    return JSON.stringify(answer);
  } finally { release(); }
}

export function interviewDecisionCommand(args: string[], now: number): string { return run(() => {
  const opts = parse(args,['--by','--reasoning-file','--value-file','--plan-quote-file'],['--fragment']);
  if (opts.positional.length > 2 || !opts.one['--by'] || !opts.one['--reasoning-file']) usage('question, --by and --reasoning-file required');
  const question = opts.positional[0];
  if (question !== undefined && SECTIONLESS_POST_ITEMS.includes(question)) refusePostOwnerChoice(question);
  if (opts.one['--value-file'] !== undefined) return stepPlanDecision(opts, now);
  if (opts.one['--plan-quote-file'] !== undefined) usage('--plan-quote-file goes with --value-file');
  const dir = resolve(opts.positional[1] ?? process.cwd());
  const release = acquireBoundJobWrite(dir, { kind: 'record-only', writer: 'interview' }, true);
  try {
    const {file,project,bytes} = readProject(dir); const next = structuredClone(project);
    const item = itemAt(next,dir,opts.positional[0]); checkNewAnswer(dir,next,item);
    if (!isObject(item.raw) || !isObject(item.raw.choice)) refuse('INTERVIEW_CHOICE_INVALID',`${item.path}: explicitly choose auto before writing a decision`);
    const {set} = optionFile(dir,item.raw.choice.set); validateContext(dir,next,set,now,true);
    const result = selection(set,item.raw.choice); const supplied = opts.many['--fragment'] ?? new Map<string,string>();
    if (!result.autos.length || supplied.size !== result.autos.length || [...supplied.keys()].some(k => !result.autos.includes(k))) usage('supply exactly the auto asks with --fragment');
    const fragments = result.autos.map(ask => ({ask,fragment:jsonFile(supplied.get(ask) as string)}));
    const pending = isObject(item.raw.agent_decision) && equal(Object.keys(item.raw.agent_decision),['covers']);
    const baseline = pending ? refusalBaseline(item.raw) : [];
    item.raw.agent_decision = {by:opts.one['--by'],at:new Date(now).toISOString(),reasoning:readText(opts.one['--reasoning-file']),covers:result.autos.join(','),fragments,value:assembleFragments(String((set.assembly as JsonObject).rule),fragments.map(f=>f.fragment))};
    assertTurnBody(item.id,{agent_decision:item.raw.agent_decision},item.path);
    validateChoice(dir,next,item,item.raw);
    save(file,dir,project,next,now,baseline,[{id:item.id,correction:false}],bytes,() => assertCleanProjectStep(dir, ['project.json']));
    const decisionSubject = result.autos.length === 1 && result.autos[0] === item.id
      ? toolSubject('interview-decision', `${item.id} (auto)`)
      : toolListSubject('interview-decision', `${item.id} (auto `, result.autos, ')');
    commitToolWrite(dir, 'interview-decision', ['project.json'], bytes, decisionSubject);
    return JSON.stringify(item.raw.agent_decision);
  } finally { release(); }
}); }
