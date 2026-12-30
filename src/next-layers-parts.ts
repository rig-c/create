import { readPartsManifest, type PartsFile } from '@rig-c/parts/src/parts.ts';
import { readRequirements } from '@rig-c/parts/src/requirements.ts';
import { requirementsDeclarationMoves, type BuildRequirements } from './next-requirements.ts';
import { POST_REBUILD_COMPOSE_REFUSAL_GUIDANCE, verifyPostRebuildCompose, type PostRebuild } from './post-rebuild.ts';
import { MESHES_WAYPOINT } from './meshes-bust.ts';
import { type ComposeValueSpec } from './compose-value.ts';
import { canWriteFromComposition, deriveFixedCompositionScene, isGeneratedCompositionScene, PARTS_SCENE_PATH } from './composition-writer.ts';
import { composeTilesIdle } from './compose-wind.ts';
import { isDeepStrictEqual as equal } from 'node:util';
import { literalFile } from './choices.ts';
import { existsSync, readFileSync, withExternalCheckRead } from './check-reads.ts';
import { currentFileBinding, currentRigConfigBinding, currentRigFileBinding, currentRigPhysicsConstraintCount, matchesCurrentPartsAssembly, outputRoot, partsConfigPath, partsPublicationTime, PHYSICS_PLAN_STEP, sha256, verifiedLegacyMotionProvenance, type RigPartsMembership } from './current.ts';
import { ADOPTED_COMPOSE_BUILD, adoptedComposeBuildMatches } from './adopted-compose.ts';
import { MOTION_LOOP_SEAM_POLICY_PATH, motionLoopSeamFindings, readMotionLoopSeamPolicy } from './motion-loop-seam.ts';
import { compareMotionPlanFacts, motionPlanFactsAt } from './motion-plan.ts';
import { boundComposeSeamFps, COMPOSE_CHECK_PATH, COMPOSE_RUN_PATH, composeValueMismatch, CURRENT_DIRECTION_PATH, currentDirectionSource, DIRECTION_MOTION_SEAMS_SINCE, missingComposeRunFinding, missingDirectionMotionSeamsError, readComposedMotionSeams, readComposeSceneInputs } from './current-direction.ts';
import { composeBuildDestinationProblem, currentComposeBuildMatches, recordedComposePlacement } from './scene-stage-compose.ts';
import { currentCompositionChoice, formatCompositionChoiceRef, readComposeRun, refuseComposeChoiceMismatch } from './direction-compose.ts';
import { directionLoopSeamFindings } from './direction-loop-seam.ts';
import { MOTION_SEAMS_REQUEST_SPEC } from './direction-motion-seams.ts';
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { asArray, collectItems, isObject, loadCollection, type CheckReport, type Item } from './check.ts';
import { shellWord } from './job-acts.ts';
import { ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED } from './stage-progress.ts';
import { currentStepPlan } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';
import { currentCameraChoice, hasKeyedCamera } from './camera-choice.ts';
import { CURRENT_SCENE_PATH, currentSceneRig, partsSceneBuildPath, sceneBinding, sceneBytes, SceneError, validateCurrentScene } from './scene.ts';
import { RIG_CHECK_REPORT_FILE } from './rig-check-report.ts';
import { matchesCitationSurface, resolveAnswerValue } from './scene-authority.ts';
import { DirectionError, directionBytes, directionJson } from './direction.ts';
import { adoptedRigInventoryMatches, amendedRigConfig, currentOutputMove, stagedMotionRigStatus } from './next-stale.ts';
import type { NextMove } from './next.ts';
import { producerHashMatches, emptyPlacementMove, OWNER_CHAT_COMMAND_FLAGS } from './next-move-commands.ts';
import { layersBinding, readLayersExportSource, psdLayersBinding, wrapperLayersBinding, PARTS_AUTHORING, PARTS_AUTHORED_LAYERS, authoredLayerConfigHint } from './next-layers.ts';
import { retouchPathExists } from './next-parts-evidence.ts';
import { currentOpenCommand, bustExclusionReason } from './next-current-open.ts';
import { stagedBuild, hasStagedBuildCheck, projectConfig } from './next-staging.ts';

export { producerHashMatches, optionCommand, emptyPlacementMove, OWNER_CHAT_COMMAND_FLAGS, OPEN_REVIEW_HOST, NEEDS_DIRECTION_PUBLICATION } from './next-move-commands.ts';
export { candidateAdvance, previewAdvance, nextStageInOrder, stageSignedThrough, resolveLaggingAdvance, stagePlanMove } from './next-advance.ts';
export { layersOutputMove, restoreRecordedLayersMove } from './next-layers.ts';
export { hasValidDiffMap, currentPartsAdvanceMove, currentPartsSnapshotMove, retouchPathExists, numberedAuthoringUnavailable, numberedVerdictUnavailable, partsDraftEvidenceMoves } from './next-parts-evidence.ts';
export { currentOpenMove, currentOpenCommand } from './next-current-open.ts';
export { hasStagedBuildCheck } from './next-staging.ts';

export function directionPublicationRepairMove(dir: string, project: JsonObject, now: number): NextMove | undefined {
  const current = isObject(project.current) ? project.current : undefined;
  const direction = current?.direction;
  if (!isObject(direction) || asArray(direction.built_from).filter(isObject).some(entry => entry.path === CURRENT_DIRECTION_PATH)) return;
  const field = 'current.direction';
  const reason = `${ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED}: ${field} does not bind ${CURRENT_DIRECTION_PATH}.`;
  let inputProblem = '';
  try { currentSceneRig(dir, project); }
  catch (error) {
    if (!(error instanceof SceneError)) throw error;
    inputProblem = `${error.code}: ${error.message}. `;
  }
  if (!inputProblem) {
    const adoptedRig = isObject(current?.rig) && isObject(current.rig.adopted);
    const repair = currentPostOutputMove(dir, project, 'direction', now, undefined, adoptedRig);
    if (repair) return { ...repair, act: `${reason} ${repair.act}` };
  }
  return { role: 'agent', field, awaits: field, command: null,
    act: `${reason} ${inputProblem}Restore valid recorded rig and motion inputs. Seal the Parts scene with rig-create scene write and the take with rig-create direction write. Run rig-parts compose into a fresh staging directory, then use rig-create record direction with the sealed spec and run next for publication.` };
}

