import { loadCollectionForDir } from './collection-binding-reader.ts';
import type { PartsSections } from './parts-sections.ts';
import {
  approvalStageOfGuide, canonicalProjectStage, coveredByStepPlan, hasStageOrder, interviewStageOfGuide,
  stageIndex,
} from './stages.ts';
import type { Json, JsonObject } from './templates.ts';
import { CURRENT_POST_QUESTION, FRAMING_IDS, isRetiredPostQuestion, type DerivedSet } from './waypoints.ts';
import { type AnswerState, type Item, type Ctx, isObject, asArray, asString, effectiveIndex } from './check-context.ts';
import { signed } from './check-signoffs.ts';

// ------------------------------------------------------------- answer states

/** Looks an answer up in a collection's interview by question id (COLLECTIONS.md § What the collection owns). */
/** The question record a collection answer sits on (its `history[]` lives there), or undefined. */
export function collectionQuestion(collection: JsonObject, question: string): JsonObject | undefined {
  const interview = isObject(collection.interview) ? collection.interview : {};
  const post = isObject(interview.post) ? interview.post : {};
  for (const list of [interview.questions, interview.framing, interview.waypoints, post.items]) {
    for (const q of asArray(list)) if (isObject(q) && q.id === question) return q;
  }
  return undefined;
}

export function collectionAnswer(collection: JsonObject, question: string): Json | undefined {
  const interview = isObject(collection.interview) ? collection.interview : {};
  for (const q of asArray(interview.questions)) if (isObject(q) && q.id === question) return q.answer;
  for (const q of asArray(interview.framing)) if (isObject(q) && q.id === question) return q.answer;
  for (const w of asArray(interview.waypoints)) if (isObject(w) && w.id === question) return w.guide;
  const post = isObject(interview.post) ? interview.post : {};
  for (const p of asArray(post.items)) if (isObject(p) && p.id === question) return p.guide;
  return undefined;
}

export function classify(raw: Json | undefined, ctx: Pick<Ctx, 'collection'>, depth = 0): AnswerState {
  if (raw === null || raw === undefined) return { state: 'silent' };
  if (!isObject(raw)) return { state: 'malformed', why: 'an answer is an object or null' };
  if ('deferred' in raw) return { state: 'malformed', why: 'deferral belongs only to a collection-scope question; record a member answer or delegation' };
  if (raw.basis === 'inherited') {
    const from = isObject(raw.from) ? raw.from : null;
    const collectionName = from === null ? null : asString(from.collection);
    const question = from === null ? null : asString(from.question);
    if (collectionName === null || question === null) return { state: 'malformed', why: 'inherited needs from.collection and from.question' };
    if (ctx.collection === null) {
      return { state: 'unresolved', why: `inherits from collection '${collectionName}', but this project is not under <collection>/members/<name>/ with a collection.json` };
    }
    if (ctx.collection.name !== collectionName) {
      return { state: 'unresolved', why: `inherits from collection '${collectionName}'; the parent collection is '${String(ctx.collection.name)}'` };
    }
    const answer = collectionAnswer(ctx.collection, question);
    if (answer === undefined) return { state: 'unresolved', why: `inherits '${question}', which the collection '${collectionName}' does not ask` };
    if (depth > 2) return { state: 'unresolved', why: 'inheritance chain too deep' };
    if (isObject(answer) && 'deferred' in answer) return { state: 'silent', via: `collection '${collectionName}' deferred '${question}'; this member must answer it` };
    const resolved = classify(answer, { collection: null }, depth + 1);
    if (resolved.state === 'silent') return { state: 'silent', via: `collection '${collectionName}' answer '${question}' is null` };
    if (resolved.state === 'user' && resolved.answer.value === 'per-member') {
      return { state: 'silent', via: `collection '${collectionName}' answered '${question}' per-member; this member must answer it` };
    }
    return resolved;
  }
  if (raw.not_applicable === true) {
    if (asString(raw.because) === null || raw.because === '') return { state: 'malformed', why: 'not applicable needs a reason in `because`' };
    return { state: 'not_applicable', answer: raw };
  }
  if (raw.delegated === true) {
    return { state: 'delegated', answer: raw, decided: isDecision(raw.agent_decision) };
  }
  if (raw.delegated === false) {
    if (!('value' in raw) || !('verbatim' in raw)) return { state: 'malformed', why: 'a user answer carries verbatim and value' };
    return { state: 'user', answer: raw };
  }
  return { state: 'malformed', why: 'neither a user answer (delegated: false), a delegation (delegated: true) nor not applicable' };
}

/**
 * A written agent decision: it carries its choice (`value`) and a non-empty
 * `reasoning`. An empty object is not a decision.
 */
export function isDecision(raw: Json | undefined): boolean {
  return isObject(raw) && 'value' in raw && typeof raw.reasoning === 'string' && raw.reasoning.trim() !== '';
}

export function answered(state: AnswerState): boolean {
  return state.state === 'user' || state.state === 'delegated' || state.state === 'not_applicable';
}

