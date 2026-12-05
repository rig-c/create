/**
 * `current.<kind>`: one current output per kind (docs/CURRENT-DATA.md §1.3), and staleness by content hash (§2.2).
 * A node is stale when a `built_from` path now hashes differently (for `current.parts`' config edge, when Parts'
 * `assemblyConfigChanges` against `outputs/parts/rig/parts.json` is non-empty), when its adopted rig basis is replaced,
 * or when a node upstream of it is stale.
 * A producer run record is provenance, not product: an output-set hash leaves it out, and no `built_from` names it (§4.1).
 */
import { assemblyConfigChanges } from '@rig-c/parts/assembly-reading';
import { declaredPartsFiles, readPartsManifest, type PartsFile } from '@rig-c/parts/src/parts.ts';
import { createHash } from 'node:crypto';
import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, withExternalCheckRead } from './check-reads.ts';
import { asArray, isObject, type Finding, type Step } from './check.ts';
import { successfulBuildReportGates } from './build-report.ts';
import { literalFile } from './choices.ts';
import { LOOP_SEAM_REPORT_SINCE, motionLoopSeamFindings, readMotionLoopSeamPolicy } from './motion-loop-seam.ts';
import { compareMotionPlanFacts, recordedMotionPlanFacts, MOTION_PLAN_FACTS_SINCE } from './motion-plan.ts';
import { directionLoopSeamFindings } from './direction-loop-seam.ts';
import { compareVersions, exactVersion } from './package-upgrades.ts';
import { committedPartsPublication, currentPartsPublicationVersion, currentPartsPublications, laterAcknowledgedPartsDisplay, readAcknowledgedPublication, retainedPartsPublications, validPartsDisplay, type AcknowledgedPartsDisplay, type AcknowledgedPublication, type PublishedPartsInventory } from './job-outbox.ts';
import { publicationIdentifier } from './interview-publication.ts';
import { ownerChatAuthorityFinding } from './owner-chat.ts';
import { shellWord } from './shell-word.ts';
import { retainedPartsInputs } from './parts-check.ts';
import { sourceIdlePeriodBinding } from './post-timing.ts';
import { adoptedOutputBindings, legacyMotionRegistration } from './record-adopt.ts';
import { withProjectRestore } from './project-carry.ts';
import { partsReplacementApi } from './record-replacement.ts';
import { reviewedPartsAct } from './review-act.ts';
import { currentVisibleSway } from './visible-sway.ts';
import { rigKeypointsReceiptFinding } from './rig-keypoints-receipt.ts';
import { runArgvProblem, validateRunRecord } from './run-record.ts';
import { sorted } from './step-hash.ts';
import type { Json, JsonObject } from './templates.ts';

export const CURRENT_KINDS = ['parts', 'rig', 'motion', 'direction'] as const;
export const PARTS_REPLACEMENT_SPEC = 'rig-parts-replacement/1';
export const PARTS_WRAPPER_PNGS_UNBOUND = 'PARTS_WRAPPER_PNGS_UNBOUND';
export const RIG_BUILD_WRAPPER_PNGS_SINCE = '2026-12-04T02:00:00Z';
export const CURRENT_RIG_FILES_CHANGED = 'CURRENT_RIG_FILES_CHANGED';
export const CURRENT_RIG_FILES_SINCE = '2026-12-04T12:00:00Z';
export const RIG_PARTS_MEMBERSHIP_CHANGED = 'RIG_PARTS_MEMBERSHIP_CHANGED';
export const RIG_PARTS_MEMBERSHIP_REPUBLISHED = 'RIG_PARTS_MEMBERSHIP_REPUBLISHED';
export const CURRENT_PARTS_PUBLICATION_CHANGED = 'CURRENT_PARTS_PUBLICATION_CHANGED';
export const CURRENT_PART_IMAGE_CHANGED = 'CURRENT_PART_IMAGE_CHANGED';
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
export type CurrentKind = (typeof CURRENT_KINDS)[number];
type FileBinding = { path: string; sha256: string };

export function isCurrentInputCoverageWarning(finding: Finding): boolean {
  return CURRENT_INPUT_COVERAGE_CODES.has(finding.code);
}

export function isCurrentProject(project: JsonObject): boolean {
  return project.current !== undefined;
}

/** A `versions[]` row with `pre_interview: true` is migrated history, not a numbered output (#1075). */
export function hasNumberedOutputs(project: JsonObject): boolean {
  return asArray(project.drafts).length > 0
    || asArray(project.versions).some(entry => !isObject(entry) || entry.pre_interview !== true)
    || asArray(project.scenes).length > 0;
}

/** Only a recorded, producer-backed replacement can make a current signature historical. */
export function currentOutputSupersedesSignoff(project: JsonObject, kind: CurrentKind, signedAt: number): boolean {
  const node = isObject(project.current) ? project.current[kind] : undefined;
  return Number.isFinite(signedAt) && isObject(node) && node.adopted === undefined
    && Date.parse(String(node.at)) > signedAt && currentShapeFindings(kind, node, project).length === 0;
}

export const RUN_RECORD_NAME = 'run.json';
export const REBUILD_RUN_SPECS = ['rig-run/2', 'rig-run/3', 'rigc-run/2'] as const;
export type RebuildRunSpec = (typeof REBUILD_RUN_SPECS)[number];
/**
 * The producers' own rule for run records: a file named `run.json` (`rig-run/1`, `rigc-run/1`) or ending in `-run.json`
 * (core's `render-run.json`, Parts' `rig-run/2` `check-run.json` and `build-run.json`).
 */
/** Whether `path` names a producer run record: the one rule for output identity and `built_from`. */
export function isRunRecordFile(path: string): boolean {
  const name = posix.basename(path);
  return name === RUN_RECORD_NAME || name.endsWith('-run.json');
}
/** The compose check report carries absolute paths in its reasons, so no `built_from` names it (§4.1). */
const COMPOSE_CHECK_REPORT = 'outputs/direction/check/check.json';

export const outputRoot = (kind: CurrentKind): string => `outputs/${kind}`;
export const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
export const currentRecordHash = (node: JsonObject): string => sha256(JSON.stringify(sorted(node)));
export function supersededByPartsReplacement(parts: Json | undefined, kind: CurrentKind, node: JsonObject): boolean {
  const replacement = isObject(parts) && isObject(parts.replacement) ? parts.replacement : undefined;
  const superseded = isObject(replacement?.superseded) ? replacement.superseded : undefined;
  const digest = superseded?.[kind];
  return typeof digest === 'string' && digest === currentRecordHash(node);
}
const hex64 = (value: Json | undefined): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const literal = (path: Json | undefined): path is string => typeof path === 'string' && path.length > 0 && !path.startsWith('/')
  && !/^[A-Za-z]:/.test(path) && !path.includes('\\') && !path.includes('\0')
  && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');

/** Whether a `built_from` entry may name `path`: never a run record, never the compose check report. */
export function builtFromNameAllowed(path: string): boolean {
  return !isRunRecordFile(path) && path !== COMPOSE_CHECK_REPORT;
}

/** The output-set hash: sha256 over the sorted `[path, sha256]` pairs of every file that is not a run record. */
export function outputSetHash(files: readonly { path: string; sha256: string }[]): string {
  const rows = files.filter(file => !isRunRecordFile(file.path))
    .map(file => [file.path, file.sha256] as const)
    .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return sha256(JSON.stringify(rows));
}

