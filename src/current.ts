/**
 * `current.<kind>`: one current output per kind (docs/CURRENT-DATA.md §1.3), and staleness by content hash (§2.2).
 * A node is stale when a `built_from` path now hashes differently (for `current.parts`' config edge, when Parts'
 * `assemblyConfigChanges` against `outputs/parts/rig/parts.json` is non-empty), when its adopted rig basis is replaced,
 * or when a node upstream of it is stale.
 * A producer run record is provenance, not product: an output-set hash leaves it out, and no `built_from` names it (§4.1).
 */

import {
  CURRENT_KINDS, type CurrentKind, type FileBinding, RUN_RECORD_NAME, REBUILD_RUN_SPECS,
  type RebuildRunSpec, isRunRecordFile, outputRoot, sha256, hex64, literal, builtFromNameAllowed,
  outputSetHash, treeFiles, upstreamKind, adoptedVersion, legacyMotionRoot, CURRENT_MOTION_FRAMES,
  motionSetHash, currentHash, regularProjectFile, readBoundFileBytes,
} from './current-inventory.ts';
import {
  PARTS_MANIFEST, currentPartsManifestHash, partsReplacementChain, partsUpstreamBindings,
  producerOutputMatches, boundPartsManifest, partsAssemblyManifest,
} from './current-assembly.ts';
import type { PartsFile } from '@rig-c/parts/src/parts.ts';
import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { existsSync, lstatSync, readFileSync, realpathSync, withExternalCheckRead } from './check-reads.ts';
import { asArray, isObject, type Finding, type Step } from './check-context.ts';
import { successfulBuildReportGates } from './build-report.ts';
import { literalFile } from './choices.ts';
import { LOOP_SEAM_REPORT_SINCE, motionLoopSeamFindings, readMotionLoopSeamPolicy } from './motion-loop-seam.ts';
import { compareMotionPlanFacts, recordedMotionPlanFacts, MOTION_PLAN_FACTS_SINCE } from './motion-plan.ts';
import { directionLoopSeamFindings } from './direction-loop-seam.ts';
import { compareVersions, exactVersion } from './package-upgrades.ts';
import { laterAcknowledgedPartsDisplay, retainedPartsPublications } from './job-outbox.ts';
import { retainedPartsInputs } from './parts-check.ts';
import { sourceIdlePeriodBinding } from './post-timing.ts';
import { adoptedOutputBindings, legacyMotionRegistration } from './record-adopt.ts';
import { withProjectRestore } from './project-carry.ts';
import { partsReplacementApi } from './record-replacement.ts';
import { reviewedPartsAct } from './review-act.ts';
import { currentVisibleSway } from './visible-sway.ts';
import { rigKeypointsReceiptFinding } from './rig-keypoints-receipt.ts';
import { runArgvProblem, validateRunRecord } from './run-record.ts';
import type { Json, JsonObject } from './templates.ts';
import {
  membershipDiff, type RetainedPartsComparison, type RigPartsMembership, displayedPartImages,
  servedPartsComparison, boundPartImages, publicationRelayed, currentPartsPublicationFinding,
  laterPartsDisplayCoversRig, partsPublicationRelayRemedy,
} from './current-parts-publication.ts';
import { currentStaleness } from './current-staleness.ts';

export {
  CURRENT_KINDS, type CurrentKind, isCurrentProject, hasNumberedOutputs, RUN_RECORD_NAME,
  REBUILD_RUN_SPECS, type RebuildRunSpec, isRunRecordFile, outputRoot, sha256, currentRecordHash,
  builtFromNameAllowed, outputSetHash, treeFiles, CURRENT_RIG_MODEL, CURRENT_MOTION_FRAMES,
  rigModelAtlasRelatives, currentHash, readBoundFileBytes,
} from './current-inventory.ts';
export {
  currentPartsManifestHash, supersededByPartsReplacement, partsReplacementChain, partsAssemblyManifest,
  matchesCurrentPartsAssembly,
} from './current-assembly.ts';
export {
  CURRENT_PARTS_PUBLICATION_CHANGED, type RigPartsMembership, partsPublicationTime,
  partsPublicationForSignoff,
} from './current-parts-publication.ts';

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