// ------------------------------------------------------------------ loading

export function loadCollection(dir: string, project?: JsonObject): JsonObject | null {
  return loadCollectionForDir(dir, project);
}

export function collectItems(project: JsonObject, ctx: Pick<Ctx, 'collection'>): Item[] {
  const interview = isObject(project.interview) ? project.interview : {};
  const items: Item[] = [];
  for (const q of asArray(interview.framing)) {
    if (!isObject(q) || asString(q.id) === null) continue;
    const id = q.id as string;
    items.push({ id, kind: 'framing', path: `interview.framing[${id}].answer`, record: q, raw: q.answer ?? null, state: classify(q.answer, ctx) });
  }
  for (const w of asArray(interview.waypoints)) {
    if (!isObject(w) || asString(w.id) === null) continue;
    const id = w.id as string;
    items.push({ id, kind: 'waypoint', path: `interview.waypoints[${id}].guide`, record: w, raw: w.guide ?? null, state: classify(w.guide, ctx) });
  }
  const post = isObject(interview.post) ? interview.post : {};
  for (const p of asArray(post.items)) {
    if (!isObject(p) || asString(p.id) === null) continue;
    const id = p.id as string;
    items.push({ id, kind: 'post', path: `interview.post.items[${id}].guide`, record: p, raw: p.guide ?? null, state: classify(p.guide, ctx) });
  }
  return items;
}

export function itemFor(ctx: Ctx, id: string): Item | undefined {
  return ctx.items.find((i) => i.id === id);
}
/** Every post item answered not applicable — the project may skip `post` and `direction-review`. */
export function postNotPassed(ctx: Pick<Ctx, 'items'>): boolean {
  const post = ctx.items.filter((i) => i.kind === 'post');
  return post.length > 0 && post.every((i) => i.state.state === 'not_applicable');
}

export function compositionOnlyPostQuestions(project: JsonObject, items: readonly Item[]): boolean {
  const post = items.filter(item => item.kind === 'post');
  return hasStageOrder(project) && post.some(item => item.id === CURRENT_POST_QUESTION)
    && !post.some(item => isRetiredPostQuestion(item.id));
}

// -------------------------------------------------------------------- checks

export function checkDerived(ctx: Ctx, parts: PartsSections, derived: DerivedSet): void {
  const interview = isObject(ctx.project.interview) ? ctx.project.interview : {};
  for (const section of derived.unplaced) {
    ctx.refusals.push({
      code: 'SECTION_UNPLACED',
      path: `@rig-c/parts ${parts.version} section '${section}'`,
      message: `@rig-c/parts ${parts.version} has section '${section}', which the placement table does not place; decide whether it is a waypoint, a post item or not a direction call (src/waypoints.ts, docs/INTERVIEW.md § Waypoints)`,
    });
  }
  for (const section of derived.retired) {
    ctx.warnings.push({ code: 'SECTION_RETIRED', path: `src/waypoints.ts '${section}'`, message: `the placement table places '${section}', which @rig-c/parts ${parts.version} no longer has` });
  }
  const questionSet = asString(interview.question_set) ?? '';
  if (!questionSet.includes(`@rig-c/parts ${parts.version}`)) {
    ctx.warnings.push({
      code: 'QUESTION_SET_STALE',
      path: 'interview.question_set',
      message: `interview.question_set is ${JSON.stringify(questionSet)}; the installed @rig-c/parts is ${parts.version}; run rig-create packages upgrade --by <operator> to record the move`,
    });
  }
  const recordWaypoints = ctx.items.filter((i) => i.kind === 'waypoint');
  for (const d of derived.waypoints) {
    const w = recordWaypoints.find((i) => i.id === d.id);
    if (w === undefined) {
      ctx.refusals.push({ code: 'WAYPOINT_MISSING', path: `interview.waypoints[${d.id}]`, message: `interview.waypoints has no '${d.id}', which @rig-c/parts ${parts.version} passes (sections ${d.config.join(', ')}); the question was never asked` });
      continue;
    }
    const listed = asArray(w.record.config).filter((c): c is string => typeof c === 'string').sort();
    const expected = [...d.config].sort();
    if (listed.join(',') !== expected.join(',')) {
      ctx.warnings.push({ code: 'WAYPOINT_CONFIG_STALE', path: `interview.waypoints[${d.id}].config`, message: `interview.waypoints[${d.id}].config lists [${listed.join(', ')}]; @rig-c/parts ${parts.version} places [${expected.join(', ')}] there; run rig-create packages upgrade --by <operator> to regenerate it` });
    }
  }
  for (const w of recordWaypoints) {
    if (!derived.waypoints.some((d) => d.id === w.id)) {
      ctx.warnings.push({ code: 'WAYPOINT_UNKNOWN', path: `interview.waypoints[${w.id}]`, message: `interview.waypoints[${w.id}] is not derived from @rig-c/parts ${parts.version}; no section is placed there` });
    }
  }
  const recordPost = ctx.items.filter((i) => i.kind === 'post');
  for (const d of derived.post_items) {
    if (!recordPost.some((i) => i.id === d.id)) {
      ctx.refusals.push({ code: 'POST_ITEM_MISSING', path: `interview.post.items[${d.id}]`, message: `interview.post.items has no '${d.id}'${d.config.length > 0 ? ` (sections ${d.config.join(', ')})` : ''}` });
    }
  }
  for (const id of FRAMING_IDS) {
    if (!ctx.items.some((i) => i.kind === 'framing' && i.id === id)) {
      ctx.refusals.push({ code: 'FRAMING_MISSING', path: `interview.framing[${id}]`, message: `interview.framing has no '${id}'` });
    }
  }
}

