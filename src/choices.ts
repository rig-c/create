/** Per-ask proposals and human selections. No producer is run or measurement derived here. */
import { SceneError, committedScene } from './scene.ts';
import { acceptedReviewVerdict, readVersions } from './review.ts';
import { isDeepStrictEqual as equal } from 'node:util';
import { answered, asArray, collectItems, collectSignoffs, collectionQuestion, loadCollection, isDecision, isObject, type Ctx, type Finding, type Item } from './check.ts';
import { withProjectRestore } from './project-carry.ts';
import { COMPOSE_WIND_COMMAND, COMPOSE_WIND_GUIDANCE, composeWindDeclaration, composeWindEnforced, composeWindOptionFindings, DIRECTION_PHYSICS_CLIP_UNDECLARED, readComposeWind, readComposeWindResult, undeclaredComposeWind, type PhysicsOnlyClips } from './compose-wind.ts';
import { OWNER_CHAT_SOURCE, ownerChatAuthorityFinding } from './owner-chat.ts';
import { matchesInterviewPublication } from './interview-publication.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { sorted } from './step-hash.ts';
import { approvalStageOfGuide, currentStepPlan, hasStageOrder, interviewStageOfGuide, stepPlanValue } from './stages.ts';
import { WAYPOINT_ASKS } from './waypoints.ts';
import type { Json, JsonObject } from './templates.ts';
import { OPTIONS_SPEC, CHOICE_SPEC, FRAMING_DECISION_MISSING, CHOICE_ANSWERS_SINCE, sha256, text, date, ID_PATTERN, id, objects, ChoiceError, fail, invalid, badChoice, choiceAdoption, optionFile } from './choices-files.ts';
import { validateContext, validateAnsweredContext } from './choices-context.ts';
import { assemble, checkConstraints, finiteFragment, sameChoiceValue as sameFragmentValue } from './choices-fragments.ts';
import { compositionChronology } from './choices-chronology.ts';

export { OPTIONS_SPEC, CHOICE_SPEC, FRAMING_DECISION_MISSING, CHOICE_ANSWERS_SINCE, SCENE_CONTEXT_SINCE, INTERVIEW_PAINTING_FIRST_SINCE, sha256, ChoiceError, choiceAdoption, literalFile, optionFile } from './choices-files.ts';
export { expectedRigContextKind, currentRigOptionContext, optionContext, compositionModelIdleDuration, declaredCompositionDuration, compositionOptionLabel, compositionOptionText, validateContext, optionContextFiles, postOptionRigWasReplaced } from './choices-context.ts';

export { CHOICE_ORDER_SPEC } from './stages.ts';
function resolvedValue(project: JsonObject, question: string, collection: JsonObject | null = null): Json | undefined {
  const item = collectItems(project, { collection }).find(i => i.id === question);
  if (item?.state.state === 'user') return item.state.answer.value;
  if (item?.state.state === 'delegated' && isObject(item.state.answer.agent_decision)) return item.state.answer.agent_decision.value;
  return undefined;
}
/** Ground is applicable if any offered projection can choose visible; a core pick must explicitly constrain it. */
export function applicableAsks(project: JsonObject, item: Item, set?: JsonObject, collection: JsonObject | null = null): string[] {
  if (item.kind !== 'waypoint') return [item.id];
  if (!Object.hasOwn(WAYPOINT_ASKS, item.id)) return [];
  const rig = resolvedValue(project, 'rig_type',collection);
  const projection = objects(set?.asks).find(a => a.id === 'projection');
  const offeredVisible = objects(projection?.options).some(o => isObject(o.fragment) && o.fragment.project === 'visible');
  const currentAssemble = resolvedValue(project, 'assemble',collection);
  return (WAYPOINT_ASKS[item.id] ?? []).filter(a => (a.required_for === undefined || (a.required_for === 'fullscreen.game_logic' ? rig === 'fullscreen.game_logic' : rig !== 'fullscreen.game_logic'))
    && (a.id !== 'ground' || item.id !== 'assemble' || offeredVisible || (isObject(currentAssemble) && currentAssemble.project === 'visible'))).map(a => a.id);
}

export function assembleFragments(rule: string, fragments: Json[]): Json {
  return assemble(rule, fragments, badChoice, invalid);
}

export function sameChoiceValue(left: Json | undefined, right: Json | undefined): boolean {
  return sameFragmentValue(left, right);
}

