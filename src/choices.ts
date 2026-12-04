import { SceneError, committedScene, currentScene, sceneCurrentAt, sceneReference } from './scene.ts';
import { acceptedReviewVerdict, humanReviewVerdicts, readVersions } from './review.ts';
import { intakeContext } from './intake.ts';
import { hasKeyedCamera } from './camera-choice.ts';
/** Per-ask proposals and human selections. No producer is run or measurement derived here. */
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { answered, asArray, collectItems, collectSignoffs, collectionQuestion, loadCollection, isDecision, isObject, type Ctx, type Finding, type Item } from './check.ts';
import { withProjectRestore } from './project-carry.ts';
import { adoptedRigInventoryProblem, builtFromNameAllowed, currentOutputSupersedesSignoff, currentRigFileBinding, isRunRecordFile, outputSetHash } from './current.ts';
import { ComposeValueError, readComposeValue, type ComposeValueSpec } from './compose-value.ts';
import { DirectionError, directionJson } from './direction.ts';
import { COMPOSE_WIND_COMMAND, COMPOSE_WIND_GUIDANCE, composeWindDeclaration, composeWindEnforced, composeWindOptionFindings, DIRECTION_PHYSICS_CLIP_UNDECLARED, readComposeWind, readComposeWindResult, undeclaredComposeWind, type PhysicsOnlyClips } from './compose-wind.ts';
import { draftFileUnavailable } from './drafts.ts';
import { OWNER_CHAT_SOURCE, ownerChatAuthorityFinding } from './owner-chat.ts';
import { matchesInterviewPublication } from './interview-publication.ts';
import { Refusal } from './refusal.ts';
import { collectReopens, liveSignoff, type Reopen } from './reopen.ts';
import { RunRecordError, validateRunRecord } from './run-record.ts';
import { currentTargetFor, signoffTargetFormat } from './signoff-target.ts';
import { sorted } from './step-hash.ts';
import { assertCurrentPartsStructure, currentPartsApproval, currentPartsReviewContext, hasCurrentParts, latestPartsApproval, partsApprovalIdentity, readCurrentPartsContext, retainedCurrentPartsStructure, rigPartsApproval, structurePathIsIgnored } from './structure.ts';
import { CHOICE_ORDER_SPEC, approvalStageOfGuide, currentStepPlan, hasStageOrder, interviewStageOfGuide, stageIndex, stepPlanValue } from './stages.ts';
import { WAYPOINT_ASKS } from './waypoints.ts';
import type { Json, JsonObject } from './templates.ts';
import { afterWriteTime } from './write-time.ts';

export const OPTIONS_SPEC = 'rig-create/interview-options@1';
export const CHOICE_SPEC = 'rig-create/interview-choice@1';
export const FRAMING_DECISION_MISSING = 'FRAMING_DECISION_MISSING';
export { CHOICE_ORDER_SPEC } from './stages.ts';
/** Labels legacy warnings; dates alone never adopt choices. Correct at landing. */
export const CHOICE_ANSWERS_SINCE = '2026-11-06T00:00:00Z';
/** Scene-kind option sets drafted earlier keep the rule of their day: the latest scene, current or not. */
export const SCENE_CONTEXT_SINCE = '2026-11-08T00:00:00Z';
/** Source option sets drafted earlier keep input record order. */
export const INTERVIEW_PAINTING_FIRST_SINCE = '2026-11-24T00:00:00Z';
export const INTERVIEW_PICK_TIME_SINCE = '2026-12-04T04:00:00Z';
export const POST_COMPOSITION_PICK_SINCE = '2026-12-04T12:00:00Z';
export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const text = (v: Json | undefined): v is string => typeof v === 'string' && v.trim() !== '';
const date = (v: Json | undefined): number => typeof v === 'string' ? Date.parse(v) : NaN;
const digest = (v: Json | undefined): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const id = (v: Json | undefined): v is string => typeof v === 'string' && ID_PATTERN.test(v);
const objects = (v: Json | undefined): JsonObject[] => asArray(v).filter(isObject);
export class ChoiceError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
function fail(code: string, why: string): never { throw new ChoiceError(code, why); }
function invalid(why: string): never { return fail('INTERVIEW_OPTIONS_INVALID', why); }
function badChoice(why: string): never { return fail('INTERVIEW_CHOICE_INVALID', why); }
export function choiceAdoption(project: JsonObject, item?: Item): number | null {
  const interview = isObject(project.interview) ? project.interview : {};
  if (item?.kind === 'post' && isObject(interview.post) && interview.post.choices_adopted_at !== undefined) return date(interview.post.choices_adopted_at);
  if (!isObject(interview.order) || interview.order.spec !== CHOICE_ORDER_SPEC) return null;
  return date(interview.order.choices_adopted_at);
}

/** Read exact retained bytes, rejecting both lexical and canonical ignored roots. */
export function literalFile(dir: string, path: string): string {
  if (isAbsolute(path) || path.split('/').some(p => !p || p === '.' || p === '..')) throw Error('expected literal project-relative file path');
  let file = realpathSync(dir);
  const segments = path.split('/');
  for (const [i, segment] of segments.entries()) {
    file = resolve(file, segment);
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || (i < segments.length-1 && !stat.isDirectory()) || (i === segments.length-1 && !stat.isFile())) throw Error('symlinks and nonregular files are not supported');
  }
  return file;
}
export function optionFile(dir: string, binding: Json | undefined): { set: JsonObject; bytes: Buffer } {
  try {
    if (!isObject(binding) || !text(binding.path) || isAbsolute(binding.path) || binding.path.split('/').some(p => !p || p === '.' || p === '..')
      || typeof binding.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(binding.sha256)) throw Error('expected retained project-relative path and raw sha256');
    const file = literalFile(dir, binding.path);
    const rel = relative(realpathSync(dir), realpathSync(file));
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || structurePathIsIgnored(dir, binding.path) || !lstatSync(file).isFile()) throw Error('expected retained regular file within the project');
    const bytes = readFileSync(file);
    if (sha256(bytes) !== binding.sha256) throw Error('retained option bytes changed');
    const parsed: Json = JSON.parse(bytes.toString('utf8'));
    if (!isObject(parsed)) throw Error('expected option object');
    return { set: parsed, bytes };
  } catch (e) { fail('INTERVIEW_OPTIONS_FILE', `${e instanceof Error ? e.message : String(e)}; restore the original retained option file`); }
}

