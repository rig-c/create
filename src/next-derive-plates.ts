import { spawnGitSync } from './git-spawn.ts';
import { ChoiceError, literalFile, optionFile, pendingInterviewOptions } from './choices.ts';
import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { lstatSync, readdirSync, readFileSync, realpathSync } from './check-reads.ts';
import { currentPartsManifestHash, partsReplacementChain, RUN_RECORD_NAME, sha256 } from './current.ts';
import { join } from 'node:path';
import { asArray, isObject, type Item } from './check-context.ts';
import { shellWord } from './job-acts.ts';
import { matchesStageValues, STAGE_VALUES } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';
import { currentScene, plateRegistration, sceneBytes, SceneError } from './scene.ts';
import type { NextMove } from './next-report.ts';
import type { DerivationContext } from './next-derive-context.ts';

const BACKGROUND_PLATE_MASK = ' The assembled figure mask needs the original painting on the same pixel grid. '
  + 'If the dimensions differ, run rig-parts comfy matte on the painting and use --mask-from matte:<matte-out>. '
  + 'To use the assembled figure mask,';
const ASSEMBLE_PLATE_MASK = ' run rig-parts assemble with config.scene in a separate output directory and use --mask-from figure-mask:<assemble-out>/rig. Assemble at the painting pixel dimensions for this mask.';

function backgroundPlateMaskGuidance(dir: string, project: JsonObject): string {
  const fallback = BACKGROUND_PLATE_MASK + ASSEMBLE_PLATE_MASK;
  const parts = isObject(project.current) && isObject(project.current.parts) ? project.current.parts : undefined;
  if (!parts) return fallback;
  const [source] = partsReplacementChain(parts);
  const root = 'outputs/parts';
  const runPath = `${root}/${RUN_RECORD_NAME}`;
  const maskPath = `${root}/rig/figure_rig.png`;
  if (!source || !isObject(source.run) || source.run.path !== runPath) return fallback;
  const mask = asArray(source.files).filter(isObject).find(file => file.path === maskPath);
  const manifestHash = currentPartsManifestHash(source);
  if (!mask || !manifestHash) return fallback;
  if (source === parts) {
    return BACKGROUND_PLATE_MASK + ' use --mask-from figure-mask:outputs/parts/rig.';
  }

  const log = spawnGitSync(['log', '--format=%H', '--diff-filter=AM', '--', runPath],
    { cwd: dir, encoding: 'utf8', replaceObjects: false, optionalLocks: false });
  const bindings = [
    { path: runPath, sha256: source.run.sha256 },
    { path: `${root}/rig/parts.json`, sha256: manifestHash },
    { path: maskPath, sha256: mask.sha256 },
  ];
  const commit = log.status === 0 && log.stdout.trim().split('\n').find(sha =>
    /^[a-f0-9]{40,64}$/.test(sha) && bindings.every(binding => {
      const file = spawnGitSync(['show', `${sha}:./${binding.path}`], { cwd: dir, replaceObjects: false });
      return file.status === 0 && sha256(file.stdout) === binding.sha256;
    }));
  if (!commit) return fallback;
  return BACKGROUND_PLATE_MASK + ' restore the original stamped assemble tree. Run this from the project root.'
    + `\n    scratch=$(mktemp -d) && git --no-replace-objects archive --prefix=outputs/parts/ ${commit}:./outputs/parts | tar -xf - -C "$scratch"`
    + '\n    Use --mask-from "figure-mask:$scratch/outputs/parts/rig".';
}

