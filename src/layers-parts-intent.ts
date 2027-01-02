import type { PostRebuild } from './post-rebuild.ts';
import { canWriteFromComposition } from './composition-writer.ts';
import { composeTilesIdle } from './compose-wind.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { isObject, type Item } from './check-context.ts';
import { shellWord } from './job-acts.ts';
import type { Json, JsonObject } from './templates.ts';
import { SceneError } from './scene.ts';
import { matchesCitationSurface, resolveAnswerValue } from './scene-authority.ts';
import { DirectionError, directionBytes, directionJson } from './direction.ts';

export const DIRECTION_INTENT_PATH = 'specs/direction/intent.json';
export const directionIntentCommand = (dir: string) => `rig-create direction write ${shellWord(dir)} --file ${DIRECTION_INTENT_PATH}`;
export const COMPOSITION_ONLY_DIRECTION = 'Cite only citations.composition from the current post_composition pick. Use its selected duration for the looping take and seal the direction spec.';

export function canOfferCompositionWriter(project: JsonObject, item: Item | undefined, rebuild?: PostRebuild): boolean {
  const current = isObject(project.current) ? project.current : undefined;
  const adoptedInputs = [current?.rig, current?.motion].some(output => isObject(output) && isObject(output.adopted));
  return !adoptedInputs && (!rebuild || rebuild.compositionOnly) && canWriteFromComposition(item);
}

export type TiledDirectionIntent = { duration: number; repair?: string };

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