function resolvedValue(project: JsonObject, question: string, collection: JsonObject | null = null): Json | undefined {
  const item = collectItems(project, { collection }).find(i => i.id === question);
  if (item?.state.state === 'user') return item.state.answer.value;
  if (item?.state.state === 'delegated' && isObject(item.state.answer.agent_decision)) return item.state.answer.agent_decision.value;
  return undefined;
}
/** Ground is applicable if any offered projection can choose visible; a core pick must explicitly constrain it. */
export function applicableAsks(project: JsonObject, item: Item, set?: JsonObject, collection: JsonObject | null = null): string[] {
  if (item.kind !== 'waypoint') return [item.id];
  const rig = resolvedValue(project, 'rig_type',collection);
  const projection = objects(set?.asks).find(a => a.id === 'projection');
  const offeredVisible = objects(projection?.options).some(o => isObject(o.fragment) && o.fragment.project === 'visible');
  const currentAssemble = resolvedValue(project, 'assemble',collection);
  return (WAYPOINT_ASKS[item.id] ?? []).filter(a => (a.required_for === undefined || (a.required_for === 'fullscreen.game_logic' ? rig === 'fullscreen.game_logic' : rig !== 'fullscreen.game_logic'))
    && (a.id !== 'ground' || item.id !== 'assemble' || offeredVisible || (isObject(currentAssemble) && currentAssemble.project === 'visible'))).map(a => a.id);
}

export function assembleFragments(rule: string, fragments: Json[]): Json {
  if (rule === 'single') {
    if (fragments.length !== 1) badChoice('single needs exactly one contribution');
    return fragments[0] as Json;
  }
  if (rule === 'concat') {
    if (fragments.some(f => !Array.isArray(f))) badChoice('concat contributions must be arrays');
    return fragments.flatMap(f => f as Json[]);
  }
  if (rule === 'merge') {
    const result: JsonObject = {};
    for (const fragment of fragments) {
      if (!isObject(fragment)) badChoice('merge contributions must be objects');
      for (const [key, value] of Object.entries(fragment)) {
        if (Object.hasOwn(result, key)) badChoice(`merge key collision: ${key}`);
        Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true });
      }
    }
    return result;
  }
  return invalid('assembly.rule must be single, concat or merge');
}

// JSON.stringify stores -0 as 0. Retained input files still parse their original numbers.
function normalizeChoiceZero(value: Json): Json {
  if (value === 0) return 0;
  if (Array.isArray(value)) return value.map(normalizeChoiceZero);
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, normalizeChoiceZero(entry)]));
  return value;
}

export function sameChoiceValue(left: Json | undefined, right: Json | undefined): boolean {
  return equal(left, right) || (left !== undefined && right !== undefined && equal(normalizeChoiceZero(left), normalizeChoiceZero(right)));
}

