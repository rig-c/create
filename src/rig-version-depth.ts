import { BODY_YAW_DIAL_BONE } from '@rig-c/parts/src/turn.ts';
import { isDeepStrictEqual } from 'node:util';
import { asArray, isObject, type Finding } from './check-context.ts';
import { collectItems } from './check-interview.ts';
import { stageOfStep } from './stages.ts';
import { HEAD_TURN_SINCE } from './waypoints.ts';
import { type Json, type JsonObject } from './templates.ts';
import { sha, literal, bytesAt } from './rig-version-assets.ts';
import { validateDepthBindings } from './rig-version-depth-bindings.ts';
import { depthSelectionLeftOut, readDepthJson, withoutDepth } from './rig-version-depth-json.ts';

export const DEPTH_MAP_BINDING_SINCE = '2026-11-19T00:00:00Z';
export const CHECK_MODEL_PATH = 'check/build/skeleton.model.json';

function optionalConfigObject(value: Json | undefined, field: string): JsonObject {
  if (value === undefined) return {};
  if (!isObject(value)) throw Error(`${field}: expected an object`);
  return value;
}

/** A declared depth/turn config is the existing registration's depth input branch. */
function usesDepth(config: JsonObject): boolean {
  optionalConfigObject(config.depth, 'config.depth');
  const turn = optionalConfigObject(config.turn, 'config.turn');
  const body = optionalConfigObject(turn.body, 'config.turn.body');
  const roles = optionalConfigObject(turn.roles, 'config.turn.roles');
  const bodyRoles = optionalConfigObject(body.roles, 'config.turn.body.roles');
  return config.depth !== undefined || Object.keys(roles).length > 0 || Object.keys(bodyRoles).length > 0;
}

/** Reads only producer declarations and bytes, never producer measurements. */
export function depthBindingFindings(dir: string, version: JsonObject, config: JsonObject, record: JsonObject | undefined, warnings: Finding[]): Finding[] {
  const path = `versions[v${String(version.n)}].registration.depth`;
  const findings: Finding[] = [];
  const missing = (why: string): void => {
    const finding = { code: 'RIG_DEPTH_BINDING_MISSING', path, message: `${path}: ${why}; numbered rig registrations are read-only — restore the retained depth bindings, or keep rig's depth_sheets.json, the prepare manifest and parts' depth-report.json in tracked paths and record current rig outputs with rig-create record rig --from <dir> --config <file>` };
    (typeof version.at === 'string' && Date.parse(version.at) < Date.parse(HEAD_TURN_SINCE) ? warnings : findings).push(finding);
  };
  try {
    const depth = record?.depth;
    if (!usesDepth(config) && depth === undefined) return [];
    if (!isObject(depth)) { missing('no producer depth binding'); return findings; }
    if (!isObject(depth.sheets) || depth.route === 'per-part' && (!isObject(depth.manifest) || !isObject(depth.report))) {
      missing('incomplete producer depth binding'); return findings;
    }
    if (record?.config_source !== undefined && !isObject(readDepthJson(bytesAt(dir, record.config_source)))) {
      throw Error('expected a JSON object for the retained config');
    }
    validateDepthBindings(dir, version, record, depth, part => {
      const bindingPath = `${path}.map_bindings[${part}]`;
      const finding = { code: 'RIG_DEPTH_MAP_BINDING_MISSING', path: bindingPath,
        message: `${bindingPath}: no retained Parts map receipt (DEPTH_MAP_BINDING_ABSENT); numbered rig registrations are read-only — re-infer changed prepared inputs, run rig-parts depth-bind immediately after inference, keep the prepare manifest, each <map.binding.json> and depth-report.json in tracked project paths, and record current rig outputs with rig-create record rig --from <dir> --config <file>; reuse the existing map and receipt only when inputSha256 is unchanged, never bind an old map to new input` };
      const registeredAt = typeof record?.at === 'string' ? record.at : version.at;
      (typeof registeredAt === 'string' && Date.parse(registeredAt) < Date.parse(DEPTH_MAP_BINDING_SINCE) ? warnings : findings).push(finding);
    }, bytesAt, literal, sha);
  } catch (error) {
    findings.push({ code: 'RIG_DEPTH_BINDING_INVALID', path, message: `${path}: ${String(error)}; numbered rig registrations are read-only — restore the exact producer files, or record current rig outputs with rig-create record rig --from <dir> --config <file>` });
  }
  return findings;
}

