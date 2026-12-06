import { TextDecoder } from 'node:util';
import { physicsOnlyClips } from '@rig-c/parts/physics-clips';
import { asArray, isObject, type Finding } from './check.ts';
import { composeStageFindings, idleSearchLimitReached, readComposeRefusal, RETAINED_COMPOSE_REFUSAL_SUFFIX, type ComposeFinding } from './compose-refusal.ts';
import { COMPOSE_VALUE_INVALID, ComposeValueError, composeValueFinding, readComposeValue } from './compose-value.ts';
import { currentRigFileBinding, sha256 } from './current.ts';
import { adoptedOutputBindings } from './record-adopt.ts';
import { sceneBinding, sceneBytes } from './scene.ts';
import type { Json, JsonObject } from './templates.ts';

export const COMPOSE_WIND_DECLARATION = 'COMPOSE_WIND_DECLARATION';
export const COMPOSE_WIND_DEFAULTED = 'COMPOSE_WIND_DEFAULTED';
export const DIRECTION_PHYSICS_CLIP_UNDECLARED = 'DIRECTION_PHYSICS_CLIP_UNDECLARED';

// Pick a past instant after the last record made before the rule existed.
export const COMPOSE_WIND_SINCE = '2026-11-29T16:00:00Z';

export interface PhysicsOnlyClip {
  name: string;
  duration: number;
  constraints: readonly string[];
}

export const COMPOSE_WIND_COMMAND = "rig-parts compose --scene '<Parts-scene.json>' --out '<fresh-output>'";

export const COMPOSE_WIND_GUIDANCE =
  'Use physicsOnlyClips from @rig-c/parts/physics-clips on the parsed source rig motion.json for each clip name, duration and constraints. '
    + 'Declare each clip in characters[0].with_idle by source name. To try playing a clip whose count is unknown, start with a count of 1 in the intended Parts scene. '
    + 'Save that scene inside the project. If the project has a current.rig record, set characters[0].build to a separate staging folder relative to the scene, '
    + 'for example wind-trial-character for scratch/wind-trial.scene.json. From the project folder, stage the recorded Parts and rig files for that scene:\n'
    + "    rig-create scene stage-compose --compose-scene '<Parts-scene.json>'\n"
    + `Run the normal Parts compose from the project folder with the same scene and a fresh output folder:\n    ${COMPOSE_WIND_COMMAND}\n`
    + 'At scale 1, a numeric count whose played length differs from the idle produces SCENE_WITH_IDLE_DURATION. '
    + 'For full tiling advice, start with scene.animations.idle.duration set to the source idle period and leave the repeat fields unset. '
    + 'When Parts prints a tiled solution, copy characters[0].with_idle.<clip>, characters[0].idle_repeats, scene.repeats.idle and scene.animations.idle.duration into '
    + 'value.compose.character.with_idle.<clip>, character.idle_repeats, repeats.idle and idle.duration, respectively. Keep any authored camera terminal key at the period Parts names. '
    + 'Follow any omission instructions in the diagnostic. If Parts cannot name a scene repeat count, declare the source idle period on the untiled scene and run the same command for full advice when that period fits the intended scene. '
    + 'If Parts reports “No pair within 10,000 copies” or SCENE_SCALE_EXACT for numeric wind at non-unit scale, use candidate open on the on option to retain the refusal for an off option, or bring a rig-stage retime or scale change to the owner.';

export type PhysicsOnlyClips = (motion: unknown) => readonly PhysicsOnlyClip[];

interface ComposeWindRead {
  clips?: readonly PhysicsOnlyClip[];
  invalidMotion?: { path: string; diagnostic: string };
}

function numberedMotionBinding(project: JsonObject, version: number) {
  const motionPath = 'out/rig/motion.json';
  const inventory = adoptedOutputBindings(project, 'rig', version);
  const output = inventory.ok ? inventory.files.find(file => file.path === `outputs/v${version}/${motionPath}`) : undefined;
  if (output) return output;
  const versions = asArray(project.versions).filter(isObject).filter(row => row.n === version);
  const rig = versions.length === 1 && versions[0]?.kind === 'rig' ? versions[0] : undefined;
  const files = isObject(rig?.review_package) ? asArray(rig.review_package.files).filter(isObject) : [];
  const matches = files.filter(file => file.path === motionPath);
  const hash = matches.length === 1 ? matches[0]?.sha256 : undefined;
  return typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash) ? {
    path: `derived/review/v${version}/${motionPath}`, sha256: hash,
  } : undefined;
}