export function validateSet(project: JsonObject, item: Item, set: JsonObject, collection: JsonObject | null = null): void {
  if (set.schema !== OPTIONS_SPEC || !id(set.id) || set.question !== item.id || set.stage !== (item.path === 'intake.choice.answer' ? 'parts' : interviewStageOfGuide(item.id, item.kind === 'post', hasStageOrder(project)))
    || !text(set.drafted_by) || !Number.isFinite(date(set.drafted_at)) || !isObject(set.context) || !Array.isArray(set.asks)
    || !isObject(set.assembly) || !['single', 'concat', 'merge'].includes(String(set.assembly.rule))) invalid('set identity, author, clock, question, stage, context, asks and assembly are required');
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
        ...(!['value', 'other', 'auto'].includes(String(option.kind)) ? ['kind'] : []),
        ...(!text(option.label) ? ['label'] : []),
        ...(!text(option.effect) ? ['effect'] : []),
        ...(typeof option.recommended !== 'boolean' ? ['explicit recommended boolean'] : []),
      ];
      if (missing.length) invalid(`options[${i}] needs ${missing.join(', ')}`);
      if (!id(option.id)) fail('INTERVIEW_OPTION_ID_INVALID', `options[${i}].id (${JSON.stringify(option.id)}) must match ${ID_PATTERN}`);
      if (option.kind === 'value') {
        if (!('fragment' in option)) invalid('value options require fragment');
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

function currentRigApproval(project: JsonObject, reopens: Reopen[], at: number) {
  const cutoffs = reopens.filter(reopen => reopen.at <= at);
  const approval = collectSignoffs(project, []).filter(signoff => signoff.stage === 'rig-review' && signoff.checkpoint === null
    && signoff.at <= at && liveSignoff(cutoffs, signoff.stage, signoff.at)
    && signoffTargetFormat(signoff.record.target) === 'current')
    .sort((a, b) => b.at - a.at || b.index - a.index)[0];
  if (approval && !ownerChatAuthorityFinding(approval.record, `signoffs[${approval.index}]`, approval.record.verbatim)) return approval;
}

export function expectedRigContextKind(project: JsonObject): 'adopted-rig' | 'current-rig' {
  return isObject(project.current) && isObject(project.current.rig) && project.current.rig.adopted !== undefined
    ? 'adopted-rig'
    : 'current-rig';
}

export function currentRigOptionContext(project: JsonObject, at: number, dir?: string): JsonObject {
  if (dir === undefined) fail('INTERVIEW_OPTIONS_STALE', 'current.rig: pass the project folder to verify current rig option context');
  const rig = isObject(project.current) ? project.current.rig : undefined;
  if (!isObject(rig) || !Number.isFinite(date(rig.at))) {
    fail('INTERVIEW_OPTIONS_STALE', 'current.rig: record the current rig before drafting current-rig post options');
  }
  if (date(rig.at) > at) {
    const needed = expectedRigContextKind(project);
    fail('INTERVIEW_OPTIONS_STALE', `current.rig: option set predates current.rig (${String(rig.at)}); refresh drafted_at and redraft with ${needed} context from rig-create next`);
  }
  if (rig.adopted !== undefined) {
    const issue = adoptedRigInventoryProblem(dir, project, rig, { requireComplete: false });
    if (issue) fail('INTERVIEW_OPTIONS_STALE', `${issue}; restore the adopted record and its numbered bindings for adopted-rig context`);
    for (const binding of asArray(rig.built_from)) verifyBinding(dir, binding, true, 'adopted-rig');
    const target = { subject: 'current.rig', record_sha256: sha256(Buffer.from(JSON.stringify(sorted(rig)))), files_sha256: rig.files_sha256! };
    const run = isObject(rig.run) ? { path: rig.run.path!, sha256: rig.run.sha256! } : undefined;
    return { kind: 'adopted-rig', target, ...(run ? { run } : {}) };
  }
  if (!isObject(rig.run) || !text(rig.run.path) || !text(rig.run.sha256)) {
    fail('INTERVIEW_OPTIONS_STALE', 'current.rig: record the current rig and its producer run before drafting current-rig post options');
  }
  let target: JsonObject;
  try { target = currentTargetFor(dir, project, 'rig'); }
  catch (error) {
    fail('INTERVIEW_OPTIONS_STALE', `current.rig: ${error instanceof Error ? error.message : String(error)}; restore the recorded outputs or record the current rig again for current-rig context`);
  }
  const cutoffs = collectReopens(project, []).filter(reopen => reopen.at <= at);
  const latestSignoff = collectSignoffs(project, []).filter(signoff => signoff.stage === 'rig-review' && signoff.checkpoint === null
    && signoff.at <= at && liveSignoff(cutoffs, signoff.stage, signoff.at)
    && signoffTargetFormat(signoff.record.target) === 'current')
    .sort((a, b) => b.at - a.at || b.index - a.index)[0];
  const liveApproval = latestSignoff && !currentOutputSupersedesSignoff(project, 'rig', latestSignoff.at) ? latestSignoff : undefined;
  if (liveApproval) {
    const authFinding = ownerChatAuthorityFinding(liveApproval.record, `signoffs[${liveApproval.index}]`, liveApproval.record.verbatim);
    if (authFinding) fail('INTERVIEW_OPTIONS_STALE', authFinding.message);
    if (liveApproval.at < date(rig.at) || !equal(target, liveApproval.record.target)) {
      fail('INTERVIEW_OPTIONS_STALE', 'current.rig: the retained rig-review approval binds a different output; restore the rig and approval that were recorded together');
    }
  }

  const run = { path: rig.run.path, sha256: rig.run.sha256 };
  const bytes = verifyBinding(dir, run, true, 'current-rig')!;
  let producer: ReturnType<typeof validateRunRecord>;
  try { producer = validateRunRecord(bytes, run.path, { specs: ['rig-run/1', 'rig-run/2', 'rig-run/3'] }); }
  catch (error) {
    if (!(error instanceof RunRecordError)) throw error;
    fail('INTERVIEW_OPTIONS_STALE', `${error.path}: ${error.why}; rebuild and record the current rig for current-rig context`);
  }
  const { spec, record } = producer;
  const expectedRun = spec === 'rig-run/1' ? 'outputs/rig/run.json' : 'outputs/rig/build-run.json';
  if (run.path !== expectedRun || record.command !== (spec === 'rig-run/1' ? 'rig' : 'build') || !isObject(record.config) || !text(record.config.sha256)) {
    fail('INTERVIEW_OPTIONS_STALE', `${run.path}: retain the current rig's primary producer run and config for current-rig context`);
  }
  // record rig binds --config by the producer digest. The run's path is relative to its original output directory.
  const configHash = record.config.sha256;
  const inputs = objects(rig.built_from);
  const matches = inputs.filter(binding => binding.sha256 === configHash);
  if (matches.length !== 1 || inputs.filter(binding => binding.path === matches[0]!.path).length !== 1) {
    fail('INTERVIEW_OPTIONS_STALE', 'current.rig.built_from: the producer config digest must bind one file; record the rig with an unambiguous config');
  }
  const config = { path: matches[0]!.path!, sha256: configHash };
  verifyBinding(dir, config, true, 'current-rig');
  return { kind: 'current-rig', target, ...(liveApproval ? { signoff_at: liveApproval.record.at! } : {}), run, config };
}

function currentPartsOptionContext(project: JsonObject, at: number, dir?: string): JsonObject {
  if (dir === undefined) fail('INTERVIEW_OPTIONS_STALE', 'current.parts: pass the project folder to verify current parts option context');
  let source: ReturnType<typeof readCurrentPartsContext>;
  try {
    source = readCurrentPartsContext(dir, project, at);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    fail('INTERVIEW_OPTIONS_STALE', error.message);
  }
  const cutoffs = collectReopens(project, []).filter(reopen => reopen.at <= at);
  const latestSignoff = collectSignoffs(project, []).filter(signoff => signoff.stage === 'parts-review' && signoff.checkpoint === null
    && Number.isFinite(signoff.at) && signoff.at <= at && liveSignoff(cutoffs, signoff.stage, signoff.at)
    && isObject(signoff.record.target) && signoff.record.target.subject === 'current.parts')
    .sort((a, b) => b.at - a.at || b.index - a.index)[0];
  if (latestSignoff && !currentOutputSupersedesSignoff(project, 'parts', latestSignoff.at)) {
    try {
      const review = currentPartsReviewContext(dir, project, at);
      if (review !== null) return { kind: 'current-parts', ...review };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      fail('INTERVIEW_OPTIONS_STALE', error.message);
    }
    return fail('INTERVIEW_OPTIONS_STALE', 'current.parts: restore a valid parts-review approval or record current parts again');
  }
  const path = `evidence/structure/current-parts/${source.target.record_sha256}.json`;
  let structure: JsonObject;
  try {
    const bytes = readFileSync(literalFile(dir, path));
    structure = { path, sha256: sha256(bytes) };
    assertCurrentPartsStructure(dir, project, structure, at);
  } catch (error) {
    if (error instanceof Refusal) fail('INTERVIEW_OPTIONS_STALE', error.message);
    fail('INTERVIEW_OPTIONS_STALE', `current.parts: retain the structure snapshot at ${path} with rig-create structure-snapshot before drafting rigging options`);
  }
  return { kind: 'current-parts', target: source.target, structure, run: source.run, config: source.config, parts: source.parts };
}

function numberedPartsOptionContext(project: JsonObject, at: number): JsonObject {
  const approval = latestPartsApproval(project, at);
  const draft = objects(project.drafts).find(d => d.id === approval?.draft_id);
  if (!approval || !draft || date(draft.at) > at || !isObject(approval.evidence) || !isObject(approval.structure) || !isObject(draft.parts)) fail('INTERVIEW_OPTIONS_STALE', 'review and retain parts/structure before drafting rigging options');
  return { kind: 'parts', accepted_parts: partsApprovalIdentity(approval)!, structure: approval.structure, draft_id: draft.id as Json, parts: draft.parts };
}

/**
 * A context is a projection of existing identities, never a producer report reconstructed by create.
 * A post set takes the scene kind only while the scene is current at `at`, which reads the scene
 * document under `dir`; `legacyScene` is the rule before SCENE_CONTEXT_SINCE, where any latest scene was taken.
 * `draftedAt` selects the input ordering rule, independently of which inputs are available at `at`.
 */
export function optionContext(project: JsonObject, stage: string, at: number, dir?: string, legacyScene = false, draftedAt = at): JsonObject {
  if (stage === 'parts') {
    try { return intakeContext(project, at); } catch (e) { fail('INTERVIEW_OPTIONS_STALE', `${String(e)}; record the preflight before showing options`); }
  }
  const reopens = collectReopens(project, []).filter(r => r.at <= at);
  if (stage === 'interview') {
    const inputs = objects(project.inputs).filter(f => f.at === undefined || date(f.at) <= at);
    if (!inputs.length) fail('INTERVIEW_OPTIONS_STALE', 'source inputs must be recorded before drafting options');
    if (text(project.painting) && draftedAt >= Date.parse(INTERVIEW_PAINTING_FIRST_SINCE)) {
      const index = inputs.findIndex(input => input.path === project.painting);
      if (index > 0) inputs.unshift(...inputs.splice(index, 1));
    }
    return { kind: 'inputs', files: inputs.map(f => ({ path: f.path as Json, sha256: f.sha256 as Json })) };
  }
  if (stage === 'rigging-interview') {
    return hasCurrentParts(project) ? currentPartsOptionContext(project, at, dir) : numberedPartsOptionContext(project, at);
  }
  try {
    const candidate = currentScene(project, at);
    if (candidate && !legacyScene && dir === undefined) fail('INTERVIEW_OPTIONS_STALE', `${String(candidate.path)}: the scene's currentness needs the project folder; pass dir to optionContext`);
    const scene = legacyScene || !candidate ? candidate : sceneCurrentAt(dir!, project, at);
    if (scene) return { kind: 'scene', scene: sceneReference(scene) };
  } catch (error) {
    if (error instanceof SceneError) fail('INTERVIEW_OPTIONS_STALE', error.message);
    throw error;
  }
  if (project.current !== undefined) return currentRigOptionContext(project, at, dir);
  const signoff = collectSignoffs(project, []).filter(s => s.stage === 'rig-review' && s.checkpoint === null && s.at <= at && liveSignoff(reopens, s.stage, s.at)).sort((a,b) => b.at - a.at)[0];
  const rigs = objects(project.versions).filter(v => v.kind === 'rig' && date(v.at) <= at && liveSignoff(reopens, 'rig-review', date(v.at)))
    .filter(v => { const verdicts = humanReviewVerdicts(v.verdicts, 'rig-review').map(v => v.record).filter(d => date(d.at) <= at); return verdicts.at(-1)?.verdict === 'accepted'; }).sort((a,b) => Number(b.n) - Number(a.n));
  const rig = rigs[0];
  const provenance = isObject(rig?.provenance) ? rig.provenance : {};
  if (!signoff || !rig || !isObject(provenance.config)) fail('INTERVIEW_OPTIONS_STALE', 'accept a rig with retained config before drafting post options');
  const approval = rigPartsApproval(project, rig);
  if (rig.accepted_parts !== undefined && !approval) fail('RIG_PARTS_APPROVAL_INVALID', `versions[v${String(rig.n)}].accepted_parts: restore the parts approval bound when this rig was registered`);
  const draft = objects(project.drafts).find(d => d.id === approval?.draft_id);
  if (!draft || !isObject(draft.parts)) fail('INTERVIEW_OPTIONS_STALE', `versions[v${String(rig.n)}]: no retained approved draft parts are available at rig.at ${String(rig.at)}; restore the parts-review approval and draft live at that build date, or record current rig outputs with rig-create record rig --from <dir> --config <file> before drafting post options`);
  return { kind: 'rig', rig_version: rig.n as Json, signoff_at: signoff.record.at as Json, config: provenance.config, parts: draft.parts };
}

function verifyBinding(dir: string, binding: Json, fresh: boolean, rigKind?: 'current-rig' | 'adopted-rig'): Buffer | undefined {
  if (!isObject(binding) || !text(binding.path) || !digest(binding.sha256) || isAbsolute(binding.path)) fail('INTERVIEW_OPTIONS_STALE', 'invalid context file binding');
  try {
    if (binding.path.startsWith('derived/drafts/')) {
      const root = binding.path.split('/').slice(0,3).join('/');
      if (draftFileUnavailable(dir, binding.path, root)) { if (fresh) throw Error('viewed draft bytes unavailable'); else return; }
    }
    const file = literalFile(dir, binding.path);
    const rel = relative(realpathSync(dir), realpathSync(file));
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !lstatSync(file).isFile()) throw Error('context file changed or escaped');
    const bytes = readFileSync(file);
    if (sha256(bytes) !== binding.sha256) throw Error('context file changed or escaped');
    return bytes;
  } catch (e) {
    const remedy = rigKind ? `restore the bound files and redraft with ${rigKind} context from rig-create next` : 'redraft against current retained context';
    fail('INTERVIEW_OPTIONS_STALE', `${String(binding.path)}: ${e instanceof Error ? e.message : String(e)}; ${remedy}`);
  }
}