function currentDepthRecordingRoute(groupFlag: string): string {
  return [
    `Run rig-parts depth-apply --parts <accepted assembled parts> --manifest <inference/manifest.json> --config <depth recipe> --rig-config <config.json> --out <bundle> --source-sha256 <digest>${groupFlag}.`,
    'Use replacementTreeDigest from @rig-c/parts/replace-parts on the recorded directory passed to --parts, before applying depth. Choose a fresh project-relative bundle directory and omit result mode.',
    'Stage <bundle>/set at outputs/parts.next/rig. Run rig-parts check-parts --parts outputs/parts.next/rig --out outputs/parts.next/check.',
    'Run rig-create record parts --from outputs/parts.next --replacement-record <receipt>. Read replacement_record from outputs/parts.next/rig/parts.json, resolve it from outputs/parts.next/rig, and pass the resulting project-relative path.',
    'Run rig-parts rig --parts outputs/parts/rig --config <bundle>/config.json --out outputs/rig.next.',
    'Run rig-parts check --rig outputs/rig.next --parts outputs/parts/rig --source <recorded painting> --out outputs/rig.next/check. Use the opaque working copy if the ordinary rig check calls for it, and supply the check options and requirements for this rig.',
    'Keep <inference/manifest.json>, each <map.binding.json> and <bundle>/depth-report.json> in tracked project paths. Run rig-create record rig --from outputs/rig.next --config <bundle>/config.json.',
  ].join(' ');
}

/** The optional plan step consumes approved parts before the ordinary rig step. */
export function depthPlanMoves(project: JsonObject, collection: JsonObject | null = null, currentPath = false): { role: 'agent'; field: string; awaits: string; command: null; act: string }[] {
  const { answer, mode, body } = depthAnswer(project, collection);
  if (mode !== 'depth') return [];
  const answerAt = typeof answer.at === 'string' ? Date.parse(answer.at) : -Infinity;
  const rig = asArray(project.versions).filter(isObject).find(v => v.kind === 'rig' && typeof v.at === 'string' && Date.parse(v.at) >= answerAt && isObject(v.registration) && isObject(v.registration.depth));
  if (rig) return [];
  const groupNote = body
    ? 'keep turn.body in the working config and apply both head and body groups'
    : 'when the depth recipe also has a body group, pass --groups head and remove turn.body from the working config, because Parts refuses DEPTH_GROUP_LEFT_OUT otherwise';
  const steps = ["Record the chosen depth route and reason in the turn plan step text. Default per-part sequence: rig-parts depth-prepare --parts <accepted assembled parts> --config <depth recipe> --out <inference directory>. Use the recorded directory containing parts.json: outputs/parts/rig for canonical current.parts, the directory of the retained parts.json for adopted Parts, or the accepted draft’s recorded parts.path for numbered Parts. Author a separate rig-parts-depth/1 recipe for the selected parts and groups (see node_modules/@rig-c/parts/docs/DEPTH.md). Choose an unused project-relative inference directory outside the input tree.",
    "Run the supplied depth model on each prepared image; retain raw rig-parts-map/1 maps (face normals, scalar depth for other parts). Immediately after each inference run rig-parts depth-bind --map <numeric-map.json> --input <prepared.png> --part <name>. Take <name> and the prepared image from the same parts[] row of the manifest.json written by depth-prepare: use its part value and resolve its input path relative to that manifest. Use the numeric map from inference on that image at the map path declared for the part in the recipe, relative to the recipe file. Reuse a map and its existing receipt only when the prepared inputSha256 is unchanged. If input changes, re-infer and bind a new map filename; never bind an old map to a freshly prepared input or overwrite a receipt.",
    currentPath
      ? `For the selected groups, ${groupNote}. ${currentDepthRecordingRoute('')}`
      : `rig-parts depth-apply --parts <accepted assembled parts> --manifest <inference/manifest.json> --config <depth recipe> --rig-config <config.json> --out <mapped directory> (${groupNote}); then rig-parts rig --parts <mapped directory> --config <mapped/config.json> --out <rig directory>. Keep <inference/manifest.json>, each <map.binding.json> and <mapped/depth-report.json> in tracked project paths, then check and record with rig-create record rig --from <check/build dir> --config <mapped/config.json>.`];
  const awaits = currentPath ? 'current.rig' : 'versions[].registration.depth';
  return steps.map((act, i) => ({ role: 'agent', field: `plan.steps[turn].moves[${i}]`, awaits, command: null, act }));
}

