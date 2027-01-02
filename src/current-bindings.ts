import {
  type CurrentKind, type FileBinding, REBUILD_RUN_SPECS, type RebuildRunSpec, isRunRecordFile, outputRoot,
  sha256, hex64, literal, builtFromNameAllowed, outputSetHash, treeFiles, upstreamKind, adoptedVersion,
  legacyMotionRoot, motionSetHash, regularProjectFile, readBoundFileBytes,
} from './current-inventory.ts';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { asArray, isObject, type Finding } from './check-context.ts';
import { adoptedOutputBindings, legacyMotionRegistration } from './record-adopt-bindings.ts';
import { runArgvProblem } from './run-record-spec.ts';
import { type Json, type JsonObject } from './templates.ts';
import { motionFramesMatch } from './current-bindings-motion-report.ts';

export { isMotionFramesReport } from './current-bindings-motion-report.ts';

export const PARTS_REPLACEMENT_SPEC = 'rig-parts-replacement/1';
export const PARTS_WRAPPER_PNGS_UNBOUND = 'PARTS_WRAPPER_PNGS_UNBOUND';
export const RIG_BUILD_WRAPPER_PNGS_SINCE = '2026-12-04T02:00:00Z';
export const CURRENT_RIG_FILES_CHANGED = 'CURRENT_RIG_FILES_CHANGED';
export const CURRENT_RIG_FILES_SINCE = '2026-12-04T12:00:00Z';
export const RIG_PARTS_MEMBERSHIP_CHANGED = 'RIG_PARTS_MEMBERSHIP_CHANGED';
export const RIG_PARTS_MEMBERSHIP_REPUBLISHED = 'RIG_PARTS_MEMBERSHIP_REPUBLISHED';
export const CURRENT_PARTS_PUBLICATION_SINCE = '2026-12-04T12:00:00Z';
export const RIG_PARTS_MANIFEST_REBUILT = 'RIG_PARTS_MANIFEST_REBUILT';
export const OUTPUT_CONFIG_UNAFFECTED = 'OUTPUT_CONFIG_UNAFFECTED';
export const DIRECTION_OUTPUT_INTEGRITY = 'DIRECTION_OUTPUT_INTEGRITY';
export const DIRECTION_OUTPUT_INTEGRITY_SINCE = '2026-12-04T12:00:00Z';
const CURRENT_INPUT_COVERAGE_CODES = new Set([
  'RIG_PARTS_INPUT_UNSTAMPED',
  'RIG_BUILD_INPUTS_UNATTESTED',
  'RIG_BUILD_WRAPPER_PNGS_UNBOUND',
  'MOTION_RENDER_INPUTS_UNATTESTED',
  'ADOPTED_OUTPUT_INPUTS_UNBOUND',
  'CURRENT_RIG_CONFIG_AMBIGUOUS',
]);

export function isCurrentInputCoverageWarning(finding: Finding): boolean {
  return CURRENT_INPUT_COVERAGE_CODES.has(finding.code);
}

/** Only a recorded, producer-backed replacement can make a current signature historical. */
export function currentOutputSupersedesSignoff(project: JsonObject, kind: CurrentKind, signedAt: number): boolean {
  const node = isObject(project.current) ? project.current[kind] : undefined;
  return Number.isFinite(signedAt) && isObject(node) && node.adopted === undefined
    && Date.parse(String(node.at)) > signedAt && currentShapeFindings(kind, node, project).length === 0;
}

export const malformed = (path: string, why: string): Finding => ({ code: 'CURRENT_MALFORMED', path,
  message: `${path}: ${why}; restore the record written by rig-create record, or record the output again with rig-create record <kind>` });

const PROVENANCE_PATH = 'current.motion.provenance';
export const invalidMotionProvenance = (why: string): Finding => ({ code: 'CURRENT_MOTION_PROVENANCE_INVALID', path: PROVENANCE_PATH,
  message: `${PROVENANCE_PATH}: ${why}; restore the accepted numbered registration and its bound render, or render and record motion again with --from` });

function deriveMotionProvenance(project: JsonObject, version: number, files: readonly FileBinding[]): JsonObject | undefined {
  const legacy = legacyMotionRegistration(project, version);
  if (!legacy) return undefined;
  return { kind: 'legacy-co-registration', version, registration: `versions[v${version}].registration`,
    model_sha256: legacy.model.sha256, frames_sha256: legacy.frames.sha256, files_sha256: motionSetHash(files, legacyMotionRoot(version)) };
}

