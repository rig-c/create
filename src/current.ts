/**
 * `current.<kind>`: one current output per kind (docs/CURRENT-DATA.md §1.3), and staleness by content hash (§2.2).
 * A node is stale when a `built_from` path now hashes differently (for `current.parts`' config edge, when Parts'
 * `assemblyConfigChanges` against `outputs/parts/rig/parts.json` is non-empty), when its adopted rig basis is replaced,
 * or when a node upstream of it is stale.
 * A producer run record is provenance, not product: an output-set hash leaves it out, and no `built_from` names it (§4.1).
 */

import {
  CURRENT_KINDS, type CurrentKind, outputRoot, sha256, adoptedVersion, legacyMotionRoot,
  CURRENT_MOTION_FRAMES, currentHash, regularProjectFile, readBoundFileBytes,
} from './current-inventory.ts';
import { partsReplacementChain, partsUpstreamBindings, partsAssemblyManifest } from './current-assembly.ts';
import { readFileSync } from './check-reads.ts';
import { asArray, isObject, type Finding } from './check-context.ts';
import { literalFile } from './choices.ts';
import { LOOP_SEAM_REPORT_SINCE, motionLoopSeamFindings, readMotionLoopSeamPolicy } from './motion-loop-seam.ts';
import { compareMotionPlanFacts, recordedMotionPlanFacts, MOTION_PLAN_FACTS_SINCE } from './motion-plan.ts';
import { directionLoopSeamFindings } from './direction-loop-seam.ts';
import { sourceIdlePeriodBinding } from './post-timing.ts';
import { withProjectRestore } from './project-carry.ts';
import { currentVisibleSway } from './visible-sway.ts';
import { rigKeypointsReceiptFinding } from './rig-keypoints-receipt.ts';
import { type JsonObject } from './templates.ts';
import { currentPartsPublicationFinding } from './current-parts-publication.ts';
import { currentStaleness } from './current-staleness.ts';
import {
  CURRENT_RIG_FILES_CHANGED, CURRENT_RIG_FILES_SINCE, CURRENT_PARTS_PUBLICATION_SINCE,
  OUTPUT_CONFIG_UNAFFECTED, DIRECTION_OUTPUT_INTEGRITY, DIRECTION_OUTPUT_INTEGRITY_SINCE, malformed,
  invalidMotionProvenance, currentShapeFindings, currentFileBinding, verifiedLegacyMotionProvenance,
} from './current-bindings.ts';
import {
  partsWrapperPngWarning, currentRigConfigBinding, assembledPartComparison, rigInputCoverageWarnings,
  partsConfigPath, type CurrentFindingInfo,
} from './current-coverage.ts';

export {
  PARTS_REPLACEMENT_SPEC, PARTS_WRAPPER_PNGS_UNBOUND, RIG_BUILD_WRAPPER_PNGS_SINCE,
  CURRENT_RIG_FILES_CHANGED, CURRENT_RIG_FILES_SINCE, RIG_PARTS_MEMBERSHIP_CHANGED,
  RIG_PARTS_MEMBERSHIP_REPUBLISHED, CURRENT_PARTS_PUBLICATION_SINCE, RIG_PARTS_MANIFEST_REBUILT,
  OUTPUT_CONFIG_UNAFFECTED, DIRECTION_OUTPUT_INTEGRITY, DIRECTION_OUTPUT_INTEGRITY_SINCE,
  isCurrentInputCoverageWarning, currentOutputSupersedesSignoff, currentShapeFindings, currentFileBinding,
  adoptedRigInventoryProblem, currentRigFileBinding, legacyMotionProvenance, currentMotionSetBinding,
  isMotionFramesReport, hasRecordedMotionRender, verifiedLegacyMotionProvenance,
} from './current-bindings.ts';
export {
  currentRigPhysicsConstraintCount, PHYSICS_PLAN_STEP, PHYSICS_PLAN_PATH, PLANNED_RIG_PHYSICS_UNDECLARED,
  PLANNED_RIG_PHYSICS_MISSING, PLANNED_RIG_PHYSICS_UNAVAILABLE, plannedRigPhysicsFinding, currentPartsRun,
  currentRigRun, currentDirectionRun, currentRigConfigBinding, rigBuildWrapperPngCoverage,
  stagedRigPartsMembership, partsConfigPath, type CurrentFindingInfo,
} from './current-coverage.ts';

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