/** Read the producer's classification of the rig's bound motion. An unavailable read has no clip census. */
export function readComposeWindResult(dir: string, project: JsonObject, producer: PhysicsOnlyClips = physicsOnlyClips,
  rigVersion?: number): ComposeWindRead {
  const motionPath = 'rig/motion.json';
  const currentRig = isObject(project.current) && isObject(project.current.rig) ? project.current.rig : undefined;
  // An adopted rig can retain its motion through the original numbered Review package.
  const adoptedVersion = isObject(currentRig?.adopted) ? currentRig.adopted.version : undefined;
  const numberedVersion = rigVersion ?? (typeof adoptedVersion === 'number' ? adoptedVersion : undefined);
  const currentMotion = rigVersion === undefined
    ? currentRigFileBinding(project, motionPath) ?? currentRigFileBinding(project, 'motion.json') : undefined;
  const binding = currentMotion ?? (numberedVersion === undefined ? undefined : numberedMotionBinding(project, numberedVersion));
  if (!binding) return {};
  let motion: unknown;
  try {
    const bytes = sceneBytes(dir, binding.path, 'INTERVIEW_OPTIONS_STALE');
    if (sha256(bytes) !== binding.sha256) return {};
    motion = JSON.parse(bytes.toString('utf8'));
  } catch {
    return {};
  }
  try {
    return { clips: producer(motion) };
  } catch (error) {
    if (error instanceof Error && 'problems' in error && Array.isArray(error.problems)
      && error.problems.some((problem: unknown) => problem !== null && typeof problem === 'object'
        && 'code' in problem && problem.code === 'PHYSICS_CLIPS_MOTION')) {
      return { invalidMotion: { path: binding.path, diagnostic: error.message } };
    }
    throw error;
  }
}

export function readComposeWind(dir: string, project: JsonObject, producer?: PhysicsOnlyClips,
  rigVersion?: number): readonly PhysicsOnlyClip[] | undefined {
  return readComposeWindResult(dir, project, producer, rigVersion).clips;
}

export function composeWindEnforced(at: number): boolean {
  return Number.isFinite(at) && at >= Date.parse(COMPOSE_WIND_SINCE);
}

function composeOf(value: Json | undefined): JsonObject | undefined {
  return isObject(value) && isObject(value.compose) ? value.compose : undefined;
}

function characterOf(compose: JsonObject | undefined): JsonObject | undefined {
  return isObject(compose?.character) ? compose.character : undefined;
}

export function composeTilesIdle(compose: { character?: unknown } | undefined): boolean {
  const character = compose?.character as Json | undefined;
  if (!isObject(character)) return false;
  const counts = isObject(character.with_idle) ? Object.values(character.with_idle) : [];
  return (typeof character.idle_repeats === 'number' && character.idle_repeats > 1)
    || counts.some(count => typeof count === 'number' && count > 1);
}

function declarationOf(value: Json | undefined): Json | undefined {
  return characterOf(composeOf(value))?.with_idle;
}

function finding(code: string, path: string, why: string, remedy: string): Finding {
  return { code, path, message: `${path}: ${why}; ${remedy}` };
}

const redraft = 'register a fresh post_composition option set with rig-create interview-options post_composition';
const refusalRemedy = `offer a Parts-valid on option or cite exact evidence from candidate open and ${redraft}`;
const WIND_EVIDENCE_ROOT = 'evidence/wind/';
const WITH_IDLE = 'scene.characters[0].with_idle';

function windRefusalCitation(value: Json | undefined) {
  if (isObject(value) && Object.keys(value).length === 2 && sceneBinding(value.scene) && sceneBinding(value.compose)) {
    return { scene: value.scene, compose: value.compose };
  }
}

function windOptions(set: JsonObject): JsonObject[] {
  if (set.question !== 'post_composition') return [];
  return asArray(set.asks).filter(isObject)
    .flatMap(ask => asArray(ask.options).filter(isObject).filter(option => option.kind === 'value'));
}

