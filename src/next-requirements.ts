import type { PartsFile } from '@rig-c/parts/src/parts.ts';
import type { RequirementsFile } from '@rig-c/parts/src/requirements.ts';
import { asArray, isObject } from './check-context.ts';
import type { NextMove } from './next-report.ts';
import type { Json, JsonObject } from './templates.ts';

export interface BuildRequirements {
  path?: string;
  value?: RequirementsFile;
}

const named = (value: Json | undefined): value is string => typeof value === 'string' && value.trim().length > 0;

export function requirementsDeclarationMoves({ kind, config, assembleConfig, spec, requirements, manifest, painting, staged }: {
  kind: 'parts' | 'rig'; config: string; spec: JsonObject; requirements?: BuildRequirements;
  assembleConfig?: string; manifest?: PartsFile; painting?: string; staged: boolean;
}): NextMove[] {
  const moves: NextMove[] = [];
  const awaits = `current.${kind}`;
  const assembling = kind === 'parts';
  const advise = (field: string, act: string) => moves.push({ role: 'agent', field, awaits, command: null, act });
  const preserve = staged ? ` Preserve outputs/${kind}.next before rebuilding it.` : '';
  const reassemble = assembling ? ''
    : ' Assemble into fresh Parts staging, run rig-parts check-parts, and re-record Parts with rig-create record parts before rebuilding and checking the rig.';
  const declare = (key: 'cut_material' | 'fixed_skeleton' | 'setup_painting' | 'boundary_colour', act: string, followUp: string) => {
    if (requirements === undefined || requirements.value?.[key] !== undefined) return;
    const path = requirements.path;
    const file = path === undefined
      ? `Create a spine-parts-requirements/1 file with the requirements array and name it in ${config} under requirements, relative to the config.`
      : requirements.value === undefined ? `Create ${path} with spec spine-parts-requirements/1 and the requirements array.` : '';
    const optional = key === 'setup_painting' || key === 'boundary_colour'
      ? ' This declaration is optional. Without it, Parts reports SKIP (undeclared). Continue with the runnable moves shown by next. Use the following setup only when the owner or project supplies the limits.'
      : '';
    advise(path === undefined ? `${config}.requirements` : `${path}.${key}`,
      `${act}${optional} ${[file, followUp].filter(Boolean).join(' ')}${preserve}`);
  };

  // Assembly already knows the authored lower segments. At rig time the
  // canonical Parts manifest is the source for the structural cuts and ranges.
  const joints = assembling && isObject(spec.limbs) ? Object.values(spec.limbs)
    .filter(isObject).flatMap(limb => asArray(limb.segments).slice(1).filter(isObject)
      .filter(segment => named(segment.part) && named(segment.from) && named(segment.bone) && named(segment.joint))
      .map(segment => ({ part: String(segment.part), range: segment.range })))
    : (manifest?.parts ?? []).flatMap(({ name, limb }) =>
      limb && limb.segment > 0 && limb.joint && !limb.band && (limb.cap || limb.hybrid) ? [{ part: name, range: limb.range }] : []);
  const assemble = isObject(spec.assemble) ? spec.assemble : undefined;
  const polygonCut = assembling
    ? asArray(assemble?.cuts).some(cut => isObject(cut) && named(cut.from) && named(cut.into) && asArray(cut.polygon).length >= 3)
    : manifest?.parts.some(part => part.cut_from !== undefined);
  if (joints.length > 0 || polygonCut) {
    declare('cut_material',
      'CUT_JOINT_MATERIAL — For a cut that bends at a joint, declare cut_material with part, joint, the authored stage-pixel at and inward axis, reach_px, and bend_degrees.',
      `Bind the same file in the assembly and rig configs, relative to each config. Use rig-parts assemble --requirements with that file to produce cut_material_sources.json for rig-parts check --requirements.${reassemble}`);
  }
  const unranged = joints.filter(joint => joint.range === undefined).map(joint => JSON.stringify(joint.part));
  if (unranged.length > 0) {
    advise(`${assembleConfig ?? config}.limbs`, `SEAM_OVER_RANGE — Declare the authored [min, max] bend from rest in degrees as range on the assembly config's lower limb segments for ${unranged.join(', ')}. Keep the rig config's limb declarations consistent.${reassemble}${preserve}`);
  }
  if (assembling) return moves;
  if (painting !== undefined && joints.length > 0) {
    declare('fixed_skeleton',
      'ART_JOINT_DISTANCE — If the painted joints are fitted to a fixed setup skeleton, declare fixed_skeleton with measurement source, joints {name, bone, at}, and an authored within_px limit.',
      'Measure each joint independently on the placed art in stage pixels and explicitly match it to a setup bone. Supply the file to rig-parts check --requirements.');
  }
  if (painting !== undefined) {
    declare('setup_painting',
      `SETUP_MATCHES_PAINTING — A setup_painting declaration for ${JSON.stringify(painting)} uses rgb_tolerance and named regions with native-stage box [x, y, width, height] and max_pixels.`,
      'Supply the painting as --source and the declared file as --requirements to rig-parts check.');
  }
  if (isObject(spec.motion) && manifest?.motion_seams?.length) {
    declare('boundary_colour',
      'BOUNDARY_COLOUR_STEP — A boundary_colour.max_step_excess limit checks 4-adjacent pixels drawn by different pieces along explicit seam pairs at setup and during idle.',
      'Supply the file to rig-parts check --requirements with the recorded Parts. Parts finds drawn boundaries in the render.');
  }
  return moves;
}
