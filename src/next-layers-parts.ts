import { readPartsManifest, type PartsFile } from '@rig-c/parts/src/parts.ts';
import { readRequirements } from '@rig-c/parts/src/requirements.ts';
import { requirementsDeclarationMoves, type BuildRequirements } from './next-requirements.ts';
import type { PostRebuild } from './post-rebuild.ts';
import { literalFile } from './choices.ts';
import { existsSync, readFileSync, withExternalCheckRead } from './check-reads.ts';
import { currentFileBinding, currentRigConfigBinding, currentRigFileBinding, matchesCurrentPartsAssembly, outputRoot, partsConfigPath, partsPublicationTime, verifiedLegacyMotionProvenance, type RigPartsMembership } from './current.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { isAbsolute, join, posix, resolve } from 'node:path';
import { asArray, isObject, type CheckReport } from './check-context.ts';
import { shellWord } from './job-acts.ts';
import { ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED } from './stage-progress.ts';
import type { JsonObject } from './templates.ts';
import { currentSceneRig, SceneError } from './scene.ts';
import { RIG_CHECK_REPORT_FILE } from './rig-check-report.ts';
import { adoptedRigInventoryMatches, amendedRigConfig, currentOutputMove, stagedMotionRigStatus } from './next-stale.ts';
import type { NextMove } from './next-report.ts';
import { producerHashMatches, emptyPlacementMove, OWNER_CHAT_COMMAND_FLAGS } from './next-move-commands.ts';
import { layersBinding, readLayersExportSource, psdLayersBinding, wrapperLayersBinding, PARTS_AUTHORING, PARTS_AUTHORED_LAYERS, authoredLayerConfigHint } from './next-layers.ts';
import { retouchPathExists } from './next-parts-evidence.ts';
import { currentOpenCommand, bustExclusionReason } from './next-current-open.ts';
import { stagedBuild, hasStagedBuildCheck, projectConfig } from './next-staging.ts';
import { DERIVED_LAYERS_SOURCE_MISMATCH } from './prepared-inputs.ts';
import { assemblePreparation, needsPhysicsDraft, rigPreparation, type SeparateRigConfig } from './layers-parts-preparation.ts';
import { postStaging, stagingProblem } from './layers-parts-staging.ts';
import type { TiledDirectionIntent } from './layers-parts-intent.ts';
import { motionMove } from './layers-parts-motion.ts';
import { directionMove } from './layers-parts-direction.ts';

export { producerHashMatches, optionCommand, emptyPlacementMove, OWNER_CHAT_COMMAND_FLAGS, OPEN_REVIEW_HOST, NEEDS_DIRECTION_PUBLICATION } from './next-move-commands.ts';
export { candidateAdvance, previewAdvance, nextStageInOrder, stageSignedThrough, resolveLaggingAdvance, stagePlanMove } from './next-advance.ts';
export { layersOutputMove, restoreRecordedLayersMove } from './next-layers.ts';
export { hasValidDiffMap, currentPartsAdvanceMove, currentPartsSnapshotMove, retouchPathExists, numberedAuthoringUnavailable, numberedVerdictUnavailable, partsDraftEvidenceMoves } from './next-parts-evidence.ts';
export { currentOpenMove, currentOpenCommand } from './next-current-open.ts';
export { hasStagedBuildCheck } from './next-staging.ts';
export { DIRECTION_INTENT_PATH, directionIntentCommand, canOfferCompositionWriter, tiledDirectionIntent } from './layers-parts-intent.ts';

const guides = {
  PARTS_AUTHORING, PARTS_AUTHORED_LAYERS, authoredLayerConfigHint, bustExclusionReason,
  windClip: 'node_modules/@rig-c/core/docs/AUTHORING.md#44-tracks--one-target-one-property',
};

const DEFAULT_RIG_CONFIG = 'specs/rig/config.json';
const SEPARATE_RIG_CONFIG = 'specs/rig/rig-only.json';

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
  const problem = stagingProblem(dir, from, field);
  if (problem) return problem;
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
    const full = [retainedLayers, 'derived/layers'].find(path => retouchPathExists(dir, `${path}/layers.json`));
    if (full) {
      const manifest = `${full}/layers.json`;
      try { literalFile(dir, manifest); }
      catch {
        return { role: 'agent', field, awaits: field, command: null,
          act: `${DERIVED_LAYERS_SOURCE_MISMATCH}: Restore ${manifest} as a regular project file without symlinks before assembly.` };
      }
    }
    const plan = spec?.assemble;
    const head = isObject(plan) && asArray(plan.plan).some(part => Array.isArray(part) && part[1] === 'head');
    const headArg = head ? ` --head ${shellWord('<head-layers>')}` : '';
    let act = assemblePreparation(guides, project, full === undefined, head, spec, partsVersion).join('\n') || 'Assemble the prepared layers before checking and recording the parts.';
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
        : rigPreparation(guides, dir, project, spec, config, parts, source, separate).join('\n') || 'Build the staged rig from the recorded parts and authored rig spec.');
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

export function currentPostOutputMove(dir: string, project: JsonObject, kind: 'motion' | 'direction', now: number, directionRecord?: NextMove,
  adoptedBuild = false, tiledIntent?: TiledDirectionIntent, rebuild?: PostRebuild): NextMove | undefined {
  const root = outputRoot(kind);
  const from = kind === 'direction' && rebuild ? rebuild.from : `${root}.next`;
  const field = `current.${kind}`;
  const problem = stagingProblem(dir, from, field);
  if (problem) return problem;
  const staging = postStaging(dir, root, from, field, () => currentOutputMove(dir, kind, shellWord), retouchPathExists);
  return kind === 'motion'
    ? motionMove(staging, project, now, stagedMotionRigStatus)
    : directionMove(staging, project, now, emptyPlacementMove, directionRecord, adoptedBuild, tiledIntent, rebuild);
}