function assemblePreparation(project: JsonObject, fullMissing: boolean, head: boolean, spec?: JsonObject, partsVersion?: string): string[] {
  const assemble = isObject(spec?.assemble) ? spec.assemble : undefined;
  const seethrough = isObject(spec?.seethrough) ? spec.seethrough : undefined;
  const plan = Array.isArray(assemble?.plan) ? assemble.plan : undefined;
  const steps: string[] = [];
  if (typeof project.painting !== 'string') {
    steps.push('Register the source painting with rig-create input add --painting (rig-create input add --help).');
  }
  if (spec?.key === undefined) steps.push(`Set the assembly config key to identify this rig (${PARTS_AUTHORING}, §3).`);
  const authored = authoredLayerConfigHint(partsVersion);
  const twoPass = head || seethrough?.head_box !== undefined;
  const runSettings = ['resolution', 'steps', 'seed', 'offload'].filter(field => seethrough?.[field] === undefined);
  if (runSettings.length > 0 && (!authored || fullMissing || twoPass)) {
    const lead = authored ? 'For a See-through run, set' : 'Set';
    steps.push(`${lead} ${runSettings.map(field => `seethrough.${field}`).join(', ')} from the layer-run settings (${PARTS_AUTHORING}, §3).`);
  } else if (seethrough?.resolution === undefined) {
    steps.push(`Set seethrough.resolution for the prepared layers (${PARTS_AUTHORING}, §3).`);
  }
  if (assemble?.rig_scale === undefined) {
    steps.push(`Set assemble.rig_scale in rig pixels per source pixel before preparing the assembly plan (${PARTS_AUTHORING}, §3).`);
  }
  if (fullMissing) {
    steps.push(`Prepare full layers from the registered painting with rig-parts inputs and the full See-through pass (${PARTS_AUTHORING}, §4).`);
    if (!twoPass) steps.push(authored ?? `For an authored layered file, see ${PARTS_AUTHORED_LAYERS}.`);
  }
  if (twoPass || !plan) {
    const condition = twoPass ? '' : 'For a two-pass split, ';
    if (seethrough?.head_box === undefined) {
      steps.push(`${condition}set seethrough.head_box using rig-parts propose --head-box from the full layers (rig-parts propose --help).`);
    }
    steps.push(`${condition}supply the head layers as --head. If a head run is still needed, cut the crop with rig-parts inputs and run See-through on that crop (${PARTS_AUTHORING}, §4).`);
  }
  if (!plan?.length) {
    steps.push('Draft assemble.plan in draw order with rig-parts assemble --propose-plan and review the rows (rig-parts assemble --help).');
  }
  if (spec?.limbs !== undefined && spec.bones === undefined) {
    steps.push(`Author the bones and joint origins referenced by the limb cuts (${PARTS_AUTHORING}, §3, limbs).`);
  }
  return steps;
}

const DEFAULT_RIG_CONFIG = 'specs/rig/config.json';
const SEPARATE_RIG_CONFIG = 'specs/rig/rig-only.json';
type SeparateRigConfig = { partsBoundPath: string; seed: boolean };

function needsPhysicsDraft(project: JsonObject, spec: JsonObject | undefined): boolean {
  const constraintStep = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject)
    .find(step => step.id === PHYSICS_PLAN_STEP && step.phase === 'rig');
  return constraintStep?.physics_required === true
    && !asArray(spec?.constraints).some(value => isObject(value) && value.type === 'physics');
}

function rigPreparation(dir: string, project: JsonObject, spec: JsonObject | undefined,
  config: string, parts: string, source: string, separate?: SeparateRigConfig): string[] {
  const steps: string[] = [];
  const draftPhysics = needsPhysicsDraft(project, spec);
  if (separate) {
    const destination = draftPhysics ? 'the --cloth path shown below' : shellWord(config);
    const use = separate.seed ? `Start the separate rig config at ${destination} from the recorded Parts assembly config.`
      : `Use the separate rig config at ${destination}.`;
    steps.push(`${use} Keep the recorded bytes of the Parts-bound config ${shellWord(separate.partsBoundPath)}.`);
  }
  const assemble = isObject(spec?.assemble) ? spec.assemble : undefined;
  if (spec?.key === undefined || assemble?.rig_scale === undefined || assemble?.plan === undefined) {
    steps.push(`Use a copy of the recorded Parts assembly config as the base for the separate rig config, preserving all assembly settings and the files their relative paths resolve to (${PARTS_AUTHORING}, §3).`);
  }
  const sections = ['bones', 'meshes', 'regions', 'motion'].filter(field => spec?.[field] === undefined);
  if (sections.length > 0) {
    const destination = separate ? 'that rig config' : 'a separate rig config';
    steps.push(`Draft ${sections.join(', ')} with rig-parts propose from the recorded Parts and source painting. Run the proposal without --write-config. Review proposal.json against render/landmarks.png, then include all four sections (bones, meshes, regions and motion) in ${destination}, keeping at least one bone and both motion.duration and motion.tracks, and using {} for an unused meshes or regions map. Keep referenced bones and chains. Drop unused chains and unplanned motion or physics. Copy proposed_rig_scale and plan-required limbs, constraints or turn. Leave notes and proposed motion_seams in the proposal. Preserve recorded assembly settings.${separate ? '' : ' Use that file for rig --config.'}`);
  }
  if (sections.includes('motion')) {
    steps.push(`If you drop proposed motion tracks and intentionally hold a handwear or bottomwear part still, list its exact part name under not_swinging in the rig's requirements JSON (see ${PARTS_AUTHORING}#CHECK_CARRIER_NOT_EXCITED and #CHECK_TIP_OVER_ROOT). Before running rig-parts rig, set the rig config's requirements field to that JSON file's path relative to the config. If the field already names a file, add not_swinging to that file.`);
  }
  if (draftPhysics) {
    const cloth = separate ? '--cloth' : `--cloth ${shellWord(config)}`;
    steps.push(`Author the cloth block for the matching Parts tags in the separate rig config. Run the proposal with ${cloth} and copy its physics constraints and the chain’s bones, meshes, regions and tracks into the rig config (${PARTS_AUTHORING}, §3, “Recipe: cloth and hair that answer the world”).`);
  }
  if (draftPhysics || asArray(spec?.constraints).some(value => isObject(value) && value.type === 'physics')) {
    steps.push('For a physics-only wind clip in motion.animations_from, see node_modules/@rig-c/core/docs/AUTHORING.md#44-tracks--one-target-one-property.');
  }
  if (spec?.bones === undefined) {
    steps.push(`For pose-guided limb cuts, author the painted joint positions as a keypoints JSON file and pass it to rig-parts propose --keypoints. Keypoints are optional for an ordinary draft. Limb cuts need joint origins in the declared bones (rig-parts propose --help, ${PARTS_AUTHORING}, §3).`);
  }
  if (sections.length > 0 || draftPhysics) {
    const meshes = collectItems(project, { collection: loadCollection(dir, project) }).find(item => item.id === MESHES_WAYPOINT);
    const reason = bustExclusionReason(meshes);
    if (reason === undefined) {
      steps.push('For a kept bust, use the owner’s supplied landmarks, preferably given inline in chat. Put them in a JSON file: a top-level object with required apex_r and apex_l and optional cleavage, no other keys. Each point is a finite numeric [x, y] pair in rig pixels (crop origin at top left, y down). Each coordinate must be a multiple of 1/256 px within ±32768 px, inclusive. For points given in painting pixels, multiply each coordinate by assemble.rig_scale in the recorded Parts assembly config, then round to the nearest 1/256 rig px. Omitting the bust changes the meshes decision; it is not a way to get landmarks.');
      if (currentStepPlan(project, 'rigging')) {
        steps.push('If the owner supplied those points in words about the existing rigging plan, rig-create plan feedback rigging can optionally retain their exact words as plan discussion. It does not write or bind the landmarks file, or gate progress.');
      }
    } else {
      steps.push('Use --no-bust <reason> only for an explicit exclusion in the recorded meshes decision, with its recorded reason. This omits the bust; it is not a landmarks route.');
    }
    const bust = reason === undefined ? "--bust-landmarks '<file>'" : `--no-bust ${shellWord(reason)}`;
    const cloth = draftPhysics ? ` --cloth ${shellWord(config)}` : '';
    steps.push('Use an unused project-relative folder for <new-proposal-folder>.');
    steps.push(`rig-parts propose --parts ${parts} --source ${source} --out '<new-proposal-folder>' ${bust}${cloth}`);
  }
  return steps;
}