export function validateSet(project: JsonObject, item: Item, set: JsonObject, collection: JsonObject | null = null): void {
  if (set.schema !== OPTIONS_SPEC || !id(set.id) || set.question !== item.id || set.stage !== (item.path === 'intake.choice.answer' ? 'parts' : interviewStageOfGuide(item.id, item.kind === 'post', hasStageOrder(project)))
    || !text(set.drafted_by) || !Number.isFinite(date(set.drafted_at)) || !isObject(set.context) || !Array.isArray(set.asks)
    || !isObject(set.assembly) || typeof set.assembly.rule !== 'string' || !['single', 'concat', 'merge'].includes(set.assembly.rule)) invalid('set identity, author, clock, question, stage, context, asks and assembly are required');
  const asks = objects(set.asks);
  const expected = applicableAsks(project, item, set,collection);
  if (asks.length !== set.asks.length || !equal(asks.map(a => a.id), expected) || (set.assembly.rule === 'single' && asks.length !== 1)) invalid('asks must list exactly the applicable asks in questionnaire order; single is only for one ask');
  for (const ask of asks) {
    const options = objects(ask.options);
    if (!text(ask.prompt) || !Array.isArray(ask.options) || options.length !== ask.options.length || new Set(options.map(o => o.id)).size !== options.length) invalid('each ask needs prompt and unique option ids');
    let recommended = 0;
    for (const [i, option] of options.entries()) {
      const missing = [
        ...(option.id === undefined ? ['id'] : []),
        ...(typeof option.kind !== 'string' || !['value', 'other', 'auto'].includes(option.kind) ? ['kind'] : []),
        ...(!text(option.label) ? ['label'] : []),
        ...(!text(option.effect) ? ['effect'] : []),
        ...(typeof option.recommended !== 'boolean' ? ['explicit recommended boolean'] : []),
      ];
      if (missing.length) invalid(`options[${i}] needs ${missing.join(', ')}`);
      if (!id(option.id)) fail('INTERVIEW_OPTION_ID_INVALID', `options[${i}].id (${JSON.stringify(option.id)}) must match ${ID_PATTERN}`);
      if (option.kind === 'value') {
        if (!('fragment' in option)) invalid('value options require fragment');
        if (!finiteFragment(option.fragment)) invalid(`options[${i}].fragment contains a non-finite number; use finite numbers`);
        if ((set.assembly.rule === 'concat' && !Array.isArray(option.fragment)) || (set.assembly.rule === 'merge' && !isObject(option.fragment))) invalid('fragment type does not match assembly rule');
      } else if ('fragment' in option || option.recommended) invalid('Other and auto have no preset fragment and cannot be recommended');
      if (option.recommended) { recommended++; if (!text(option.reason)) invalid('recommended option requires a reason'); }
    }
    if (recommended !== 1 || options.filter(o => o.kind === 'value').length < 2 || options.filter(o => o.kind === 'other').length !== 1 || options.filter(o => o.kind === 'auto').length !== 1) invalid('each ask needs two value options, one recommendation, one Other and one auto');
  }
  if (set.constraints !== undefined) {
    if (!Array.isArray(set.constraints)) invalid('constraints must be a list');
    for (const constraint of set.constraints) {
      if (!isObject(constraint) || !Array.isArray(constraint.asks) || constraint.asks.length < 2 || new Set(constraint.asks).size !== constraint.asks.length
        || constraint.asks.some(a => typeof a !== 'string' || !expected.includes(a)) || !Array.isArray(constraint.allowed) || !constraint.allowed.length) invalid('constraint needs distinct known asks and allowed tuples');
      for (const tuple of constraint.allowed) {
        if (!Array.isArray(tuple) || tuple.length !== constraint.asks.length || tuple.some((opt, i) => !objects(asks.find(a => a.id === (constraint.asks as Json[])[i])?.options).some(o => o.kind === 'value' && o.id === opt))) invalid('constraint tuple must name a value option on each corresponding ask');
      }
    }
  }
}

export function choiceVerbatim(picks: JsonObject[], note?: Json): string {
  const body = picks.map(p => { const shown = p.shown as JsonObject; return `${String(shown.label)}\n${String(shown.effect)}${p.other_text === undefined ? '' : `\n${String(p.other_text)}`}`; }).join('\n\n');
  return body + (note === undefined ? '' : `\n${String(note)}`);
}