// A lone surrogate would be replaced when Node passes a path to the filesystem.
function literalBindingPath(value: Json | undefined): value is string {
  return literal(value) && !/[\uD800-\uDFFF]/u.test(value);
}

function bindingProblem(value: Json | undefined): string | undefined {
  if (!isObject(value) || !literalBindingPath(value.path) || !hex64(value.sha256)) return 'expected { path, sha256 } with a literal project-relative path and a 64-hex sha256';
}

function checkOutputFiles(kind: CurrentKind, node: JsonObject, project: JsonObject | undefined,
  version: number | undefined, path: string, findings: Finding[]): FileBinding[] {
  const root = outputRoot(kind);
  const adopted = version === undefined ? undefined : adoptedOutputBindings(project ?? {}, kind, version);
  if (adopted && !adopted.ok) findings.push(malformed(`${path}.adopted`, `versions[v${version}].outputs: ${adopted.why}`));
  const sourceFiles = adopted?.ok ? new Map(adopted.files.map(file => [file.path, file])) : undefined;
  const files = asArray(node.files);
  if (!Array.isArray(node.files) || files.length === 0) findings.push(malformed(`${path}.files`, 'expected a nonempty list'));
  const pairs: FileBinding[] = [];
  let previous = '';
  for (const [index, file] of files.entries()) {
    const at = `${path}.files[${index}]`;
    if (bindingProblem(file) || !isObject(file) || (version === undefined && !String(file.path).startsWith(`${root}/`)) || typeof file.bytes !== 'number' || !Number.isSafeInteger(file.bytes) || file.bytes < 0) {
      findings.push(malformed(at, version === undefined ? `expected { path under ${root}/, sha256, bytes }`
        : `expected { path, sha256, bytes } bound by versions[v${version}].outputs`));
      continue;
    }
    if (sourceFiles) {
      const source = sourceFiles.get(String(file.path));
      if (!source || source.sha256 !== file.sha256 || (source.bytes !== undefined && source.bytes !== file.bytes)) {
        findings.push(malformed(at, `${String(file.path)} differs from the ${kind} binding in versions[v${version}].outputs`));
      }
      if (source) sourceFiles.delete(source.path);
    }
    if (!(previous < String(file.path))) findings.push(malformed(at, 'files must sort by path with no duplicate'));
    previous = String(file.path);
    pairs.push({ path: String(file.path), sha256: String(file.sha256) });
  }
  if (sourceFiles?.size) findings.push(malformed(`${path}.files`, `missing ${kind} bindings from versions[v${version}].outputs: ${[...sourceFiles.keys()].join(', ')}`));
  if (node.files_sha256 !== outputSetHash(pairs)) findings.push(malformed(`${path}.files_sha256`, 'differs from the output-set hash of files[] (every file that is not a run record)'));
  return pairs;
}

function checkRunAndReport(kind: CurrentKind, node: JsonObject, pairs: readonly FileBinding[],
  version: number | undefined, path: string, findings: Finding[]): void {
  const rebuild = node.rebuild;
  for (const key of ['run', 'report'] as const) {
    const binding = node[key];
    if (version !== undefined && binding === undefined
      && (key === 'report' || kind !== 'motion' || !isObject(rebuild) || rebuild.recorded !== true)) continue;
    if (kind === 'motion' && rebuild !== undefined) {
      const recorded = isObject(rebuild) && rebuild.recorded === true;
      if (key === 'run' && !recorded && binding !== undefined && version === undefined) findings.push(malformed(`${path}.run`, 'a motion run requires rebuild.recorded=true'));
      if (binding === undefined && (key === 'report' || !recorded)) continue;
    }
    const problem = bindingProblem(binding);
    if (problem) { findings.push(malformed(`${path}.${key}`, problem)); continue; }
    const b = binding as JsonObject;
    if (!pairs.some(pair => pair.path === b.path && pair.sha256 === b.sha256)) findings.push(malformed(`${path}.${key}`, 'names no entry of files[] with the same sha256'));
  }
}