/** Read sealed citations without requiring the historical rig or its generated outputs on disk. */
export function optionSetWindRefusalBindings(set: JsonObject): JsonObject[] {
  return windOptions(set).flatMap(option => {
    const character = characterOf(composeOf(option.fragment));
    const refusals = character?.with_idle_refused;
    const declarations = character?.with_idle;
    if (!isObject(refusals) || !isObject(declarations)) return [];
    return Object.entries(refusals).flatMap(([clip, value]) => {
      const citation = windRefusalCitation(value);
      if (!citation || !Object.hasOwn(declarations, clip) || declarations[clip] !== false) return [];
      const { scene, compose } = citation;
      const [model] = String(scene.path).slice(WIND_EVIDENCE_ROOT.length).split('/');
      if (!model || !/^[a-f0-9]{64}$/.test(model)) return [];
      const original = windRefusalOriginalScene(scene, model);
      return original && matchingWindRefusalCompose(scene, compose, original) ? [scene, compose] : [];
    });
  });
}

function windRefusalOriginalScene(scene: JsonObject, modelSha256: string): string | undefined {
  const prefix = `${WIND_EVIDENCE_ROOT}${modelSha256}/${String(scene.sha256)}/`;
  const path = String(scene.path);
  if (path.startsWith(prefix) && path.endsWith('.scene.json')) return path.slice(prefix.length, -'.scene.json'.length);
}

function matchingWindRefusalCompose(scene: JsonObject, compose: JsonObject, original: string): boolean {
  const stem = String(scene.path).slice(0, -'.scene.json'.length);
  return sceneBinding({ path: original, sha256: scene.sha256 })
    && (compose.path === `${stem}${RETAINED_COMPOSE_REFUSAL_SUFFIX}` || compose.path === `${stem}.compose.txt`);
}

/** Parts' refusal can authorize leaving only the attempted numeric clips off. */
export function eligibleWindRefusalClips(scene: JsonObject, findings: readonly ComposeFinding[]): string[] {
  return eligibleWindClips(scene, path => findings.some(row => row.object === path && idleSearchLimitReached(row)),
    findings.some(row => row.code === 'SCENE_SCALE_EXACT' && row.object === WITH_IDLE && row.data === null));
}

function eligibleWindClips(scene: JsonObject, noPair: (path: string) => boolean, scaleRefused: boolean): string[] {
  if (scene.spec !== 'spine-parts-scene/1' || !Array.isArray(scene.characters) || scene.characters.length !== 1
    || !isObject(scene.characters[0])) return [];
  const { with_idle: declarations, scale = 1 } = scene.characters[0];
  if (!isObject(declarations)) return [];
  const scaled = scaleRefused && typeof scale === 'number' && Number.isFinite(scale) && scale > 0 && scale !== 1;
  return Object.entries(declarations).flatMap(([clip, count]) =>
    typeof count === 'number' && Number.isSafeInteger(count) && count > 0
      && (scaled || noPair(`${WITH_IDLE}[${JSON.stringify(clip)}]`)) ? [clip] : []);
}

/** Only historical .compose.txt citations can use the old console evidence. */
function legacyEligibleWindRefusalClips(scene: JsonObject, stdout: string): string[] {
  const lines = stdout.split(/\r?\n/);
  const scalePrefix = `[compose]   FAIL  SCENE_SCALE_EXACT: ${WITH_IDLE} — `;
  return eligibleWindClips(scene, path => {
    const prefix = `[compose]   FAIL  SCENE_WITH_IDLE_DURATION: ${path} — `;
    return lines.some(line => line.startsWith(prefix) && line.slice(prefix.length).includes('No pair within'));
  }, lines.some(line => line.startsWith(scalePrefix) && line.length > scalePrefix.length));
}

function boundEvidence(dir: string, binding: JsonObject): Buffer {
  const path = String(binding.path);
  const bytes = sceneBytes(dir, path, COMPOSE_WIND_DEFAULTED);
  if (sha256(bytes) !== binding.sha256) throw Error(`${path} differs from its recorded sha256`);
  return bytes;
}