export function rigBuildConfig(dir: string, project: JsonObject, splitOnly = false): { path: string; spec?: JsonObject; separate?: SeparateRigConfig } {
  const current = isObject(project.current) ? project.current : undefined;
  const rig = isObject(current?.rig) ? current.rig : undefined;
  const bound = splitOnly ? currentRigConfigBinding(dir, project)?.path : undefined;
  const candidate = amendedRigConfig(dir, project, rig) ?? bound ?? DEFAULT_RIG_CONFIG;
  const parts = isObject(current?.parts) ? current.parts : undefined;
  const readSpec = (path: string) => !splitOnly || (parts && matchesCurrentPartsAssembly(dir, parts, path))
    ? projectConfig(dir, path) : undefined;
  const spec = readSpec(candidate);
  if (!spec || !needsPhysicsDraft(project, spec) || !parts || partsConfigPath(dir, parts) !== candidate) {
    return { path: candidate, spec };
  }
  const path = candidate === SEPARATE_RIG_CONFIG ? DEFAULT_RIG_CONFIG : SEPARATE_RIG_CONFIG;
  // Before the new file exists, the eligible assembly config is its starting point.
  const seed = !retouchPathExists(dir, path);
  return { path, spec: seed ? spec : readSpec(path), separate: { partsBoundPath: candidate, seed } };
}

function buildRequirements(dir: string, config: string, spec: JsonObject): BuildRequirements | undefined {
  const name = spec.requirements;
  if (name === undefined) return {};
  if (typeof name !== 'string' || !name.trim() || posix.isAbsolute(name)) return;
  const path = posix.join(posix.dirname(config), name);
  if (path === '.' || path === '..' || path.startsWith('../')) return;
  if (!retouchPathExists(dir, path)) return { path };
  try {
    const file = literalFile(dir, path);
    readFileSync(file);
    return { path, value: withExternalCheckRead(() => readRequirements(file)) };
  } catch { /* A bound file that cannot be read does not establish a missing declaration. */ }
}

function rigRequirementsParts(dir: string, project: JsonObject): PartsFile | undefined {
  const path = `${outputRoot('parts')}/rig/parts.json`;
  const binding = currentFileBinding(project, 'parts', path);
  if (!binding || !producerHashMatches(dir, path, binding.sha256)) return;
  try {
    const file = literalFile(dir, path);
    const manifest = withExternalCheckRead(() => readPartsManifest(file));
    if (producerHashMatches(dir, path, binding.sha256)) return manifest;
  } catch { /* Only the recorded producer manifest can establish Parts subjects. */ }
}

// Keep advice with its producer move until upstream and staging selection is done.
export const BUILD_ADVICE = Symbol('build requirements advice');
export type BuildMove = NextMove & { [BUILD_ADVICE]?: NextMove[] };

export function currentBuildMove(dir: string, project: JsonObject, kind: 'parts' | 'rig', now: number,
  { flattenedPainting, splitOnly = false, partsVersion }: { flattenedPainting?: string; splitOnly?: boolean; partsVersion?: string } = {}): BuildMove {
  const from = `${outputRoot(kind)}.next`;
  const field = `current.${kind}`;
  const producer = (command: string, act: string): NextMove => ({
    role: 'producer', field, awaits: field, command: `(cd ${shellWord(dir)} && ${command})`, act,
  });
  const staged = stagedBuild(dir, kind, from);
  if (splitOnly && staged?.packed) return {
    role: 'producer', field, awaits: field, command: null,
    act: `Preserve the combined build in ${from} at an unused path before staging a split rig from outputs/parts/rig.`,
  };
  const withAdvice = (move: NextMove, config: string, spec: JsonObject, requirements = buildRequirements(dir, config, spec)): BuildMove => {
    const painting = asArray(project.inputs).filter(isObject).find(input => input.path === project.painting);
    const recordedPainting = typeof project.painting === 'string' && producerHashMatches(dir, project.painting, painting?.sha256)
      ? project.painting : undefined;
    const parts = kind === 'rig' && isObject(project.current) && isObject(project.current.parts) ? project.current.parts : undefined;
    const manifest = parts && rigRequirementsParts(dir, project);
    const assembleConfig = manifest && parts && partsConfigPath(dir, parts);
    const advice = requirementsDeclarationMoves({ kind, config, assembleConfig, spec, requirements, manifest,
      painting: recordedPainting, staged: staged !== undefined });
    return advice.length === 0 ? move : { ...move, [BUILD_ADVICE]: advice };
  };
  if (staged && hasStagedBuildCheck(dir, kind, from, now)) {
    const move = { ...currentOutputMove(dir, kind, shellWord, staged.config),
      act: `Record the checked ${kind} in ${from} using its bound config.` };
    const spec = staged.packed ? undefined : projectConfig(dir, staged.config);
    return spec ? withAdvice(move, staged.config, spec) : move;
  }
  if ((!staged && retouchPathExists(dir, from)) || staged?.packed) return {
    role: 'producer', field, awaits: field, command: null,
    act: `Inspect and preserve the incomplete or changed output in ${from}. Restore its matching run, config and green check or set it aside before building a fresh staging tree.`,
  };
  const original = shellWord(typeof project.painting === 'string' ? project.painting : '<painting.png>');
  const source = flattenedPainting === undefined ? original : shellWord(flattenedPainting);
  if (kind === 'parts') {
    if (staged) return producer(`rig-parts check-parts --parts ${from}/rig --out ${from}/check`,
      'Check the staged assembly before recording it.');
    let spec: JsonObject | undefined;
    const config = ['specs/rig/assemble.json', 'specs/rig/config.json'].find(path => {
      const candidate = projectConfig(dir, path);
      if (!isObject(candidate?.assemble)) return false;
      spec = candidate;
      return true;
    });
    const retainedLayers = 'inputs/layers';
    const full = [retainedLayers, 'derived/layers'].find(path => existsSync(join(dir, path, 'layers.json')));
    const plan = spec?.assemble;
    const head = isObject(plan) && asArray(plan.plan).some(part => Array.isArray(part) && part[1] === 'head');
    const headArg = head ? ` --head ${shellWord('<head-layers>')}` : '';
    let act = assemblePreparation(project, full === undefined, head, spec, partsVersion).join('\n') || 'Assemble the prepared layers before checking and recording the parts.';
    if (full !== undefined && !asArray(project.derived).some(entry => isObject(entry) && entry.kind === 'run'
      && typeof entry.path === 'string' && !isAbsolute(entry.path) && resolve(dir, entry.path) === join(dir, full))) {
      const exportSource = readLayersExportSource(dir, full);
      if (exportSource && exportSource.kind !== 'wrapper') {
        return { role: 'agent', field, awaits: field, ...psdLayersBinding(dir, project, full, exportSource) };
      }
      const retain = full === retainedLayers ? '' : `store the contents of ${full} in ${retainedLayers} first, then `;
      const binding = exportSource ? wrapperLayersBinding(dir, retainedLayers, exportSource.path, original, flattenedPainting)
        : layersBinding(dir, project, retainedLayers, original, flattenedPainting);
      act += `\nIf these layers are already prepared and cannot be regenerated, ${retain}record them with the command below and rerun next for assembly.`;
      act += `\n${binding.act}\n${binding.command}`;
    }
    const requirements = spec && config ? buildRequirements(dir, config, spec) : undefined;
    const material = requirements?.value?.cut_material && requirements.path ? ` --requirements ${shellWord(requirements.path)}` : '';
    const move = producer(`rig-parts assemble --source ${source} --full ${shellWord(full ?? '<full-layers>')}${headArg} --config ${shellWord(config ?? '<assemble-config.json>')}${material} --out ${from}`, act);
    return spec && config ? withAdvice(move, config, spec, requirements) : move;
  }
  const parts = `${outputRoot('parts')}/rig`;
  if (!staged) {
    const { path, spec, separate } = rigBuildConfig(dir, project, splitOnly);
    if (separate && !spec && !splitOnly) {
      return { role: 'producer', field, awaits: field, command: null,
        act: `Inspect the occupied separate rig config at ${shellWord(path)} and restore a readable config. Keep the recorded bytes of the Parts-bound config ${shellWord(separate.partsBoundPath)}.` };
    }
    const config = spec ? path : '<rig-config.json>';
    const move = producer(`rig-parts rig --config ${shellWord(config)} --parts ${parts} --out ${from}`,
      splitOnly && config !== path
        ? 'Supply a rig config whose assembly settings and part mappings fit the recorded Parts. Check the staged rig against the same Parts, then record the green rig.'
        : rigPreparation(dir, project, spec, config, parts, source, separate).join('\n') || 'Build the staged rig from the recorded parts and authored rig spec.');
    return spec ? withAdvice(move, path, spec) : move;
  }
  const spec = projectConfig(dir, staged.config);
  const requirements = spec?.requirements;
  const requirementsPath = typeof requirements === 'string' && !posix.isAbsolute(requirements)
    ? posix.join(posix.dirname(staged.config), requirements) : '<requirements-file>';
  const flag = requirements === undefined ? '' : ` --requirements ${shellWord(requirementsPath.startsWith('../') ? '<requirements-file>' : requirementsPath)}`;
  const checkReport = `${from}/check/${RIG_CHECK_REPORT_FILE}`;
  const failureHint = existsSync(join(dir, checkReport))
    ? ` If the check failed, read ${checkReport} for the failed bar and that check's console output for its remedy.` : '';
  const move = producer(`rig-parts check --rig ${from} --parts ${parts} --source ${source}${flag} --out ${from}/check`,
    `Check the staged rig against ${flattenedPainting === undefined ? 'the recorded painting' : 'the opaque working copy of the recorded painting'} and the requirements named by its spec. Supply any requested check options that the spec leaves open.${failureHint}`);
  return spec ? withAdvice(move, staged.config, spec) : move;
}

