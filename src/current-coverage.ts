import type { PartsFile } from '@rig-c/parts/src/parts.ts';
import { join, posix } from 'node:path';
import { successfulBuildReportGates } from './build-report.ts';
import { asArray, isObject, type Finding, type Step } from './check-context.ts';
import { existsSync, readFileSync, withExternalCheckRead } from './check-reads.ts';
import { PARTS_MANIFEST, currentPartsManifestHash, producerOutputMatches, boundPartsManifest } from './current-assembly.ts';
import {
  PARTS_WRAPPER_PNGS_UNBOUND, RIG_BUILD_WRAPPER_PNGS_SINCE,
  RIG_PARTS_MEMBERSHIP_CHANGED, RIG_PARTS_MEMBERSHIP_REPUBLISHED, RIG_PARTS_MANIFEST_REBUILT,
  currentShapeFindings, currentFileBinding, currentRigFileBinding,
} from './current-bindings.ts';
import {
  comparePartImages, priorPartsDisplay, RIG_PARTS_MEMBERSHIP_AGENT_REMEDY, RIG_PARTS_MEMBERSHIP_REMEDY,
} from './current-coverage-membership.ts';
import { retainedPathArgs } from './current-coverage-paths.ts';
import { packedPhysicsCount, physicsPlanFinding } from './current-coverage-physics.ts';
import { coverageRunReaders } from './current-coverage-runs.ts';
import {
  type FileBinding, RUN_RECORD_NAME, outputRoot, hex64, literal, currentHash, regularProjectFile, readBoundFileBytes,
} from './current-inventory.ts';
import {
  membershipDiff, type RetainedPartsComparison, type RigPartsMembership, displayedPartImages,
  servedPartsComparison, boundPartImages, publicationRelayed, laterPartsDisplayCoversRig,
  partsPublicationRelayRemedy,
} from './current-parts-publication.ts';
import { laterAcknowledgedPartsDisplay, retainedPartsPublications } from './job-outbox.ts';
import { compareVersions, exactVersion } from './package-upgrades.ts';
import { retainedPartsInputs } from './parts-check.ts';
import { partsReplacementApi } from './record-replacement.ts';
import { reviewedPartsAct } from './review-act.ts';
import { isBuildWrapperRole } from './run-record-spec.ts';
import { validateRunRecord } from './run-record-validate.ts';
import type { JsonObject } from './templates.ts';

export {
  PHYSICS_PLAN_STEP, PHYSICS_PLAN_PATH, PLANNED_RIG_PHYSICS_UNDECLARED,
  PLANNED_RIG_PHYSICS_MISSING, PLANNED_RIG_PHYSICS_UNAVAILABLE,
} from './current-coverage-physics.ts';

const {
  currentPartsRun, currentRigRun, currentDirectionRun, currentRigConfigBinding, partsConfigPath,
  readCurrentPartsAssembleRun, retainedCheckPartsArg, rigConfigMatches,
} = coverageRunReaders({
  asArray, isObject, outputRoot, RUN_RECORD_NAME, readBoundFileBytes, hex64, literal, currentShapeFindings,
});
export { currentPartsRun, currentRigRun, currentDirectionRun, currentRigConfigBinding, partsConfigPath };

export interface CurrentFindingInfo {
  motionProvenance?: JsonObject;
  now?: number;
  partsMembership?: RigPartsMembership;
  onPartsDisplayNotice?: (finding: Finding) => void;
}

/** Physics count attested by the bound Core report for the recorded rig's packed artifact. */
export function currentRigPhysicsConstraintCount(dir: string, project: JsonObject): number | undefined {
  const binding = currentRigFileBinding(project, 'check/build-report.json');
  const bytes = binding && readBoundFileBytes(dir, binding.path, binding.sha256);
  if (!bytes) return;
  return packedPhysicsCount(bytes, successfulBuildReportGates);
}

export function plannedRigPhysicsFinding(dir: string, project: JsonObject, step: Pick<Step, 'record'>, requireDeclaration: boolean): Finding | undefined {
  return physicsPlanFinding(step.record.physics_required, requireDeclaration, () => currentRigPhysicsConstraintCount(dir, project));
}

export function partsWrapperPngWarning(dir: string, node: JsonObject, historical: boolean): Finding | undefined {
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
    run = validateRunRecord(bytes, path, { specs: ['rig-run/1'], allowAssembleInputs: true }).record;
  } catch { return; }
  if (run.command !== 'assemble' || Object.hasOwn(run, 'wrapper_pngs')) return;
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

function assembledPartsBinding(dir: string, parts: JsonObject): FileBinding | undefined {
  const baseline = currentPartsManifestHash(parts);
  if (!baseline) return;
  const assemble = readCurrentPartsAssembleRun(dir, parts);
  if (!assemble || !producerOutputMatches(assemble.record, 'rig/parts.json', baseline)) return;
  return { path: PARTS_MANIFEST, sha256: baseline };
}

export function assembledPartComparison(dir: string, project: JsonObject, binding: FileBinding): RetainedPartsComparison | undefined {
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
  prior = priorPartsDisplay(dir, project, PARTS_MANIFEST, consumed, prior, {
    displayedPartImages, servedPartsComparison, reviewedPartsAct,
  });
  if (!prior) return;
  const { reviewed, served, manifestSha } = prior;
  const { reference, hashes, count, changes } = comparePartImages(prior, consumed, built.sha256, membershipDiff);
  const legacyClearance = !!reviewed && built.sha256 === assembled.sha256
    && laterAcknowledgedPartsDisplay(dir, reviewed.jobId, reviewed.publicationId, project);
  if (changes) {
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

/** Classify wrapper coverage on an already validated build receipt. */
export function rigBuildWrapperPngCoverage(
  run: JsonObject, receiptPath: string, recordedAt: string,
): { finding: Finding; refusal: boolean } | undefined {
  if (run.spec !== 'rig-run/3' || run.command !== 'build' || Object.hasOwn(run, 'wrapper_pngs')) return;
  const wrappers = asArray(run.inputs).filter(isObject).filter(input =>
    typeof input.role === 'string' && isBuildWrapperRole(input.role)
    && typeof input.path === 'string' && posix.basename(input.path) === 'layers.json');
  if (wrappers.length === 0) return;
  const names = wrappers.map(input => `${input.role} ${input.path}`).join(', ');
  const parsed = Date.parse(recordedAt);
  const refusal = !Number.isFinite(parsed) || parsed >= Date.parse(RIG_BUILD_WRAPPER_PNGS_SINCE);
  const path = 'current.rig.run';
  const guidance = refusal
    ? `Rigs recorded from ${RIG_BUILD_WRAPPER_PNGS_SINCE} require the leaf PNG inventory.`
    : 'rig-create next can offer optional replay with a complete rig-run/3 recipe, matching manifest bindings, and a Parts producer that stamps the leaf PNGs. The old receipt cannot attest the historical leaf bytes.';
  return { refusal, finding: { code: 'RIG_BUILD_WRAPPER_PNGS_UNBOUND', path,
    message: `${path}: ${receiptPath} binds wrapper manifests (${names}) without producer hashes for their leaf PNGs. Rebuild with a rig-parts version that reports wrapper_pngs, then run rig-create record rig. ${guidance}` } };
}

export function rigInputCoverageWarnings(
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

  const coverage = primary && typeof rig.at === 'string' && rigBuildWrapperPngCoverage(primary.record, primary.path, rig.at);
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