/** Return the failed evidence check, or undefined when both producer artifacts bind this clip and rig. */
export function composeWindRefusalProblem(dir: string, project: JsonObject, clip: string, citation: Json | undefined): string | undefined {
  const binding = windRefusalCitation(citation);
  if (!binding) {
    return 'expected candidate open evidence binding both scene and compose as {path, sha256}';
  }
  const { scene, compose } = binding;
  const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
  if (!model) return 'current.rig does not bind a compiled model';
  const scenePath = String(scene.path);
  const original = windRefusalOriginalScene(scene, model.sha256);
  if (original === undefined) {
    return 'scene evidence must match the current rig model sha256 and scene sha256 in evidence/wind/<rig-model-sha>/<scene-sha>/<original-scene-path>.scene.json';
  }
  if (!matchingWindRefusalCompose(scene, compose, original)) {
    return 'compose must bind the matching .compose-refusal.json or historical .compose.txt sibling for the original scene path';
  }
  let authored: Json;
  let reportBytes: Buffer;
  try {
    boundEvidence(dir, model);
    authored = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(boundEvidence(dir, scene))) as Json;
    reportBytes = boundEvidence(dir, compose);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  if (!isObject(authored) || authored.spec !== 'spine-parts-scene/1') return `${scenePath} must be a spine-parts-scene/1 scene`;
  const [character] = asArray(authored.characters);
  const declarations = isObject(character) && isObject(character.with_idle) ? character.with_idle : undefined;
  const count = declarations && Object.hasOwn(declarations, clip) ? declarations[clip] : undefined;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0) {
    return `${scenePath} must attempt ${JSON.stringify(clip)} with a positive count in characters[0].with_idle`;
  }
  const path = String(compose.path);
  const legacy = path.endsWith('.compose.txt');
  let eligible: string[];
  try {
    eligible = legacy
      ? legacyEligibleWindRefusalClips(authored, new TextDecoder('utf-8', { fatal: true }).decode(reportBytes))
      : eligibleWindRefusalClips(authored, composeStageFindings(readComposeRefusal(reportBytes, path, { path: original, sha256: scene.sha256! })));
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  if (eligible.includes(clip)) return;
  const clipPath = `${WITH_IDLE}[${JSON.stringify(clip)}]`;
  const reason = legacy ? 'with "No pair within"' : 'with search result {none: "limit"} at 10000 copies';
  return `${path} lacks a bound Parts SCENE_WITH_IDLE_DURATION failure at ${clipPath} ${reason}, or a SCENE_SCALE_EXACT failure at ${WITH_IDLE} for a non-unit scale`;
}

export function composeWindDeclaration(value: Json | undefined, clips: readonly PhysicsOnlyClip[], path: string): Finding | undefined {
  const declaration = declarationOf(value);
  if (declaration === undefined && clips.length === 0) return;
  const names = clips.map(clip => clip.name);
  const keys = isObject(declaration) ? Object.keys(declaration) : [];
  const missing = names.filter(name => !keys.includes(name));
  const extra = keys.filter(key => !names.includes(key));
  if (isObject(declaration) && !missing.length && !extra.length) return;
  return finding(COMPOSE_WIND_DECLARATION, `${path}.compose.character.with_idle`,
    `rig physics-only clips ${JSON.stringify(names)}, missing ${JSON.stringify(missing)}, extra ${JSON.stringify(extra)}`,
    `declare exactly those clips with a Parts repeat count or false and ${redraft}`);
}

