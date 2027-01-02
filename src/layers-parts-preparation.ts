import { MESHES_WAYPOINT } from './meshes-bust.ts';
import { PHYSICS_PLAN_STEP } from './current.ts';
import { asArray, isObject, type Item } from './check-context.ts';
import { collectItems, loadCollection } from './check-interview.ts';
import { shellWord } from './job-acts.ts';
import { currentStepPlan } from './stages.ts';
import type { JsonObject } from './templates.ts';

export interface AuthoringGuides {
  PARTS_AUTHORING: string;
  PARTS_AUTHORED_LAYERS: string;
  windClip: string;
  authoredLayerConfigHint: (partsVersion?: string) => string | undefined;
  bustExclusionReason: (item: Item | undefined) => string | undefined;
}

export function assemblePreparation({ PARTS_AUTHORING, PARTS_AUTHORED_LAYERS, authoredLayerConfigHint }: AuthoringGuides,
  project: JsonObject, fullMissing: boolean, head: boolean, spec?: JsonObject, partsVersion?: string): string[] {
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

export type SeparateRigConfig = { partsBoundPath: string; seed: boolean };

export function needsPhysicsDraft(project: JsonObject, spec: JsonObject | undefined): boolean {
  const constraintStep = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject)
    .find(step => step.id === PHYSICS_PLAN_STEP && step.phase === 'rig');
  return constraintStep?.physics_required === true
    && !asArray(spec?.constraints).some(value => isObject(value) && value.type === 'physics');
}

export function rigPreparation({ PARTS_AUTHORING, windClip, bustExclusionReason }: AuthoringGuides,
  dir: string, project: JsonObject, spec: JsonObject | undefined,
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
    steps.push(`For a physics-only wind clip in motion.animations_from, see ${windClip}.`);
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