function checkReplacement(kind: CurrentKind, node: JsonObject, version: number | undefined,
  path: string, findings: Finding[]): void {
  if (node.replacement !== undefined) {
    const replacement = node.replacement;
    if (kind !== 'parts' || version !== undefined || !isObject(replacement) || replacement.spec !== PARTS_REPLACEMENT_SPEC
      || !literalBindingPath(replacement.source) || !hex64(replacement.source_sha256) || !hex64(replacement.result_sha256)
      || !isObject(replacement.previous) || !isObject(replacement.superseded)
      || Object.entries(replacement.superseded).some(([key, digest]) => !['rig', 'motion', 'direction'].includes(key) || !hex64(digest))
      || (replacement.assembly_config !== undefined && bindingProblem(replacement.assembly_config))
      || !isObject(node.run) || !String(node.run.path).startsWith('outputs/parts/rig/')) {
      findings.push(malformed(`${path}.replacement`, 'expected a bound Parts replacement receipt, previous inventory and superseded output identities'));
    } else if (replacement.change !== undefined && replacement.change !== 'depth') {
      findings.push(malformed(`${path}.replacement.change`, 'expected "depth" or an absent change field'));
    }
  }
}

function checkBuiltFrom(kind: CurrentKind, node: JsonObject, pairs: readonly FileBinding[],
  version: number | undefined, path: string, findings: Finding[]): void {
  const builtFrom = asArray(node.built_from);
  if (!Array.isArray(node.built_from)) findings.push(malformed(`${path}.built_from`, 'expected a list'));
  for (const [index, entry] of builtFrom.entries()) {
    const at = `${path}.built_from[${index}]`;
    const problem = bindingProblem(entry);
    if (problem) findings.push(malformed(at, problem));
    else if (!builtFromNameAllowed(String((entry as JsonObject).path))) findings.push(malformed(at, `names ${String((entry as JsonObject).path)}; a run record or the compose check report is provenance, so name the product files the output reads`));
    else if (upstreamKind(String((entry as JsonObject).path)) === kind
      || (version !== undefined && pairs.some(pair => pair.path === (entry as JsonObject).path))) findings.push(malformed(at, 'names a file of this output itself'));
  }
}

function checkRebuild(kind: CurrentKind, rebuild: Json | undefined, pairs: readonly FileBinding[],
  path: string, findings: Finding[]): void {
  if (kind === 'rig' || (kind === 'motion' && rebuild !== undefined) || (isObject(rebuild) && rebuild.recorded === false)) {
    if (!isObject(rebuild) || typeof rebuild.recorded !== 'boolean') {
      findings.push(malformed(`${path}.rebuild`, 'expected { recorded: false, note } or { recorded: true, runs }'));
    } else if (rebuild.recorded === false) {
      if (!isDeepStrictEqual(Object.keys(rebuild), ['recorded', 'note']) || typeof rebuild.note !== 'string' || !rebuild.note.trim()) {
        findings.push(malformed(`${path}.rebuild`, 'expected { recorded: false, note } with a nonempty note'));
      }
    } else if (!isDeepStrictEqual(Object.keys(rebuild), ['recorded', 'runs']) || !Array.isArray(rebuild.runs) || rebuild.runs.length === 0) {
      findings.push(malformed(`${path}.rebuild`, 'expected { recorded: true, runs } with a nonempty list of producer run records'));
    } else {
      let previousRun = '';
      let rigRuns = 0;
      for (const [index, entry] of rebuild.runs.entries()) {
        const at = `${path}.rebuild.runs[${index}]`;
        if (!isObject(entry) || !isDeepStrictEqual(Object.keys(entry), ['path', 'sha256', 'spec', 'argv']) || bindingProblem(entry)) {
          findings.push(malformed(at, 'expected { path, sha256, spec, argv }'));
          continue;
        }
        const entryPath = String(entry.path);
        if (!isRunRecordFile(entryPath)) findings.push(malformed(`${at}.path`, 'expected a producer run record path (run.json or *-run.json)'));
        if (!pairs.some(pair => pair.path === entryPath && pair.sha256 === entry.sha256)) {
          findings.push(malformed(at, 'names no entry of files[] with the same sha256'));
        }
        if (!(previousRun < entryPath)) findings.push(malformed(`${at}.path`, 'runs must sort by path with no duplicate'));
        previousRun = entryPath;
        const allowed: readonly RebuildRunSpec[] = kind === 'motion' ? ['rigc-run/2'] : REBUILD_RUN_SPECS;
        const spec = allowed.find(candidate => candidate === entry.spec);
        if (spec === undefined) {
          findings.push(malformed(`${at}.spec`, `expected ${allowed.join(' or ')}`));
          continue;
        }
        if (spec === 'rig-run/2' || spec === 'rig-run/3') rigRuns++;
        const argvProblem = runArgvProblem(entry.argv, spec);
        if (argvProblem) findings.push(malformed(`${at}.argv`, argvProblem));
      }
      if (kind === 'rig' && rigRuns !== 1) findings.push(malformed(`${path}.rebuild.runs`, 'expected exactly one Parts run record (rig-run/2 check or build, or rig-run/3 build)'));
    }
  }
}

