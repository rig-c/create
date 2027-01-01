import { isDeepStrictEqual as equal } from 'node:util';
import { closed, finiteBox, isObject, pathShape, sceneFail } from './scene-shape.ts';
import type { Json, JsonObject } from './templates.ts';

export const SCENE_CHOICE_MISSING = 'SCENE_CHOICE_MISSING';
export const SCENE_CHOICE_MISMATCH = 'SCENE_CHOICE_MISMATCH';

export const SCENE_CHOICE_MISSING_REMEDY =
  'register a post_composition option set whose value options carry value.scene:{background:{path,rect:{x,y,width,height}},foreground?:{path,rect:{x,y,width,height}}} with rig-create interview-options post_composition [<dir>] --file <retained project-relative JSON>, have the owner answer it with rig-create interview-answer post_composition [<dir>] --set <path> --sha256 <shown sha> --by <human> --pick post_composition=<option> --owner-chat <words file> --said-at <ISO date> --relayed-by <who> (or complete a delegated agent_decision with rig-create interview-decision), and run scene write';
const MISSING_REMEDY = SCENE_CHOICE_MISSING_REMEDY;
export const MISMATCH_REMEDY =
  'match the exact roles, paths and rects from the cited post_composition choice (or register a fresh set with rig-create interview-options post_composition and relay a new choice with rig-create interview-answer post_composition --owner-chat) and run scene write';

export interface AgentRoleSpec {
  path: string;
  rect: JsonObject;
}
export interface AgentSceneSpec {
  background: AgentRoleSpec;
  foreground?: AgentRoleSpec;
}

function parseRoleSpec(role: 'background' | 'foreground', raw: Json | undefined, valuePath: string): AgentRoleSpec {
  const rolePath = `${valuePath}.scene.${role}`;
  if (!isObject(raw)) {
    sceneFail(SCENE_CHOICE_MISSING, rolePath, `post_composition value.scene.${role} must be a closed {path,rect} object`, MISSING_REMEDY);
  }
  if (!Object.hasOwn(raw, 'path') || raw.path === undefined) {
    sceneFail(SCENE_CHOICE_MISSING, `${rolePath}.path`, `post_composition value.scene.${role} must declare a project-relative path`, MISSING_REMEDY);
  }
  if (!Object.hasOwn(raw, 'rect') || raw.rect === undefined) {
    sceneFail(SCENE_CHOICE_MISSING, `${rolePath}.rect`, `post_composition value.scene.${role} must declare rect:{x,y,width,height}`, MISSING_REMEDY);
  }
  if (!closed(raw, ['path', 'rect'])) {
    sceneFail(SCENE_CHOICE_MISSING, rolePath, `post_composition value.scene.${role} allows only path and rect`, MISSING_REMEDY);
  }
  if (!pathShape(raw.path)) {
    sceneFail(SCENE_CHOICE_MISSING, `${rolePath}.path`, `post_composition value.scene.${role}.path must be a literal project-relative path`, MISSING_REMEDY);
  }
  const rect = raw.rect;
  if (!finiteBox(rect)) {
    sceneFail(SCENE_CHOICE_MISSING, `${rolePath}.rect`, `post_composition value.scene.${role}.rect must be a finite positive {x,y,width,height} box`, MISSING_REMEDY);
  }
  return { path: raw.path, rect };
}

export function parseAgentSceneValue(value: Json | undefined, valuePath: string): AgentSceneSpec {
  if (!isObject(value) || !Object.hasOwn(value, 'scene') || !isObject(value.scene)) {
    sceneFail(
      SCENE_CHOICE_MISSING,
      `${valuePath}.scene`,
      'post_composition choice value must declare scene:{background:{path,rect},foreground?:{path,rect}}',
      MISSING_REMEDY,
    );
  }
  const scene = value.scene;
  if (!Object.hasOwn(scene, 'background') || scene.background === undefined) {
    sceneFail(SCENE_CHOICE_MISSING, `${valuePath}.scene.background`, 'post_composition value.scene must declare background:{path,rect}', MISSING_REMEDY);
  }
  if (!closed(scene, ['background'], ['foreground'])) {
    sceneFail(SCENE_CHOICE_MISSING, `${valuePath}.scene`, 'post_composition value.scene allows only background and optional foreground', MISSING_REMEDY);
  }
  const background = parseRoleSpec('background', scene.background, valuePath);
  const foreground = scene.foreground === undefined ? undefined : parseRoleSpec('foreground', scene.foreground, valuePath);
  return { background, ...(foreground ? { foreground } : {}) };
}

export function assertPlatesMatchSpec(plates: JsonObject[], spec: AgentSceneSpec): void {
  for (const role of ['background', 'foreground'] as const) {
    const index = plates.findIndex(plate => plate.role === role);
    const plate = plates[index];
    const expected = spec[role];
    if (!expected && !plate) continue;
    if (!plate) {
      sceneFail(SCENE_CHOICE_MISMATCH, 'scene.plates',
        `post_composition value.scene declares a ${role} plate that is absent from scene.plates`, MISMATCH_REMEDY);
    }
    if (!expected) {
      sceneFail(SCENE_CHOICE_MISMATCH, `scene.plates[${index}]`,
        `scene declares a ${role} plate not present in post_composition value.scene`, MISMATCH_REMEDY);
    }
    for (const field of ['path', 'rect'] as const) {
      if (!equal(plate[field], expected[field])) {
        sceneFail(SCENE_CHOICE_MISMATCH, `scene.plates[${index}].${field}`,
          `${role} plate ${field} differs from post_composition value.scene.${role}.${field}`, MISMATCH_REMEDY);
      }
    }
  }
}
