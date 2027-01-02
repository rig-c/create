import { literalFile } from './choices.ts';
import { existsSync, readdirSync, readFileSync } from './check-reads.ts';
import { sha256 } from './current.ts';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { asArray, isObject, type Finding } from './check-context.ts';
import { shellWord } from './job-acts.ts';
import { authoredLayersSource, DERIVED_LAYERS_SOURCE_MISMATCH, layersExportSource, registeredLayersPsdPath } from './prepared-inputs.ts';
import { isScratchBindingPath } from './scratch-bindings.ts';
import { compareVersions, exactVersion } from './package-upgrades.ts';
import type { JsonObject } from './templates.ts';
import type { NextMove } from './next-report.ts';

function layersBindingCommand(dir: string, folder: string, source: string): string {
  return `rig-create derived add ${shellWord(dir)} --source ${source} --file ${shellWord(folder)}`;
}

/** The presence of a PSD means the operator needs to confirm the source. */
function hasLayerPsdCandidate(dir: string, project: JsonObject): boolean {
  const paths = new Set(asArray(project.inputs).filter(isObject).flatMap(input =>
    typeof input.path === 'string' ? [input.path] : []));
  try {
    for (const input of readdirSync(join(dir, 'inputs'), { withFileTypes: true })) {
      if (input.isFile()) paths.add(`inputs/${input.name}`);
    }
  } catch { /* A project may have no inputs folder yet. */ }
  return [...paths].some(path => {
    if (!/\.psd$/i.test(path)) return false;
    try { literalFile(dir, path); return true; } catch { return false; }
  });
}

function paintingLayersBinding(dir: string, folder: string, original: string, flattenedPainting?: string): { command: string; act: string } {
  const source = flattenedPainting === undefined ? original : shellWord('<layer-source>');
  const act = flattenedPainting === undefined
    ? `Use this command only if ${original} was the PNG used to prepare these layers.`
    : `Replace ${source} with the PNG actually used to prepare the layers, either ${original} or ${shellWord(flattenedPainting)}.`;
  return { command: layersBindingCommand(dir, folder, source), act };
}

export function layersBinding(dir: string, project: JsonObject, folder: string, original: string, flattenedPainting?: string): { command: string; act: string } {
  if (!hasLayerPsdCandidate(dir, project)) {
    const painting = paintingLayersBinding(dir, folder, original, flattenedPainting);
    return { ...painting, act: `${painting.act} For a PSD export, register the actual PSD with rig-create input add and use its path for --source.` };
  }
  const source = shellWord('<actual-layer-source>');
  return { command: layersBindingCommand(dir, folder, source),
    act: `The Layers export does not record its source. Replace ${source} with the PSD path from the actual export invocation or the PNG actually used by See-through. Register a PSD with rig-create input add before binding.` };
}

export function readLayersExportSource(dir: string, folder: string): ReturnType<typeof layersExportSource> {
  try { return layersExportSource(readFileSync(literalFile(dir, `${folder}/layers.json`))); }
  catch { return undefined; }
}

export function psdLayersBinding(dir: string, project: JsonObject, folder: string,
  source: Exclude<ReturnType<typeof layersExportSource>, { kind: 'wrapper' } | undefined>): Pick<NextMove, 'command' | 'act'> {
  const manifest = `${folder}/layers.json`;
  if (source.kind === 'invalid-psd') {
    return { command: null, act: `${DERIVED_LAYERS_SOURCE_MISMATCH}: ${manifest} has invalid PSD source metadata. Restore the producer manifest or export the PSD again.` };
  }
  // Parts preserves the invocation spelling. Resolve it for the project-relative writers.
  const path = relative(dir, resolve(dir, source.path)).split(sep).join('/');
  if (!/\.psd$/i.test(path) || isAbsolute(path) || path.startsWith('../') || isScratchBindingPath(path)
      || path.startsWith(`${folder}/`)) {
    return { command: null, act: `${manifest} names PSD ${shellWord(source.path)}. Retain the PSD inside the project outside scratch/ and export it again from the project root.` };
  }
  const input = asArray(project.inputs).find(entry => isObject(entry) && entry.path === path);
  const recordedHash = isObject(input) ? input.sha256 : undefined;
  if (input !== undefined && (typeof recordedHash !== 'string' || recordedHash.toLowerCase() !== source.sha256)) {
    return { command: null, act: `${DERIVED_LAYERS_SOURCE_MISMATCH}: registered PSD ${shellWord(path)} has sha256 ${String(recordedHash)}, but ${manifest} records ${source.sha256}. Export again from the registered PSD or retain the intended PSD under a new registered path and export from that path.` };
  }
  let actualHash: string;
  try { actualHash = sha256(readFileSync(literalFile(dir, path))); }
  catch {
    return { command: null, act: `${manifest} names PSD ${shellWord(path)}. Restore that project file with sha256 ${source.sha256}, then rerun next.` };
  }
  if (actualHash !== source.sha256) {
    return { command: null, act: `${DERIVED_LAYERS_SOURCE_MISMATCH}: PSD ${shellWord(path)} has sha256 ${actualHash}, but ${manifest} records ${source.sha256}. Restore the exported PSD bytes or export again from the intended registered PSD.` };
  }
  const word = shellWord(path.startsWith('-') ? `./${path}` : path);
  if (input === undefined) {
    return { command: `rig-create input add ${word} ${shellWord(dir)} --origin '<origin>'`,
      act: `Register the PSD named by ${manifest} with its source origin, then rerun next to bind the Layers export.` };
  }
  return { command: layersBindingCommand(dir, folder, word), act: `Bind ${folder} to the registered PSD and sha256 named by ${manifest}.` };
}