/** Every regular file under `root` (project-relative), with its sha256 and size; a symlink or other entry throws. */
export function treeFiles(dir: string, root: string, recordAs = root): { path: string; sha256: string; bytes: number }[] {
  const files: { path: string; sha256: string; bytes: number }[] = [];
  const walk = (rel: string): void => {
    for (const name of readdirSync(join(dir, root, rel)).sort()) {
      const child = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(join(dir, root, child));
      if (stat.isDirectory()) walk(child);
      else if (stat.isFile()) {
        const bytes = readFileSync(join(dir, root, child));
        files.push({ path: `${recordAs}/${child}`, sha256: sha256(bytes), bytes: bytes.length });
      } else throw Error(`${root}/${child} is not a regular file or directory`);
    }
  };
  walk('');
  return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

const KIND_OF_ROOT = new Map(CURRENT_KINDS.map(kind => [outputRoot(kind), kind]));
/** The kind whose output tree holds `path`, if any. */
function upstreamKind(path: string): CurrentKind | undefined {
  for (const [root, kind] of KIND_OF_ROOT) if (path === root || path.startsWith(`${root}/`)) return kind;
}

const malformed = (path: string, why: string): Finding => ({ code: 'CURRENT_MALFORMED', path,
  message: `${path}: ${why}; restore the record written by rig-create record, or record the output again with rig-create record <kind>` });

const PROVENANCE_PATH = 'current.motion.provenance';
const invalidMotionProvenance = (why: string): Finding => ({ code: 'CURRENT_MOTION_PROVENANCE_INVALID', path: PROVENANCE_PATH,
  message: `${PROVENANCE_PATH}: ${why}; restore the accepted numbered registration and its bound render, or render and record motion again with --from` });

function adoptedVersion(node: JsonObject): number | undefined {
  const marker = node.adopted;
  if (isObject(marker) && Object.keys(marker).length === 1 && typeof marker.version === 'number'
    && Number.isSafeInteger(marker.version) && marker.version > 0) return marker.version;
}

const legacyMotionRoot = (version: number): string => `outputs/v${version}/idle`;
const isLegacyMotionRoot = (path: string): boolean => /^outputs\/v[1-9]\d*\/idle$/.test(path);

function deriveMotionProvenance(project: JsonObject, version: number, files: readonly FileBinding[]): JsonObject | undefined {
  const legacy = legacyMotionRegistration(project, version);
  if (!legacy) return undefined;
  return { kind: 'legacy-co-registration', version, registration: `versions[v${version}].registration`,
    model_sha256: legacy.model.sha256, frames_sha256: legacy.frames.sha256, files_sha256: motionSetHash(files, legacyMotionRoot(version)) };
}

function bindingProblem(value: Json | undefined): string | undefined {
  if (!isObject(value) || !literal(value.path) || !hex64(value.sha256)) return 'expected { path, sha256 } with a literal project-relative path and a 64-hex sha256';
}

/** Shape findings for one `current.<kind>` entry; these are the same rules the writer validates with (invariant 6). */
export function currentShapeFindings(kind: CurrentKind, node: Json | undefined, project?: JsonObject): Finding[] {
  const path = `current.${kind}`;
  if (!isObject(node)) return [malformed(path, 'expected an object')];
  const findings: Finding[] = [];
  if (typeof node.at !== 'string' || !Number.isFinite(Date.parse(node.at)) || new Date(node.at).toISOString() !== node.at) findings.push(malformed(`${path}.at`, 'expected a UTC ISO-8601 instant'));
  if (typeof node.built_by !== 'string' || !node.built_by.trim()) findings.push(malformed(`${path}.built_by`, 'expected a nonempty string'));
  if (!isObject(node.built_with) || Object.values(node.built_with).some(v => typeof v !== 'string' || !v)) findings.push(malformed(`${path}.built_with`, 'expected { package: version }'));
  const root = outputRoot(kind);
  const marker = node.adopted;
  const version = adoptedVersion(node);
  if (marker !== undefined && version === undefined) findings.push(malformed(`${path}.adopted`, 'expected { version } with a positive legacy version number'));
  const adopted = version === undefined ? undefined : adoptedOutputBindings(project ?? {}, kind, version);
  if (adopted && !adopted.ok) findings.push(malformed(`${path}.adopted`, `versions[v${version}].outputs: ${adopted.why}`));
  const sourceFiles = adopted?.ok ? new Map(adopted.files.map(file => [file.path, file])) : undefined;
  const files = asArray(node.files);
  if (!Array.isArray(node.files) || files.length === 0) findings.push(malformed(`${path}.files`, 'expected a nonempty list'));
  const pairs: { path: string; sha256: string }[] = [];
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
  if (kind === 'motion' && Object.hasOwn(node, 'provenance')) {
    const expected = version !== undefined && project !== undefined ? deriveMotionProvenance(project, version, pairs) : undefined;
    if (expected === undefined || !isDeepStrictEqual(node.provenance, expected)) {
      findings.push(invalidMotionProvenance('expected the matching accepted numbered co-registration and its model, frames and file-set hashes'));
    }
  }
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
  if (node.replacement !== undefined) {
    const replacement = node.replacement;
    if (kind !== 'parts' || version !== undefined || !isObject(replacement) || replacement.spec !== PARTS_REPLACEMENT_SPEC
      || !literal(replacement.source) || !hex64(replacement.source_sha256) || !hex64(replacement.result_sha256)
      || !isObject(replacement.previous) || !isObject(replacement.superseded)
      || Object.entries(replacement.superseded).some(([key, digest]) => !['rig', 'motion', 'direction'].includes(key) || !hex64(digest))
      || (replacement.assembly_config !== undefined && bindingProblem(replacement.assembly_config))
      || !isObject(node.run) || !String(node.run.path).startsWith('outputs/parts/rig/')) {
      findings.push(malformed(`${path}.replacement`, 'expected a bound Parts replacement receipt, previous inventory and superseded output identities'));
    } else if (replacement.change !== undefined && replacement.change !== 'depth') {
      findings.push(malformed(`${path}.replacement.change`, 'expected "depth" or an absent change field'));
    }
  }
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
  return findings;
}

const PARTS_MANIFEST = 'outputs/parts/rig/parts.json';
type AssemblyManifest = Parameters<typeof assemblyConfigChanges>[1];

/** The canonical parts manifest's hash in an output inventory, including before a staged tree is installed. */
export function currentPartsManifestHash(node: JsonObject): string | undefined {
  const file = asArray(node.files).filter(isObject).find(entry => entry.path === PARTS_MANIFEST);
  return hex64(file?.sha256) ? file.sha256 : undefined;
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

export const CURRENT_RIG_MODEL = 'outputs/rig/check/build/skeleton.model.json';
export const CURRENT_MOTION_FRAMES = 'outputs/motion/frames.json';
const RIG_MODEL_RELATIVE = 'check/build/skeleton.model.json';

/** Historical rig product names compared across output roots, including any declared atlas pages. */
export function rigModelAtlasRelatives(dir: string, model: FileBinding | undefined): string[] {
  const paths = new Set([RIG_MODEL_RELATIVE, 'check/build/skeleton.atlas']);
  const file = model && regularProjectFile(dir, model.path);
  if (file) {
    try {
      const bytes = readFileSync(file);
      const compiled = sha256(bytes) === model.sha256 ? JSON.parse(bytes.toString('utf8')) as Json : undefined;
      if (isObject(compiled)) {
        for (const page of asArray(compiled.pages).filter(isObject)) {
          if (literal(page.name)) paths.add(`check/build/${page.name}`);
        }
      }
    } catch { /* The producer's recorded model and atlas hashes still apply. */ }
  }
  return [...paths];
}

/** The rig's literal file binding, using a path relative to the rig output root. */
export function currentRigFileBinding(project: JsonObject, relative: string): FileBinding | undefined {
  const rig = isObject(project.current) ? project.current.rig : undefined;
  if (!isObject(rig) || !literal(relative)) return undefined;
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

function motionSetHash(files: readonly FileBinding[], root: string): string {
  return outputSetHash(files.map(file => ({ path: `${outputRoot('motion')}${file.path.slice(root.length)}`, sha256: file.sha256 })));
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

export function isMotionFramesReport(report: Json | undefined): boolean {
  return isObject(report) && report.spec === 'rigc-frames/1' && Array.isArray(report.sets) && report.sets.length > 0;
}

function motionFrameSetsMatch(report: JsonObject, inventory: NonNullable<ReturnType<typeof verifiedMotionInventory>>): boolean {
  return isMotionFramesReport(report) && asArray(report.sets).every(set => isObject(set)
    && typeof set.animation === 'string' && set.animation.length > 0 && typeof set.fps === 'number' && Number.isFinite(set.fps) && set.fps > 0
    && literal(set.dir) && typeof set.written === 'number' && Number.isSafeInteger(set.written) && set.written > 0
    && inventory.files.filter(file => posix.dirname(file.path) === `${inventory.binding.path}/${String(set.dir)}`
      && /^f\d+\.png$/.test(posix.basename(file.path))).length === set.written);
}

/** The recorded frame report must belong to the complete, verified render inventory. */
export function hasRecordedMotionRender(dir: string, project: JsonObject): boolean {
  const inventory = verifiedMotionInventory(dir, project);
  if (!inventory) return false;
  const frames = inventory.files.find(file => file.path === `${inventory.binding.path}/frames.json`);
  const bytes = frames && readBoundFileBytes(dir, frames.path, frames.sha256);
  if (!bytes) return false;
  try {
    const report = JSON.parse(bytes.toString('utf8')) as Json;
    return isObject(report) && motionFrameSetsMatch(report, inventory);
  }
  catch { return false; }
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
    const sidecar = JSON.parse(bytes.toString('utf8')) as Json;
    if (!isObject(sidecar) || !asArray(sidecar.sets).some(set => isObject(set) && set.animation === 'idle')
      || !motionFrameSetsMatch(sidecar, inventory)) return undefined;
    return provenance;
  } catch { return undefined; }
}

/** The hash a `built_from` path has now: a file's sha256, or an output root's output-set hash; undefined when absent. */
export function currentHash(dir: string, path: string): string | undefined {
  try {
    if (!existsSync(join(dir, path))) return undefined;
    if (KIND_OF_ROOT.has(path) && lstatSync(join(dir, path)).isDirectory()) return outputSetHash(treeFiles(dir, path));
    if (isLegacyMotionRoot(path)) {
      if (realpathSync(join(dir, path)) !== join(realpathSync(dir), path) || !lstatSync(join(dir, path)).isDirectory()) return undefined;
      return motionSetHash(treeFiles(dir, path), path);
    }
    if (!lstatSync(join(dir, path)).isFile()) return undefined;
    return sha256(readFileSync(join(dir, path)));
  } catch { return undefined; }
}

function hashStaleWhy(dir: string, binding: JsonObject): string | undefined {
  const now = currentHash(dir, String(binding.path));
  if (now === binding.sha256) return undefined;
  return `${String(binding.path)} ${now === undefined ? 'is missing' : `now hashes ${now.slice(0, 12)}, recorded ${String(binding.sha256).slice(0, 12)}`}`;
}

function regularProjectFile(dir: string, rel: string): string | undefined {
  try {
    const file = join(dir, rel);
    if (realpathSync(file) !== join(realpathSync(dir), rel) || !lstatSync(file).isFile()) return undefined;
    return file;
  } catch { return undefined; }
}

/** Source records in chronological order, ending with the live Parts record. */
export function partsReplacementChain(node: JsonObject): JsonObject[] {
  const chain = [node];
  let source = node;
  while (isObject(source.replacement) && isObject(source.replacement.previous)) {
    source = source.replacement.previous;
    chain.push(source);
  }
  return chain.reverse();
}

/** Older replacements have no own rows. Read their inputs without changing record identity. */
function partsUpstreamBindings(chain: JsonObject[]): JsonObject[] {
  const outputs = new Set<string>();
  const inputs = new Map<string, JsonObject>();
  for (const node of chain) {
    for (const row of asArray(node.files).filter(isObject)) {
      if (typeof row.path === 'string') outputs.add(row.path);
    }
    if (isObject(node.replacement) && typeof node.replacement.source === 'string') outputs.add(node.replacement.source);
    for (const row of asArray(node.built_from).filter(isObject)) {
      if (literal(row.path) && hex64(row.sha256) && builtFromNameAllowed(row.path)
        && upstreamKind(row.path) !== 'parts' && !inputs.has(row.path)) inputs.set(row.path, row);
    }
  }
  return [...inputs.values()].filter(row => !outputs.has(String(row.path)));
}

function partsWrapperPngWarning(dir: string, node: JsonObject, historical: boolean): Finding | undefined {
  const root = outputRoot('parts');
  const path = `${root}/${RUN_RECORD_NAME}`;
  if (node.adopted !== undefined || !isObject(node.run) || node.run.path !== path) return;
  const manifests = asArray(node.built_from).filter(isObject)
    .filter(binding => literal(binding.path) && posix.basename(binding.path) === 'layers.json');
  if (manifests.length === 0) return;
  const at = `${path}.wrapper_pngs`;
  const warning = { code: PARTS_WRAPPER_PNGS_UNBOUND, path: at,
    message: `${at}: the recorded assemble run binds a wrapper manifest but has no PNG inventory; rerun rig-parts assemble with a version that reports wrapper_pngs and record parts again` };
  const bytes = readBoundFileBytes(dir, path, node.run.sha256);
  if (bytes === undefined) {
    // Installing a replacement removes the original run. The retained release and
    // manifest binding identify wrapper assembles from before PNG inventories.
    const version = isObject(node.built_with) ? node.built_with['@rig-c/parts'] : undefined;
    if (historical && exactVersion(version) && compareVersions(version, '2.71.0') < 0) return warning;
    return;
  }
  let run: JsonObject;
  try {
    const raw = JSON.parse(bytes.toString('utf8')) as Json;
    if (!isObject(raw) || raw.command !== 'assemble' || Object.hasOwn(raw, 'wrapper_pngs')) return;
    run = validateRunRecord(bytes, path, { specs: ['rig-run/1'], allowAssembleInputs: true }).record;
  } catch { return; }
  const hasWrapper = asArray(run.inputs).filter(isObject).some(input => {
    if ((input.role !== 'full' && input.role !== 'head') || typeof input.path !== 'string') return false;
    // New reports name the manifest relative to the original staging directory.
    // Older reports could name the wrapper directory relative to the project root.
    const raw = input.path;
    const namesManifest = posix.basename(raw) === 'layers.json';
    const legacyManifest = posix.join(raw, 'layers.json');
    return manifests.some(binding => binding.sha256 === input.sha256
      && (namesManifest || binding.path === legacyManifest));
  });
  if (hasWrapper) return warning;
}

export function readBoundFileBytes(dir: string, path: string, digest: Json | undefined): Buffer | undefined {
  try {
    const file = regularProjectFile(dir, path);
    if (!file) return;
    const bytes = readFileSync(file);
    if (sha256(bytes) === digest) return bytes;
  } catch { return undefined; }
}

/** Physics count attested by the bound Core report for the recorded rig's packed artifact. */
export function currentRigPhysicsConstraintCount(dir: string, project: JsonObject): number | undefined {
  const binding = currentRigFileBinding(project, 'check/build-report.json');
  const bytes = binding && readBoundFileBytes(dir, binding.path, binding.sha256);
  if (!bytes) return;
  try {
    const [gate, ...others] = successfulBuildReportGates(bytes).filter(gate => gate.atlas === 'packed');
    if (!isObject(gate?.stats) || others.length > 0) return;
    const count = gate.stats.physicsConstraints;
    if (typeof count === 'number' && Number.isInteger(count) && count >= 0) return count;
  } catch { return undefined; }
}

export const PHYSICS_PLAN_STEP = 'constraints';
export const PHYSICS_PLAN_PATH = `plan.steps[${PHYSICS_PLAN_STEP}].physics_required`;
export const PLANNED_RIG_PHYSICS_UNDECLARED = 'PLANNED_RIG_PHYSICS_UNDECLARED';
export const PLANNED_RIG_PHYSICS_MISSING = 'PLANNED_RIG_PHYSICS_MISSING';
export const PLANNED_RIG_PHYSICS_UNAVAILABLE = 'PLANNED_RIG_PHYSICS_UNAVAILABLE';
export const UNPLANNED_RIG_PHYSICS_PRESENT = 'UNPLANNED_RIG_PHYSICS_PRESENT';

export function plannedRigPhysicsFinding(dir: string, project: JsonObject, step: Pick<Step, 'record'> | undefined, requireDeclaration: boolean,
  requireCount = false): Finding | undefined {
  const required = step?.record.physics_required;
  const path = PHYSICS_PLAN_PATH;
  if (requireDeclaration && typeof required !== 'boolean') {
    return { code: PLANNED_RIG_PHYSICS_UNDECLARED, path,
      message: `${path}: the constraints step needs an explicit boolean. Run rig-create next ${shellWord(dir)} and use the constraints plan command it prints to match the proposal.` };
  }
  if (required !== true && !requireCount) return;
  const count = currentRigPhysicsConstraintCount(dir, project);
  if (count === undefined && requireDeclaration) {
    return withProjectRestore(PLANNED_RIG_PHYSICS_UNAVAILABLE, path,
      'the recorded rig has no verifiable physics constraint count in its successful packed Core build report',
      `If rebuilding, run rig-create next ${shellWord(dir)} and follow its rig build, check and record commands to produce a valid report.`);
  }
  if (required !== true || count !== 0) return;
  return { code: PLANNED_RIG_PHYSICS_MISSING, path,
    message: `${path}: the packed Core build report counts zero physics constraints. If outputs/rig.next contains the failed build, move it to an unused path. Run rig-create next ${shellWord(dir)} and follow its rig build, check and record commands with physics constraints in the rig configuration.` };
}

export function unplannedRigPhysicsWarning(dir: string, project: JsonObject): Finding | undefined {
  const count = currentRigPhysicsConstraintCount(dir, project);
  if (count === undefined || count === 0) return;
  return { code: UNPLANNED_RIG_PHYSICS_PRESENT, path: PHYSICS_PLAN_PATH,
    message: `${PHYSICS_PLAN_PATH}: the plan declares no physics but the recorded rig's packed Core build report counts ${count} physics constraints. Run rig-create next ${shellWord(dir)} to rebuild and record a rig that matches the plan.` };
}

/** The assemble receipt for this Parts record. Replacement receipts use a different contract. */
export function currentPartsRun(dir: string, parts: JsonObject): { path: string; record: JsonObject } | undefined {
  if (parts.replacement !== undefined) return;
  return readCurrentPartsAssembleRun(dir, parts);
}

function readCurrentPartsAssembleRun(dir: string, parts: JsonObject): { path: string; record: JsonObject } | undefined {
  const path = `${outputRoot('parts')}/${RUN_RECORD_NAME}`;
  if (parts.adopted !== undefined || !isObject(parts.run) || parts.run.path !== path) return;
  const bytes = readBoundFileBytes(dir, path, parts.run.sha256);
  if (!bytes) return;
  try {
    const { record } = validateRunRecord(bytes, path, { specs: ['rig-run/1'], allowAssembleInputs: true });
    if (record.command === 'assemble' && Array.isArray(record.inputs)) return { path, record };
  } catch { return undefined; }
}

/** The canonical rig writer's primary Parts run, verified against its recorded file identity. */
export function currentRigRun(root: string, project: JsonObject): { path: string; record: JsonObject } | undefined {
  const rig = isObject(project.current) ? project.current.rig : undefined;
  if (!isObject(rig) || rig.adopted !== undefined || !isObject(rig.run) || currentShapeFindings('rig', rig, project).length) return undefined;
  const { path, sha256: digest } = rig.run;
  const split = path === 'outputs/rig/run.json';
  if (!split && path !== 'outputs/rig/build-run.json') return undefined;
  const bytes = readBoundFileBytes(root, path, digest);
  if (!bytes) return undefined;
  try {
    const specs = split ? ['rig-run/1'] as const : ['rig-run/2', 'rig-run/3'] as const;
    const { record } = validateRunRecord(bytes, path, { specs });
    if (record.command === (split ? 'rig' : 'build')) return { path, record };
  } catch { return undefined; }
}

// Parts src/scene.ts runs check under check/. Parts src/check.ts puts the
// packed build in build/ and the idle render in idle_frames/.
const DIRECTION_RUN_RECEIPTS = [
  { relative: 'check/build/run.json', spec: 'rigc-run/1', command: 'build' },
  { relative: 'check/idle_frames/render-run.json', spec: 'rigc-run/2', command: 'render' },
] as const;

/** The latest timestamped build or render receipt from the recorded compose output inventory. */
export function currentDirectionRun(dir: string, direction: JsonObject): { path: string; record: JsonObject } | undefined {
  if (direction.adopted !== undefined) return;
  const files = asArray(direction.files).filter(isObject);
  let latest: { path: string; record: JsonObject } | undefined;
  let latestFinish = -Infinity;
  for (const { relative, spec, command } of DIRECTION_RUN_RECEIPTS) {
    const path = `${outputRoot('direction')}/${relative}`;
    const binding = files.find(file => file.path === path);
    if (!binding) continue;
    const bytes = readBoundFileBytes(dir, path, binding.sha256);
    if (!bytes) continue;
    try {
      const { record } = validateRunRecord(bytes, path, { specs: [spec] });
      const finish = Date.parse(String(record.finished_at));
      if (record.command === command && finish > latestFinish) {
        latest = { path, record };
        latestFinish = finish;
      }
    } catch { continue; }
  }
  return latest;
}

function rigConfigMatches(rig: JsonObject, digest: string): { path: string; index: number }[] {
  return asArray(rig.built_from).flatMap((entry, index) =>
    isObject(entry) && entry.sha256 === digest && literal(entry.path) ? [{ path: entry.path, index }] : []);
}

/** The exact config seal recorded by `record rig`. Callers verify the live config file separately. */
export function currentRigConfigBinding(root: string, project: JsonObject): { path: string; sha256: string } | undefined {
  const run = currentRigRun(root, project)?.record;
  const rig = isObject(project.current) ? project.current.rig : undefined;
  if (!isObject(rig) || !isObject(run?.config) || !hex64(run.config.sha256)) return undefined;
  const sha256 = run.config.sha256;
  // Older writers accepted byte-identical --config aliases. The original --from is not retained,
  // so the run's relative path cannot resolve a tie in built_from.
  const [match, ...others] = rigConfigMatches(rig, sha256);
  if (match !== undefined && others.length === 0) return { path: match.path, sha256 };
}

function retainedPathArgs(argv: Json | undefined, flags: readonly string[]): string[] {
  const args = asArray(argv);
  return args.flatMap((flag, index) => {
    const value = args[index + 1];
    return typeof flag === 'string' && flags.includes(flag) && typeof value === 'string'
      && value.length > 0 && !value.startsWith('--') && !value.includes('\0') ? [`${flag} ${JSON.stringify(value)}`] : [];
  });
}

function retainedCheckPartsArg(dir: string, rig: JsonObject): string | undefined {
  const path = 'outputs/rig/check/check-run.json';
  const file = asArray(rig.files).filter(isObject).find(entry => entry.path === path);
  if (!file) return undefined;
  const bytes = readBoundFileBytes(dir, path, file.sha256);
  if (!bytes) return undefined;
  try {
    const { record } = validateRunRecord(bytes, path, { specs: ['rig-run/2'] });
    if (record.command !== 'check') return undefined;
    const args = retainedPathArgs(record.argv, ['--parts']);
    if (args.length === 1) return ` Retained check argv in ${path} names ${args[0]} (relative to the check output directory).`;
  } catch { return undefined; }
}

function producerOutputMatches(run: JsonObject, relativePath: string, digest: string): boolean {
  return asArray(run.outputs).some(row => isObject(row) && row.path === relativePath && row.sha256 === digest);
}

function boundPartsManifest(dir: string, binding: FileBinding): PartsFile | undefined {
  if (!readBoundFileBytes(dir, binding.path, binding.sha256)) return;
  try {
    const manifest = withExternalCheckRead(() => readPartsManifest(join(dir, binding.path)));
    if (readBoundFileBytes(dir, binding.path, binding.sha256)) return manifest;
  } catch { /* Only readable, producer-valid manifests can establish changed membership. */ }
}

function assembledPartsBinding(dir: string, parts: JsonObject): FileBinding | undefined {
  const baseline = currentPartsManifestHash(parts);
  if (!baseline) return;
  const assemble = readCurrentPartsAssembleRun(dir, parts);
  if (!assemble || !producerOutputMatches(assemble.record, 'rig/parts.json', baseline)) return;
  return { path: PARTS_MANIFEST, sha256: baseline };
}

function membershipDiff(before: string[], after: string[]): { added: string[]; removed: string[] } {
  const beforeNames = new Set(before);
  const afterNames = new Set(after);
  return {
    added: after.filter(name => !beforeNames.has(name)).sort(),
    removed: before.filter(name => !afterNames.has(name)).sort(),
  };
}

function partImageName(path: string, role: string): string | undefined {
  const stem = /^parts\/([^/]+)\.png$/.exec(path)?.[1];
  if (stem && role === 'part') return stem;
  if (stem && role === 'alternate') return `alternate:${stem}`;
}

type PartsPublication = Pick<AcknowledgedPublication, 'jobId' | 'publicationId' | 'generation' | 'versionHash'> & { partsDisplay: AcknowledgedPartsDisplay };
type RetainedPartsComparison = {
  manifestSha: string;
  images: Map<string, string>;
  reviewed?: NonNullable<ReturnType<typeof reviewedPartsAct>>;
  served?: Pick<AcknowledgedPublication, 'jobId' | 'publicationId' | 'generation' | 'partsDisplay'>;
};

export interface RigPartsMembership {
  finding: Finding;
  canPublish: boolean;
  imageEvidenceUnavailable?: true;
  publication?: PartsPublication;
  /** No Parts display or publication exists, so the agent repairs the two records without owner words. */
  agentOnly?: true;
}

function displayedPartImages(display: PublishedPartsInventory): Map<string, string> | undefined {
  const images = new Map<string, string>();
  for (const image of display.images ?? []) {
    if (image.role !== 'part' && image.role !== 'alternate') continue;
    const name = partImageName(image.path, image.role);
    if (!name || images.has(name)) return;
    images.set(name, image.sha256);
  }
  return images.size ? images : undefined;
}

function servedPartsComparison(dir: string, consumed: Map<string, string>): RetainedPartsComparison | undefined {
  const receipts = retainedPartsPublications(dir).sort((a, b) => {
    if (a.jobId === b.jobId) return b.generation - a.generation;
    return (b.partsDisplay ? Date.parse(b.partsDisplay.publishedAt ?? b.partsDisplay.observedAt) : 0)
      - (a.partsDisplay ? Date.parse(a.partsDisplay.publishedAt ?? a.partsDisplay.observedAt) : 0);
  });
  let matching: RetainedPartsComparison | undefined;
  for (const served of receipts) {
    const inventory = served.partsDisplay?.parts ?? committedPartsPublication(dir, served, PARTS_MANIFEST)?.inventory;
    if (!inventory || inventory.manifest.path !== PARTS_MANIFEST) continue;
    const images = displayedPartImages(inventory);
    if (!images) continue;
    const comparison = { manifestSha: inventory.manifest.sha256, images, served };
    if (!isDeepStrictEqual(images, consumed)) return comparison;
    matching ??= comparison;
  }
  return matching;
}

function boundPartImages(manifest: PartsFile, consumedFile: (relative: string) => FileBinding | undefined): Map<string, string> | undefined {
  const images = new Map<string, string>();
  for (const image of declaredPartsFiles(manifest)) {
    if (image.role !== 'part' && image.role !== 'alternate') continue;
    const name = partImageName(image.path, image.role);
    const file = consumedFile(image.path);
    if (!name || !file || images.has(name)) return;
    images.set(name, file.sha256);
  }
  if (images.size) return images;
}

function assembledPartComparison(dir: string, project: JsonObject, binding: FileBinding): RetainedPartsComparison | undefined {
  const manifest = boundPartsManifest(dir, binding);
  const images = manifest && boundPartImages(manifest, relative => {
    const path = posix.join(posix.dirname(binding.path), relative);
    const file = currentFileBinding(project, 'parts', path);
    return file && readBoundFileBytes(dir, path, file.sha256) ? file : undefined;
  });
  if (images) return { manifestSha: binding.sha256, images };
}

export function partsPublicationTime(receipt: PartsPublication): string {
  return receipt.partsDisplay.publishedAt ?? receipt.partsDisplay.observedAt;
}

function partsPublicationBinding(receipt: PartsPublication): JsonObject {
  const { sourceHash, publishedAt, observedAt, beforePublishAt, parts } = receipt.partsDisplay;
  return { job_id: receipt.jobId, publication_id: receipt.publicationId, source_sha256: sourceHash,
    generation: receipt.generation, version_sha256: receipt.versionHash,
    parts: { enumeratorVersion: parts.enumeratorVersion, manifest: { ...parts.manifest }, images: parts.images.map(image => ({ ...image })) },
    observed_at: observedAt, ...(publishedAt === undefined ? {} : { published_at: publishedAt }),
    ...(beforePublishAt === undefined ? {} : { before_publish_at: beforePublishAt }) };
}

/** Resolve an explicitly selected publication of the current Parts output. */
export function partsPublicationForSignoff(dir: string, project: JsonObject, id: string, saidAt: string): {
  binding: JsonObject;
} | { reason: string } {
  const found = currentPartsPublications(dir, project).filter(receipt => receipt.publicationId === id);
  const receipt = found.length === 1 ? found[0] : undefined;
  if (!receipt?.partsDisplay) return { reason: `publication ${JSON.stringify(id)} lacks a verified current Parts acknowledgment; publish current.parts in Review and use that publication id` };
  const resolved: PartsPublication = { ...receipt, partsDisplay: receipt.partsDisplay };
  const at = partsPublicationTime(resolved);
  if (!(Date.parse(saidAt) >= Date.parse(at))) {
    const clock = resolved.partsDisplay.publishedAt === undefined ? 'verified Review acknowledgment observed at' : 'Review publication at';
    return { reason: `the owner words at ${saidAt} predate the ${clock} ${at}; relay the owner's words spoken at or after that time` };
  }
  return { binding: partsPublicationBinding(resolved) };
}

function partsSignoffTarget(signoff: JsonObject, now?: number): JsonObject | undefined {
  const target = signoff.target;
  if (signoff.stage === 'parts-review' && signoff.checkpoint === null && signoff.draft_id === undefined
    && signoff.evidence === undefined && isObject(target) && target.subject === 'current.parts'
    && Object.keys(target).length === 3 && hex64(target.record_sha256) && hex64(target.files_sha256)
    && !ownerChatAuthorityFinding(signoff, 'signoffs.parts-review', signoff.verbatim)
    && (now === undefined || Date.parse(String(signoff.at)) <= now)) return target;
}

function partsSignoffMatches(target: JsonObject, node: JsonObject): boolean {
  return target.files_sha256 === node.files_sha256 && target.record_sha256 === currentRecordHash(node);
}

function publicationRelayed(project: JsonObject, node: JsonObject, receipt: PartsPublication, now?: number): boolean {
  const binding = partsPublicationBinding(receipt);
  const threshold = Date.parse(partsPublicationTime(receipt));
  return asArray(project.signoffs).filter(isObject).some(signoff => {
    const target = partsSignoffTarget(signoff, now);
    return target !== undefined && partsSignoffMatches(target, node) && isDeepStrictEqual(signoff.parts_publication, binding)
      && Date.parse(String(signoff.said_at)) >= threshold;
  });
}

/** The signoff writer retains the verified receipt fields so a clone can read
 * owner authority after the private outbox is gone. */
function retainedSignoffPublication(signoff: JsonObject): PartsPublication | undefined {
  const binding = signoff.parts_publication;
  if (!isObject(binding) || !publicationIdentifier(binding.job_id) || !publicationIdentifier(binding.publication_id)
    || !Number.isSafeInteger(binding.generation) || Number(binding.generation) < 0 || !hex64(binding.version_sha256)) return;
  const display = { sourceHash: binding.source_sha256, parts: binding.parts, observedAt: binding.observed_at,
    publishedAt: binding.published_at, beforePublishAt: binding.before_publish_at };
  if (!validPartsDisplay(display)) return;
  const receipt: PartsPublication = { jobId: binding.job_id, publicationId: binding.publication_id,
    generation: Number(binding.generation), versionHash: binding.version_sha256, partsDisplay: display };
  if (isDeepStrictEqual(binding, partsPublicationBinding(receipt))
    && Date.parse(String(signoff.said_at)) >= Date.parse(partsPublicationTime(receipt))) return receipt;
}

function relayedPartsPublications(project: JsonObject, node: JsonObject, now: number | undefined): PartsPublication[] {
  const version = currentPartsPublicationVersion(project);
  return asArray(project.signoffs).filter(isObject).flatMap(signoff => {
    const target = partsSignoffTarget(signoff, now);
    if (!target || !partsSignoffMatches(target, node)) return [];
    const receipt = retainedSignoffPublication(signoff);
    return receipt && receipt.versionHash === version ? [receipt] : [];
  });
}

function laterPartsPublication(receipt: PartsPublication, previous: PartsPublication): boolean {
  if (receipt.jobId === previous.jobId) return receipt.generation > previous.generation;
  const freshAt = receipt.partsDisplay.publishedAt ?? receipt.partsDisplay.beforePublishAt;
  return Date.parse(freshAt ?? '') >= Date.parse(partsPublicationTime(previous));
}

function currentPartsPublicationFinding(dir: string, project: JsonObject, parts: JsonObject, now?: number): Finding | undefined {
  if (parts.adopted !== undefined) return;
  const recordedAt = Date.parse(String(parts.at));
  type PartsAcknowledgment = AcknowledgedPublication & { partsDisplay: AcknowledgedPartsDisplay };
  let receipts: PartsAcknowledgment[] | undefined;
  const acknowledgments = (): PartsAcknowledgment[] => receipts ??= retainedPartsPublications(dir).flatMap(receipt =>
    receipt.partsDisplay ? [{ ...receipt, partsDisplay: receipt.partsDisplay }] : []);
  let prior: PartsPublication | undefined;
  for (const signoff of asArray(project.signoffs).filter(isObject)) {
    if (!(Date.parse(String(signoff.at)) < recordedAt)) continue;
    const target = partsSignoffTarget(signoff, now);
    if (!target || partsSignoffMatches(target, parts)) continue;
    const explicit = retainedSignoffPublication(signoff);
    if (explicit) {
      if (explicit.partsDisplay.parts.manifest.path === PARTS_MANIFEST && displayedPartImages(explicit.partsDisplay.parts)
        && (!prior || laterPartsPublication(explicit, prior))) prior = explicit;
    } else if (!prior && signoff.parts_publication === undefined) {
      // A standalone relay can establish the original display only. Resolve its
      // node from the acknowledgment's publication commit, never from today's files.
      const saidAt = Date.parse(String(signoff.said_at));
      prior = acknowledgments().find(receipt => {
        const display = receipt.partsDisplay.parts;
        const images = displayedPartImages(display);
        if (!images || display.manifest.path !== PARTS_MANIFEST || !(Date.parse(partsPublicationTime(receipt)) <= saidAt)) return false;
        const committed = committedPartsPublication(dir, receipt, PARTS_MANIFEST);
        return committed !== undefined && partsSignoffMatches(target, committed.node)
          && Date.parse(String(committed.node.at)) <= saidAt && isDeepStrictEqual(committed.inventory.manifest, display.manifest)
          && isDeepStrictEqual(displayedPartImages(committed.inventory), images);
      });
    }
  }
  const baseline = prior;
  if (!baseline) return;
  const manifestSha = currentPartsManifestHash(parts);
  const current = manifestSha && assembledPartComparison(dir, project, { path: PARTS_MANIFEST, sha256: manifestSha });
  const previous = displayedPartImages(baseline.partsDisplay.parts);
  if (!current || !previous || isDeepStrictEqual(previous, current.images)) return;

  const version = currentPartsPublicationVersion(project);
  const matches = (receipt: PartsPublication): boolean => {
    const display = receipt.partsDisplay.parts;
    return receipt.versionHash === version && laterPartsPublication(receipt, baseline)
      && isDeepStrictEqual(display.manifest, { path: PARTS_MANIFEST, sha256: current.manifestSha })
      && isDeepStrictEqual(displayedPartImages(display), current.images);
  };
  if (relayedPartsPublications(project, parts, now).some(matches)) return;
  const publication = acknowledgments().find(matches);
  const guidance = publication ? partsPublicationRelayRemedy(publication)
    : "Publish the changed set with rig-create job open --current parts, run rig-create structure-snapshot, then relay the owner's fresh words with rig-create signoff parts-review --parts-publication <id>.";
  const { added, removed } = membershipDiff([...previous.keys()], [...current.images.keys()]);
  const changed = [...previous].flatMap(([name, digest]) => current.images.has(name) && current.images.get(name) !== digest ? [name] : []).sort();
  return { code: CURRENT_PARTS_PUBLICATION_CHANGED, path: 'current.parts',
    message: `current.parts: Part images differ from the signed Parts publication ${baseline.publicationId}. Added (${added.length}): ${JSON.stringify(added)}. Removed (${removed.length}): ${JSON.stringify(removed)}. Changed pixels (${changed.length}): ${JSON.stringify(changed)}. ${guidance}` };
}

function laterPartsDisplayCoversRig(
  dir: string, project: JsonObject, parts: JsonObject, prior: RetainedPartsComparison,
  assembled: FileBinding, built: FileBinding, consumed: Map<string, string>, now?: number,
): PartsPublication[] {
  if (built.sha256 !== assembled.sha256) return [];
  const { reviewed, served } = prior;
  let previous: AcknowledgedPublication | null = null;
  try { if (reviewed) previous = readAcknowledgedPublication(dir, reviewed.jobId, reviewed.publicationId); }
  catch { /* A malformed acknowledgment cannot establish generation order. */ }
  const available = [...currentPartsPublications(dir, project), ...relayedPartsPublications(project, parts, now)];
  return available.flatMap(receipt => {
    const display = receipt.partsDisplay;
    if (!display || receipt.publicationId === reviewed?.publicationId || !isDeepStrictEqual(display.parts.manifest, assembled)
      || !isDeepStrictEqual(displayedPartImages(display.parts), consumed)) return [];
    const publication: PartsPublication = { ...receipt, partsDisplay: display };
    // Generations order one job. Across jobs, require a fresh publication.
    // A legacy acknowledgment can recover its display from the publication
    // commit, but carries no clock that can order it against the new display.
    const freshAt = Date.parse(display.publishedAt ?? display.beforePublishAt ?? '');
    const later = reviewed
      ? freshAt >= Date.parse(reviewed.at) && (receipt.jobId !== reviewed.jobId || !previous || receipt.generation > previous.generation)
      : !served || (receipt.jobId === served.jobId ? receipt.generation > served.generation
        : Number.isFinite(freshAt) && (!served.partsDisplay || freshAt >= Date.parse(served.partsDisplay.publishedAt ?? served.partsDisplay.observedAt)));
    return later ? [publication] : [];
  }).sort((a, b) => Date.parse(partsPublicationTime(b)) - Date.parse(partsPublicationTime(a)));
}

function reviewedPartImages(
  dir: string, project: JsonObject, parts: JsonObject, manifest: PartsFile, assembled: FileBinding, built: FileBinding, run: JsonObject,
  prior: RetainedPartsComparison | undefined,
  rigFile: (relative: string) => FileBinding | undefined, info?: CurrentFindingInfo,
): Finding | undefined {
  const folder = posix.dirname(built.path);
  const split = run.spec === 'rig-run/1';
  const consumedFile = (relative: string): FileBinding | undefined => {
    const path = posix.join(folder, relative);
    const binding = split ? currentFileBinding(project, 'parts', path) : rigFile(relative);
    if (binding && (split || producerOutputMatches(run, relative, binding.sha256))
      && readBoundFileBytes(dir, binding.path, binding.sha256)) return binding;
  };
  const consumed = boundPartImages(manifest, consumedFile);
  if (!consumed) return;
  // A comment on the matching new display does not replace the relayed words.
  if (prior?.reviewed && isDeepStrictEqual(prior.images, consumed)) {
    const earlier = reviewedPartsAct(project, PARTS_MANIFEST, act => {
      const images = act.source.parts && displayedPartImages(act.source.parts);
      return !!images && !isDeepStrictEqual(images, consumed);
    });
    const earlierParts = earlier?.source.parts;
    const earlierImages = earlierParts && displayedPartImages(earlierParts);
    if (earlier && earlierParts && earlierImages) {
      prior = { reviewed: earlier, images: earlierImages, manifestSha: earlierParts.manifest.sha256 };
    }
  }
  if (!prior?.reviewed || isDeepStrictEqual(prior.images, consumed)) {
    const served = servedPartsComparison(dir, consumed);
    if (served && (!prior || !isDeepStrictEqual(served.images, consumed))) prior = served;
  }
  if (!prior) return;
  const { reviewed, served, images: shown, manifestSha } = prior;
  const { added, removed } = membershipDiff([...shown.keys()], [...consumed.keys()]);
  const changed = [...shown].flatMap(([name, digest]) => consumed.has(name) && consumed.get(name) !== digest ? [name] : []).sort();
  const reference = reviewed ? 'the older retained Parts display'
    : served ? `the retained Parts publication ${served.publicationId}` : 'the recorded current Parts assembly';
  const hashes = `${reviewed ? 'the owner saw' : `${reference} binds`} Parts manifest ${manifestSha} and the recorded rig consumed ${built.sha256}.`;
  const legacyClearance = !!reviewed && built.sha256 === assembled.sha256
    && laterAcknowledgedPartsDisplay(dir, reviewed.jobId, reviewed.publicationId, project);
  if (added.length || removed.length || changed.length) {
    const changes = `Added (${added.length}): ${JSON.stringify(added)}. Removed (${removed.length}): ${JSON.stringify(removed)}. Changed pixels (${changed.length}): ${JSON.stringify(changed)}.`;
    const publications = laterPartsDisplayCoversRig(dir, project, parts, prior, assembled, built, consumed, info?.now);
    const cleared = publications.find(receipt => publicationRelayed(project, parts, receipt, info?.now));
    if (cleared) {
      info?.onPartsDisplayNotice?.({ code: RIG_PARTS_MEMBERSHIP_REPUBLISHED, path: 'current.rig',
        message: `current.rig: Review acknowledged current.parts publication ${cleared.publicationId} and the owner words are bound to it. Compared with ${reference}, the rig's bound Parts images differ. ${changes}` });
      return;
    }
    const publication = publications[0];
    const canPublish = built.sha256 === assembled.sha256 && [...consumed].every(([name, digest]) => {
      const leaf = name.startsWith('alternate:') ? name.slice('alternate:'.length) : name;
      const path = `${posix.dirname(assembled.path)}/parts/${leaf}.png`;
      const file = currentFileBinding(project, 'parts', path);
      return file?.sha256 === digest && !!readBoundFileBytes(dir, path, digest);
    });
    const agentOnly = !publication && !reviewed && !served && !partsShownToOwner(dir, project);
    const guidance = publication ? partsPublicationRelayRemedy(publication)
      : agentOnly ? RIG_PARTS_MEMBERSHIP_AGENT_REMEDY : RIG_PARTS_MEMBERSHIP_REMEDY;
    const count = reviewed ? `Reviewed ${shown.size} parts` : served ? `Published ${shown.size} parts` : `Recorded current Parts has ${shown.size} parts`;
    const finding: Finding = {
      code: RIG_PARTS_MEMBERSHIP_CHANGED, path: 'current.rig',
      message: `current.rig: ${hashes} ${count}; the rig consumed ${consumed.size}. ${changes} ${guidance}`,
    };
    if (info) info.partsMembership = { finding, canPublish, publication, ...(agentOnly ? { agentOnly } : {}) };
    return finding;
  }
  if (legacyClearance || manifestSha === built.sha256) return;
  const files = new Set([built.path]);
  for (const [relative, digest] of retainedPartsInputs(dir, project, manifestSha) ?? []) {
    const now = consumedFile(relative);
    if (now && now.sha256 !== digest) files.add(now.path);
  }
  return {
    code: RIG_PARTS_MANIFEST_REBUILT, path: 'current.rig',
    message: `current.rig: ${hashes} Part names and image hashes match. Recorded files with changed hashes: ${JSON.stringify([...files].sort())}. Show the rebuilt Parts with rig-create job open --current parts to refresh the displayed manifest.`,
  };
}

function partsPublicationRelayRemedy(publication: PartsPublication): string {
  return `Review acknowledged publication ${publication.publicationId}. Run rig-create structure-snapshot, then relay the owner's words with rig-create signoff parts-review --parts-publication ${publication.publicationId}. Use words spoken at or after ${partsPublicationTime(publication)}.`;
}

/**
 * Any recorded evidence that the owner was shown Parts: a publication in the job store,
 * a signoff in project.json bound to a Parts publication, or a reviewed Parts act.
 */
function partsShownToOwner(dir: string, project: JsonObject): boolean {
  return retainedPartsPublications(dir).length > 0
    || asArray(project.signoffs).some(row => isObject(row) && row.parts_publication !== undefined)
    || reviewedPartsAct(project, PARTS_MANIFEST) !== undefined;
}

const RIG_PARTS_MEMBERSHIP_AGENT_REMEDY = 'No Parts publication exists, so the agent repairs this without owner words: record the Parts the rig was built from with rig-create record parts, or rebuild the rig from the recorded Parts and record it with rig-create record rig.';

const RIG_PARTS_MEMBERSHIP_REMEDY = "To keep the earlier Parts, rebuild from that set. To use changed Parts, verify the rig's bound images, record matching Parts, publish with rig-create job open --current parts, run rig-create structure-snapshot, then relay the owner's words with rig-create signoff parts-review --parts-publication before recording or advancing.";

function splitRigConsumesParts(dir: string, parts: JsonObject, rig: JsonObject | undefined, run: JsonObject, rigRoot: string, model?: FileBinding): boolean {
  const input = run.parts_input;
  if (!model || !producerOutputMatches(run, 'rig.json', model.sha256) || !readBoundFileBytes(dir, model.path, model.sha256)
    || !isObject(input) || typeof input.path !== 'string' || posix.join(rigRoot, input.path) !== outputRoot('parts') + '/rig'
    || (rig && !asArray(rig.built_from).some(row => isObject(row) && row.path === outputRoot('parts') && row.sha256 === parts.files_sha256))) return false;
  if (currentHash(dir, outputRoot('parts')) !== parts.files_sha256) return false;
  try {
    const digest = withExternalCheckRead(() => partsReplacementApi().replacementTreeDigest(join(dir, outputRoot('parts'), 'rig')));
    return digest === input.sha256;
  } catch { return false; }
}

function rigPartsMembershipWarning(
  dir: string, project: JsonObject, rigNode: JsonObject | undefined, parts: JsonObject, run: JsonObject,
  info?: CurrentFindingInfo, rigRoot = outputRoot('rig'),
): Finding | undefined {
  const split = run.spec === 'rig-run/1';
  const reviewed = reviewedPartsAct(project, PARTS_MANIFEST);
  const baseline = assembledPartsBinding(dir, parts);
  if (!baseline) return;
  const rigFile = (relative: string): FileBinding | undefined => {
    if (rigNode) return currentRigFileBinding(project, relative);
    const row = asArray(run.outputs).filter(isObject).find(file => file.path === relative);
    if (hex64(row?.sha256)) return { path: `${rigRoot}/${relative}`, sha256: row.sha256 };
  };
  const built = split
    ? (splitRigConsumesParts(dir, parts, rigNode, run, rigRoot, rigFile('rig.json')) ? baseline : undefined)
    : rigFile('parts.json');
  if (!built) return;
  if (!split) {
    const rig = rigFile('rig/rig.json');
    if (run.spec !== 'rig-run/3' || !rig || !producerOutputMatches(run, 'parts.json', built.sha256)
      || !producerOutputMatches(run, 'rig/rig.json', rig.sha256) || !readBoundFileBytes(dir, rig.path, rig.sha256)) return;
  }
  const shown = reviewed?.source.parts && displayedPartImages(reviewed.source.parts);
  // Only the combined build supplies its own Parts set for the independent assembly comparison.
  const prior = reviewed?.source.parts && shown
    ? { reviewed, manifestSha: reviewed.source.parts.manifest.sha256, images: shown }
    : split || reviewed ? undefined : assembledPartComparison(dir, project, baseline);
  const manifest = boundPartsManifest(dir, built);
  const comparisonFinding = manifest && reviewedPartImages(dir, project, parts, manifest, baseline, built, run, prior, rigFile, info);
  if (comparisonFinding || split || reviewed) return comparisonFinding;
  if (baseline.sha256 === built.sha256) return;
  const before = boundPartsManifest(dir, baseline)?.parts.map(part => part.name);
  const after = boundPartsManifest(dir, built)?.parts.map(part => part.name);
  if (!before || !after) return;
  const { added, removed } = membershipDiff(before, after);
  if (added.length === 0 && removed.length === 0) return;
  const agentOnly = !partsShownToOwner(dir, project);
  const finding: Finding = {
    code: RIG_PARTS_MEMBERSHIP_CHANGED,
    path: 'current.rig',
    message: `current.rig: recorded current.parts declares ${before.length} parts and the combined rig build declares ${after.length} parts. Added (${added.length}): ${JSON.stringify(added)}. Removed (${removed.length}): ${JSON.stringify(removed)}. Changed pixels: unavailable because the bound part image inventories cannot be compared. ${agentOnly ? RIG_PARTS_MEMBERSHIP_AGENT_REMEDY : RIG_PARTS_MEMBERSHIP_REMEDY}`,
  };
  if (info) info.partsMembership = { finding, canPublish: false, imageEvidenceUnavailable: true, ...(agentOnly ? { agentOnly } : {}) };
  return finding;
}

/** Classify wrapper coverage on an already validated build receipt. */
export function rigBuildWrapperPngCoverage(
  run: JsonObject, receiptPath: string, recordedAt: string,
): { finding: Finding; refusal: boolean } | undefined {
  if (run.spec !== 'rig-run/3' || run.command !== 'build' || Object.hasOwn(run, 'wrapper_pngs')) return;
  const wrappers = asArray(run.inputs).filter(isObject).filter(input =>
    /^(?:alt\[\d+\]\.)?(?:full|head)$/.test(String(input.role)) && posix.basename(String(input.path)) === 'layers.json');
  if (wrappers.length === 0) return;
  const names = wrappers.map(input => `${input.role} ${input.path}`).join(', ');
  const refusal = !(Date.parse(recordedAt) < Date.parse(RIG_BUILD_WRAPPER_PNGS_SINCE));
  const path = 'current.rig.run';
  const guidance = refusal
    ? `Rigs recorded from ${RIG_BUILD_WRAPPER_PNGS_SINCE} require the leaf PNG inventory.`
    : 'rig-create next can offer optional replay with a complete rig-run/3 recipe, matching manifest bindings, and a Parts producer that stamps the leaf PNGs. The old receipt cannot attest the historical leaf bytes.';
  return { refusal, finding: { code: 'RIG_BUILD_WRAPPER_PNGS_UNBOUND', path,
    message: `${path}: ${receiptPath} binds wrapper manifests (${names}) without producer hashes for their leaf PNGs. Rebuild with a rig-parts version that reports wrapper_pngs, then run rig-create record rig. ${guidance}` } };
}

/** Inspect the checked staging tree for next without installing it or writing a record. */
export function stagedRigPartsMembership(dir: string, project: JsonObject, now: number): RigPartsMembership | undefined {
  const parts = isObject(project.current) ? project.current.parts : undefined;
  if (!isObject(parts) || currentShapeFindings('parts', parts, project).length) return;
  const root = `${outputRoot('rig')}.next`;
  const split = existsSync(join(dir, root, RUN_RECORD_NAME));
  const combined = existsSync(join(dir, root, 'build-run.json'));
  if (split === combined) return;
  const path = `${root}/${split ? RUN_RECORD_NAME : 'build-run.json'}`;
  const file = regularProjectFile(dir, path);
  if (!file) return;
  try {
    const { record } = validateRunRecord(readFileSync(file), path, { specs: split ? ['rig-run/1'] : ['rig-run/3'] });
    if (record.command !== (split ? 'rig' : 'build')) return;
    const info: CurrentFindingInfo = { now };
    rigPartsMembershipWarning(dir, project, undefined, parts, record, info, root);
    return info.partsMembership;
  } catch { return undefined; }
}

function rigInputCoverageWarnings(
  dir: string, project: JsonObject, rig: JsonObject, parts: JsonObject | undefined, warnings: Finding[], refusals: Finding[],
  info?: CurrentFindingInfo,
): void {
  if (rig.adopted !== undefined || !isObject(rig.run)) return;
  const { path: runPath, sha256: runDigest } = rig.run;
  const primary = currentRigRun(dir, project);
  const run = primary?.record;
  const membership = parts && run && rigPartsMembershipWarning(dir, project, rig, parts, run, info);
  if (membership) warnings.push(membership);
  const at = 'current.rig.run';
  if (primary && run?.spec === 'rig-run/1' && !Object.hasOwn(run, 'parts_input')
    && !asArray(rig.built_from).some(entry => isObject(entry) && entry.path === outputRoot('parts'))) {
    const checkParts = retainedCheckPartsArg(dir, rig) ?? '';
    warnings.push({ code: 'RIG_PARTS_INPUT_UNSTAMPED', path: at,
      message: `${at}: ${primary.path} lacks the rig producer's parts_input stamp.${checkParts} Run rig-parts rig with input stamping and rig-parts check against the same recorded set at outputs/parts/rig, then run rig-create record rig. rig-create next can offer optional replay only with check argv and a digest for the canonical Parts set, the exact rig config, and bound input arguments. An external Parts path or missing Parts digest requires the operator to verify the intended Parts set.` });
  }

  const rebuild = isObject(rig.rebuild) ? rig.rebuild : undefined;
  const recordedBuild = !primary && runPath === 'outputs/rig/build-run.json' && rebuild?.recorded === true
    ? asArray(rebuild.runs).filter(isObject).find(entry => entry.path === runPath && entry.sha256 === runDigest
      && entry.spec === 'rig-run/2' && asArray(entry.argv)[0] === 'build')
    : undefined;
  const legacyBuild = run?.spec === 'rig-run/2' ? run : recordedBuild;
  if (legacyBuild) {
    const args = retainedPathArgs(legacyBuild.argv, ['--config', '--source', '--full', '--head', '--alt', '--requirements', '--environment', '--wind-band']);
    const evidence = recordedBuild ? 'current.rig.rebuild records' : 'the bound receipt is';
    const inputs = args.length ? ` Retained build argv names ${args.join(', ')} (relative to the build output directory).` : '';
    warnings.push({ code: 'RIG_BUILD_INPUTS_UNATTESTED', path: at,
      message: `${at}: ${evidence} a rig-run/2 build at ${runPath} without producer input hashes.${inputs} Run rig-parts build with a version that emits rig-run/3 inputs, then run rig-create record rig. Historical payload equality after rebuilding is unverified. rig-create next can offer optional build and record moves from the complete bound original receipt and literal current inputs. If evidence is missing, recover the recipe and verify the inputs before rebuilding.` });
  }

  const coverage = primary && rigBuildWrapperPngCoverage(primary.record, primary.path, String(rig.at));
  if (coverage) (coverage.refusal ? refusals : warnings).push(coverage.finding);

  if (isObject(run?.config) && hex64(run.config.sha256)) {
    const matches = rigConfigMatches(rig, run.config.sha256);
    if (matches.length > 1) {
      const path = 'current.rig.built_from';
      const rows = matches.map(match => `[${match.index}] ${match.path}`).join(', ');
      warnings.push({ code: 'CURRENT_RIG_CONFIG_AMBIGUOUS', path,
        message: `${path}: rows ${rows} share the bound rig run's config SHA-256, so Review publishes the rig without chest landmark seeds. Rebuild and run rig-create record rig with a uniquely identifiable producer config binding to publish the seeds. For a split rig, rig-create next can offer optional rig/check/record replay when the tied rows repeat the exact same path and the rest of the recipe is verified. Distinct tied paths require the operator to identify the producer config. After disambiguation, a separate OUTPUT_STALE finding can offer a replay command.` });
    }
  }
}

/**
 * Identify the `current.parts.built_from` entry that `record parts` bound from `--config`:
 * `record parts` verifies `sha256(config) === run.config.sha256` before sorting `built_from`,
 * and disambiguates any hash tie by excluding the assemble `run.inputs[]` paths.
 */
export function partsConfigPath(dir: string, node: JsonObject): string | undefined {
  const run = currentPartsRun(dir, node)?.record;
  if (!isObject(run?.config) || typeof run.config.sha256 !== 'string') return undefined;
  const configSha = run.config.sha256;
  const matches = asArray(node.built_from)
    .filter((entry): entry is JsonObject => isObject(entry) && entry.sha256 === configSha && typeof entry.path === 'string');
  if (matches.length === 1) return String(matches[0]!.path);
  if (matches.length === 0 || !Array.isArray(run.inputs)) return undefined;
  const inputPaths = new Set<string>();
  for (const input of run.inputs) {
    if (!isObject(input) || typeof input.path !== 'string') continue;
    const raw = posix.normalize(input.path);
    inputPaths.add(raw);
    if (input.role === 'full' || input.role === 'head') {
      inputPaths.add(raw === '.' ? 'layers.json' : `${raw}/layers.json`);
    }
  }
  const nonInputs = matches.filter(entry => !inputPaths.has(String(entry.path)));
  return nonInputs.length === 1 ? String(nonInputs[0]!.path) : undefined;
}

/** The recorded parts.json's assembly reading; undefined (whole-file hash) unless its bytes match the `files[]` entry recorded for it. */
export function partsAssemblyManifest(dir: string, node: JsonObject): AssemblyManifest | undefined {
  try {
    const file = regularProjectFile(dir, PARTS_MANIFEST);
    if (!file) return undefined;
    const bytes = readFileSync(file);
    if (sha256(bytes) !== currentPartsManifestHash(node)) return undefined;
    const parsed = JSON.parse(bytes.toString('utf8')) as Json;
    if (!isObject(parsed) || parsed.assembly_config === undefined) return undefined;
    return parsed as unknown as AssemblyManifest;
  } catch { return undefined; }
}

function partsConfigStaleWhy(dir: string, binding: JsonObject, manifest: AssemblyManifest | undefined): string | undefined {
  // Legacy parts.json has no assembly_config, where assemblyConfigChanges returns []; keep whole-file sha256 there.
  if (manifest === undefined) return hashStaleWhy(dir, binding);
  const path = String(binding.path);
  const file = regularProjectFile(dir, path);
  if (!file) return `${path} is missing`;
  try { readFileSync(file); } catch { return `${path} is missing`; }
  try {
    const changes = withExternalCheckRead(() => assemblyConfigChanges(file, manifest));
    return changes.length === 0 ? undefined : `${path} assembly config changed (${changes.join(', ')})`;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return `${path} is unreadable (${detail})`;
  }
}

/** Whether the proposed rig config preserves the producer-stamped assembly settings. */
export function matchesCurrentPartsAssembly(dir: string, node: JsonObject, config: string): boolean {
  const manifest = partsAssemblyManifest(dir, node);
  return manifest !== undefined && partsConfigStaleWhy(dir, { path: config }, manifest) === undefined;
}

/** The legacy rig dependency of a shape-checked adopted motion or direction entry. */
function requiredAdoptedRigVersion(project: JsonObject, kind: CurrentKind, node: JsonObject): number | undefined {
  const version = isObject(node.adopted) ? node.adopted.version : undefined;
  if (typeof version !== 'number') return undefined;
  if (kind === 'motion') return version;
  if (kind !== 'direction') return undefined;
  const post = asArray(project.versions).filter(isObject).find(row => row.n === version && row.kind === 'post');
  const rigVersion = post?.rig_version;
  if (typeof rigVersion === 'number' && Number.isInteger(rigVersion)) return rigVersion;
}

/** Paths through adopted outputs keep their literal location, even if a later writer replaces the current node. */
function numberedUpstream(path: string): { kind: 'rig' | 'motion'; relative: string } | undefined {
  const motion = /^outputs\/v[1-9]\d*\/idle(?:\/(.+))?$/.exec(path);
  if (motion) return { kind: 'motion', relative: motion[1] ?? '' };
  const rig = /^outputs\/v[1-9]\d*\/out\/((?:rig|check)\/.+)$/.exec(path);
  if (rig) return { kind: 'rig', relative: rig[1]! };
}

function numberedInputStaleWhy(path: string, binding: JsonObject, nodes: Map<CurrentKind, JsonObject>): string | undefined {
  const upstream = numberedUpstream(path);
  const node = upstream && nodes.get(upstream.kind);
  if (!upstream || !node) return undefined;
  const version = adoptedVersion(node);
  const root = version === undefined ? outputRoot(upstream.kind)
    : upstream.kind === 'motion' ? legacyMotionRoot(version) : `outputs/v${version}/out`;
  const files = asArray(node.files) as FileBinding[];
  const hash = upstream.relative ? files.find(file => file.path === `${root}/${upstream.relative}`)?.sha256 : motionSetHash(files, root);
  if (hash !== binding.sha256) return `${path} differs from the active current.${upstream.kind} binding`;
}

export interface CurrentFindingInfo {
  motionProvenance?: JsonObject;
  now?: number;
  partsMembership?: RigPartsMembership;
  onPartsDisplayNotice?: (finding: Finding) => void;
}

/** The shape checker ensures the report's hash is also sealed in files[]. */
function currentDirectionOutputFinding(dir: string, direction: JsonObject): Finding | undefined {
  const report = isObject(direction.report) ? direction.report : undefined;
  for (const [index, file] of (direction.files as JsonObject[]).entries()) {
    const filename = String(file.path);
    if (readBoundFileBytes(dir, filename, file.sha256)) continue;
    const path = filename === report?.path ? 'current.direction.report' : `current.direction.files[${index}]`;
    // A clone without outputs/ recovers by copying the bound files, as for the other bound-file findings.
    return withProjectRestore(DIRECTION_OUTPUT_INTEGRITY, path, `${filename} is missing, unreadable, or differs from the recorded SHA-256`,
      'Otherwise restore the recorded file, or compose and run rig-create record direction again.');
  }
}

/**
 * Check `current` shape, recorded rig and direction files, and stale inputs (`OUTPUT_STALE`).
 * A record without `current` (an old-process project) gets nothing from here.
 */
export function currentFindings(dir: string, project: JsonObject, warnings: Finding[], info?: CurrentFindingInfo): Finding[] {
  if (project.current === undefined) return [];
  if (!isObject(project.current)) return [malformed('current', 'expected an object of current outputs by kind')];
  const { policy, finding: policyProblem } = readMotionLoopSeamPolicy(dir);
  const refusals: Finding[] = policyProblem ? [policyProblem] : [];
  const nodes = new Map<CurrentKind, JsonObject>();
  for (const [key, node] of Object.entries(project.current)) {
    if (!(CURRENT_KINDS as readonly string[]).includes(key)) { refusals.push(malformed(`current.${key}`, `unknown kind; the kinds are ${CURRENT_KINDS.join(', ')}`)); continue; }
    const shape = currentShapeFindings(key as CurrentKind, node, project);
    refusals.push(...shape);
    if (!shape.length) {
      nodes.set(key as CurrentKind, node as JsonObject);
      if (key === 'parts' && isObject(node) && isObject(node.replacement) && isObject(node.run)) {
        const binding = node.run;
        const path = String(binding.path);
        if (!regularProjectFile(dir, path) || currentHash(dir, path) !== binding.sha256) {
          refusals.push({ code: 'RECORD_REPLACEMENT_INVALID', path: 'current.parts.run',
            message: `current.parts.run: ${path} is missing or differs from the bound receipt SHA-256. Restore the exact Parts replacement receipt` });
        }
      }
    }
  }
  const motion = nodes.get('motion');
  if (motion && (info || Object.hasOwn(motion, 'provenance'))) {
    const provenance = verifiedLegacyMotionProvenance(dir, project);
    if (provenance) {
      if (info) info.motionProvenance = provenance;
    } else if (Object.hasOwn(motion, 'provenance')) {
      refusals.push(invalidMotionProvenance('the retained model, frames sidecar or complete adopted motion inventory could not be verified'));
    }
  }
  if (motion && motion.adopted === undefined) {
    const inventory = new Map(asArray(motion.files).filter(isObject).map(file => [String(file.path), String(file.sha256)]));
    const root = outputRoot('motion');
    for (const finding of motionLoopSeamFindings(dir, policy, inventory, root, root)) {
      const needsJudgment = finding.code === 'MOTION_LOOP_SEAM_MISSING' || finding.code === 'MOTION_LOOP_SEAM_UNJUDGED';
      const historicOrUndeclared = policy === undefined || Date.parse(String(motion.at)) < Date.parse(LOOP_SEAM_REPORT_SINCE);
      (needsJudgment && historicOrUndeclared ? warnings : refusals).push(finding);
    }
  }
  const direction = nodes.get('direction');
  if (direction && (project.stage === 'direction' || project.stage === 'accepted')) {
    const finding = currentDirectionOutputFinding(dir, direction);
    if (finding) {
      const historic = Date.parse(String(direction.at)) < Date.parse(DIRECTION_OUTPUT_INTEGRITY_SINCE);
      (historic ? warnings : refusals).push(finding);
    }
  }
  if (policy && direction && direction.adopted === undefined) {
    const inventory = new Map(asArray(direction.files).filter(isObject).map(file => [String(file.path), String(file.sha256)]));
    const root = outputRoot('direction');
    for (const finding of directionLoopSeamFindings(dir, policy, inventory, root, direction.report)) {
      const needsJudgment = finding.code === 'DIRECTION_LOOP_SEAM_MISSING' || finding.code === 'DIRECTION_LOOP_SEAM_UNJUDGED';
      const historic = Date.parse(String(direction.at)) < Date.parse(LOOP_SEAM_REPORT_SINCE);
      (needsJudgment && historic ? warnings : refusals).push(finding);
    }
  }
  const rig = nodes.get('rig');
  if (rig) {
    const finding = rigKeypointsReceiptFinding(dir, rig, () => currentRigConfigBinding(dir, project));
    if (finding) refusals.push(finding);
  }
  if (motion) {
    const at = Date.parse(String(motion.at));
    const findingsForDate = at < Date.parse(MOTION_PLAN_FACTS_SINCE) ? warnings : refusals;
    const { facts, finding } = recordedMotionPlanFacts(project, motion);
    if (finding) findingsForDate.push(finding);
    if (facts) {
      const version = adoptedVersion(motion);
      const path = version === undefined ? CURRENT_MOTION_FRAMES : `${legacyMotionRoot(version)}/frames.json`;
      const frames = currentFileBinding(project, 'motion', path);
      const period = facts.idle_period_seconds && sourceIdlePeriodBinding(project);
      // Prefer the stored edge when a replacement rig shares the previous path.
      const recordedPeriod = period && asArray(motion.built_from).find(file => isObject(file) && file.path === period.path);
      const comparePeriod = isObject(recordedPeriod) ? recordedPeriod.sha256 === period?.sha256
        : !rig || Date.parse(String(rig.at)) <= at;
      const { findings } = compareMotionPlanFacts(dir, project, facts, { path, sha256: frames?.sha256 }, comparePeriod);
      findingsForDate.push(...findings);
    }
  }
  for (const kind of ['rig', 'direction'] as const) {
    if (!nodes.has(kind)) continue;
    const { finding } = currentVisibleSway(dir, project, kind);
    if (finding) refusals.push(finding);
  }
  const parts = nodes.get('parts');
  if (parts) {
    const version = adoptedVersion(parts);
    const imageDirs = version === undefined ? [`${outputRoot('parts')}/rig/parts`]
      : [`outputs/v${version}/out/parts`, `outputs/v${version}/plate-assemble/rig/parts`];
    for (const [index, file] of (parts.files as JsonObject[]).entries()) {
      const filename = String(file.path);
      if (posix.extname(filename) !== '.png' || !imageDirs.includes(posix.dirname(filename))) continue;
      const digest = regularProjectFile(dir, filename) && currentHash(dir, filename);
      if (digest === undefined || digest === file.sha256) continue;
      refusals.push(withProjectRestore(CURRENT_PART_IMAGE_CHANGED, `current.parts.files[${index}]`,
        `${filename} differs from the recorded part image SHA-256 (recorded ${String(file.sha256)}, found ${digest})`,
        `Restore the exact ${filename} from the recording, or run rig-create next to see the verified Git restore command when available.`));
    }
    const publicationChange = currentPartsPublicationFinding(dir, project, parts, info?.now);
    const historical = Date.parse(String(parts.at)) < Date.parse(CURRENT_PARTS_PUBLICATION_SINCE);
    if (publicationChange) (historical ? warnings : refusals).push(publicationChange);
  }
  const partsChain = parts && partsReplacementChain(parts);
  const partsRoot = partsChain?.[0];
  const replacedParts = partsChain !== undefined && partsChain.length > 1;
  const partsInputs = replacedParts ? partsUpstreamBindings(partsChain) : asArray(parts?.built_from);
  const partsConfig = parts && (isObject(parts.replacement) && isObject(parts.replacement.assembly_config)
    ? parts.replacement.assembly_config.path : partsConfigPath(dir, parts));
  const assembly = parts && typeof partsConfig === 'string' ? partsAssemblyManifest(dir, parts) : undefined;
  const inputsOf = (kind: CurrentKind) => (kind === 'parts' ? partsInputs : asArray(nodes.get(kind)?.built_from)).filter(isObject);
  const wrapperWarning = partsRoot && partsWrapperPngWarning(dir, partsRoot, replacedParts);
  if (wrapperWarning) warnings.push(wrapperWarning);
  if (rig) {
    rigInputCoverageWarnings(dir, project, rig, parts, warnings, refusals, info);
    const changed = (rig.files as JsonObject[]).find(file => {
      try {
        const bytes = readFileSync(literalFile(dir, String(file.path)));
        return bytes.length !== file.bytes || sha256(bytes) !== file.sha256;
      } catch { return true; }
    });
    if (changed) {
      const findings = Date.parse(String(rig.at)) < Date.parse(CURRENT_RIG_FILES_SINCE) ? warnings : refusals;
      findings.push(withProjectRestore(CURRENT_RIG_FILES_CHANGED, 'current.rig.files', `${String(changed.path)} is missing or differs from the record`,
        'Otherwise restore the recorded file, or rebuild and run rig-create record rig.'));
    }
  }
  if (motion && motion.adopted === undefined && motion.run === undefined
    && isObject(motion.rebuild) && motion.rebuild.recorded === false) {
    const path = 'current.motion.run';
    warnings.push({ code: 'MOTION_RENDER_INPUTS_UNATTESTED', path,
      message: `${path}: no bound render-run.json attests the render inputs. Run rigc render from the recorded rig with a Core version that emits a rigc-run/2 receipt, then run rig-create record motion. rig-create next can offer an optional record move from an independently staged render and receipt that verify against the retained output and recorded rig. Missing original render argv cannot be reconstructed.` });
  }
  for (const [kind, node] of nodes) {
    const version = adoptedVersion(kind === 'parts' && partsRoot ? partsRoot : node);
    if (version === undefined) continue;
    const path = `current.${kind}`;
    const adoptedRoot = kind === 'parts' && replacedParts;
    const source = adoptedRoot ? 'the retained Parts replacement root' : 'this output';
    const remedy = adoptedRoot
      ? 'Assemble and check fresh Parts, run rig-create record parts --from <dir>, then reapply any needed replacements in order.'
      : `Produce from verified inputs and run rig-create record ${kind} --from <dir>.`;
    let nextGuidance = 'Supply the producer recipe and verified inputs before rebuilding and recording.';
    if (kind === 'motion' || (kind === 'parts' && !adoptedRoot)) {
      nextGuidance = 'rig-create next can offer an optional record move from a verified producer stage that preserves the retained payload files.';
    } else if (adoptedRoot) {
      nextGuidance = 'Replay requires the replacement recipes and a verified new Parts basis.';
    }
    warnings.push({ code: 'ADOPTED_OUTPUT_INPUTS_UNBOUND', path,
      message: `${path}: ${source} is adopted from the numbered v${version} output inventory with limited input provenance. ${remedy} A producer rebuild is not guaranteed to be byte-identical.${kind === 'parts' ? ' Fresh Parts inventories can differ, as observed in adopted Parts reassembly and replacement replay.' : ''} ${nextGuidance}` });
  }
  const rigVersion = isObject(rig?.adopted) ? rig.adopted.version : undefined;
  const adoptedRigDependents = new Set<CurrentKind>();
  // Direct staleness: a replaced rig basis or a changed built_from input.
  const changed = new Map<CurrentKind, string>();
  for (const [kind, node] of nodes) {
    if (supersededByPartsReplacement(nodes.get('parts'), kind, node)) {
      changed.set(kind, 'the recorded Parts replacement superseded this output');
      continue;
    }
    // Partial adoption can leave current.rig absent.
    const requiredRig = rig && requiredAdoptedRigVersion(project, kind, node);
    if (requiredRig !== undefined) {
      if (rigVersion !== requiredRig) {
        const replacement = rigVersion === undefined ? 'canonical' : `adopted from v${String(rigVersion)}`;
        changed.set(kind, `requires upstream rig v${requiredRig} (current.rig is ${replacement})`);
        continue;
      }
      adoptedRigDependents.add(kind);
    }
    for (const binding of inputsOf(kind)) {
      const path = String(binding.path);
      const why = kind === 'parts' && path === partsConfig
        ? partsConfigStaleWhy(dir, binding, assembly)
        : hashStaleWhy(dir, binding) ?? numberedInputStaleWhy(path, binding, nodes);
      if (why !== undefined) {
        changed.set(kind, why);
        break;
      }
    }
  }
  // Transitive staleness: a bound output path or matching adopted rig is stale upstream.
  const upstreamOf = (kind: CurrentKind) => [
    ...inputsOf(kind).map(({ path }) => upstreamKind(String(path)) ?? numberedUpstream(String(path))?.kind),
    ...(adoptedRigDependents.has(kind) ? ['rig' as const] : []),
  ];
  const stale = new Map(changed);
  for (let grew = true; grew;) {
    grew = false;
    for (const kind of nodes.keys()) {
      if (stale.has(kind)) continue;
      const upstream = upstreamOf(kind).find(up => up !== undefined && stale.has(up));
      if (upstream) { stale.set(kind, `upstream ${upstream} is stale`); grew = true; }
    }
  }
  for (const [kind, node] of nodes) {
    if (!isObject(node.rebuild) || node.rebuild.recorded !== false) continue;
    const path = `current.${kind}.rebuild`;
    warnings.push({ code: 'REBUILD_ARGS_UNRECORDED', path,
      message: `${path}: ${String(node.rebuild.note)}; get the unrecorded rebuild arguments from the operator before rebuilding ${outputRoot(kind)}` });
  }
  for (const kind of CURRENT_KINDS) {
    const why = stale.get(kind);
    if (why === undefined) continue;
    warnings.push({ code: 'OUTPUT_STALE', path: `current.${kind}`,
      message: `current.${kind}: stale, ${why}; rebuild it upstream-first and record it with rig-create record ${kind}` });
  }
  // A digest mismatch is evidence of an edit only at the recorded path.
  const editedConfigs = new Set<string>();
  const partsConfigBinding = inputsOf('parts').find(binding => binding.path === partsConfig);
  for (const binding of [partsConfigBinding, rig && currentRigConfigBinding(dir, project)]) {
    if (!binding || typeof binding.path !== 'string' || !regularProjectFile(dir, binding.path)) continue;
    const digest = currentHash(dir, binding.path);
    if (digest !== undefined && digest !== binding.sha256) editedConfigs.add(binding.path);
  }
  for (const config of editedConfigs) {
    const unchangedAssembly = config === partsConfig && assembly !== undefined && !stale.has('parts');
    const usesConfig = (kind: CurrentKind, seen: Set<CurrentKind>): boolean => {
      if (seen.has(kind)) return false;
      seen.add(kind);
      const directlyBound = inputsOf(kind).some(binding => binding.path === config);
      return (directlyBound && !(kind === 'parts' && unchangedAssembly))
        || upstreamOf(kind).some(upstream => upstream !== undefined && usesConfig(upstream, seen));
    };
    for (const [kind, node] of nodes) {
      if (stale.has(kind) || node.adopted !== undefined || usesConfig(kind, new Set())) continue;
      const path = `current.${kind}`;
      const reason = kind === 'parts' && unchangedAssembly
        ? 'its producer-stamped assembly inputs are unchanged'
        : 'the edit is outside its recorded inputs';
      warnings.push({ code: OUTPUT_CONFIG_UNAFFECTED, path,
        message: `${path}: ${config} differs from its recorded SHA-256 but does not affect this output because ${reason}. Keep the recorded output for this edit.` });
    }
  }
  return refusals;
}
