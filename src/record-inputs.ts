import { join, posix } from 'node:path';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { literalFile } from './choices.ts';
import { builtFromNameAllowed, outputRoot, RUN_RECORD_NAME, sha256, type CurrentKind } from './current.ts';
import { type MotionPlanReference } from './motion-plan.ts';
import { refuse } from './refusal.ts';
import { bindRigKeypointsReceipt } from './rig-keypoints-receipt.ts';
import { assembleInputPaths, assembleWrapperPngBindings, RunRecordError, validateRunRecord, type RunSpec } from './run-record.ts';
import { type JsonObject } from './templates.ts';

export type RecordableKind = CurrentKind;
export type FileHash = { path: string; sha256: string };

export const CHECK_DIR = 'check';
export const CHECK_RUN_FILE = `${CHECK_DIR}/check-run.json`;
export const BUILD_RUN_FILE = 'build-run.json';
export const RENDER_RUN_FILE = 'render-run.json';
export const BUILD_DIR = `${CHECK_DIR}/build`;
export const MODEL_FILE = `${BUILD_DIR}/skeleton.model.json`;
export const REBUILD_NOTE = 'The rig check and idle render arguments are not recorded: no producer report records its arguments yet.';
export const MOTION_REBUILD_NOTE = 'The render has no render-run.json recording the rigc render arguments or input hashes.';
export const UNRECORDED_RENDER_NOTE = 'An output outside the rig and check directories has no render-run.json recording its arguments.';
export const isAtOrUnder = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);

export function runAt(
  dir: string,
  from: string,
  rel: string,
  spec: RunSpec | readonly RunSpec[],
  command: string,
  files: Map<string, string>,
  kind: RecordableKind,
  missingRemedy = `re-run the producer into ${from} so it writes ${rel}`,
): { record: JsonObject; outputs: Set<string> } {
  const path = `${from}/${rel}`;
  let bytes: Buffer;
  try { bytes = readFileSync(literalFile(dir, path)); }
  catch { return refuse('RECORD_RUN_INVALID', `${path}: the producer run record is missing; ${missingRemedy}`); }
  if (sha256(bytes) !== files.get(`${outputRoot(kind)}/${rel}`)) {
    return refuse('RECORD_SOURCE_CHANGED', `${path}: the run record changed after the output inventory was read; let the producer finish and record again`);
  }
  let record: JsonObject;
  try {
    const validated = validateRunRecord(bytes, path, { allowAssembleInputs: command === 'assemble' });
    const specs = typeof spec === 'string' ? [spec] : spec;
    if (!specs.includes(validated.spec)) throw new RunRecordError('RUN_RECORD_SPEC_UNKNOWN', `${path}.spec`, `expected ${specs.join(' or ')}`);
    record = validated.record;
  } catch (error) {
    const why = error instanceof RunRecordError ? `${error.code} ${error.path}: ${error.why}` : String(error);
    return refuse('RECORD_RUN_INVALID', `${path}: ${why}; re-run the producer into ${from} and record again`);
  }
  if (record.command !== command) refuse('RECORD_RUN_INVALID', `${path}.command: expected ${command}, got ${JSON.stringify(record.command)}`);
  if (command === 'assemble' && !Array.isArray(record.inputs)) {
    refuse('RECORD_RUN_INVALID', `${path}.inputs: expected source, full and optional head inputs; re-run rig-parts assemble into ${from} and record again`);
  }
  const base = posix.dirname(rel);
  const outputs = new Set<string>();
  for (const out of record.outputs as JsonObject[]) {
    const inside = posix.normalize(posix.join(base, String(out.path)));
    const target = `${outputRoot(kind)}/${inside}`;
    if (files.get(target) !== out.sha256) {
      refuse('RECORD_RUN_INVALID', `${path}: output ${String(out.path)} is missing from ${from} or differs from the run's sha256; re-run the producer into ${from} and record again`);
    }
    outputs.add(target);
  }
  return { record, outputs };
}

