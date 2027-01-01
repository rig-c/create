import { sameChoiceValue } from './choices-fragments.ts';
import { SCENE_CHOICE_MISSING, SCENE_CHOICE_MISSING_REMEDY } from './scene-authority-spec.ts';
import { isObject, sceneFail, text } from './scene-shape.ts';
import type { Json, JsonObject } from './templates.ts';

/** Check the retained fields that selection and choice-verbatim rendering stringify. */
export function sceneChoiceRule(set: JsonObject, choice: JsonObject): string {
  if (!isObject(set.assembly) || !text(set.assembly.rule)
    || !Array.isArray(set.asks) || set.asks.length !== 1 || !isObject(set.asks[0]) || set.asks[0].id !== 'post_composition') {
    throw Error('invalid post_composition ask or assembly');
  }
  const pick = Array.isArray(choice.picks) && choice.picks[0];
  if (!isObject(pick) || !text(pick.option_id) || !isObject(pick.shown) || !text(pick.shown.label) || !text(pick.shown.effect)) {
    throw Error('invalid post_composition pick');
  }
  return set.assembly.rule;
}

export function delegatedSceneValue(
  answer: JsonObject,
  itemPath: string,
  rule: string,
  assemble: (rule: string, fragments: Json[]) => Json,
): { value: Json; valuePath: string } {
  const path = `${itemPath}.agent_decision`;
  const missing = (field: string, why: string): never =>
    sceneFail(SCENE_CHOICE_MISSING, path + field, why, SCENE_CHOICE_MISSING_REMEDY);
  const decision = answer.agent_decision;
  // Retained direction@3 decisions can omit covers. The single fragment must still name the delegated ask.
  if (!isObject(decision) || decision.by !== 'agent' || !text(decision.at) || !Number.isFinite(Date.parse(decision.at))
    || !text(answer.at) || Date.parse(decision.at) < Date.parse(answer.at)
    || !text(decision.reasoning) || (Object.hasOwn(decision, 'covers') && decision.covers !== 'post_composition')
    || decision.value === undefined || decision.value === null || !Array.isArray(decision.fragments)) {
    return missing('', 'complete the delegated post_composition agent_decision before assembling an agent scene');
  }
  const [frag] = decision.fragments;
  if (decision.fragments.length !== 1 || !isObject(frag) || frag.ask !== 'post_composition' || frag.fragment === undefined) {
    return missing('.fragments', 'delegated post_composition decision must supply exactly one post_composition fragment');
  }
  let assembled: Json;
  try { assembled = assemble(rule, [frag.fragment]); }
  catch { return missing('.value', 'delegated post_composition fragment cannot be assembled'); }
  if (!sameChoiceValue(decision.value, assembled)) {
    return missing('.value', 'delegated post_composition decision value differs from its assembled fragment');
  }
  return { value: decision.value, valuePath: `${path}.value` };
}