export function rigPartsMembershipMoves(dir: string, project: JsonObject, report: CheckReport, now: number, flattenedPainting?: string, agentOnly = false): NextMove[] {
  const partsField = 'current.parts';
  const partsStaging = `${outputRoot('parts')}.next`;
  const staged = retouchPathExists(dir, partsStaging)
    ? currentBuildMove(dir, project, 'parts', now, { flattenedPainting, partsVersion: report.parts?.version }) : undefined;
  const publish = currentOpenCommand(dir, 'parts');
  const source = flattenedPainting === undefined ? '' : ` with --source ${shellWord(flattenedPainting)}`;
  const prepare = staged?.act ?? `Assemble the intended set into ${partsStaging}${source} and check it with rig-parts check-parts.`;
  const record = staged?.command?.startsWith('rig-create record parts ') ? ''
    : ' After a passing check, record it with rig-create record parts using the assemble config.';
  const partsMove: NextMove = {
    role: staged?.role ?? 'agent', field: partsField, awaits: partsField, command: staged?.command ?? null,
    act: agentOnly
      ? `No Parts publication exists, so no owner words are needed. To keep the rig's Parts, record the set the rig was built from: ${prepare}${record}`
      : `Use this route if the new membership is intended. ${prepare}${record} Build and check a split rig from outputs/parts/rig. Verify its Parts bindings, publish the matching set with ${publish}, then relay the owner's exact words against that publication before recording the rig.`,
  };
  const rigField = 'current.rig';
  const partsStale = report.warnings.some(finding => finding.code === 'OUTPUT_STALE' && finding.path === partsField);
  const rigMove: NextMove = partsStale
    ? { role: 'agent', field: rigField, awaits: rigField, command: null,
        act: 'To keep the recorded Parts membership, resolve the stale Parts inputs first, then build and check a split rig from outputs/parts/rig and record the green rig.' }
    : currentBuildMove(dir, project, 'rig', now, { flattenedPainting, splitOnly: true });
  return [rigMove, partsMove];
}

export function partsPublicationMoves(dir: string, membership: RigPartsMembership, snapshot?: NextMove): NextMove[] {
  const publication = membership.publication;
  const field = 'current.parts';
  const relayField = 'signoffs.parts-review.parts_publication';
  const relay = publication
    ? `rig-create signoff parts-review ${shellWord(dir)} --parts-publication ${shellWord(publication.publicationId)} ${OWNER_CHAT_COMMAND_FLAGS}`
    : null;
  return [{ role: 'agent', field, awaits: field,
    command: publication || !membership.canPublish ? null : currentOpenCommand(dir, 'parts'),
    act: publication ? `Review acknowledged current Parts publication ${publication.publicationId}.`
      : membership.canPublish ? 'Publish the changed Parts in Review, then run next for the acknowledged publication id.'
        : membership.imageEvidenceUnavailable
          ? 'Verify the rig input image hashes against a matching recorded Parts set before publishing it in Review.'
          : 'Record Parts whose manifest and image hashes match the rig input before publishing the changed Parts in Review.',
  }, ...(publication && snapshot ? [snapshot] : []), { role: 'agent', field: relayField, awaits: relayField,
    command: snapshot ? null : relay,
    act: publication
      ? [snapshot && 'Retain the Parts snapshot first.', `Relay the owner's exact words about this publication, spoken at or after ${partsPublicationTime(publication)} (${publication.partsDisplay.publishedAt ? 'Review publication time' : 'first verified observation of Review acknowledgment'}).`].filter(Boolean).join(' ')
      : 'After the matching publication is acknowledged, relay the owner\'s exact words with the publication id and the actual time they spoke.',
  }];
}

/** Snapshot only the seam evidence. The record writer inventories the full producer tree. */
function stagedSeamInventory(dir: string, root: string, from: string, kind: 'motion' | 'direction'): Map<string, string> {
  const inventory = new Map<string, string>();
  function include(path: string): Buffer | undefined {
    try {
      const bytes = readFileSync(literalFile(dir, `${from}/${path}`));
      inventory.set(`${root}/${path}`, sha256(bytes));
      return bytes;
    } catch { /* The seam reader reports missing or unreadable evidence. */ }
  }
  const framesRoot = kind === 'direction' ? 'check/idle_frames/' : '';
  if (kind === 'direction') include(COMPOSE_CHECK_PATH);
  const bytes = include(`${framesRoot}frames.json`);
  if (!bytes) return inventory;
  let frames: Json;
  try { frames = JSON.parse(bytes.toString('utf8')); }
  catch { return inventory; }
  if (!isObject(frames)) return inventory;
  for (const set of asArray(frames.sets)) {
    if (!isObject(set) || typeof set.dir !== 'string' || !/^[^/\\:]+$/.test(set.dir) || set.dir === '.' || set.dir === '..') continue;
    const path = `${framesRoot}${set.dir}`;
    if (kind === 'motion' && !include(`${path}/loop-seam.json`)) continue;
    include(`${path}/f0000.png`);
    include(`${path}/loop-wrap.png`);
  }
  return inventory;
}

export const DIRECTION_INTENT_PATH = 'specs/direction/intent.json';
export const directionIntentCommand = (dir: string) => `rig-create direction write ${shellWord(dir)} --file ${DIRECTION_INTENT_PATH}`;
const COMPOSITION_ONLY_DIRECTION = 'Cite only citations.composition from the current post_composition pick. Use its selected duration for the looping take and seal the direction spec.';

export function canOfferCompositionWriter(project: JsonObject, item: Item | undefined, rebuild?: PostRebuild): boolean {
  const current = isObject(project.current) ? project.current : undefined;
  const adoptedInputs = [current?.rig, current?.motion].some(output => isObject(output) && isObject(output.adopted));
  return !adoptedInputs && (!rebuild || rebuild.compositionOnly) && canWriteFromComposition(item);
}