export function recordRigBuildInputs(
  dir: string,
  from: string,
  root: string,
  run: JsonObject,
  builtFrom: FileHash[],
): void {
  const inputs = new Map<string, string>();
  const outputRoots = [from, root, `${root}.next`];
  for (const [index, input] of (run.inputs as JsonObject[]).entries()) {
    const where = `${from}/${BUILD_RUN_FILE}.inputs[${index}] (${String(input.role)} ${String(input.path)})`;
    // Parts reports paths from --out and names the file it hashed, including layers.json for a See-through directory.
    const path = posix.normalize(posix.join(from, String(input.path)));
    if (path === '.' || path === '..' || path.startsWith('../') || posix.isAbsolute(path)) {
      refuse('RECORD_INPUT_CHANGED', `${where}: resolves outside the project or does not name a project file; rebuild from files inside the project and record again`);
    }
    if (outputRoots.some(output => isAtOrUnder(path, output))) {
      refuse('RECORD_BUILT_FROM_INVALID', `${where}: ${path} lies inside a rig output tree; keep build inputs outside the rig output trees and record again`);
    }
    if (!builtFromNameAllowed(path)) {
      refuse('RECORD_BUILT_FROM_INVALID', `${where}: ${path} names a provenance record; rebuild from product files and record again`);
    }
    let bytes: Buffer | undefined;
    try {
      const file = literalFile(dir, path);
      if (realpathSync(file) === file) bytes = readFileSync(file);
    } catch { bytes = undefined; }
    const actual = bytes && sha256(bytes);
    if (bytes === undefined || actual !== input.sha256) {
      const detail = actual === undefined
        ? `${path} is not a literal regular file`
        : `${path} has sha256 ${actual}, differing from ${String(input.sha256)} read by the run`;
      refuse('RECORD_INPUT_CHANGED', `${where}: ${detail}; rebuild from current input files and record again`);
    }
    if (!builtFrom.some(entry => entry.path === path)) builtFrom.push({ path, sha256: String(input.sha256) });
    inputs.set(String(input.role), path);
  }
  recordWrapperPngInputs(run, `${from}/${BUILD_RUN_FILE}.wrapper_pngs`, inputs, outputRoots, builtFrom, 'build',
    (path, digest) => literalHashMatches(dir, path, digest));
}

function literalHashMatches(dir: string, path: string, digest: string): boolean {
  try { return sha256(readFileSync(literalFile(dir, path))) === digest; }
  catch { return false; }
}

export function bindRunInputs(
  dir: string,
  from: string,
  root: string,
  rel: string,
  inputs: JsonObject[],
  byPath: Map<string, string>,
  builtFrom: { path: string; sha256: string }[],
  staleRemedy: string,
): void {
  const base = posix.dirname(rel);
  for (const input of inputs) {
    const resolved = posix.normalize(posix.join(from, base, String(input.path)));
    const where = `${from}/${rel} input ${String(input.role)} ${String(input.path)}`;
    if (resolved === from || resolved.startsWith(`${from}/`)) {
      // Inputs inside the producer folder must match the files on disk, or the folder mixes an earlier and later run.
      if (byPath.get(`${root}${resolved.slice(from.length)}`) !== input.sha256) {
        refuse('RECORD_INPUT_CHANGED', `${where}: ${resolved} is missing or now differs from the sha256 the run read, so the folder mixes runs; ${staleRemedy}`);
      }
      continue;
    }
    if (resolved.startsWith('..') || posix.isAbsolute(resolved)) refuse('RECORD_INPUT_CHANGED', `${where}: resolves outside the project; build from inputs inside the project`);
    if (!builtFromNameAllowed(resolved)) refuse('RECORD_BUILT_FROM_INVALID', `${where}: a run record is provenance and never a built_from input; name the product file the build read`);
    let bytes: Buffer | undefined;
    try { bytes = readFileSync(literalFile(dir, resolved)); } catch { bytes = undefined; }
    const actual = bytes && sha256(bytes);
    if (bytes === undefined || actual !== input.sha256) {
      const detail = actual === undefined
        ? `${resolved} is missing`
        : `${resolved} has sha256 ${actual}, differing from ${String(input.sha256)} read by the run`;
      refuse('RECORD_INPUT_CHANGED', `${where}: ${detail}; rebuild from the current input and record again`);
    }
    if (!builtFrom.some(entry => entry.path === resolved)) builtFrom.push({ path: resolved, sha256: String(input.sha256) });
  }
}