export function compositionModelIdleDuration(model: JsonObject): number | undefined {
  const duration = objects(model.animations).find(animation => animation.name === 'idle')?.duration;
  if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) return duration;
}

export function declaredCompositionDuration(value: ComposeValueSpec): number | undefined {
  return value.idle?.duration ?? value.end;
}

export function compositionOptionLabel(project: JsonObject, label: string, keyed: boolean, duration: number): string {
  const language = isObject(project.owner) ? String(project.owner.language ?? 'en').split('-')[0]?.toLowerCase() : 'en';
  const camera = language === 'ko' ? (keyed ? '키프레임 카메라' : '고정 카메라')
    : language === 'en' ? (keyed ? 'Keyed camera' : 'Fixed camera')
      : keyed ? 'camera_scene' : 'fixed';
  const roundedDuration = Number(duration.toFixed(2));
  const displayedDuration = duration > 0 && roundedDuration === 0 ? '<0.01' : roundedDuration;
  const seconds = language === 'ko' ? `${displayedDuration}초` : `${displayedDuration} s`;
  return `${label} (${camera} · ${seconds})`;
}

/** Present a pending composition option without changing the retained set or the choice snapshot. */
export function compositionOptionText(dir: string, project: JsonObject, option: JsonObject): {
  label: string; effect: string; reason?: string;
} {
  const label = String(option.label);
  const authored = { label, effect: String(option.effect), ...(text(option.reason) ? { reason: option.reason } : {}) };
  const fragment = option.fragment;
  if (option.kind !== 'value' || !isObject(fragment) || !isObject(fragment.compose)) return authored;
  const path = `options[${String(option.id)}].fragment.compose`;
  try {
    const value = readComposeValue(fragment.compose, path);
    let keyed = false;
    let duration: Json | undefined;
    if (value.camera_scene) {
      const bytes = verifyBinding(dir, value.camera_scene, true);
      if (!bytes) return authored;
      const scene = directionJson(bytes, String(value.camera_scene.path));
      if (scene.spec !== 'spine-parts-scene/1' || !hasKeyedCamera(scene)) return authored;
      const idle = isObject(scene.animations) ? scene.animations.idle : undefined;
      duration = isObject(idle) ? idle.duration : undefined;
      keyed = true;
    } else {
      duration = declaredCompositionDuration(value);
      if (duration === undefined) {
        const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
        if (model) {
          const bytes = verifyBinding(dir, model, true);
          if (bytes) duration = compositionModelIdleDuration(directionJson(bytes, model.path));
        }
      }
    }
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return authored;
    return { ...authored, label: compositionOptionLabel(project, label, keyed, duration) };
  } catch (error) {
    if (error instanceof ChoiceError || error instanceof ComposeValueError || error instanceof DirectionError) return authored;
    throw error;
  }
}