export interface Selection { value?: Json; delegated: boolean; asks: JsonObject[]; autos: string[]; pending: string[]; fragments: Map<string, Json>; }
export function selection(set: JsonObject, choice: JsonObject): Selection {
  if (choice.spec !== CHOICE_SPEC || !Array.isArray(choice.picks) || (choice.note !== undefined && typeof choice.note !== 'string')) badChoice('choice needs spec, ordered picks and optional exact note');
  const asks = objects(set.asks); const picks = objects(choice.picks);
  if (picks.length !== choice.picks.length || !equal(picks.map(p => p.ask), asks.map(a => a.id))) badChoice('pick exactly once per ask in questionnaire order');
  const fragments = new Map<string, Json>(); const autos: string[] = []; const pending: string[] = []; const coverage: JsonObject[] = [];
  for (const [i, pick] of picks.entries()) {
    const ask = asks[i] as JsonObject; const option = objects(ask.options).find(o => o.id === pick.option_id);
    if (!option || !equal(pick.shown, { label: option.label, effect: option.effect })) badChoice('unknown pick or shown text differs from the retained option');
    if (option.kind === 'other') {
      if (!text(pick.other_text)) badChoice('Other requires exact nonempty text');
      if ('other_fragment' in pick) fragments.set(String(ask.id), pick.other_fragment as Json);
      else pending.push(String(ask.id));
    } else {
      if ('other_text' in pick || 'other_fragment' in pick) badChoice('only Other has other_text/other_fragment');
      if (option.kind === 'auto') autos.push(String(ask.id)); else fragments.set(String(ask.id), option.fragment as Json);
    }
    coverage.push({ id: ask.id as Json, state: option.kind === 'auto' ? 'delegated' : pending.includes(String(ask.id)) ? 'other-pending' : 'user' });
  }
  const rule = String((set.assembly as JsonObject).rule);
  const user = [...fragments.values()];
  const userValue = user.length ? assembleFragments(rule,user) : undefined;
  return { value: pending.length ? null : userValue, delegated: autos.length === asks.length, asks: coverage, autos, pending, fragments };
}

export function checkChoiceConstraints(set: JsonObject, choice: JsonObject, fragments: Map<string, Json>): void {
  checkConstraints(set, choice, fragments, { objects, asArray, fail });
}

function answersAt(project: JsonObject, at: number, collection: JsonObject | null = null): JsonObject {
  const snapshot = structuredClone(project);
  for (const item of collectItems(snapshot, { collection })) {
    const field = item.kind === 'framing' ? 'answer' : 'guide';
    const all = [...objects(item.record.history), ...(isObject(item.raw) ? [item.raw] : [])];
    if (isObject(item.raw) && item.raw.basis === 'inherited' && collection && isObject(item.raw.from) && item.raw.from.collection === collection.name && typeof item.raw.from.question === 'string') {
      const source = collectionQuestion(collection,item.raw.from.question);
      if (source) all.push(...objects(source.history));
      if (item.state.state === 'user' || item.state.state === 'delegated') all.push(item.state.answer);
    }
    item.record[field] = all.filter(a => date(a.at) <= at).sort((a,b) => date(b.at) - date(a.at))[0] ?? null;
  }
  return snapshot;
}

/** Validate the transition allowance independently of the decision being replaced. */
export function refusalBaseline(answer: JsonObject): JsonObject[] {
  if (answer.refusal_baseline !== undefined && (!Array.isArray(answer.refusal_baseline) || answer.refusal_baseline.some(entry =>
    !isObject(entry) || Object.keys(entry).length !== 3 || !text(entry.code) || !text(entry.path)
    || !Number.isSafeInteger(entry.count) || Number(entry.count) <= 0))) badChoice('refusal_baseline must contain only code, path and positive integer count');
  return (answer.refusal_baseline ?? []) as JsonObject[];
}

export function recommendedValueOption(options: readonly JsonObject[]): JsonObject | undefined {
  return options.find(o => o.kind === 'value' && o.recommended === true);
}