const malformed = (path: string, why: string): Finding => ({ code: 'CURRENT_MALFORMED', path,
  message: `${path}: ${why}; restore the record written by rig-create record, or record the output again with rig-create record <kind>` });

const PROVENANCE_PATH = 'current.motion.provenance';
const invalidMotionProvenance = (why: string): Finding => ({ code: 'CURRENT_MOTION_PROVENANCE_INVALID', path: PROVENANCE_PATH,
  message: `${PROVENANCE_PATH}: ${why}; restore the accepted numbered registration and its bound render, or render and record motion again with --from` });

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

export function plannedRigPhysicsFinding(dir: string, project: JsonObject, step: Pick<Step, 'record'>, requireDeclaration: boolean): Finding | undefined {
  const required = step.record.physics_required;
  const path = PHYSICS_PLAN_PATH;
  if (requireDeclaration && typeof required !== 'boolean') {
    return { code: PLANNED_RIG_PHYSICS_UNDECLARED, path,
      message: `${path}: the completed constraints step needs an explicit boolean. Use rig-create plan revise constraints with --physics-required or --no-physics-required to match the plan.` };
  }
  if (required !== true) return;
  const count = currentRigPhysicsConstraintCount(dir, project);
  if (count === undefined && requireDeclaration) {
    return { code: PLANNED_RIG_PHYSICS_UNAVAILABLE, path,
      message: `${path}: the recorded rig has no verifiable physics constraint count in its successful packed Core build report. Check and record a rig with that report.` };
  }
  if (count !== 0) return;
  return { code: PLANNED_RIG_PHYSICS_MISSING, path,
    message: `${path}: the recorded rig's packed Core build report counts zero physics constraints. Build and record the rig with physics constraints, or use rig-create plan revise constraints --no-physics-required if the plan changes.` };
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

function assembledPartsBinding(dir: string, parts: JsonObject): FileBinding | undefined {
  const baseline = currentPartsManifestHash(parts);
  if (!baseline) return;
  const assemble = readCurrentPartsAssembleRun(dir, parts);
  if (!assemble || !producerOutputMatches(assemble.record, 'rig/parts.json', baseline)) return;
  return { path: PARTS_MANIFEST, sha256: baseline };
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
    const publicationChange = currentPartsPublicationFinding(dir, project, parts, assembledPartComparison, info?.now);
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
  const { stale, upstreamOf } = currentStaleness(dir, project, nodes, inputsOf, partsConfig, assembly);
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
  const editedConfigs = new Map<string, string>();
  const partsConfigBinding = inputsOf('parts').find(binding => binding.path === partsConfig);
  for (const binding of [partsConfigBinding, rig && currentRigConfigBinding(dir, project)]) {
    if (!binding || typeof binding.path !== 'string' || !regularProjectFile(dir, binding.path)) continue;
    const digest = currentHash(dir, binding.path);
    if (digest !== undefined && digest !== binding.sha256) editedConfigs.set(binding.path, digest);
  }
  for (const [config, digest] of editedConfigs) {
    const unchangedAssembly = config === partsConfig && assembly !== undefined && !stale.has('parts');
    const partsConfigStillDiffers = partsConfigBinding?.path === config && partsConfigBinding.sha256 !== digest;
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
      const rigRemedy = kind === 'parts' && !partsConfigStillDiffers
        ? 'you record a rig rebuilt from this config or when '
        : '';
      warnings.push({ code: OUTPUT_CONFIG_UNAFFECTED, path,
        message: `${path}: ${config} differs from its recorded SHA-256 but does not affect this output because ${reason}. Keep the recorded output for this edit. The warning clears when ${rigRemedy}the config bytes match the SHA-256 in every current build binding for that path.` });
    }
  }
  return refusals;
}