function contextDifference(expected: Json | undefined, actual: Json | undefined, path: string): string {
  const arrays = Array.isArray(expected) && Array.isArray(actual);
  if (arrays || (isObject(expected) && isObject(actual))) {
    const fields = { ...expected } as JsonObject;
    const supplied = { ...actual } as JsonObject;
    for (const key of new Set([...Object.keys(fields), ...Object.keys(supplied)])) {
      const segment = arrays ? `[${key}]` : /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
      const field = path + segment;
      if (!Object.hasOwn(supplied, key)) return `${field} is missing`;
      if (!Object.hasOwn(fields, key)) return `${field} is different`;
      if (!equal(fields[key], supplied[key])) return contextDifference(fields[key], supplied[key], field);
    }
  }
  return `${path} is different`;
}

function retainedPostOptionSet(dir: string, project: JsonObject, set: JsonObject): boolean {
  const item = collectItems(project, { collection: null }).find(item => item.kind === 'post' && item.id === set.question);
  if (!item) return false;
  const answers = [item.raw, ...asArray(item.record.history)].filter(isObject);
  const bindings = [item.record.pending_options, ...answers.map(answer => isObject(answer.choice) ? answer.choice.set : undefined)];
  return bindings.some(binding => isObject(binding) && equal(optionFile(dir, binding).set, set));
}

function validateContextReopens(reopens: Reopen[], set: JsonObject, drafted: number, at: number): void {
  if (reopens.some(r => r.at > drafted && r.at <= at && stageIndex(r.stage) <= stageIndex(String(set.stage)))) fail('INTERVIEW_OPTIONS_STALE', 'context was reopened after drafting; redraft the option set');
}