export function wrapperLayersBinding(dir: string, folder: string, manifest: string, original: string, flattenedPainting?: string) {
  const painting = paintingLayersBinding(dir, folder, original, flattenedPainting);
  return { ...painting,
    act: `This export reads the Layers wrapper ${shellWord(manifest)}. Confirm that wrapper's painting lineage before binding. ${painting.act} For an authored PSD, use its direct export.` };
}

export function layersOutputMove(dir: string, project: JsonObject, flattenedPainting?: string, partsVersion?: string): NextMove {
  const field = 'plan.steps[seethrough]';
  const retained = 'inputs/layers';
  const original = shellWord(typeof project.painting === 'string' ? project.painting : '<registered-painting>');
  const runs = new Set(asArray(project.derived).filter(isObject).flatMap(entry =>
    entry.kind === 'run' && typeof entry.path === 'string' && !isAbsolute(entry.path) ? [resolve(dir, entry.path)] : []));
  const folder = [retained, 'derived/layers'].find(path => existsSync(join(dir, path, 'layers.json')));
  if (folder && !runs.has(join(dir, folder))) {
    const source = readLayersExportSource(dir, folder);
    if (source && source.kind !== 'wrapper') {
      return { role: 'agent', field, awaits: field, ...psdLayersBinding(dir, project, folder, source) };
    }
    const binding = source ? wrapperLayersBinding(dir, folder, source.path, original, flattenedPainting)
      : layersBinding(dir, project, folder, original, flattenedPainting);
    return { role: 'agent', field, awaits: field, command: binding.command,
      act: `Bind the prepared layers before marking seethrough done. ${binding.act} If --source shows <registered-painting>, use the painting registration move and rerun next. Use the path of the registered PNG only if that PNG produced these layers. If the source is unknown or different, prepare a fresh run in a separate folder.` };
  }
  const target = existsSync(join(dir, retained)) || runs.has(join(dir, retained)) ? '<new-layer-folder>' : retained;
  const source = flattenedPainting === undefined ? original : shellWord(flattenedPainting);
  const binding = layersBinding(dir, project, target, original, flattenedPainting);
  const authored = authoredLayerConfigHint(partsVersion);
  const psd = shellWord('inputs/<authored-file.psd>');
  return { role: 'producer', field, awaits: field,
    command: `(cd ${shellWord(dir)} && rig-parts layers --export ${shellWord(target)} ${shellWord('<layered-input>')})`,
    act: [
      `Prepare the See-through output from ${source} or export an authored PSD. Restore any missing previously bound files first.`,
      'If <registered-painting> is shown, follow the painting registration move and rerun next before preparing PNG-sourced layers.',
      'If the export shows <new-layer-folder>, inputs/layers already exists or is already bound. Use derived/layers if it is unused. Use the same path for export and --file in the binding command. Assembly checks inputs/layers first, then derived/layers. If both paths already exist or are bound, this move has no unused destination that assembly can discover.',
      'For an authored PSD, copy it into the project under inputs/ and register that project-relative path with the command below. Use the same relative path for <layered-input> in the export command. For --origin, describe where the authored PSD actually came from, such as the owner handoff or source asset.',
      ...(authored ? [authored] : []),
      binding.act,
      'After export, bind the Layers run with the derived add command below.',
      `rig-create input add ${psd} ${shellWord(dir)} --origin '<origin>'`,
      binding.command,
    ].join('\n') };
}

export function restoreRecordedLayersMove(dir: string, project: JsonObject, findings: readonly Finding[], flattenedPainting?: string): NextMove | undefined {
  const painting = project.painting;
  if (typeof painting !== 'string') return;
  const allowed = new Set([resolve(dir, painting)]);
  if (flattenedPainting !== undefined) allowed.add(resolve(dir, flattenedPainting));
  const entries = asArray(project.derived);
  const problems = findings.filter(finding => {
    if (finding.code !== 'DERIVED_FILE_CHANGED' && finding.code !== 'DERIVED_FILE_UNREADABLE' && finding.code !== 'DERIVED_RESULT_MISSING') return false;
    const match = /^derived\[(\d+)\]\./.exec(finding.path);
    const entry = match ? entries[Number(match[1])] : undefined;
    if (!isObject(entry) || entry.kind !== 'run') return false;
    const psd = authoredLayersSource(entry);
    if (finding.code === 'DERIVED_RESULT_MISSING') return psd !== undefined && registeredLayersPsdPath(dir, project, psd) !== undefined;
    if (psd !== undefined) return true;
    const sources = entry.sources === undefined ? [entry.source] : asArray(entry.sources);
    return sources.some(source => isObject(source) && typeof source.path === 'string' && allowed.has(resolve(dir, source.path)));
  });
  if (problems.length === 0) return;
  const field = 'plan.steps[seethrough]';
  return { role: 'agent', field, awaits: field, command: null,
    act: [...problems.map(finding => finding.message),
      'Restore the recorded bytes or regenerate the run to the recorded hashes, then rerun next. Keep any edits in a separate folder.'].join('\n') };
}

export const PARTS_AUTHORING = 'node_modules/@rig-c/parts/docs/AUTHORING.md';
export const PARTS_AUTHORED_LAYERS = `${PARTS_AUTHORING}, “For artists: your own layered file (issue #359)”`;
const AUTHORED_LAYER_CONFIG_HINT = `For an authored layered file, use seethrough: { "resolution": N } in the assembly config. Set N to at least the longer side of the layered file in pixels and omit --head. See ${PARTS_AUTHORED_LAYERS}.`;

export function authoredLayerConfigHint(partsVersion?: string): string | undefined {
  if (!exactVersion(partsVersion) || compareVersions(partsVersion, '2.73.0') < 0) return undefined;
  return AUTHORED_LAYER_CONFIG_HINT;
}