function compositionSceneVariant(dir: string, project: JsonObject, choice: ComposeValueSpec, sealed: JsonObject | undefined,
  resealingRebuiltRig = false) {
  // An active seal identifies the source in use. Other retained inputs can coexist with it.
  const path = sealed ? String(sealed.path) : PARTS_SCENE_PATH;
  if (!sealed && !retouchPathExists(dir, path)) return 'absent';
  try {
    const bytes = sceneBytes(dir, path, 'SCENE_FILE_CHANGED');
    const hash = sha256(bytes);
    if (sealed && sealed.sha256 !== hash) return 'diverged';
    if (sceneBinding(choice.camera_scene)) {
      return choice.camera_scene.path === path && choice.camera_scene.sha256 === hash ? 'keyed' : 'diverged';
    }
    const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
    if (!model) return 'diverged';
    if (resealingRebuiltRig && sealed && path === `specs/direction/composition-${hash}.scene.json`) {
      // The retained generated scene binds the previous build. Keep its clipping choice when resealing.
      const prior = directionJson(bytes, path);
      const [character] = asArray(prior.characters);
      return isObject(character) && character.canvas_clip === true ? 'clip' : 'fixed';
    }
    if (bytes.equals(deriveFixedCompositionScene(dir, project, choice, model.path, false).bytes)) return 'fixed';
    return bytes.equals(deriveFixedCompositionScene(dir, project, choice, model.path, true).bytes) ? 'clip' : 'diverged';
  } catch (error) {
    if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
    return 'diverged';
  }
}

function stagedGeneratedCompositionRun(dir: string, from: string, snapshots: Map<string, Buffer>): boolean {
  const path = `${from}/${COMPOSE_RUN_PATH}`;
  if (!retouchPathExists(dir, path)) return false;
  const run = readComposeRun(sceneBytes(dir, path, 'DIRECTION_COMPOSE_RUN', snapshots), path);
  return isGeneratedCompositionScene(relative(dir, resolve(dir, run.scene.path)).split(sep).join('/'));
}

type TiledDirectionIntent = { duration: number; repair?: string };

export function tiledDirectionIntent(dir: string, item: Item): TiledDirectionIntent | undefined {
  if (item.state.state !== 'user' && item.state.state !== 'delegated') return;
  const answer = item.state.answer;
  const citation: JsonObject = answer.delegated === true ? { delegated: true } : { quote: String(answer.verbatim ?? '') };
  let value: Json | undefined;
  try { ({ value } = resolveAnswerValue(dir, item.path, answer, citation)); }
  catch (error) { if (error instanceof SceneError) return; throw error; }
  if (!isObject(value) || !isObject(value.compose) || !isObject(value.compose.idle) || !composeTilesIdle(value.compose)) return;
  const duration = value.compose.idle.duration;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return;

  const read = (path: string) => {
    let doc: JsonObject;
    try { doc = directionJson(directionBytes(dir, path), path); }
    catch (error) { if (error instanceof DirectionError) return; throw error; }
    if (!isObject(doc.take) || typeof doc.take.duration !== 'number') return;
    const prior = isObject(doc.citations) && isObject(doc.citations.composition) ? doc.citations.composition : undefined;
    return { path, duration: doc.take.duration, prior, citesChoice: prior !== undefined && matchesCitationSurface(answer, prior) };
  };
  const sealed = read(CURRENT_DIRECTION_PATH);
  if (sealed?.duration === duration && sealed.citesChoice) return { duration };
  const intent = read(DIRECTION_INTENT_PATH);
  const mismatch = intent && intent.duration !== duration ? intent : sealed?.duration !== duration ? sealed : undefined;
  if (!mismatch) return { duration };
  const comparison = `${mismatch.path} has take.duration ${mismatch.duration} s. The current post_composition choice has tiled idle.duration ${duration} s.`;
  if (intent?.duration === duration && intent.citesChoice) {
    return { duration, repair: `${comparison} ${DIRECTION_INTENT_PATH} already matches the chosen duration and composition citation. Reseal the direction spec from that intent.` };
  }
  const draft = intent ?? mismatch;
  const quote = draft.citesChoice ? '' : citation.delegated === true
    ? ' Update citations.composition to cite the resolved delegation with delegated: true.'
    : ` Update citations.composition.quote${typeof draft.prior?.quote === 'string' ? ` from ${JSON.stringify(draft.prior.quote)}` : ''} to ${JSON.stringify(citation.quote)}.`;
  const edit = intent?.duration === duration ? '' : ` Set take.duration to ${duration} s in ${DIRECTION_INTENT_PATH}.`;
  return { duration, repair: `${comparison}${edit}${quote} Then write the direction spec again.` };
}

export function adoptedDirectionInputProblem(dir: string, project: JsonObject, rig: JsonObject | undefined, motion: JsonObject | undefined): string | undefined {
  if (!motion) {
    return 'SCENE_CURRENT_MOTION_REQUIRED: current.motion: restore the motion record or adopt the accepted numbered rig’s bound idle sidecar and frame tree before composing direction.';
  }
  const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
  const adoptedRig = isObject(rig?.adopted) ? rig.adopted : undefined;
  if (!model || (rig && adoptedRig && !adoptedRigInventoryMatches(dir, project, rig))) {
    const source = adoptedRig ? ` under outputs/v${String(adoptedRig.version)}/out` : '';
    return `SCENE_CURRENT_RIG_REQUIRED: current.rig.files: restore the exact recorded rig inventory${source} before reusing the model for direction.`;
  }
  if (isObject(motion?.adopted)) {
    const provenance = verifiedLegacyMotionProvenance(dir, project);
    if (!provenance || provenance.model_sha256 !== model.sha256) {
      return 'SCENE_CURRENT_MOTION_REQUIRED: current.motion: verify the accepted numbered rig registration and restore its bound idle sidecar and frame tree before reusing motion for direction.';
    }
  }
  try { currentSceneRig(dir, project); }
  catch (error) {
    if (!(error instanceof SceneError)) throw error;
    return `${error.code}: ${error.message}.`;
  }
}

const COMPOSE_MOTION_SEAMS_REQUIREMENTS = 'specs/direction/requirements.json';
const MOTION_LOOP_SEAM_STARTING_BUDGET = 'For a starting budget, use {"channel_delta":8,"pixels_above":0,"warmup_cap":12}.';