/** `warn` receives the reason when a set drafted before SCENE_CONTEXT_SINCE holds only under that day's rule. */
export function validateContext(dir: string, project: JsonObject, set: JsonObject, at: number, fresh = false, warn?: (why: string) => void): void {
  const drafted = date(set.drafted_at);
  const future = typeof set.drafted_at === 'string' && afterWriteTime('drafted_at', set.drafted_at, at);
  if (fresh && future) fail('INTERVIEW_OPTIONS_FUTURE_DRAFT', `${future}; the timestamp is in the future; use the actual draft time and correct the clocks before retrying`);
  if (!Number.isFinite(at) || future) fail('INTERVIEW_OPTIONS_STALE','selection must follow drafting; redraft against current accepted inputs');
  const kind = isObject(set.context) ? set.context.kind : undefined;
  // A retained numbered ask binds the approval it originally showed, including on a mixed record.
  const retainedNumberedParts = kind === 'parts' && set.stage === 'rigging-interview' && !fresh;
  const currentRig = kind === 'current-rig' || kind === 'adopted-rig';
  const contextProject = kind === 'rig' || currentRig ? { ...project, scenes: [] } : project;
  if (kind === 'rig' && project.current !== undefined) {
    if (fresh && !retainedPostOptionSet(dir, project, set)) {
      const needed = expectedRigContextKind(project);
      fail('INTERVIEW_OPTIONS_STALE', `context: draft new post options with ${needed} context (from rig-create next) or the current scene`);
    }
    // A retained numbered ask still binds the version the owner originally saw.
    delete contextProject.current;
  }
  if (isObject(set.context) && set.context.kind === 'inputs' && !fresh) {
    // Inputs are append-only and older declarations need not carry their own clock.
    // A later additional input must not rewrite which immutable input an earlier person saw.
    const declared = objects(project.inputs);
    if (!Array.isArray(set.context.files) || !set.context.files.length || set.context.files.some(f => !isObject(f) || !declared.some(d => d.path === f.path && d.sha256 === f.sha256 && (d.at === undefined || date(d.at) <= drafted)))) fail('INTERVIEW_OPTIONS_STALE','shown source identity is no longer declared; restore the original inputs');
  } else {
    const live = (legacyScene: boolean): void => {
      for (const time of [drafted, at]) {
        // A scene that was already current at drafting takes priority. Later scenes do not rewrite the rig ask.
        const basis = currentRig && time === drafted ? project : contextProject;
        const expected = retainedNumberedParts ? numberedPartsOptionContext(project, time)
          : optionContext(basis, String(set.stage), time, dir, legacyScene, drafted);
        const comparable = time === at && (kind === 'current-rig' || kind === 'current-parts')
          && isObject(set.context) && set.context.signoff_at === undefined && expected.signoff_at !== undefined
          ? (({ signoff_at: _signoffAt, ...unsigned }) => unsigned)(expected)
          : expected;
        if (!equal(comparable, set.context)) {
          const difference = contextDifference(comparable, set.context, 'context');
          const remedy = comparable.kind === 'current-rig' || comparable.kind === 'adopted-rig'
            ? `redraft with ${comparable.kind} context from rig-create next`
            : 'redraft against current accepted inputs';
          fail('INTERVIEW_OPTIONS_STALE', `options no longer match the live context: ${difference}; ${remedy}`);
        }
      }
    };
    if (!isObject(set.context) || set.context.kind !== 'scene' || !(drafted < Date.parse(SCENE_CONTEXT_SINCE))) live(false);
    else {
      try { live(false); }
      catch (error) {
        if (!(error instanceof ChoiceError)) throw error;
        live(true);
        warn?.(`drafted before ${SCENE_CONTEXT_SINCE} on a scene that was not current (${error.message})`);
      }
    }
  }
  validateContextReopens(collectReopens(project, []), set, drafted, at);
  const rigKind = isObject(set.context) && (set.context.kind === 'current-rig' || set.context.kind === 'adopted-rig')
    ? set.context.kind
    : undefined;
  for (const file of optionContextFiles(set.context as JsonObject)) verifyBinding(dir, file, fresh, rigKind);
}

/** The context file bindings needed when publishing or validating live options. */
export function optionContextFiles(context: JsonObject): Json[] {
  if (context.kind === 'current-rig') return [context.run as Json, context.config as Json];
  const files: Json[] = [...(context.kind === 'inputs' ? asArray(context.files) : isObject(context.parts) ? asArray(context.parts.files) : [])];
  if (context.kind === 'parts') files.push(context.structure as Json, (context.accepted_parts as JsonObject).evidence as Json);
  if (context.kind === 'current-parts') files.push(context.structure as Json, context.run as Json, context.config as Json);
  if (context.kind === 'rig') files.push(context.config as Json);
  if (context.kind === 'scene') {
    if (!isObject(context.scene)) fail('INTERVIEW_OPTIONS_STALE', 'retain the scene reference');
    files.push({ path: context.scene.path as Json, sha256: context.scene.sha256 as Json });
  }
  if (context.kind === 'intake') files.push(context.report as Json);
  return files;
}