export function interviewPickTimeFinding(answer: JsonObject, set: JsonObject, path: string): Finding | undefined {
  if (answer.source !== OWNER_CHAT_SOURCE) return;
  const field = `${path}.said_at`;
  const saidAt = date(answer.said_at);
  if (saidAt < date(set.drafted_at)) return { code: 'INTERVIEW_PICK_PREDATES_OPTIONS', path: field,
    message: `${field}: ${String(answer.said_at)} precedes drafted_at ${String(set.drafted_at)} of option set ${String(set.id)}. Show the retained options and relay a pick the owner made after seeing them, with the actual --said-at.` };
  const publication = isObject(answer.choice) && isObject(answer.choice.publication) ? answer.choice.publication : undefined;
  if (publication && saidAt < date(publication.published_at)) return { code: 'INTERVIEW_PICK_PREDATES_PUBLICATION', path: field,
    message: `${field}: ${String(answer.said_at)} precedes ${String(publication.published_at)} of cited Review publication ${String(publication.publication_id)}. Relay the owner's pick for that publication with the actual --said-at.` };
}

export function checkInterviewPickTime(answer: JsonObject, set: JsonObject, path: string, warnings: Finding[], refusals?: Finding[]): void {
  const finding = interviewPickTimeFinding(answer, set, path);
  if (!finding) return;
  if (answer.relay_chronology_checked !== undefined) (refusals ?? warnings).push(finding);
  else warnings.push({ ...finding,
    message: `${finding.path}: this pick was relayed by an earlier release without this chronology check. The pick stands; no action is needed.` });
}

export function compositionPickTimeFinding(project: JsonObject, answer: JsonObject, set: JsonObject, path: string, writing = false): Finding | undefined {
  if (set.question !== 'post_composition' || answer.source !== OWNER_CHAT_SOURCE || !isObject(answer.choice)) return;
  return compositionChronology(project, answer, set, answer.choice, path, writing, {
    date, currentStepPlan, text, asArray, isObject, objects,
  });
}

export function ownerDelegationValid(itemId: string, set: JsonObject, answer: JsonObject, projected: Selection): boolean {
  const choice = isObject(answer.choice) ? answer.choice : undefined;
  if (!('owner_delegated' in answer)) return choice?.delegation_reason === undefined;
  const ask = objects(set.asks)[0];
  const recommended = recommendedValueOption(objects(ask?.options));
  const pick = objects(choice?.picks)[0];
  return itemId === 'post_composition' && answer.owner_delegated === true && !projected.delegated && projected.pending.length === 0
    && text(answer.owner_words) && text(answer.said_at) && text(answer.relayed_by)
    && !ownerChatAuthorityFinding(answer, 'interview.post.items[post_composition].guide', answer.owner_words)
    && recommended !== undefined && pick !== undefined && pick.option_id === recommended.id
    && (choice?.registered_at === undefined || choice.delegation_reason === recommended.reason);
}

export function matchesChoiceVerbatim(question: string, answer: JsonObject, choice: JsonObject, projected: Selection, path: string): boolean {
  // A relay of options registered by interview-options keeps the owner's exact words.
  if (question === 'post_composition' && answer.source === OWNER_CHAT_SOURCE && choice.registered_at !== undefined) {
    return text(answer.owner_words) && answer.verbatim === answer.owner_words;
  }
  // Older relays stored the displayed contributions here, including Auto.
  if (answer.verbatim === choiceVerbatim(objects(choice.picks), choice.note)) return true;
  return (projected.autos.length > 0 || answer.owner_delegated === true)
    && answer.source === OWNER_CHAT_SOURCE && text(answer.owner_words) && text(answer.said_at) && text(answer.relayed_by)
    && answer.verbatim === answer.owner_words
    && !ownerChatAuthorityFinding(answer, path, answer.verbatim);
}