/** Registration precedes every consumer, including a scene blocked on its missing input row. */
function plateInputMoves(dir: string, project: JsonObject, items: Item[], now: number, guideBackground: boolean): NextMove[] {
  const paths = new Set<string>();
  const backgrounds = new Set<string>();
  const addPath = (path: Json | undefined, background: boolean): void => {
    if (typeof path !== 'string') return;
    paths.add(path);
    if (background) backgrounds.add(path);
  };
  const scenePaths = (scene: JsonObject): void => {
    for (const role of ['background', 'foreground']) if (isObject(scene[role])) addPath(scene[role].path, role === 'background');
    for (const plate of asArray(scene.plates).filter(isObject)) addPath(plate.path ?? plate.image, plate.role === 'background');
  };
  const valuePaths = (value: Json | undefined): void => {
    if (Array.isArray(value)) { value.forEach(valuePaths); return; }
    if (!isObject(value)) return;
    if (isObject(value.scene)) scenePaths(value.scene);
    if (isObject(value.compose)) scenePaths(value.compose);
  };
  for (const item of items) {
    const answer = item.state.state === 'user' || item.state.state === 'delegated' ? item.state.answer : null;
    const bindings = [item.record.pending_options, answer && isObject(answer.choice) ? answer.choice.set : undefined];
    for (const binding of bindings) {
      if (!isObject(binding)) continue;
      try {
        const { set } = optionFile(dir, binding);
        for (const ask of asArray(set.asks).filter(isObject)) {
          for (const option of asArray(ask.options).filter(isObject)) if (option.kind === 'value') valuePaths(option.fragment);
        }
      } catch (error) {
        if (!(error instanceof ChoiceError)) throw error;
        // Check already names the invalid option binding; do not use unbound bytes.
      }
    }
    if (answer) {
      valuePaths(answer.value);
      if (isObject(answer.agent_decision)) valuePaths(answer.agent_decision.value);
    }
  }
  try {
    const entry = currentScene(project, now);
    if (entry) {
      const bytes = sceneBytes(dir, String(entry.path), 'SCENE_FILE_CHANGED');
      if (createHash('sha256').update(bytes).digest('hex') === entry.sha256) {
        const scene: Json = JSON.parse(bytes.toString('utf8'));
        if (isObject(scene)) scenePaths(scene);
      }
    }
  } catch (error) {
    if (!(error instanceof SceneError) && !(error instanceof SyntaxError)) throw error;
    // The check owns malformed or changed scene refusals.
  }
  let guidance: string | undefined;
  return [...paths].flatMap(path => {
    // A changed registered input needs restoration, never a duplicate input add.
    if (asArray(project.inputs).some(input => isObject(input) && input.path === path)) return [];
    try {
      const bytes = sceneBytes(dir, path, 'SCENE_PLATE_CHANGED');
      if (plateRegistration(project, { path, sha256: createHash('sha256').update(bytes).digest('hex') })) return [];
    } catch (error) {
      if (!(error instanceof SceneError)) throw error;
      return []; // Only existing, readable, project-contained plate files can be registered.
    }
    const field = `inputs[path=${path}]`;
    const mask = guideBackground && backgrounds.has(path) ? guidance ??= backgroundPlateMaskGuidance(dir, project) : '';
    return [{ role: 'agent' as const, field, awaits: field,
      command: `rig-create input add ${shellWord(path.startsWith('-') ? `./${path}` : path)} ${shellWord(dir)} --origin '<origin>'`,
      act: `register ${path} with its source origin before using it in the option set or scene. Fill <origin> with the name of the plate's source asset or provider, or describe how you made it.${mask}` }];
  });
}

function hasUnregisteredInputFiles(dir: string, project: JsonObject, layerInputPaths: readonly string[]): boolean {
  const registeredPaths = new Set([...layerInputPaths, ...asArray(project.inputs).filter(isObject)
    .flatMap(entry => typeof entry.path === 'string' ? [entry.path] : [])]);
  let rootReal: string;
  try { rootReal = realpathSync(dir); } catch { return false; }
  const scan = (relDir: string): boolean => {
    let entries: Dirent[];
    try {
      const target = join(dir, relDir);
      if (lstatSync(target).isSymbolicLink() || realpathSync(target) !== join(rootReal, relDir)) return false;
      entries = readdirSync(target, { withFileTypes: true });
    } catch { return false; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const relPath = `${relDir}/${entry.name}`;
      if (relPath === 'inputs/references') continue;
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        if (scan(relPath)) return true;
        continue;
      }
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      if (registeredPaths.has(relPath)) continue;
      try {
        const bytes = readFileSync(literalFile(dir, relPath));
        if (plateRegistration(project, { path: relPath, sha256: sha256(bytes) })) continue;
      } catch { continue; }
      return true;
    }
    return false;
  };
  return scan('inputs');
}

function needsPostPlateRegistration(dir: string, project: JsonObject, layerInputPaths: readonly string[]): boolean {
  if (hasUnregisteredInputFiles(dir, project, layerInputPaths)) return true;
  const isPlatePath = (path: unknown): path is string =>
    typeof path === 'string' && path.trim().length > 0 && path !== project.painting && !path.startsWith('inputs/references/');
  if (asArray(project.inputs).some(entry => isObject(entry) && isPlatePath(entry.path))) return false;
  return !asArray(project.derived).some(entry => isObject(entry) && entry.kind === 'prepared-input'
    && isPlatePath(entry.path) && plateRegistration(project, { path: entry.path, sha256: String(entry.sha256 ?? '') }) !== null);
}

export function plateRegistrations(context: DerivationContext, layerInputPaths: readonly string[]) {
  const { dir, project, stage, effectiveStage, currentPath, allItems, stageItems, now } = context;
  const beforeDirection = currentPath && (stage === 'motion'
    || (matchesStageValues(project.stage_values, STAGE_VALUES) && (stage === 'parts' || stage === 'rigging')));
  const guideBackground = currentPath && stage === 'direction';
  const registrations = beforeDirection ? [] : plateInputMoves(dir, project, allItems, now, guideBackground);
  const allowPostOptions = !beforeDirection && currentPath && effectiveStage === 'post-interview';
  if (allowPostOptions && registrations.length === 0 && needsPostPlateRegistration(dir, project, layerInputPaths) && stageItems.some(item =>
    item.id === 'post_composition' && item.state.state === 'silent' && !pendingInterviewOptions(item))) {
    registrations.push({ role: 'agent', field: 'inputs', awaits: 'inputs',
      command: `rig-create input add '<background-image>' ${shellWord(dir)} --origin '<origin>'`,
      act: "If the owner's intended background is unregistered, put it inside the project and register it with its source origin."
        + (guideBackground ? backgroundPlateMaskGuidance(dir, project) : '') });
  }
  return { beforeDirection, allowPostOptions, registrations };
}