export function checkAnswers(ctx: Ctx, currentPath: boolean): void {
  const cur = effectiveIndex(ctx);
  const interviewIdx = stageIndex('interview');
  const postInterviewIdx = stageIndex('post-interview');
  for (const item of ctx.items) {
    const { state, path } = item;
    const interviewStage = interviewStageOfGuide(item.id, item.kind === 'post', hasStageOrder(ctx.project));
    const ownInterview = stageIndex(interviewStage);
    if (state.state === 'malformed') {
      ctx.refusals.push({ code: 'ANSWER_MALFORMED', path, message: `${path}: ${state.why}` });
      continue;
    }
    if (state.state === 'unresolved') {
      ctx.refusals.push({ code: 'INHERITED_UNRESOLVED', path, message: `${path}: ${state.why}` });
      continue;
    }
    if (state.state === 'silent') {
      if (currentPath && item.kind === 'post' && isRetiredPostQuestion(item.id)) continue;
      if (hasStageOrder(ctx.project) && cur < ownInterview) continue;
      // A proposed step plan answers its step's questions as a whole (INTERVIEW.md § Step plans).
      if (coveredByStepPlan(ctx.project, item)) continue;
      const via = state.via === undefined ? '' : ` (${state.via})`;
      if (item.kind === 'post') {
        if (cur < postInterviewIdx) continue;
        const postRemedy = `register options with rig-create interview-options ${item.id} and relay the owner's choice with rig-create interview-answer ${item.id} --owner-chat`;
        if (cur === postInterviewIdx) {
          ctx.refusals.push({ code: 'INTERVIEW_INCOMPLETE', path, message: `${path}: not answered yet${via} in stage direction; ${postRemedy}` });
        } else {
          ctx.refusals.push({ code: 'POST_ITEM_SILENT', path, message: `${path}: no guide and no delegation${via} after the direction interview phase; ${postRemedy}` });
        }
        continue;
      }
      const stageName = canonicalProjectStage(interviewStage) ?? 'parts';
      const planStep = path === 'interview.waypoints[motion].guide' ? 'motion' : interviewStageOfGuide(item.id, false, true) === 'interview' ? 'parts' : 'rigging';
      const guideRemedy = `propose the ${planStep} step plan with rig-create plan propose ${planStep} (and record any code-read value with rig-create interview-decision ${item.id}) or relay an owner choice with rig-create interview-answer ${item.id} --owner-chat`;
      if (cur <= (hasStageOrder(ctx.project) ? ownInterview : interviewIdx)) {
        ctx.refusals.push({ code: 'INTERVIEW_INCOMPLETE', path, message: `${path}: not answered yet${via} in stage ${stageName}; ${guideRemedy}` });
      } else {
        const code = item.kind === 'framing' ? 'FRAMING_SILENT' : 'WAYPOINT_SILENT';
        ctx.refusals.push({ code, path, message: `${path}: no guide and no delegation${via} after the ${stageName} interview phase; ${guideRemedy}` });
      }
      continue;
    }
    if (item.kind !== 'framing' && state.state === 'user' && 'agent_decision' in state.answer) {
      const decision = state.answer.agent_decision;
      const covers = isObject(decision) ? asString(decision.covers) : null;
      if (covers === null || covers.trim() === '') {
        ctx.refusals.push({ code: 'GUIDE_PARTIAL_UNMARKED', path, message: `${path}: a partial guide's agent_decision needs nonempty covers naming the remainder delegated to the agent` });
      }
      const approvedBy = approvalStageOfGuide(item.id, item.kind === 'post', hasStageOrder(ctx.project));
      if (signed(ctx, approvedBy) && !isDecision(decision)) {
        ctx.refusals.push({ code: 'DELEGATION_UNDECIDED', path, message: `${path}: the partially delegated remainder needs agent_decision.value and nonempty reasoning before ${approvedBy} is signed` });
      }
    }
    if (state.state === 'delegated' && !state.decided) {
      const approvedBy = approvalStageOfGuide(item.id, item.kind === 'post', hasStageOrder(ctx.project));
      if (signed(ctx, approvedBy)) {
        ctx.refusals.push({ code: 'DELEGATION_UNDECIDED', path, message: `${path}: delegated, but agent_decision is missing and ${approvedBy} is signed; the agent's decision is written before the plan is signed` });
      }
    }
  }
}