/** Require the take's literal number with a seconds unit in the displayed reason. */
function reasonStatesDuration(reason: Json | undefined, duration: Json | undefined, language?: string): boolean {
  if (typeof reason !== 'string' || typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return false;
  const units = ['s', 'sec', 'second', 'seconds', '초'];
  if (language) {
    try {
      for (const unitDisplay of ['short', 'long'] as const) {
        const label = new Intl.NumberFormat(language, { style: 'unit', unit: 'second', unitDisplay })
          .formatToParts(duration).find(part => part.type === 'unit')?.value;
        if (label) units.push(label);
      }
    } catch { /* The standard seconds notation remains available for every reason. */ }
  }
  for (const match of reason.matchAll(/[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/g)) {
    if (match[0] !== String(duration)) continue;
    const suffix = reason.slice(match.index + match[0].length).trimStart();
    if (units.some(unit => suffix.toLowerCase().startsWith(unit.toLowerCase())
      && (!/\p{Script=Latin}$/u.test(unit) || !/^\p{Script=Latin}/u.test(suffix.slice(unit.length))))) return true;
  }
  return false;
}

interface WindOptionContext {
  dir: string;
  project: JsonObject;
  retainedPaths?: Set<string>;
}

export function composeWindOptionFindings(set: JsonObject, clips: readonly PhysicsOnlyClip[] | undefined, path: string, context?: WindOptionContext): Finding[] {
  if (set.question !== 'post_composition') return [];
  const options = windOptions(set);
  const findings: Finding[] = [];
  const citedClips = new Set<string>();
  const owner = context?.project.owner;
  const language = isObject(owner) && typeof owner.language === 'string' ? owner.language : undefined;
  for (const option of options) {
    const optionPath = `${path}.options[${String(option.id)}]`;
    const declaration = clips && composeWindDeclaration(option.fragment, clips, `${optionPath}.fragment`);
    if (declaration) findings.push(declaration);
    const compose = composeOf(option.fragment);
    const character = characterOf(compose);
    const refusals = character?.with_idle_refused;
    if (refusals !== undefined && !isObject(refusals)) {
      findings.push(finding(COMPOSE_WIND_DEFAULTED, `${optionPath}.fragment.compose.character.with_idle_refused`,
        'expected refusal bindings keyed by clip name', refusalRemedy));
    }
    if (isObject(refusals)) for (const [clip, citation] of Object.entries(refusals)) {
      citedClips.add(clip);
      const evidencePath = `${optionPath}.fragment.compose.character.with_idle_refused[${JSON.stringify(clip)}]`;
      const declaration = character?.with_idle;
      const problem = !isObject(declaration) || !Object.hasOwn(declaration, clip) || declaration[clip] !== false
        ? 'a refusal citation belongs on an option declaring this clip false'
        : context ? composeWindRefusalProblem(context.dir, context.project, clip, citation) : 'project context is required to verify the refusal';
      if (problem) {
        findings.push(finding(COMPOSE_WIND_DEFAULTED, evidencePath, problem, refusalRemedy));
      } else if (isObject(citation) && sceneBinding(citation.scene) && sceneBinding(citation.compose)) {
        context?.retainedPaths?.add(String(citation.scene.path)).add(String(citation.compose.path));
      }
    }
    if (compose && (character?.with_idle !== undefined || character?.idle_repeats !== undefined
      || compose.idle !== undefined || compose.repeats !== undefined)) {
      try { readComposeValue(compose, `${optionPath}.fragment.compose`); }
      catch (error) {
        if (!(error instanceof ComposeValueError)) throw error;
        findings.push(composeValueFinding(error));
        continue;
      }
    }
    if (!composeTilesIdle(compose)) continue;
    const duration = isObject(compose?.idle) ? compose.idle.duration : undefined;
    if (!reasonStatesDuration(option.reason, duration, language)) {
      findings.push(finding(COMPOSE_VALUE_INVALID, `${optionPath}.reason`,
        `a tiling option's reason must state its idle.duration (take length ${String(duration ?? '(missing)')} s)`,
        `copy the take length from the Parts diagnostic into the option and reason, then ${redraft}`));
    }
  }
  for (const { name } of clips ?? []) {
    if (!citedClips.has(name) && options.length && options.every(option => {
      const declaration = declarationOf(option.fragment);
      return isObject(declaration) && Object.hasOwn(declaration, name) && declaration[name] === false;
    })) {
      findings.push(finding(COMPOSE_WIND_DEFAULTED, path, `every composition option turns off ${JSON.stringify(name)} without a retained Parts refusal`,
        refusalRemedy));
    }
  }
  return findings;
}

export function undeclaredComposeWind(value: Json | undefined, clips: readonly PhysicsOnlyClip[]): string[] {
  const declaration = declarationOf(value);
  return clips.filter(({ name }) => {
    const count = isObject(declaration) && Object.hasOwn(declaration, name) ? declaration[name] : undefined;
    return count !== false && !(typeof count === 'number' && Number.isSafeInteger(count) && count > 0);
  }).map(({ name }) => name);
}