/** Compare the rig shown by a retained post option set with the context for a fresh set. */
export function postOptionRigWasReplaced(dir: string, project: JsonObject, set: JsonObject, live: JsonObject): boolean {
  const shown = set.context;
  if (set.stage !== 'post-interview' || !isObject(shown)
    || (live.kind !== 'current-rig' && live.kind !== 'adopted-rig')) return false;
  if (shown.kind === 'current-rig' || shown.kind === 'adopted-rig') {
    return isObject(shown.target) && shown.target.subject === 'current.rig' && !equal(shown.target, live.target);
  }
  let version = shown.kind === 'rig' ? shown.rig_version : undefined;
  if (shown.kind === 'scene' && isObject(shown.scene)) {
    try {
      const scene = committedScene(dir, project, shown.scene);
      if (isObject(scene.rig)) version = scene.rig.version;
    } catch (error) {
      if (!(error instanceof SceneError)) throw error;
    }
  }
  if (typeof version !== 'number' || !isObject(project.current) || !isObject(project.current.rig)) return false;
  const rig = project.current.rig;
  return isObject(rig.adopted) ? rig.adopted.version !== version : date(rig.at) > date(set.drafted_at);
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
  const asks = objects(set.asks); const picks = objects(choice.picks);
  for (const constraint of objects(set.constraints)) {
    const names = asArray(constraint.asks).map(String);
    const tuple = names.map(name => {
      const fragment = fragments.get(name);
      if (fragment === undefined) return undefined; // Check every landed contribution even while another is pending.
      const ask = asks.find(a => a.id === name) as JsonObject;
      const pick = picks.find(p => p.ask === name) as JsonObject;
      const option = objects(ask.options).find(o => o.id === pick.option_id) as JsonObject;
      if (option.kind === 'value') return option.id;
      const options = objects(ask.options).filter(o => o.kind === 'value');
      const matchesFor = (value: Json | undefined): JsonObject[] => {
        // Existing constraints resolve an exact match by its retained option ID.
        const exact = options.filter(o => equal(o.fragment, value));
        return exact.length ? exact : options.filter(o => sameChoiceValue(o.fragment, value));
      };
      const matches = matchesFor(fragment);
      if (matches.length !== 1) fail('INTERVIEW_CHOICE_CONSTRAINT', `ask ${name}: fragment resolves to ${matches.length} value options; redraft the set to offer that option`);
      const stored = normalizeChoiceZero(fragment);
      if (!equal(stored, fragment)) {
        const storedMatches = matchesFor(stored);
        if (storedMatches.length !== 1 || storedMatches[0] !== matches[0]) {
          fail('INTERVIEW_CHOICE_CONSTRAINT', `ask ${name}: writing the fragment would change its matched option; pick the offered option by id or redraft the set`);
        }
      }
      return matches[0]?.id;
    });
    if (tuple.some(id => id === undefined)) continue;
    if (!asArray(constraint.allowed).some(t => equal(t, tuple))) fail('INTERVIEW_CHOICE_CONSTRAINT', 'chosen combination is not allowed; choose an offered allowed combination or redraft the set to offer that option');
  }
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

function historicalBinding(binding: Json | undefined): binding is JsonObject & { path: string; sha256: string } {
  return isObject(binding) && Object.keys(binding).length === 2 && digest(binding.sha256) && text(binding.path)
    && !/[\\:]/.test(binding.path) && !binding.path.includes('\0') && binding.path.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

function historicalPartsInventory(parts: Json | undefined, filesHash: string): boolean {
  if (!isObject(parts) || Object.keys(parts).length !== 2 || parts.path !== 'outputs/parts/rig' || !Array.isArray(parts.files) || parts.files.length === 0) return false;
  const files = parts.files.filter(historicalBinding);
  return files.length === parts.files.length && files.every((file, index) => file.path.startsWith('outputs/parts/')
    && !isRunRecordFile(file.path) && (index === 0 || files[index - 1]!.path < file.path)) && outputSetHash(files) === filesHash;
}

/** Resolved answers seal the shown evidence. The retained snapshot and approval outlive the mutable producer files. */
function validateAnsweredPartsContext(dir: string, project: JsonObject, set: JsonObject, context: JsonObject, at: number): void {
  const drafted = date(set.drafted_at);
  const { target, structure, config, run, parts } = context;
  const hasSignoff = context.signoff_at !== undefined;
  if (!Number.isFinite(drafted) || !Number.isFinite(at) || drafted > at || set.stage !== 'rigging-interview'
    || Object.keys(context).length !== (hasSignoff ? 7 : 6)
    || !isObject(target) || Object.keys(target).length !== 3
    || target.subject !== 'current.parts' || !digest(target.record_sha256) || !digest(target.files_sha256)
    || !historicalBinding(structure) || !historicalBinding(config) || !historicalBinding(run)
    || !builtFromNameAllowed(config.path) || config.path.startsWith('outputs/parts/') || config.path === 'outputs/parts'
    || (run.path !== 'outputs/parts/run.json'
      && !(run.path.startsWith('outputs/parts/rig/') && isObject(parts)
        && asArray(parts.files).some(file => equal(file, run))))) {
    fail('INTERVIEW_OPTIONS_STALE', 'context: restore the sealed current-parts target, structure, producer run and config shown for this answer');
  }
  if (hasSignoff) {
    const approval = currentPartsApproval(project, at);
    if (!approval || currentPartsApproval(project, drafted)?.index !== approval.index
      || context.signoff_at !== approval.signoff_at || !equal(target, approval.target) || !equal(structure, approval.structure)) {
      fail('INTERVIEW_OPTIONS_STALE', 'context: restore the matching owner-relayed parts approval live when these options were drafted and answered');
    }
  }
  if (!historicalPartsInventory(parts, target.files_sha256)) {
    fail('INTERVIEW_OPTIONS_STALE', 'context.parts.files: restore the inventory bound by the current-parts target');
  }
  let snapshot: JsonObject;
  try { snapshot = retainedCurrentPartsStructure(dir, structure); }
  catch (error) {
    if (!(error instanceof Refusal)) throw error;
    fail('INTERVIEW_OPTIONS_STALE', error.message);
  }
  if (!equal(snapshot.target, target) || !equal(snapshot.run, run) || !equal(snapshot.config, config)) {
    fail('INTERVIEW_OPTIONS_STALE', 'context: restore the current-parts target, producer run and config bound by the retained structure');
  }
  validateContextReopens(collectReopens(project, []), set, drafted, at);
}

function validateAnsweredContext(dir: string, project: JsonObject, set: JsonObject, at: number, warn?: (why: string) => void): void {
  const context = set.context;
  if (isObject(context) && context.kind === 'current-parts') return validateAnsweredPartsContext(dir, project, set, context, at);
  if (isObject(context) && context.kind === 'adopted-rig') {
    const drafted = date(set.drafted_at);
    const { target, run } = context;
    if (!Number.isFinite(drafted) || !Number.isFinite(at) || drafted > at || set.stage !== 'post-interview'
      || Object.keys(context).length !== (run === undefined ? 2 : 3) || !isObject(target) || Object.keys(target).length !== 3
      || (run !== undefined && (!historicalBinding(run) || !/^outputs\/v[1-9]\d*\/out\/(rig|check\/build)\/run\.json$/.test(run.path)))
      || target.subject !== 'current.rig' || !digest(target.record_sha256) || !digest(target.files_sha256)) {
      fail('INTERVIEW_OPTIONS_STALE', 'context: restore the sealed adopted-rig target shown for this answer');
    }
    validateContextReopens(collectReopens(project, []), set, drafted, at);
    return;
  }
  if (!isObject(context) || context.kind !== 'current-rig') return validateContext(dir, project, set, at, false, warn);
  const drafted = date(set.drafted_at);
  const { target, config, run } = context;
  const hasSignoff = context.signoff_at !== undefined;
  if (!Number.isFinite(drafted) || !Number.isFinite(at) || drafted > at || set.stage !== 'post-interview'
    || Object.keys(context).length !== (hasSignoff ? 5 : 4) || !isObject(target) || Object.keys(target).length !== 3
    || target.subject !== 'current.rig' || !digest(target.record_sha256) || !digest(target.files_sha256)
    || !historicalBinding(config) || !builtFromNameAllowed(config.path) || config.path.startsWith('outputs/rig/') || config.path === 'outputs/rig'
    || !historicalBinding(run) || !['outputs/rig/run.json', 'outputs/rig/build-run.json'].includes(run.path)) {
    fail('INTERVIEW_OPTIONS_STALE', 'context: restore the sealed current-rig target, producer run and config shown for this answer');
  }
  // The answer seals the shown context. Any recorded approval is validated when signoff_at is present.
  const reopens = collectReopens(project, []);
  if (hasSignoff) {
    const approval = currentRigApproval(project, reopens, at);
    if (!approval || currentRigApproval(project, reopens, drafted)?.index !== approval.index
      || context.signoff_at !== approval.record.at || !equal(target, approval.record.target)) {
      fail('INTERVIEW_OPTIONS_STALE', 'context: restore the matching owner-relayed rig approval live when these options were drafted and answered');
    }
  }
  validateContextReopens(reopens, set, drafted, at);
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

/** The cutoff dates the recorded relay, independently of when the owner spoke. */
export function checkInterviewPickTime(answer: JsonObject, set: JsonObject, path: string, warnings: Finding[], refusals?: Finding[]): void {
  const finding = interviewPickTimeFinding(answer, set, path);
  if (finding) (refusals && date(answer.at) >= Date.parse(INTERVIEW_PICK_TIME_SINCE) ? refusals : warnings).push(finding);
}

/** Include every offered value and any additional input named by a relayed Other. */
function compositionPickInputs(set: JsonObject, choice: JsonObject): Map<string, boolean> {
  const fragments = objects(set.asks).flatMap(ask => objects(ask.options).map(option => option.fragment));
  fragments.push(...objects(choice.picks).map(pick => pick.other_fragment));
  const paths = new Map<string, boolean>();
  for (const fragment of fragments) {
    if (!isObject(fragment)) continue;
    if (isObject(fragment.compose)) {
      const camera = fragment.compose.camera_scene;
      // A bound camera scene may be questionnaire evidence rather than a registered input.
      if (isObject(camera) && text(camera.path) && !paths.has(camera.path)) paths.set(camera.path, false);
      for (const plate of objects(fragment.compose.plates)) {
        if (text(plate.image)) paths.set(plate.image, true);
      }
    }
    if (isObject(fragment.scene)) {
      for (const plate of [fragment.scene.background, fragment.scene.foreground]) {
        if (isObject(plate) && text(plate.path)) paths.set(plate.path, true);
      }
    }
  }
  return paths;
}

export function compositionPickTimeFinding(project: JsonObject, answer: JsonObject, set: JsonObject, path: string, writing = false): Finding | undefined {
  if (set.question !== 'post_composition' || answer.source !== OWNER_CHAT_SOURCE || !isObject(answer.choice)) return;
  const { choice } = answer;
  const answerAt = date(answer.at);
  const saidAt = date(answer.said_at);
  const registeredAt = date(choice.registered_at);
  const currentContract = writing || answerAt >= Date.parse(POST_COMPOSITION_PICK_SINCE);
  const problems: string[] = [];
  const predates = (target: string, at: Json | undefined) => {
    if (saidAt < date(at)) problems.push(`owner said_at ${String(answer.said_at)} precedes ${target} at ${String(at)}`);
  };
  if (Number.isFinite(registeredAt)) predates('option registration', choice.registered_at);
  const plan = currentStepPlan(project, 'direction', answerAt);
  if (plan) predates('the selected direction plan', plan.at);
  const paths = compositionPickInputs(set, choice);
  const checkInput = (entry: JsonObject, field: string) => {
    if (!text(entry.path) || !paths.has(entry.path)) return;
    predates(`${field} (${entry.path})`, entry.at);
    if (Number.isFinite(date(entry.at))) paths.set(entry.path, false);
  };
  asArray(project.inputs).forEach((entry, index) => {
    if (isObject(entry)) checkInput(entry, `inputs[${index}]`);
  });
  asArray(project.derived).forEach((entry, index) => {
    if (isObject(entry) && entry.kind === 'prepared-input') checkInput(entry, `derived[${index}]`);
  });
  if (currentContract) {
    for (const [input, required] of paths) {
      if (required) problems.push(`input ${JSON.stringify(input)} has no recorded registration time`);
    }
  }
  const invalidStamp = !Number.isFinite(registeredAt) || registeredAt > answerAt || registeredAt < date(set.drafted_at);
  const field = problems.length ? `${path}.said_at` : `${path}.choice.registered_at`;
  const earlierRelease = invalidStamp && choice.registered_at === undefined;
  if (earlierRelease && problems.length === 0) {
    // Nothing is wrong with the pick itself: say so instead of asking for it again.
    return { code: 'POST_COMPOSITION_PICK_CHRONOLOGY', path: field,
      message: `${field}: the option set was registered by an earlier release, which did not record its registration time. The pick stands; no action is needed.` };
  }
  if (invalidStamp) {
    problems.push(earlierRelease
      ? 'the option set was registered by an earlier release, which did not record its registration time'
      : 'invalid option registration time from interview-options');
  }
  if (problems.length) return { code: 'POST_COMPOSITION_PICK_CHRONOLOGY', path: field,
    message: `${field}: ${problems.join('. ')}. Retain the direction plan and register the inputs and options before showing them, then relay the owner's actual --said-at.` };
}

/**
 * Only the current options writer stamps `choice.registered_at`, so a stored relay
 * without it warns at any date when the stamp is its only problem. A stamped relay
 * refuses; an unstamped one with another chronology problem refuses from the cutoff.
 */
export function compositionPickTimeRefuses(answer: JsonObject, finding: Finding): boolean {
  const stamped = isObject(answer.choice) && answer.choice.registered_at !== undefined;
  if (stamped) return true;
  const stampOnly = finding.path.endsWith('.choice.registered_at');
  return !stampOnly && date(answer.at) >= Date.parse(POST_COMPOSITION_PICK_SINCE);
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
          if (compositionTime) (compositionPickTimeRefuses(answer, compositionTime) ? ctx.refusals : ctx.warnings).push(compositionTime);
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