export function currentPostOutputMove(dir: string, project: JsonObject, kind: 'motion' | 'direction', now: number, directionRecord?: NextMove,
  adoptedBuild = false, tiledIntent?: TiledDirectionIntent, rebuild?: PostRebuild): NextMove | undefined {
  const inProject = (command: string) => `(cd ${shellWord(dir)} && ${command})`;
  const root = outputRoot(kind);
  const from = kind === 'direction' && rebuild ? rebuild.from : `${root}.next`;
  const field = `current.${kind}`;
  const { policy: seam, finding: seamProblem } = readMotionLoopSeamPolicy(dir);
  const flags = seam ? ` --loop-seam-bar ${seam.channel_delta},${seam.pixels_above} --loop-seam-cap ${seam.warmup_cap}` : '';
  const preserveStaging = (reason: string, followUp = ''): NextMove => ({
    role: 'producer', field, awaits: field, command: null,
    act: `${reason} Preserve ${from} by moving the whole tree to an unused path, then run next again for the fresh producer command.${followUp}`,
  });
  if (kind === 'motion') {
    const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
    if (!model) return;
    const facts = motionPlanFactsAt(project, now);
    const stagedRig = stagedMotionRigStatus(dir, project);
    const staleRig = stagedRig === 'stale';
    const hasFrames = existsSync(join(dir, from, 'frames.json'));
    const occupied = (seam || facts || stagedRig !== undefined) && retouchPathExists(dir, from);
    if (!staleRig && (hasFrames || (occupied && facts?.idle_fps !== undefined))) {
      const inventory = seam || facts?.idle_fps !== undefined ? stagedSeamInventory(dir, root, from, kind) : new Map<string, string>();
      if (facts) {
        const frameIndex = { path: `${from}/frames.json`, sha256: inventory.get(`${root}/frames.json`) };
        const [problem] = compareMotionPlanFacts(dir, project, facts, frameIndex).findings;
        if (problem) return preserveStaging(`${problem.code}: ${problem.message}.`);
      }
      if (seam) {
        const [problem] = motionLoopSeamFindings(dir, seam, inventory, root, from);
        if (problem) return preserveStaging(`${problem.code}: ${problem.message}.`);
      }
      const record = currentOutputMove(dir, kind, shellWord);
      return stagedRig === 'matches' ? { ...record, act: 'Record the staged motion.' } : record;
    }
    if (occupied && !staleRig) return preserveStaging(`Inspect the incomplete render in ${from}.`);
    const periodProblem = facts && compareMotionPlanFacts(dir, project, facts).findings[0];
    if (periodProblem) return { role: 'agent', field, awaits: field, command: null,
      act: `${periodProblem.code}: ${periodProblem.message}. Run next again after repairing the rig or proposing the intended period.` };
    const motionSeamNote = seam
      ? ` with --loop-seam-bar and --loop-seam-cap from ${MOTION_LOOP_SEAM_POLICY_PATH}`
      : ` (if declaring a loop-seam budget in ${MOTION_LOOP_SEAM_POLICY_PATH}, write it first so next adds --loop-seam-bar and --loop-seam-cap)`;
    const fps = facts?.idle_fps;
    const planPath = fps === undefined ? currentStepPlan(project, 'motion', now)?.path : undefined;
    const planSource = typeof planPath === 'string' && planPath.trim() ? `the motion plan file ${shellWord(planPath)} or ` : '';
    const fpsSource = fps === undefined
      ? ` Fill <frames-per-second> with the fps from ${planSource}the notes in proposal.json in the rig-parts propose --out folder (look for “once per ... idle at ... fps”).`
      : '';
    const reserve = staleRig ? `mkdir -- ${from} && ` : '';
    const preserve = staleRig
      ? `${from}/render-run.json binds different rig inputs. Preserve ${from} by moving the whole tree to an unused path, then run this render command. Run next again after rendering for the record command. `
      : '';
    return { role: 'producer', field: 'current.motion', awaits: 'current.motion',
      command: inProject(`${reserve}rigc render --candidate ${shellWord(posix.dirname(model.path))} --out ${from} --animation idle --fps ${fps ?? "'<frames-per-second>'"}${flags}`),
      act: `${preserve}Render the recorded rig at the requested sample rate${motionSeamNote}, then record the staged motion. ${MOTION_LOOP_SEAM_STARTING_BUDGET} --max defaults to 256 pixels on the long side.${fpsSource}` };
  }
  if (!isObject(project.current) || !isObject(project.current.motion)) return;
  const compChoice = currentCompositionChoice(dir, project);
  const choiceNote = formatCompositionChoiceRef(compChoice?.picked);
  const postItem = collectItems(project, { collection: loadCollection(dir, project) })
    .find(item => item.kind === 'post' && item.id === 'post_composition');
  const compositionWriter = `rig-create scene write ${shellWord(dir)} --from-composition`;
  const derivableChoice = canOfferCompositionWriter(project, postItem, rebuild) ? compChoice?.compose : undefined;
  const manualIntent = existsSync(join(dir, DIRECTION_INTENT_PATH));
  let pickedScene: JsonObject | undefined;
  let sealedCompose: JsonObject | undefined;
  let sealedComposePath: string | undefined;
  const sceneVariant = (resealingRebuiltRig = false) => derivableChoice
    && compositionSceneVariant(dir, project, derivableChoice, sealedCompose, resealingRebuiltRig);
  const pickedPlacement = () => {
    if (!derivableChoice || derivableChoice.camera_scene) return undefined;
    const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
    if (!model) return undefined;
    try {
      const { bytes } = deriveFixedCompositionScene(dir, project, derivableChoice, model.path, false);
      return recordedComposePlacement(dir, project, directionJson(bytes, PARTS_SCENE_PATH));
    } catch (error) {
      if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
      return undefined;
    }
  };
  const fromComposition = (
    variant: ReturnType<typeof sceneVariant>,
    knownPlacement?: ReturnType<typeof recordedComposePlacement>,
  ): NextMove | undefined => {
    if (!variant || variant === 'diverged' || (manualIntent && !(sealedComposePath && isGeneratedCompositionScene(sealedComposePath)))) return;
    const placement = knownPlacement ?? (variant === 'keyed' ? undefined : pickedPlacement());
    if (placement?.clip === 'empty') return postItem
      ? emptyPlacementMove(dir, postItem, placement, derivableChoice?.canvas, compChoice?.picked) : undefined;
    const clip = variant === 'clip' || ((variant === 'absent' || variant === 'fixed') && placement?.clip === 'ok');
    return {
      role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
      command: clip ? `${compositionWriter} --canvas-clip` : compositionWriter,
      act: `Seal the Parts scene and direction from the recorded owner pick${choiceNote}. Then run next for the Parts compose command.`,
    };
  };
  try {
    const binding = currentCameraChoice(dir, project)?.binding;
    if (sceneBinding(binding)) pickedScene = binding;
    const scene = directionJson(sceneBytes(dir, CURRENT_SCENE_PATH, 'SCENE_FILE_CHANGED'), CURRENT_SCENE_PATH);
    if (sceneBinding(scene.compose)) {
      sealedCompose = scene.compose;
      sealedComposePath = String(sealedCompose.path);
    }
    validateCurrentScene(dir, project, scene);
    if (!sealedCompose || !sealedComposePath) throw new SceneError('SCENE_MALFORMED', CURRENT_SCENE_PATH, 'expected a Parts compose scene');
    const path = sealedComposePath;
    const source = directionJson(sceneBytes(dir, path, 'SCENE_FILE_CHANGED'), path);
    if (pickedScene && !equal(sealedCompose, pickedScene)) {
      throw new SceneError('SCENE_CAMERA_CHOICE_MISMATCH', path, 'scene write must bind the current camera choice');
    }
    if (tiledIntent) {
      const idle = isObject(source.animations) ? source.animations.idle : undefined;
      if (!isObject(idle) || idle.duration !== tiledIntent.duration) {
        throw new SceneError('SCENE_MALFORMED', path, 'seal a Parts scene with the cited tiled idle duration');
      }
    }
    if (adoptedBuild) {
      if (partsSceneBuildPath(path, source) === ADOPTED_COMPOSE_BUILD && !adoptedComposeBuildMatches(dir, project)) {
        throw new SceneError('SCENE_MALFORMED', path, 'the Parts scene needs a verified adopted character build');
      }
    }
    if (compChoice?.compose) {
      const inputs = readComposeSceneInputs(dir, project, { path, sha256: String(sealedCompose.sha256) }, source, new Map());
      const mismatch = composeValueMismatch(compChoice.compose, source, inputs.character, inputs.idle, inputs.registered);
      if (mismatch) refuseComposeChoiceMismatch(path, mismatch, compChoice.picked);
    }
  } catch (error) {
    if (!(error instanceof SceneError || error instanceof DirectionError)) throw error;
    const resealingRebuiltRig = rebuild?.choices.has('post_composition') === true && !manualIntent
      && !retouchPathExists(dir, PARTS_SCENE_PATH) && error instanceof SceneError
      && (error.path === 'scene.rig.model' || error.path === 'scene.rig.animation');
    const variant = sceneVariant(resealingRebuiltRig);
    const automatic = fromComposition(variant);
    if (automatic) return automatic;
    if (adoptedBuild && !adoptedComposeBuildMatches(dir, project)) {
      return { role: 'agent', field, awaits: field, command: `rig-create scene stage-adopted ${shellWord(dir)}`,
        act: `Reuse the verified adopted rig and motion. Stage the retained Parts build at ${ADOPTED_COMPOSE_BUILD}, then run next for scene write.` };
    }
    if ((error instanceof DirectionError && error.code === 'DIRECTION_COMPOSE_CHOICE_MISMATCH')
      || (variant === 'diverged' && sealedComposePath && !pickedScene)) {
      const retained = variant === 'diverged' && sealedComposePath && isGeneratedCompositionScene(sealedComposePath) ? sealedComposePath : undefined;
      const targetPath = pickedScene ? String(pickedScene.path) : retained ? PARTS_SCENE_PATH : sealedComposePath ?? PARTS_SCENE_PATH;
      const repair = retained && !pickedScene
        ? `Retain ${retained}. Prepare ${targetPath} with the current pick, then reseal it against the recorded rig and motion. Use ${DIRECTION_INTENT_PATH} to write the direction spec.`
        : 'Reseal the edited Parts scene against the recorded rig and motion.';
      return { role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
        command: `rig-create scene write ${shellWord(dir)} --compose-scene ${shellWord(targetPath)}`,
        act: `${error.code}: ${error.message}. ${repair}` };
    }
    if (pickedScene) return { role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
      command: `rig-create scene write ${shellWord(dir)} --compose-scene ${shellWord(String(pickedScene.path))}`,
      act: `Seal the retained Parts scene shown with the selected camera${choiceNote}.` };
    const buildHint = adoptedBuild
      ? ` Set characters[0].build to ${posix.relative(posix.dirname(PARTS_SCENE_PATH), ADOPTED_COMPOSE_BUILD)} to use the staged adopted build.`
      : ' Point characters[0].build at a separate in-project folder (such as ../../derived/compose-character) containing the recorded Parts tree from outputs/parts/rig/ without run records (parts.json, any declared painting_in_rig.png and parts/*), rig/rig.json, rig/motion.json, rig/images/* and check/check.json (or let rig-create scene stage-compose stage it).';
    return { role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
      command: `rig-create scene write ${shellWord(dir)} --compose-scene ${PARTS_SCENE_PATH}`,
      act: variant === 'diverged'
        ? `Keep the staged Parts scene at ${PARTS_SCENE_PATH}. Align its scene fields with the recorded pick${choiceNote}, then reseal it against the recorded rig and motion. Use ${DIRECTION_INTENT_PATH} to write the direction spec.`
        : `Author the Parts scene from the owner's composition choice${choiceNote}. Resolve build and plate image paths relative to the Parts scene file.${buildHint} Then seal it against the recorded rig and motion.` };
  }

  let input: ReturnType<typeof currentDirectionSource>;
  let exactChat = false;
  const snapshots = new Map<string, Buffer>();
  try {
    const document = directionJson(sceneBytes(dir, CURRENT_DIRECTION_PATH, 'DIRECTION_SOURCE_CHANGED', snapshots), CURRENT_DIRECTION_PATH);
    if (rebuild?.compositionOnly && isObject(document.citations)
      && ('camera' in document.citations || 'timing' in document.citations)) {
      throw new DirectionError('DIRECTION_CITATION', 'direction.citations', COMPOSITION_ONLY_DIRECTION);
    }
    input = currentDirectionSource(dir, project, document, snapshots, now);
    const citation = isObject(document.citations) ? document.citations.composition : undefined;
    // A registered relay stores the owner's words as its verbatim, so a hand-written
    // direction quotes them too. Writer output is a scene derived from the pick without
    // a hand-written intent beside it, as for fromComposition.
    exactChat = derivableChoice !== undefined && isObject(citation) && citation.quote === compChoice?.answer.owner_words
      && sceneVariant() !== 'diverged'
      && (!manualIntent || (sealedComposePath !== undefined && isGeneratedCompositionScene(sealedComposePath)));
  } catch (error) {
    if (!(error instanceof SceneError || error instanceof DirectionError)) throw error;
    const variant = sceneVariant();
    const automatic = fromComposition(variant);
    if (automatic) return automatic;
    if (variant !== 'diverged' && error instanceof DirectionError && error.code === 'DIRECTION_COMPOSE_CHOICE_MISMATCH') {
      const targetPath = pickedScene ? String(pickedScene.path) : sealedComposePath ?? PARTS_SCENE_PATH;
      return { role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
        command: `rig-create scene write ${shellWord(dir)} --compose-scene ${shellWord(targetPath)}`,
        act: `${error.code}: ${error.message}. Reseal the edited Parts scene against the recorded rig and motion.` };
    }
    const citationGuidance = rebuild && !rebuild.compositionOnly
      ? 'Reuse the validated camera, timing and composition citations for the looping take, then seal the direction spec.'
      : COMPOSITION_ONLY_DIRECTION;
    const manualRepair = variant === 'diverged'
      ? `${error.code}: ${error.message}. Keep the authored Parts scene. If you edit the scene, reseal it with rig-create scene write ${shellWord(dir)} --compose-scene ${shellWord(sealedComposePath ?? PARTS_SCENE_PATH)}. Prepare ${DIRECTION_INTENT_PATH} and write the direction spec. After compose succeeds, run ${directionRecord?.command ?? currentOutputMove(dir, kind, shellWord).command}.`
      : '';
    return { role: 'agent', field: CURRENT_DIRECTION_PATH, awaits: CURRENT_DIRECTION_PATH,
      command: directionIntentCommand(dir),
      act: [manualRepair, tiledIntent?.repair, citationGuidance].filter(Boolean).join(' ') };
  }

  const stage = `rig-create scene stage-compose ${shellWord(dir)} --compose-scene ${shellWord(input.source.path)}`;
  let compose = `rig-parts compose --scene ${shellWord(input.source.path)} --out ${shellWord(from)}${flags}`;
  const frames = (input.authoredScene.rig as { animation: { frames: { path: string; sha256: string } } }).animation.frames;
  const requireMotionSeams = now >= Date.parse(DIRECTION_MOTION_SEAMS_SINCE);
  const composed = [COMPOSE_RUN_PATH, COMPOSE_CHECK_PATH].every(path => existsSync(join(dir, from, path)));
  const generatedScene = isGeneratedCompositionScene(input.source.path);
  const clip = generatedScene && input.character.canvas_clip !== true && sceneVariant() === 'fixed'
    ? ` If Parts reports SCENE_CHARACTER_INSIDE_CANVAS for a candidate shown with clipping, run ${compositionWriter} --canvas-clip and then next.` : '';
  let stagedGeneratedRun: boolean;
  try { stagedGeneratedRun = stagedGeneratedCompositionRun(dir, from, snapshots); }
  catch (error) {
    if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
    return preserveStaging(`${error.code}: ${error.message}.`, clip);
  }
  const verifyStaging = rebuild || exactChat || generatedScene || stagedGeneratedRun;
  if (rebuild && !composed && retouchPathExists(dir, from)) {
    return preserveStaging(`DIRECTION_COMPOSE_RUN: ${from} has no complete compose receipt. ${POST_REBUILD_COMPOSE_REFUSAL_GUIDANCE}`, clip);
  }
  if (composed) {
    if (verifyStaging) {
      try { verifyPostRebuildCompose(dir, project, from, input, snapshots); }
      catch (error) {
        if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
        return preserveStaging(`${error.code}: ${error.message}.`, clip);
      }
    }
    if (seam) {
      const inventory = stagedSeamInventory(dir, root, from, kind);
      const path = `${root}/${COMPOSE_CHECK_PATH}`;
      const [problem] = directionLoopSeamFindings(dir, seam, inventory, from, { path, sha256: inventory.get(path) ?? null }, input.takeDuration);
      if (problem) return preserveStaging(`${problem.code}: ${problem.message}.`, clip);
    }
    try {
      const motionSeams = readComposedMotionSeams(dir, from, root, frames, input.takeDuration, undefined, snapshots);
      if (requireMotionSeams && !motionSeams) throw missingDirectionMotionSeamsError();
    } catch (error) {
      if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
      return preserveStaging(`${error.code}: ${error.message}.`, clip);
    }
  } else {
    const composeFailure = missingComposeRunFinding(dir, from);
    if (composeFailure) return {
      role: 'producer', field, awaits: field, command: null,
      act: `${composeFailure.code}: ${composeFailure.message}. Preserve ${from} by moving the whole tree to an unused path before composing again.${clip}`,
    };
    if (retouchPathExists(dir, from) && (seam || verifyStaging)) {
      return preserveStaging(`Inspect the incomplete compose output and the Parts diagnostics for ${from}.`, clip);
    }
  }
  let cachedPlacement: ReturnType<typeof recordedComposePlacement>;
  let placementRead = false;
  const scenePlacement = () => {
    if (!placementRead) {
      placementRead = true;
      cachedPlacement = !input.chosen.camera_scene && !hasKeyedCamera(input.scene)
        ? recordedComposePlacement(dir, project, input.scene)
        : undefined;
    }
    return cachedPlacement;
  };
  const buildReady = currentComposeBuildMatches(dir, project, input.build);
  if (!buildReady) {
    const problem = input.build === outputRoot('rig')
      ? `The character build at ${input.build} lacks the verified Parts compose layout`
      : composeBuildDestinationProblem(project, input.build);
    if (problem) {
      return { role: 'agent', field, awaits: field, command: null,
        act: `${problem}. Set characters[0].build in ${input.source.path} to a separate in-project staging folder, reseal the scene and direction specs, then run ${stage}.${clip}` };
    }
    if (!composed && postItem && scenePlacement()?.clip === 'empty') {
      return emptyPlacementMove(dir, postItem, scenePlacement()!, input.chosen.canvas, input.pickedChoice ?? compChoice?.picked);
    }
    if (!exactChat || composed) {
      return { role: 'agent', field, awaits: field, command: stage,
        act: `Verify and stage the recorded Parts and rig files at ${input.build}. If the build holds different bytes, preserve it at an unused path, then stage again.${clip}` };
    }
  }
  if (composed) {
    if (rebuild) rebuild.green = true;
    return directionRecord ?? currentOutputMove(dir, kind, shellWord);
  }
  const placement = scenePlacement();
  if (placement?.clip === 'empty' && postItem) {
    return emptyPlacementMove(dir, postItem, placement, input.chosen.canvas, input.pickedChoice ?? compChoice?.picked);
  }
  if (clip && exactChat && input.timing === undefined && placement?.clip === 'ok') {
    return fromComposition('clip', placement);
  }
  // currentDirectionSource has already validated that the take loops.
  const seamGuidance = !rebuild && !seam && !seamProblem && (currentRigPhysicsConstraintCount(dir, project) ?? 0) > 0
    ? ' For standalone rig loop images, use rig-parts build --loop --lead-in <periods> to warm up physics. Fill <periods> with a positive whole number of idle cycles, such as 3. See rig-parts build --help.'
      + ` To judge the physics-on seam of this composed take, optionally declare channel_delta, pixels_above and warmup_cap in ${MOTION_LOOP_SEAM_POLICY_PATH}.`
      + ` ${MOTION_LOOP_SEAM_STARTING_BUDGET}`
      + ' A positive warmup_cap lets compose try lead-in periods.'
      + ' If you declare a budget, run next again and follow its moves for the compose command with --loop-seam-bar and --loop-seam-cap.'
      + ' Without measured seam evidence, the physics-on seam is unmeasured. If the plan promises seamless looping, declare the budget and verify the measured result meets it before claiming the take loops seamlessly.'
    : '';
  let motionSeamsNote = '';
  if (requireMotionSeams) {
    try {
      const fps = boundComposeSeamFps(dir, frames, snapshots);
      const requirements = retouchPathExists(dir, COMPOSE_MOTION_SEAMS_REQUIREMENTS) ? COMPOSE_MOTION_SEAMS_REQUIREMENTS : undefined;
      if (requirements) sceneBytes(dir, requirements, 'DIRECTION_MOTION_SEAMS_BINDING');
      const request = shellWord(`${from}.motion-seams-request.json`);
      const json = JSON.stringify({ spec: MOTION_SEAMS_REQUEST_SPEC, animation: 'idle', fps });
      const requirementFlag = requirements ? ` --requirements ${shellWord(requirements)}` : '';
      const verify = `rig-parts compose --verify-motion-seams ${shellWord(from)} --motion-seams ${request}`;
      const verifiedSkip = '^bound motion seams: SKIP — (NO_DECLARED_PAIRS|INCOMPLETE), [0-9]+ verified frame[(]s[)]; binding SHA-256 [a-f0-9]{64}$';
      // Leave stderr live. The sentinel keeps command substitution from stripping stdout's trailing newlines.
      // Catch verifier failures inside the substitution so sh -e cannot skip the sentinel.
      // Leave the assignment unquoted so the project command renderer can qualify the nested Parts tool.
      const verifyCommand = `(status=0; receipt=$(${verify} || { status=$?; printf .; exit "$status"; }; printf .) || status=$?; `
        + 'receipt=${receipt%.}; printf \'%s\' "$receipt"; '
        + `if [ "$status" -eq 1 ] && [ -n "$receipt" ] && [ "$receipt." = "$(printf '%s' "$receipt" | LC_ALL=C grep -E '${verifiedSkip}'; printf .)" ]; then exit 0; fi; exit "$status")`;
      compose = `printf '%s\\n' ${shellWord(json)} > ${request} && ${compose}${requirementFlag} --motion-seams ${request} && ${verifyCommand}`;
      motionSeamsNote = ` Verify the composed idle at ${fps} fps. After a bound PASS or verified SKIP, run next to get the record command. A verified SKIP records the reason as unmeasured. If the command fails, inspect the Parts diagnostics before recording.`;
    } catch (error) {
      if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
      return { role: 'producer', field, awaits: field, command: null, act: `${error.code}: ${error.message}.` };
    }
  }
  return { role: 'producer', field: 'current.direction', awaits: 'current.direction',
    command: inProject(!buildReady ? `${stage} && ${compose}` : compose),
    act: rebuild
      ? `Compose the scene bound by the direction spec. After Parts succeeds, run next to verify the receipt and get the record command. ${POST_REBUILD_COMPOSE_REFUSAL_GUIDANCE}${clip}${motionSeamsNote}`
      : `Compose the scene bound by the direction spec${requireMotionSeams ? '.' : ', then record the staged direction.'} To restage the character build, run ${stage}.${clip}${seamGuidance}${motionSeamsNote}` };
}