function depthAnswer(project: JsonObject, collection: JsonObject | null = null): { answer: JsonObject; mode: Json | undefined; body: boolean } {
  const item = collectItems(project, { collection }).find(item => item.id === 'turn');
  const answer = item?.state.state === 'user' || item?.state.state === 'delegated' ? item.state.answer : {};
  const decision = answer.delegated === true && isObject(answer.agent_decision) ? answer.agent_decision.value : answer.value;
  return {
    answer,
    mode: isObject(decision) ? decision.mode : undefined,
    body: isObject(decision) && decision.mode === 'depth' && decision.body === true,
  };
}

/** The optional depth step is drafted before its rigging-interview approval, just like the other rig steps. */
export function depthPlanFindings(project: JsonObject, warnings: Finding[], collection: JsonObject | null = null): Finding[] {
  const { answer, mode } = depthAnswer(project, collection);
  if (mode !== 'depth') return [];
  const answerAt = typeof answer.at === 'string' ? Date.parse(answer.at) : NaN;
  const approved = asArray(project.signoffs).filter(isObject).some(s => s.stage === 'rigging-interview' && (s.checkpoint ?? null) === null && Date.parse(String(s.at)) >= answerAt);
  if (!approved && !['rigging-interview', 'rigging', 'rig-review', 'motion', 'direction', 'post-interview', 'post', 'direction-review', 'accepted'].includes(String(project.stage))) return [];
  const plan = isObject(project.plan) ? project.plan : {};
  const steps = asArray(plan.steps).filter(isObject);
  const depth = steps.find(s => s.id === 'turn' && s.phase === 'rig' && asArray(s.rests_on).includes('turn'));
  if (depth && steps.filter(s => s !== depth && s.phase === 'rig' && stageOfStep('rig', String(s.id)) === 'rigging').every(s => Number(depth.order) < Number(s.order))) return [];
  const path = 'plan.steps[turn]';
  const remedy = steps.some(step => step.id === 'turn')
    ? `plan revise turn --order <before the first rigging step>${depth ? '' : ' --phase rig --rests-on turn'}`
    : 'plan add turn --phase rig --rests-on turn --order <before the first rigging step>';
  const finding = { code: 'RIG_DEPTH_PLAN_MISSING', path, message: `${path}: a depth turn needs a rig-phase depth step resting on turn, ordered before the rig steps; in rigging, use ${remedy} before running rig` };
  if (answerAt < Date.parse(HEAD_TURN_SINCE)) { warnings.push(finding); return []; }
  return [finding];
}

/**
 * On a head-only depth answer (`{ mode: "depth" }` without `body: true`), when a recipe prepared with a body group
 * applies only the head group (`depth-apply --groups head`) without `config.turn.body`, the report's `selection.leftOut`
 * records the left-out body parts while `recipeSha256` and `manifestSha256` stay unchanged. When a registered rig still
 * declares `config.turn.body`, Create reads the registered config's declaration and names the dial (#563, #792, #1000).
 */
