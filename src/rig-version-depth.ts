import { BODY_YAW_DIAL_BONE } from '@rig-c/parts/src/turn.ts';
import { isDeepStrictEqual } from 'node:util';
import { asArray, collectItems, isObject, type Finding } from './check.ts';
import { stageOfStep } from './stages.ts';
import { HEAD_TURN_SINCE } from './waypoints.ts';
import { type Json, type JsonObject } from './templates.ts';
import { sha, literal, bytesAt } from './rig-version-assets.ts';

export const DEPTH_MAP_BINDING_SINCE = '2026-11-19T00:00:00Z';
const DEPTH_MAP_BINDING_SPEC = 'rig-parts-depth-map-binding/1';
export const CHECK_MODEL_PATH = 'check/build/skeleton.model.json';

/** A declared depth/turn config is the existing registration's depth input branch. */
function usesDepth(config: JsonObject): boolean {
  const turn = isObject(config.turn) ? config.turn : {};
  const body = isObject(turn.body) ? turn.body : {};
  return isObject(config.depth) || [turn.roles, body.roles].some(roles => isObject(roles) && Object.keys(roles).length > 0);
}

/** Reads only producer declarations and bytes, never producer measurements. */
export function depthBindingFindings(dir: string, version: JsonObject, config: JsonObject, record: JsonObject | undefined, warnings: Finding[]): Finding[] {
  if (!usesDepth(config) && record?.depth === undefined) return [];
  const path = `versions[v${String(version.n)}].registration.depth`;
  const findings: Finding[] = [];
  const missing = (why: string): void => {
    const finding = { code: 'RIG_DEPTH_BINDING_MISSING', path, message: `${path}: ${why}; numbered rig registrations are read-only — restore the retained depth bindings, or keep rig's depth_sheets.json, the prepare manifest and parts' depth-report.json in tracked paths and record current rig outputs with rig-create record rig --from <dir> --config <file>` };
    (typeof version.at === 'string' && Date.parse(version.at) < Date.parse(HEAD_TURN_SINCE) ? warnings : findings).push(finding);
  };
  const depth = record?.depth;
  if (!isObject(depth)) { missing('no producer depth binding'); return findings; }
  if (!isObject(depth.sheets) || depth.route === 'per-part' && (!isObject(depth.manifest) || !isObject(depth.report))) {
    missing('incomplete producer depth binding'); return findings;
  }
  try {
    if (depth.route !== 'per-part' && depth.route !== 'per-layer') throw Error('expected per-part or per-layer route');
    if (depth.route === 'per-layer' && (depth.manifest !== undefined || depth.report !== undefined)) throw Error('per-part reports require the per-part route');
    const read = (binding: Json | undefined, spec: string, output = false, parts = true): JsonObject => {
      const inventory = asArray(output ? version.outputs : record?.files).filter(isObject);
      if (!isObject(binding) || !inventory.some(row => row.path === binding.path && row.sha256 === binding.sha256)) throw Error('depth file is absent from the retained inventory');
      const doc: Json = JSON.parse(bytesAt(dir, binding, output).toString('utf8'));
      if (!isObject(doc) || doc.spec !== spec || parts && !Array.isArray(doc.parts)) throw Error(`expected ${spec}${parts ? ' with parts[]' : ''}`);
      return doc;
    };
    const digest = (value: Json | undefined, field: string): string => {
      if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw Error(`${field}: expected producer SHA-256`);
      return value;
    };
    const namedRows = (value: Json | undefined, label: string): JsonObject[] => {
      if (!Array.isArray(value) || value.length === 0 || value.some(row => !isObject(row) || typeof row.part !== 'string' || !row.part)) throw Error(`${label}: expected nonempty named parts[]`);
      const rows = value as JsonObject[];
      if (new Set(rows.map(row => row.part)).size !== rows.length) throw Error(`${label}: duplicate part`);
      return rows;
    };
    const outputRoot = `outputs/v${String(version.n)}/out`;
    const outputs = asArray(version.outputs).filter(isObject);
    const outputBytes = (path: string): Buffer => {
      const binding = outputs.find(row => row.path === path);
      if (!binding) throw Error(`${path}: absent from retained outputs`);
      return bytesAt(dir, binding, true);
    };
    const parts: Json = JSON.parse(outputBytes(`${outputRoot}/parts.json`).toString('utf8'));
    if (!isObject(parts) || !Array.isArray(parts.parts)) throw Error('retained assembled parts.json has no parts[]');
    const mappedParts = parts.parts.filter(isObject);
    const sourceList = (raw: Json | undefined, label: string): JsonObject[] => {
      if (!Array.isArray(raw) || raw.length === 0 || raw.some(row => !isObject(row))) throw Error(`${label}: expected depth sources[]`);
      const rows = raw as JsonObject[];
      for (const row of rows) {
        digest(row.sha256, `${label}.sha256`);
        if (typeof row.from !== 'string' || !row.from || typeof row.image !== 'string' || !literal(row.image)
          || !Array.isArray(row.crop) || row.crop.length !== 4 || row.crop.some(v => typeof v !== 'number' || !Number.isFinite(v))) throw Error(`${label}: invalid declared depth source`);
      }
      return rows;
    };
    const sheets = namedRows(read(depth.sheets, 'rig-parts-depth-sheets/1', true).parts, 'rig sheets');
    for (const row of sheets) {
      const ref = row.depth;
      if (!isObject(ref) || typeof ref.image !== 'string' || !literal(ref.image) || ref.image.includes('/')
        || !['white', 'black'].includes(String(ref.near)) || typeof ref.zScale !== 'number' || !(ref.zScale > 0) || !Number.isFinite(ref.zScale)
        || !Array.isArray(row.size) || row.size.length !== 2 || row.size.some(v => typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1)) throw Error('invalid consumed sheet metadata');
      const sources = sourceList(ref.sources, 'rig sheet sources');
      // Rig may pad/crop a sheet. Its declared source provenance must still match
      // an assembled part; comparing the padded sheet hash to apply's would be wrong.
      if (!mappedParts.some(part => isObject(part.depth) && part.depth.near === ref.near && part.depth.zScale === ref.zScale
        && isDeepStrictEqual(sourceList(part.depth.sources, 'assembled sheet sources'), sources))) throw Error('rig sheet sources do not bind the retained assembled parts');
      outputBytes(`${outputRoot}/rig/images/${ref.image}`);
    }
    if (depth.route === 'per-part') {
      const manifest = read(depth.manifest, 'rig-parts-depth-inputs/1');
      const report = read(depth.report, 'rig-parts-depth-report/1');
      for (const field of ['partsSha256', 'recipeSha256'] as const) {
        if (digest(report[field], `report.${field}`) !== digest(manifest[field], `manifest.${field}`)) throw Error(`producer ${field} declarations disagree`);
      }
      digest(report.rigConfigSha256, 'report.rigConfigSha256');
      if (digest(report.manifestSha256, 'report.manifestSha256') !== (depth.manifest as JsonObject).sha256) throw Error('producer report does not bind the retained prepare manifest');
      if (depth.source_parts !== undefined) {
        const binding = depth.source_parts;
        const sourceSha256 = depth.source_parts_applied === true
          ? outputs.find(row => row.path === `${outputRoot}/parts.json`)?.sha256
          : manifest.partsSha256;
        if (!isObject(binding) || !asArray(record?.files).filter(isObject).some(f => f.path === binding.path && f.sha256 === binding.sha256)
          || digest(binding.sha256, 'source parts') !== sourceSha256) throw Error('prepare manifest does not bind the retained source parts');
        bytesAt(dir, binding);
      }
      const prepared = namedRows(manifest.parts, 'prepared parts');
      const applied = namedRows(report.parts, 'applied parts');
      let leftOut: string[] = [];
      if (report.selection !== undefined) {
        if (!isObject(report.selection) || !Array.isArray(report.selection.groups) || report.selection.groups.length === 0
          || report.selection.groups.some(g => typeof g !== 'string' || !g) || new Set(report.selection.groups).size !== report.selection.groups.length
          || !Array.isArray(report.selection.leftOut) || report.selection.leftOut.some(p => typeof p !== 'string' || !p)
          || new Set(report.selection.leftOut).size !== report.selection.leftOut.length) throw Error('invalid report selection');
        leftOut = report.selection.leftOut as string[];
        if (leftOut.some(part => applied.some(row => row.part === part) || mappedParts.some(p => p.name === part && p.depth !== undefined))) throw Error('left-out part cannot be applied or retain a depth sheet');
      }
      if (!isDeepStrictEqual(prepared.map(row => row.part).sort(), [...applied.map(row => row.part), ...leftOut].sort())) throw Error('prepare/apply part sets disagree');
      const bindings = depth.map_bindings === undefined ? [] : depth.map_bindings;
      if (!Array.isArray(bindings) || bindings.some(b => !isObject(b) || !applied.some(row => row.part === b.part))
        || new Set(bindings.map(b => (b as JsonObject).part)).size !== bindings.length) throw Error('expected unique map bindings for applied parts');
      for (const row of applied) {
        const input = prepared.find(p => p.part === row.part)!;
        const binding = bindings.find(b => isObject(b) && b.part === row.part);
        if (binding === undefined) {
          const bindingPath = `${path}.map_bindings[${String(row.part)}]`;
          const finding = { code: 'RIG_DEPTH_MAP_BINDING_MISSING', path: bindingPath,
            message: `${bindingPath}: no retained Parts map receipt (DEPTH_MAP_BINDING_ABSENT); numbered rig registrations are read-only — re-infer changed prepared inputs, run rig-parts depth-bind immediately after inference, keep the prepare manifest, each <map.binding.json> and depth-report.json in tracked project paths, and record current rig outputs with rig-create record rig --from <dir> --config <file>; reuse the existing map and receipt only when inputSha256 is unchanged, never bind an old map to new input` };
          const registeredAt = typeof record?.at === 'string' ? record.at : version.at;
          (typeof registeredAt === 'string' && Date.parse(registeredAt) < Date.parse(DEPTH_MAP_BINDING_SINCE) ? warnings : findings).push(finding);
        } else {
          if (!isObject(binding) || binding.spec !== DEPTH_MAP_BINDING_SPEC) throw Error('expected declared Parts map binding spec');
          const receipt = read(binding, DEPTH_MAP_BINDING_SPEC, false, false);
          if (!isDeepStrictEqual(Object.keys(receipt).sort(), ['inputSha256', 'mapSha256', 'part', 'spec'])
            || receipt.part !== row.part
            || digest(receipt.mapSha256, 'receipt.mapSha256') !== digest(row.mapSha256, 'report.mapSha256')
            || digest(receipt.inputSha256, 'receipt.inputSha256') !== digest(input.inputSha256, 'manifest.inputSha256')) throw Error('Parts map receipt disagrees with the applied map or prepared input');
        }
        const part = mappedParts.find(p => p.name === row.part);
        if (!part || !isObject(part.depth) || typeof part.name !== 'string' || !literal(part.name) || part.name.includes('/')
          || typeof part.depth.image !== 'string' || !literal(part.depth.image) || part.depth.image.includes('/')) throw Error('report part has no retained assembled depth declaration');
        const partDepth = part.depth;
        for (const field of ['sourceSha256', 'inputSha256'] as const) {
          if (digest(row[field], `report.${field}`) !== digest(input[field], `manifest.${field}`)) throw Error(`producer ${field} declarations disagree`);
        }
        if (digest(row.sourceSha256, 'report.sourceSha256') !== sha(outputBytes(`${outputRoot}/parts/${part.name}.png`))) throw Error('applied part art differs from the retained assembled part');
        if (digest(row.sheetSha256, 'report.sheetSha256') !== sha(outputBytes(`${outputRoot}/parts/${partDepth.image}`))) throw Error('applied sheet differs from the retained assembled sheet');
        const map = digest(row.mapSha256, 'report.mapSha256');
        const sources = sourceList(partDepth.sources, 'applied sheet sources');
        if (!sources.some(source => source.sha256 === map && source.from === part.from)) throw Error('applied map hash is absent from the assembled depth sources');
        if (row.near !== partDepth.near || row.zScale !== partDepth.zScale) throw Error('applied depth units disagree with the assembled declaration');
        if (!sheets.some(sheet => isObject(sheet.depth) && isDeepStrictEqual(sheet.depth.sources, sources)
          && sheet.depth.near === partDepth.near && sheet.depth.zScale === partDepth.zScale)) throw Error('rig consumed no sheet from the reported applied part');
      }
    }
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
  try { config = JSON.parse(bytesAt(dir, record.config_source).toString('utf8')); }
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
      const report: Json = JSON.parse(bytesAt(dir, reportBinding).toString('utf8'));
      const leftOut = isObject(report) && report.spec === 'rig-parts-depth-report/1' && isObject(report.selection) && Array.isArray(report.selection.leftOut)
        ? report.selection.leftOut.filter((p): p is string => typeof p === 'string' && p !== '')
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
  try { config = JSON.parse(bytesAt(dir, record.config_source).toString('utf8')); }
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
    const config: Json = JSON.parse(bytesAt(dir, record.config_source).toString('utf8'));
    if (!isObject(config) || depthBindingFindings(dir, version, config, record, []).length > 0) return false;
    const withoutDepth = (bytes: Buffer): JsonObject => {
      const doc: Json = JSON.parse(bytes.toString('utf8'));
      if (!isObject(doc) || !Array.isArray(doc.parts) || doc.parts.some(p => !isObject(p))) throw Error('invalid parts manifest');
      for (const part of doc.parts as JsonObject[]) delete part.depth;
      return doc;
    };
    return isDeepStrictEqual(withoutDepth(bytesAt(dir, record.depth.source_parts)), withoutDepth(bytesAt(dir, binding, true)));
  } catch { return false; }
}
