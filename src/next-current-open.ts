import { answerValueCandidates } from './answer-value-candidates.ts';
import { BUST_DEFAULT, MESHES_WAYPOINT } from './meshes-bust.ts';
import { currentRigConfigBinding, readBoundFileBytes } from './current.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { asArray, isObject, type CheckReport, type Item } from './check-context.ts';
import { collectItems, loadCollection } from './check-interview.ts';
import { shellWord } from './job-acts.ts';
import { type CurrentPublicationOutput } from './job-outbox.ts';
import { ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED } from './stage-progress.ts';
import type { Json, JsonObject } from './templates.ts';
import type { NextMove } from './next-report.ts';
import { OPEN_REVIEW_HOST } from './next-move-commands.ts';

export function currentOpenMove(
  dir: string,
  project: JsonObject,
  report: CheckReport,
  kind: CurrentPublicationOutput,
  required = false,
): NextMove | undefined {
  const path = `current.${kind}`;
  const node = isObject(project.current) ? project.current[kind] : undefined;
  if (!isObject(node)) return;
  if (kind === 'direction' && !asArray(node.built_from).filter(isObject).some(entry => entry.path === CURRENT_DIRECTION_PATH)) return;
  if (report.refusals.some(r => r.code !== ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED
    && (r.path === path || r.path.startsWith(`${path}.`)))) return;
  if (report.warnings.some(w => w.code === 'OUTPUT_STALE' && w.path === path)) return;
  const guidance = kind === 'rig'
    ? 'run the first open in the background; later opens publish into the running host and exit. Check the owner chat for this rig’s link and send it once if it has not already been shared. Continue without waiting for a reply.'
    : OPEN_REVIEW_HOST;
  const note = kind === 'rig' ? recordedRigBustNote(dir, project) : undefined;
  return {
    role: 'agent',
    field: path,
    awaits: path,
    command: currentOpenCommand(dir, kind),
    act: required ? `Publish the recorded direction to Review before advancing to accepted. ${guidance}.`
      : `optional: publish the recorded ${kind} output to Review to look together and comment; ${guidance}${note ? `\n${note}` : ''}`,
  };
}

export function currentOpenCommand(dir: string, kind: CurrentPublicationOutput): string {
  return `rig-create job open ${shellWord(dir)} --current ${kind} --reviewer '<reviewer>' --role owner`;
}

export function bustExclusionReason(item: Item | undefined): string | undefined {
  if (item === undefined) return;
  const { state } = item;
  if (state.state !== 'user' && state.state !== 'delegated') return;
  const bust = answerValueCandidates(state.answer, item.path)
    .filter(candidate => state.state === 'user' || candidate.kind !== 'value')
    .map(({ value }) => isObject(value) ? value.bust : undefined)
    .findLast(value => value === BUST_DEFAULT || (isObject(value) && value.excluded === true
      && typeof value.reason === 'string' && value.reason.trim() !== ''));
  if (isObject(bust) && typeof bust.reason === 'string') return bust.reason;
}

function recordedRigBustNote(dir: string, project: JsonObject): string | undefined {
  const meshes = collectItems(project, { collection: loadCollection(dir, project) }).find(item => item.id === MESHES_WAYPOINT);
  const state = meshes?.state;
  if (!(state?.state === 'user' || (state?.state === 'delegated' && state.decided))
    || bustExclusionReason(meshes) !== undefined) return;
  const binding = currentRigConfigBinding(dir, project);
  const bytes = binding && readBoundFileBytes(dir, binding.path, binding.sha256);
  if (!binding || !bytes) return;
  let spec: Json;
  try { spec = JSON.parse(bytes.toString('utf8')); }
  catch { return; }
  if (!isObject(spec) || (spec.meshes !== undefined && !isObject(spec.meshes))) return;
  const configuredMeshes = spec.meshes ?? {};
  if (Object.values(configuredMeshes).some(mesh => isObject(mesh) && isObject(mesh.contour) && 'bust' in mesh.contour)) return;
  return `The recorded meshes decision keeps the bust, but the bound rig config ${shellWord(binding.path)} has no contour.bust. When rebuilding a kept bust, use the owner’s supplied rig-pixel landmarks with rig-parts propose --bust-landmarks <file>. Omitting the bust would change the meshes decision.`;
}