export function turnExtraGroup(dir: string, project: JsonObject, collection: JsonObject | null = null): { version: number; dial: string; recorded: boolean } | null {
  const { mode, body } = depthAnswer(project, collection);
  if (mode !== 'depth' || body) return null;
  const rig = asArray(project.versions).filter(isObject).filter(v => v.kind === 'rig' && isObject(v.registration)).at(-1);
  if (rig === undefined || typeof rig.n !== 'number') return null;
  const record = rig.registration as JsonObject;
  let config: Json;
  try { config = readDepthJson(bytesAt(dir, record.config_source)); }
  catch { return null; } // Registration checks own unreadable config evidence.
  const turn = isObject(config) && isObject(config.turn) ? config.turn : {};
  const turnBody = isObject(turn.body) ? turn.body : {};
  const bodyRoles = isObject(turnBody.roles) ? Object.keys(turnBody.roles) : [];
  if (bodyRoles.length === 0) return null;
  const dial = typeof turnBody.slider === 'string' && turnBody.slider !== '' ? turnBody.slider : BODY_YAW_DIAL_BONE;
  const plan = isObject(project.plan) ? project.plan : {};
  const step = asArray(plan.steps).filter(isObject).find(s => s.id === 'turn');
  const noteRecorded = asArray(step?.status_history).some(e => isObject(e) && typeof e.note === 'string' && e.note.includes(dial));
  let reportCleared = false;
  try {
    const depth = record.depth;
    const reportBinding = isObject(depth) && isObject(depth.report) ? depth.report : undefined;
    if (reportBinding && asArray(record.files).filter(isObject).some(f => f.path === reportBinding.path && f.sha256 === reportBinding.sha256)) {
      const report = readDepthJson(bytesAt(dir, reportBinding));
      const leftOut = isObject(report) && report.spec === 'rig-parts-depth-report/1' && report.selection !== undefined
        ? depthSelectionLeftOut(report.selection)
        : [];
      reportCleared = bodyRoles.every(role => leftOut.includes(role));
    }
  } catch { /* Registration checks own unreadable depth report evidence. */ }
  return { version: rig.n, dial, recorded: noteRecorded || reportCleared };
}

/** `next` names the unused dial while the turn step can still carry a note. */
export function turnExtraGroupMoves(dir: string, project: JsonObject, collection: JsonObject | null = null, currentPath = false): { role: 'agent'; field: string; awaits: string; command: null; act: string }[] {
  const extra = turnExtraGroup(dir, project, collection);
  const plan = isObject(project.plan) ? project.plan : {};
  const step = asArray(plan.steps).filter(isObject).find(s => s.id === 'turn');
  if (extra === null || extra.recorded || step === undefined || step.status === 'done') return [];
  const field = 'plan.steps[turn].status_history[].note';
  const rebuild = currentPath
    ? `To prepare a head-only rebuild, remove turn.body from the working config (Parts refuses DEPTH_GROUP_LEFT_OUT if it remains). ${currentDepthRecordingRoute(' --groups head')}`
    : 'With canonical current.parts, the mapped set is not the recorded Parts input and this is not a complete current-rig recording route. To prepare a head-only rebuild, remove turn.body from the working config, re-run rig-parts depth-apply --parts <accepted assembled parts> --manifest <inference/manifest.json> --config <depth recipe> --rig-config <config.json> --out <mapped directory> --groups head (Parts refuses DEPTH_GROUP_LEFT_OUT if turn.body remains). The existing record command, rig-create record rig --from <dir> --config <file>, needs the checked rig producer root and the generated config used to build it.';
  return [{ role: 'agent', field, awaits: field, command: null,
    act: `RIG_TURN_EXTRA_GROUP: the head-only answer leaves dial ${extra.dial} of rig v${extra.version} unused. If you are keeping that registered rig, use the note route below. The rebuild alternative needs the retained prepare manifest and its original recipe; the recipe digest is not a file path. ${rebuild} For the note route, keep the depth recipe and record the unused dial with the turn step's next status move: rig-create step-status turn <next status> <project dir> --by agent --note-file <file naming ${extra.dial} as unused>. Use plan.steps[turn].status: pending (or no stored status) goes to in-progress, and in-progress or a legacy at-checkpoint goes to done. See rig-create step-status --help. Write the note as UTF-8 text naming the unused dial.` }];
}