export function validateChoice(dir: string, project: JsonObject, item: Item, answer: JsonObject, warn?: (why: string) => void): JsonObject {
  if (!isObject(answer.choice)) badChoice('choice must be an object');
  refusalBaseline(answer);
  const choice = answer.choice;
  const { set } = optionFile(dir, choice.set);
  if (choice.publication !== undefined && (answer.source !== OWNER_CHAT_SOURCE || !matchesInterviewPublication(choice.publication, item.id, set.id, choice.set))) {
    fail('INTERVIEW_PUBLICATION_INVALID', `${item.path}.choice.publication: restore the exact job, publication and option set binding recorded with the owner-chat pick`);
  }
  validateSet(answersAt(project, date(set.drafted_at),loadCollection(dir)), item, set); validateAnsweredContext(dir, project, set, date(answer.at), warn);
  if (!text(answer.by) || answer.by.toLowerCase() === 'agent' || !Number.isFinite(date(answer.at))) badChoice('a selection needs a human identity and valid clock');
  const projected = selection(set, choice);
  if (answer.delegated !== projected.delegated || !equal(answer.asks, projected.asks) || !matchesChoiceVerbatim(item.id, answer, choice, projected, item.path)
    || (projected.value === undefined ? 'value' in answer : !sameChoiceValue(answer.value, projected.value))) badChoice('answer state, asks, value or verbatim differs from selected contributions');
  if (!ownerDelegationValid(item.id, set, answer, projected)) {
    badChoice("owner_delegated requires true on post_composition with relayed owner chat and the set's recommended value option");
  }
  if (projected.pending.length && item.path !== 'intake.choice.answer') {
    const stage = approvalStageOfGuide(item.id,item.kind === 'post',true);
    const reopens = collectReopens(project,[]).filter(r => r.at <= date(answer.at));
    // History does not become invalid merely because a later resolved answer was signed.
    const end = objects(item.record.history).concat(isObject(item.raw) ? [item.raw] : []).filter(a => date(a.at) > date(answer.at)).reduce((n,a) => Math.min(n,date(a.at)),Infinity);
    if (collectSignoffs(project,[]).some(s => (s.stage === stage || s.stage === interviewStageOfGuide(item.id,item.kind === 'post',true)) && s.checkpoint === null && s.at >= date(answer.at) && s.at < end && liveSignoff(reopens,s.stage,s.at))) fail('INTERVIEW_CHOICE_REQUIRED','Other is pending; redraft with a tailored value option and have the person explicitly pick it before approval');
  }
  const decision = answer.agent_decision;
  if (isObject(decision) && equal(Object.keys(decision),['covers']) && decision.covers === projected.autos.join(',') && projected.autos.length) { checkChoiceConstraints(set,choice,projected.fragments); return set; }
  if (decision !== undefined) {
    if (!isObject(decision) || !projected.autos.length || !text(decision.by) || !text(decision.reasoning)
      || date(decision.at) < date(answer.at) || !Number.isFinite(date(decision.at)) || decision.covers !== projected.autos.join(',')
      || !Array.isArray(decision.fragments) || !equal(objects(decision.fragments).map(f => f.ask), projected.autos)
      || objects(decision.fragments).length !== decision.fragments.length || objects(decision.fragments).some(f => !('fragment' in f))) badChoice('decision must record exactly the auto asks in order, exact covers, author, clock and reasoning');
    validateAnsweredContext(dir, project, set, date(decision.at), warn);
    const entries = objects(decision.fragments);
    const assembled = assembleFragments(String((set.assembly as JsonObject).rule), entries.map(f => f.fragment as Json));
    if (!sameChoiceValue(decision.value, assembled)) badChoice('agent_decision.value differs from its per-ask fragments');
    for (const entry of entries) projected.fragments.set(String(entry.ask), entry.fragment as Json);
  }
  if (projected.fragments.size === objects(set.asks).length) assembleFragments(String((set.assembly as JsonObject).rule), objects(set.asks).map(a => projected.fragments.get(String(a.id)) as Json));
  checkChoiceConstraints(set, choice, projected.fragments);
  return set;
}

function finding(e: unknown, path: string): Finding {
  return { code: e instanceof ChoiceError ? e.code : 'INTERVIEW_CHOICE_INVALID', path, message: `${path}: ${e instanceof Error ? e.message : String(e)}; retain the shown set, explicitly pick each ask, and record the exact contributions` };
}

/** One WARN per record path, however many of its clocks the earlier rule had to hold. */
function legacyScene(ctx: Ctx, path: string): (why: string) => void {
  return why => {
    if (ctx.warnings.some(w => w.code === 'INTERVIEW_OPTIONS_SCENE_LEGACY' && w.path === path)) return;
    ctx.warnings.push({ code: 'INTERVIEW_OPTIONS_SCENE_LEGACY', path, message: `${path}: option set ${why}; preserve the record and redraft against the current context when this question is asked again` });
  };
}

export function pendingInterviewOptions(item: Item): JsonObject | undefined {
  const binding = item.record.pending_options;
  return isObject(binding) ? binding : undefined;
}