/** Shape findings for one `current.<kind>` entry; these are the same rules the writer validates with (invariant 6). */
export function currentShapeFindings(kind: CurrentKind, node: Json | undefined, project?: JsonObject): Finding[] {
  const path = `current.${kind}`;
  if (!isObject(node)) return [malformed(path, 'expected an object')];
  const findings: Finding[] = [];
  if (typeof node.at !== 'string' || !Number.isFinite(Date.parse(node.at)) || new Date(node.at).toISOString() !== node.at) findings.push(malformed(`${path}.at`, 'expected a UTC ISO-8601 instant'));
  if (typeof node.built_by !== 'string' || !node.built_by.trim()) findings.push(malformed(`${path}.built_by`, 'expected a nonempty string'));
  const invalidBuiltWithKey = (key: string): boolean => !key || key === '__proto__' || key === 'constructor' || key === 'prototype';
  if (!isObject(node.built_with) || Object.keys(node.built_with).some(key => {
    if (invalidBuiltWithKey(key) || !Object.hasOwn(node.built_with as JsonObject, key)) return true;
    const v = (node.built_with as JsonObject)[key];
    return typeof v !== 'string' || !v;
  })) findings.push(malformed(`${path}.built_with`, 'expected { package: version }'));
  const version = adoptedVersion(node);
  if (node.adopted !== undefined && version === undefined) findings.push(malformed(`${path}.adopted`, 'expected { version } with a positive legacy version number'));
  const pairs = checkOutputFiles(kind, node, project, version, path, findings);
  if (kind === 'motion' && Object.hasOwn(node, 'provenance')) {
    const expected = version !== undefined && project !== undefined ? deriveMotionProvenance(project, version, pairs) : undefined;
    if (expected === undefined || !isDeepStrictEqual(node.provenance, expected)) {
      findings.push(invalidMotionProvenance('expected the matching accepted numbered co-registration and its model, frames and file-set hashes'));
    }
  }
  checkRunAndReport(kind, node, pairs, version, path, findings);
  checkReplacement(kind, node, version, path, findings);
  checkBuiltFrom(kind, node, pairs, version, path, findings);
  checkRebuild(kind, node.rebuild, pairs, path, findings);
  return findings;
}

/** The hash a valid current node records for a named product file. */
export function currentFileBinding(project: JsonObject, kind: CurrentKind, path: string): { path: string; sha256: string } | undefined {
  const node = isObject(project.current) ? project.current[kind] : undefined;
  if (!isObject(node) || currentShapeFindings(kind, node, project).length) return undefined;
  const file = asArray(node.files).filter(isObject).find(entry => entry.path === path);
  if (file) return { path, sha256: String(file.sha256) };
}