export function recordPartsInputs(
  dir: string,
  from: string,
  root: string,
  run: JsonObject,
  builtFrom: { path: string; sha256: string }[],
): void {
  const insideProject = (path: string): boolean =>
    Boolean(path) && path !== '.' && !path.startsWith('..') && !posix.isAbsolute(path)
    && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');

  const matchesHash = (candidate: string, expectedSha256: string): boolean =>
    insideProject(candidate) && literalHashMatches(dir, candidate, expectedSha256);

  const policyRefusal = (candidate: string, where: string): { code: string; message: string } | undefined => {
    if (isAtOrUnder(candidate, from) || isAtOrUnder(candidate, root)) {
      return { code: 'RECORD_BUILT_FROM_INVALID', message: `${where}: ${candidate} lies inside the parts output; keep assemble inputs outside ${root}/ and record again` };
    }
    if (!builtFromNameAllowed(candidate)) {
      return { code: 'RECORD_BUILT_FROM_INVALID', message: `${where}: a run record is provenance and never a built_from input; name the product file assemble read` };
    }
    return undefined;
  };

  const inputs = new Map<string, string>();
  for (const input of run.inputs as JsonObject[]) {
    const rawInput = String(input.path);
    const expectedSha256 = String(input.sha256);
    const where = `${from}/${RUN_RECORD_NAME} input ${String(input.role)} ${rawInput}`;
    // New convention (parts#1555): path is relative to --out and already names <dir>/layers.json for a See-through directory.
    const { outRelative: fromCandidate, projectRelative: rawRoot, legacyManifest } = assembleInputPaths(from, rawInput, String(input.role));
    // Old convention (Parts <= 2.56.0): path is relative to cwd, naming <dir> with the sha256 of <dir>/layers.json.
    let rootIsDir = false;
    if (rawRoot === '.') rootIsDir = true;
    else if (insideProject(rawRoot)) {
      try { rootIsDir = realpathSync(join(dir, rawRoot)) === join(realpathSync(dir), rawRoot) && lstatSync(join(dir, rawRoot)).isDirectory(); }
      catch { rootIsDir = false; }
    }
    const rootCandidate = rootIsDir ? legacyManifest ?? rawRoot : rawRoot;
    const candidates = fromCandidate === rootCandidate ? [fromCandidate] : [fromCandidate, rootCandidate];
    // The first candidate whose bytes match is the file assemble read; its policy refusal stands, with no fallback.
    const candidate = candidates.find(c => matchesHash(c, expectedSha256));
    if (candidate !== undefined) {
      const problem = policyRefusal(candidate, where);
      if (problem) refuse(problem.code, problem.message);
      inputs.set(String(input.role), candidate);
      if (!builtFrom.some(entry => entry.path === candidate)) builtFrom.push({ path: candidate, sha256: expectedSha256 });
    } else {
      const observed = candidates.flatMap(c => {
        if (!insideProject(c)) return [];
        try { return [`${c} has sha256 ${sha256(readFileSync(literalFile(dir, c)))}`]; }
        catch { return []; }
      });
      refuse(
        'RECORD_INPUT_CHANGED',
        `${where}: neither ${fromCandidate} (from ${from}) nor ${rootCandidate} (from project root) matches the sha256 ${expectedSha256} assemble read${observed.length ? ` (${observed.join('; ')})` : ''}; run rig-parts assemble from the project root on inputs inside the project and record again`,
      );
    }
  }
  recordWrapperPngInputs(run, `${from}/${RUN_RECORD_NAME}.wrapper_pngs`, inputs, [from, root, `${root}.next`], builtFrom,
    'assemble', matchesHash);
}

function recordWrapperPngInputs(
  run: JsonObject, at: string, inputs: ReadonlyMap<string, string>, outputRoots: readonly string[], builtFrom: FileHash[],
  command: 'assemble' | 'build', matchesHash: (path: string, digest: string) => boolean,
): void {
  let pngs: FileHash[];
  try { pngs = assembleWrapperPngBindings(run, at, inputs, outputRoots); }
  catch (error) {
    if (!(error instanceof RunRecordError)) throw error;
    return refuse(error.code, `${error.path}: ${error.why}; rerun rig-parts ${command} with retained project inputs and record again`);
  }
  for (const binding of pngs) {
    const existing = builtFrom.find(entry => entry.path === binding.path);
    if (existing && existing.sha256 !== binding.sha256) {
      refuse('RECORD_BUILT_FROM_INVALID', `${at}: ${binding.path} has conflicting input hashes; rerun rig-parts ${command} and record again`);
    }
    if (!matchesHash(binding.path, binding.sha256)) {
      refuse('RECORD_INPUT_CHANGED', `${at}: ${binding.path} is not a literal project file with sha256 ${binding.sha256}; restore the consumed PNG or rerun rig-parts ${command} and record again`);
    }
    if (!existing) builtFrom.push(binding);
  }
}

export interface RecordDetails {
  built_with: JsonObject;
  built_from: FileHash[];
  config_refs?: (FileHash & { at: string })[];
  extra_bound?: FileHash[];
  keypoints_receipt?: ReturnType<typeof bindRigKeypointsReceipt>;
  run?: JsonObject;
  report?: JsonObject;
  motion_seams?: JsonObject;
  visible_sway_required?: true;
  rebuild?: JsonObject;
  motion_plan?: MotionPlanReference;
}