export function pendingInterviewOptionsPath(item: Item): string {
  return item.path.replace(/\.(answer|guide)$/, '.pending_options');
}

export function hasPendingOther(item: Item): boolean {
  const answer = item.state.state === 'user' || item.state.state === 'delegated'
    ? item.state.answer
    : isObject(item.raw) ? item.raw : null;
  return answer !== null && asArray(answer.asks).some(ask => isObject(ask) && ask.state === 'other-pending');
}

export function isUndecidedDelegation(item: Item): boolean {
  if (item.state.state === 'delegated') return !item.state.decided;
  if (item.state.state === 'user') {
    return ('agent_decision' in item.state.answer
      || asArray(item.state.answer.asks).some(a => isObject(a) && a.state === 'delegated'))
      && !isDecision(item.state.answer.agent_decision);
  }
  return false;
}

function windForOptions(dir: string, project: JsonObject, set: JsonObject) {
  const context = set.context;
  const rig = isObject(project.current) && isObject(project.current.rig) ? project.current.rig : undefined;
  if (isObject(context) && context.kind === 'rig' && typeof context.rig_version === 'number') {
    return readComposeWindResult(dir, project, undefined, context.rig_version);
  }
  if (isObject(context) && context.kind === 'scene' && isObject(context.scene)) {
    try {
      const scene = committedScene(dir, project, context.scene);
      return isObject(scene.rig) && typeof scene.rig.version === 'number'
        ? readComposeWindResult(dir, project, undefined, scene.rig.version) : undefined;
    } catch (error) {
      if (!(error instanceof SceneError)) throw error;
      return;
    }
  }
  // A retained answer may predate the current rig. Read only the source it showed.
  if (!rig || !(date(rig.at) <= date(set.drafted_at))) return;
  if (isObject(context) && (context.kind === 'current-rig' || context.kind === 'adopted-rig')
    && (!isObject(context.target) || context.target.files_sha256 !== rig.files_sha256
      || context.target.record_sha256 !== sha256(Buffer.from(JSON.stringify(sorted(rig)))))) return;
  return readComposeWindResult(dir, project);
}

function unavailableWind(path: string, invalidMotion?: ReturnType<typeof readComposeWindResult>['invalidMotion']): Finding {
  const why = invalidMotion
    ? `Parts rejected the bound motion ${invalidMotion.path}: ${invalidMotion.diagnostic}`
    : 'Parts physics-only clips are unavailable for the bound rig motion';
  return withProjectRestore('INTERVIEW_OPTIONS_STALE', path, why,
    'If rebuilding, use the pinned Parts producer and rig-create record rig before redrafting composition options.');
}

export function postCompositionWindFindings(dir: string, project: JsonObject, set: JsonObject, path: string,
  at = date(set.drafted_at), retainedPaths?: Set<string>): Finding[] {
  if (set.question !== 'post_composition') return [];
  const wind = windForOptions(dir, project, set);
  if (wind?.invalidMotion || (wind?.clips === undefined && composeWindEnforced(at))) return [unavailableWind(path, wind?.invalidMotion)];
  return composeWindOptionFindings(set, wind?.clips, path, { dir, project, retainedPaths });
}

function checkWindChoice(ctx: Ctx, item: Item, answer: JsonObject, set: JsonObject): void {
  const decision = answer.delegated === true && isObject(answer.agent_decision) ? answer.agent_decision : undefined;
  const pickEnforced = composeWindEnforced(date(decision?.at ?? answer.at));
  const setEnforced = composeWindEnforced(date(set.drafted_at));
  const legacyAccepted = ctx.stage === 'accepted' && !pickEnforced;
  const optionPath = isObject(answer.choice) && isObject(answer.choice.set) ? String(answer.choice.set.path) : item.path;
  const wind = windForOptions(ctx.dir, ctx.project, set);
  if (wind?.invalidMotion || (wind && !wind.clips && (setEnforced || pickEnforced))) {
    (setEnforced || pickEnforced ? ctx.refusals : ctx.warnings).push(unavailableWind(optionPath, wind.invalidMotion));
    return;
  }
  const clips = wind?.clips;
  if (clips === undefined) return;
  if (!legacyAccepted || setEnforced) {
    (setEnforced ? ctx.refusals : ctx.warnings).push(...composeWindOptionFindings(set, clips, optionPath, { dir: ctx.dir, project: ctx.project }));
  }
  const value = decision ? decision.value : answer.value;
  if (value === undefined || legacyAccepted) return;
  if (value === null && !decision
    && asArray(answer.asks).some(ask => isObject(ask) && ask.state === 'other-pending')) return;
  const path = `${item.path}${decision ? '.agent_decision' : ''}.value`;
  const finding = composeWindDeclaration(value, clips, path);
  if (finding) (pickEnforced ? ctx.refusals : ctx.warnings).push(finding);
}