/** Verify the adopted rig's entire recorded product inventory and name the first difference. */
export function adoptedRigInventoryProblem(dir: string, project: JsonObject, rig: JsonObject,
  { requireComplete = true } = {}): string | undefined {
  const version = adoptedVersion(rig);
  if (version === undefined) return 'current.rig.adopted: expected a numbered rig binding';
  const issue = currentShapeFindings('rig', rig, project)[0];
  if (issue) return issue.message;
  const files = asArray(rig.files).filter(isObject);
  for (const subdir of ['rig', 'check']) {
    const path = `outputs/v${version}/out/${subdir}`;
    const expected = files.filter(file => String(file.path).startsWith(`${path}/`));
    if (expected.length === 0) continue;
    try {
      const absolute = join(realpathSync(dir), path);
      if (realpathSync(absolute) !== absolute) return `${path}: expected the recorded directory at its literal path`;
      const actual = new Map(treeFiles(dir, path).map(file => [file.path, file]));
      for (const recorded of expected) {
        const name = String(recorded.path);
        const file = actual.get(name);
        if (!file) return `${name}: recorded file is missing`;
        if (recorded.sha256 !== file.sha256 || recorded.bytes !== file.bytes) return `${name}: bytes differ from the adopted record`;
        actual.delete(name);
      }
      if (requireComplete && actual.size) return `${actual.keys().next().value}: file is absent from the adopted inventory`;
    } catch (error) {
      return `${path}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}

/** The rig's literal file binding, using a path relative to the rig output root. */
export function currentRigFileBinding(project: JsonObject, relative: string): FileBinding | undefined {
  const rig = isObject(project.current) ? project.current.rig : undefined;
  if (!isObject(rig) || !literalBindingPath(relative)) return undefined;
  const version = adoptedVersion(rig);
  const root = version === undefined ? outputRoot('rig') : `outputs/v${version}/out`;
  return currentFileBinding(project, 'rig', `${root}/${relative}`);
}

/** Record-only view. File verification belongs to verifiedLegacyMotionProvenance. */
export function legacyMotionProvenance(project: JsonObject): JsonObject | undefined {
  const motion = isObject(project.current) ? project.current.motion : undefined;
  if (!isObject(motion) || currentShapeFindings('motion', motion, project).length) return undefined;
  const version = adoptedVersion(motion);
  if (version !== undefined) return deriveMotionProvenance(project, version, asArray(motion.files) as FileBinding[]);
}

function verifiedMotionInventory(dir: string, project: JsonObject): { binding: FileBinding; files: ReturnType<typeof treeFiles> } | undefined {
  const motion = isObject(project.current) ? project.current.motion : undefined;
  if (!isObject(motion) || currentShapeFindings('motion', motion, project).length) return undefined;
  const version = adoptedVersion(motion);
  const root = version === undefined ? outputRoot('motion') : legacyMotionRoot(version);
  try {
    if (realpathSync(join(dir, root)) !== join(realpathSync(dir), root) || !lstatSync(join(dir, root)).isDirectory()) return undefined;
    const files = treeFiles(dir, root);
    const expected = asArray(motion.files);
    if (files.length !== expected.length || !files.every((file, index) => {
      const entry = expected[index] as JsonObject;
      return entry.path === file.path && entry.sha256 === file.sha256 && entry.bytes === file.bytes;
    })) return undefined;
    return { binding: { path: root, sha256: motionSetHash(files, root) }, files };
  } catch { return undefined; }
}

/** Verify every bound byte, then attest the motion set with canonical-relative names. */
export function currentMotionSetBinding(dir: string, project: JsonObject): FileBinding | undefined {
  return verifiedMotionInventory(dir, project)?.binding;
}

/** The recorded frame report must belong to the complete, verified render inventory. */
export function hasRecordedMotionRender(dir: string, project: JsonObject): boolean {
  const inventory = verifiedMotionInventory(dir, project);
  if (!inventory) return false;
  const frames = inventory.files.find(file => file.path === `${inventory.binding.path}/frames.json`);
  const bytes = frames && readBoundFileBytes(dir, frames.path, frames.sha256);
  return bytes !== undefined && motionFramesMatch(bytes, inventory, literalBindingPath);
}

/** The co-registration plus its frozen model and rigc frames sidecar, independently checked on disk. */
export function verifiedLegacyMotionProvenance(dir: string, project: JsonObject): JsonObject | undefined {
  const provenance = legacyMotionProvenance(project);
  if (!provenance) return undefined;
  const version = Number(provenance.version);
  const legacy = legacyMotionRegistration(project, version)!;
  const model = regularProjectFile(dir, legacy.model.path);
  const frames = regularProjectFile(dir, legacy.frames.path);
  const inventory = model && frames ? verifiedMotionInventory(dir, project) : undefined;
  if (!model || !frames || !inventory) return undefined;
  try {
    if (sha256(readFileSync(model)) !== legacy.model.sha256) return undefined;
    const bytes = readFileSync(frames);
    if (sha256(bytes) !== legacy.frames.sha256) return undefined;
    if (!motionFramesMatch(bytes, inventory, literalBindingPath, true)) return undefined;
    return provenance;
  } catch { return undefined; }
}