export function turnExtraGroupFindings(dir: string, project: JsonObject, warnings: Finding[], collection: JsonObject | null): void {
  const extra = turnExtraGroup(dir, project, collection);
  if (extra === null || extra.recorded) return;
  const path = 'plan.steps[turn]';
  warnings.push({ code: 'RIG_TURN_EXTRA_GROUP', path, message: `${path}: the head-only answer omits body: true, but rig v${extra.version}'s registered config.turn.body also turns a body group on dial ${extra.dial}; remove turn.body from the working config and re-run rig-parts depth-apply ... --groups head (Parts refuses DEPTH_GROUP_LEFT_OUT otherwise) so depth-report.json records selection.leftOut for the body group, or keep the depth recipe and name ${extra.dial} as unused in a turn step note: rig-create step-status turn <next status> --by <operator> --note-file <file naming ${extra.dial}>` });
}

/** Reverse of `turnExtraGroup`: the answer asks for head and body, while the registered rig declares no `turn.body` roles (#1000). */
export function turnMissingBodyGroup(dir: string, project: JsonObject, collection: JsonObject | null = null): { version: number } | null {
  const { mode, body } = depthAnswer(project, collection);
  if (mode !== 'depth' || !body) return null;
  const rig = asArray(project.versions).filter(isObject).filter(v => v.kind === 'rig' && isObject(v.registration)).at(-1);
  if (rig === undefined || typeof rig.n !== 'number') return null;
  const record = rig.registration as JsonObject;
  let config: Json;
  try { config = readDepthJson(bytesAt(dir, record.config_source)); }
  catch { return null; } // Registration checks own unreadable config evidence.
  const turn = isObject(config) && isObject(config.turn) ? config.turn : {};
  const turnBody = isObject(turn.body) ? turn.body : {};
  const bodyRoles = isObject(turnBody.roles) ? Object.keys(turnBody.roles) : [];
  if (bodyRoles.length > 0) return null;
  return { version: rig.n };
}

export function turnMissingBodyGroupFindings(dir: string, project: JsonObject, warnings: Finding[], collection: JsonObject | null): void {
  const missing = turnMissingBodyGroup(dir, project, collection);
  if (missing === null) return;
  const path = `versions[v${missing.version}].registration.config_source`;
  warnings.push({
    code: 'RIG_TURN_BODY_MISSING',
    path,
    message: `${path}: the turn answer asks for head and body (body: true), but rig v${missing.version}'s registered config.turn.body declares no body roles; add turn.body to the working config, re-run rig-parts depth-apply with the body group and rig-parts rig, and record current rig outputs with rig-create record rig --from <dir> --config <file>, or record a head-only turn answer`,
  });
}

/** Depth-apply may enrich only depth declarations; accepted art/geometry/measurements stay identical. */
export function registeredDepthPartsMatch(dir: string, version: JsonObject, acceptedSha256: string, packagedSha256: string): boolean {
  try {
    const record = version.registration;
    if (!isObject(record) || !isObject(record.depth) || record.depth.route !== 'per-part' || !isObject(record.depth.source_parts)
      || record.depth.source_parts.sha256 !== acceptedSha256) return false;
    const binding = asArray(version.outputs).filter(isObject).find(f => f.path === `outputs/v${String(version.n)}/out/parts.json` && f.sha256 === packagedSha256);
    if (!binding) return false;
    const config: Json = readDepthJson(bytesAt(dir, record.config_source));
    if (!isObject(config) || depthBindingFindings(dir, version, config, record, []).length > 0) return false;
    return isDeepStrictEqual(withoutDepth(bytesAt(dir, record.depth.source_parts)), withoutDepth(bytesAt(dir, binding, true)));
  } catch { return false; }
}