function checkAcceptedWind(ctx: Ctx, item: Item, picked: JsonObject | undefined, producer?: PhysicsOnlyClips): void {
  if (ctx.stage !== 'accepted') return;
  const current = isObject(ctx.project.current) ? ctx.project.current : undefined;
  const direction = current?.direction;
  let clips: ReturnType<typeof readComposeWind>;
  if (isObject(direction) && !isObject(direction.adopted)) {
    if (composeWindEnforced(date(direction.at)) || !isObject(current?.rig) || !(date(current.rig.at) <= date(direction.at))) return;
    clips = readComposeWind(ctx.dir, ctx.project, producer);
  } else {
    const versions = objects(ctx.project.versions);
    const posts = readVersions(ctx.project).posts.filter(post => post.live);
    const adopted = isObject(direction) && isObject(direction.adopted) ? direction.adopted.version : undefined;
    const post = versions.filter(version => version.kind === 'post'
      && (adopted === undefined || version.n === adopted)
      && posts.some(row => row.n === version.n)
      && acceptedReviewVerdict(version, 'direction-review') >= 0).sort((a, b) => Number(b.n) - Number(a.n))[0];
    if (!post || composeWindEnforced(date(post.at)) || typeof post.rig_version !== 'number') return;
    clips = readComposeWind(ctx.dir, ctx.project, producer, post.rig_version);
  }
  if (!clips?.length) return;
  // Only an active, verified owner pick can clear the omission.
  const names = undeclaredComposeWind(picked?.value, clips);
  if (!names.length) return;
  const path = item.path;
  ctx.warnings.push({ code: DIRECTION_PHYSICS_CLIP_UNDECLARED, path,
    message: `${path}: the accepted take has no owner pick declaring physics-only clips ${JSON.stringify(names)}. Preserve the accepted take. ${COMPOSE_WIND_GUIDANCE}\n`
      + "Register a fresh composition set and relay the owner's new pick from the project folder:\n"
      + "    rig-create interview-options post_composition --file '<option-set.json>'\n"
      + "    rig-create next\n"
      + "    rig-create interview-answer post_composition --set '<option-set.json>' --sha256 '<shown-sha>' --pick 'post_composition=<option-id>' --by '<owner>' --owner-chat '<words-file>' --said-at '<ISO-date>' --relayed-by '<operator>'\n"
      + "    rig-create scene write --compose-scene '<Parts-scene.json>'\n"
      + "    rig-create direction write --file '<direction-intent.json>'\n"
      + `    ${COMPOSE_WIND_COMMAND}\n`
      + "    rig-create record direction --from '<fresh-output>' --direction specs/direction/direction.json",
  });
}

