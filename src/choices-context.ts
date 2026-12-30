import { SceneError, committedScene, currentScene, sceneCurrentAt, sceneReference } from './scene.ts';
import { humanReviewVerdicts } from './review.ts';
import { intakeContext } from './intake.ts';
import { hasKeyedCamera } from './camera-choice.ts';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { isAbsolute, relative, sep } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { asArray, collectItems, collectSignoffs, isObject } from './check.ts';
import { adoptedRigInventoryProblem, builtFromNameAllowed, currentOutputSupersedesSignoff, currentRigFileBinding, isRunRecordFile, outputSetHash } from './current.ts';
import { ComposeValueError, readComposeValue, type ComposeValueSpec } from './compose-value.ts';
import { DirectionError, directionJson } from './direction.ts';
import { draftFileUnavailable } from './drafts.ts';
import { ownerChatAuthorityFinding } from './owner-chat.ts';
import { Refusal } from './refusal.ts';
import { collectReopens, liveSignoff, type Reopen } from './reopen.ts';
import { RunRecordError, validateRunRecord } from './run-record.ts';
import { currentTargetFor, signoffTargetFormat } from './signoff-target.ts';
import { sorted } from './step-hash.ts';
import { assertCurrentPartsStructure, currentPartsApproval, currentPartsReviewContext, hasCurrentParts, latestPartsApproval, partsApprovalIdentity, readCurrentPartsContext, retainedCurrentPartsStructure, rigPartsApproval } from './structure.ts';
import { stageIndex } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';
import { afterWriteTime } from './write-time.ts';
import { SCENE_CONTEXT_SINCE, INTERVIEW_PAINTING_FIRST_SINCE, sha256, text, date, digest, objects, ChoiceError, fail, literalFile, optionFile } from './choices-files.ts';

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

export function validateAnsweredContext(dir: string, project: JsonObject, set: JsonObject, at: number, warn?: (why: string) => void): void {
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