export function checkChoices(ctx: Ctx, windProducer?: PhysicsOnlyClips): void {
  const adopted = choiceAdoption(ctx.project);
  if (adopted !== null && (!Number.isFinite(adopted) || !hasStageOrder(ctx.project))) ctx.refusals.push(finding(new ChoiceError('INTERVIEW_CHOICE_INVALID', 'order@2 requires choices_adopted_at'), 'interview.order'));
  if (adopted === null) ctx.warnings.push({ code: 'CHOICE_ANSWERS_LEGACY', path: 'interview.order', message: `interview.order: choices are not adopted (${CHOICE_ANSWERS_SINCE} legacy label); preserve answers and adopt order@2 explicitly before asking fresh choices` });
  const post = isObject(ctx.project.interview) && isObject(ctx.project.interview.post) ? ctx.project.interview.post : null;
  if (post?.choices_adopted_at !== undefined && !Number.isFinite(date(post.choices_adopted_at))) ctx.refusals.push(finding(new ChoiceError('INTERVIEW_CHOICE_INVALID', 'post choices require a valid choices_adopted_at'), 'interview.post'));
  for (const item of ctx.items) {
    const itemAdopted = choiceAdoption(ctx.project, item);
    if (item.record.pending_options !== undefined) {
      try {
        const { set } = optionFile(ctx.dir, item.record.pending_options);
        const drafted = date(set.drafted_at);
        validateSet(ctx.project, item, set,ctx.collection);
        validateContext(ctx.dir, ctx.project, set, drafted, false, legacyScene(ctx, `${item.path}.pending_options`));
        (composeWindEnforced(drafted) ? ctx.refusals : ctx.warnings)
          .push(...postCompositionWindFindings(ctx.dir, ctx.project, set, String((item.record.pending_options as JsonObject).path)));
      }
      catch (e) { ctx.refusals.push(finding(e, `${item.path}.pending_options`)); }
    }
    if (pendingInterviewOptions(item) && answered(item.state) && !isUndecidedDelegation(item) && !hasPendingOther(item)) {
      const path = pendingInterviewOptionsPath(item);
      ctx.warnings.push({ code: 'INTERVIEW_REASK_PENDING', path,
        message: `${path}: re-ask pending over a decided answer for ${item.id}; ask the owner in chat (optionally showing images with rig-create job open --question ${item.id}) and relay the pick with rig-create interview-answer ${item.id} --owner-chat` });
    }
    const answers: { answer: JsonObject; path: string; current: boolean }[] = objects(item.record.history).map((answer,i) => ({ answer, path: `${item.path}.history[${i}]`, current: false }));
    if (item.state.state === 'user' || item.state.state === 'delegated') answers.push({ answer: item.state.answer, path: item.path, current: true });
    else if (isObject(item.raw) && 'owner_delegated' in item.raw) {
      ctx.refusals.push(finding(new ChoiceError('INTERVIEW_CHOICE_INVALID', 'owner_delegated requires a post_composition choice'), item.path));
    }
    let picked: JsonObject | undefined;
    for (const { answer, path, current } of answers) {
      if (answer.choice === undefined && 'owner_delegated' in answer) {
        ctx.refusals.push(finding(new ChoiceError('INTERVIEW_CHOICE_INVALID', 'owner_delegated requires a post_composition choice'), path));
        continue;
      }
      if (answer.choice !== undefined) {
        try {
          const set = validateChoice(ctx.dir, ctx.project, item, answer, legacyScene(ctx, path));
          if (current && item.kind === 'framing' && itemAdopted !== null && answer === item.raw
            && isUndecidedDelegation(item) && !pendingInterviewOptions(item)) {
            const decisionPath = `${path}.agent_decision`;
            ctx.warnings.push({ code: FRAMING_DECISION_MISSING, path: decisionPath,
              message: `${decisionPath}: the owner picked Auto; record the fragment and reasoning with rig-create interview-decision ${item.id} --by agent --reasoning-file <file> --fragment ${item.id}=<json>` });
          }
          checkInterviewPickTime(answer, set, path, ctx.warnings, ctx.refusals);
          const compositionTime = compositionPickTimeFinding(ctx.project, answer, set, path);
          if (compositionTime) (isObject(answer.choice) && answer.choice.registered_at !== undefined ? ctx.refusals : ctx.warnings).push(compositionTime);
          if (current && item.id === 'post_composition') {
            checkWindChoice(ctx, item, answer, set);
            if (item.state.state === 'user') picked = answer;
          }
        } catch (e) { ctx.refusals.push(finding(e, path)); }
      }
      // A step plan's value is delegated without an option set (docs/INTERVIEW.md § Step plans).
      else if (current && stepPlanValue(ctx.project, item, answer)) continue;
      else if (current && itemAdopted !== null) {
        // An inherited collection answer is historical evidence, never a fabricated member click.
        const inherited = isObject(item.raw) && item.raw.basis === 'inherited';
        if (!inherited && date(answer.at) >= itemAdopted) ctx.refusals.push(finding(new ChoiceError('INTERVIEW_CHOICE_REQUIRED', 'new adopted answer requires explicit per-ask choices'), path));
        else ctx.warnings.push({ code: 'CHOICE_ANSWERS_LEGACY', path, message: `${path}: grandfathered sentence answer; preserve original words/date and show them as a tailored option when this question is asked again` });
      }
    }
    if (item.id === 'post_composition') checkAcceptedWind(ctx, item, picked, windProducer);
  }
}
