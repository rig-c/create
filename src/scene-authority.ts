/** Agent scene authority: every agent-authored scene derives from a recorded post_composition choice or decided delegation. */
import { isDeepStrictEqual as equal } from 'node:util';
import { asArray, isObject, type Ctx, type Finding } from './check-context.ts';
import { collectItems, loadCollection } from './check-interview.ts';
import { CHOICE_SPEC, OPTIONS_SPEC, assembleFragments, literalFile, matchesChoiceVerbatim, optionFile, ownerDelegationValid, sameChoiceValue, selection } from './choices.ts';
import { matchesOwnerChatQuote } from './owner-chat.ts';
import { checkPlateReceipt } from './plate-receipt.ts';
import { answersOf } from './provenance.ts';
import {
  SCENE_CHOICE_MISMATCH, SCENE_CHOICE_MISSING, SCENE_CHOICE_MISSING_REMEDY as MISSING_REMEDY,
  MISMATCH_REMEDY, assertPlatesMatchSpec, parseAgentSceneValue, type AgentSceneSpec,
} from './scene-authority-spec.ts';
import { delegatedSceneValue, sceneChoiceRule } from './scene-authority-choice.ts';
import { bindSceneReader, sceneJson } from './scene-evidence.ts';
import { plateRecord } from './scene-plates.ts';
import { pathShape, sceneAuthor, sceneCitation, sceneFail, text } from './scene-shape.ts';
import type { Json, JsonObject } from './templates.ts';

export type { AgentRoleSpec, AgentSceneSpec } from './scene-authority-spec.ts';
export { SCENE_CHOICE_MISMATCH, SCENE_CHOICE_MISSING, MISSING_REMEDY as SCENE_CHOICE_MISSING_REMEDY, parseAgentSceneValue, sceneAuthor };

const { sceneBytes } = bindSceneReader(literalFile);

export function postCompositionSetOffersScene(set: JsonObject): boolean {
  if (set.schema !== OPTIONS_SPEC || set.question !== 'post_composition') return false;
  const rule = set.assembly === undefined ? 'single' : isObject(set.assembly) && set.assembly.rule;
  if (typeof rule !== 'string') return false;
  for (const ask of asArray(set.asks).filter(isObject)) {
    if (ask.id !== 'post_composition') continue;
    for (const option of asArray(ask.options).filter(isObject)) {
      if (option.kind !== 'value' || !Object.hasOwn(option, 'fragment')) continue;
      try {
        const assembled = assembleFragments(rule, [option.fragment as Json]);
        if (isObject(assembled) && isObject(assembled.scene)) return true;
      } catch {
        // Malformed option fragments cannot supply a scene binding.
      }
    }
  }
  return false;
}

export function matchesCitationSurface(answer: JsonObject, citation: JsonObject): boolean {
  if (citation.delegated === true) {
    return (
      answer.delegated === true ||
      asArray(answer.asks).some(ask => isObject(ask) && ask.id === 'post_composition' && ask.state === 'delegated') ||
      isObject(answer.agent_decision)
    );
  }
  const quote = citation.quote;
  if (text(quote)) {
    return (
      (typeof answer.verbatim === 'string' && answer.verbatim.includes(quote)) ||
      (citation.guide === 'post_composition' && matchesOwnerChatQuote(answer, quote)) ||
      asArray(answer.additions).some(add => isObject(add) && typeof add.verbatim === 'string' && add.verbatim.includes(quote))
    );
  }
  return false;
}

export function resolveAnswerValue(
  dir: string,
  itemPath: string,
  answer: JsonObject,
  citation: JsonObject,
  snapshots?: Map<string, Buffer>,
): { value: Json | undefined; valuePath: string } {
  if (!isObject(answer.choice) || answer.choice.spec !== CHOICE_SPEC) {
    sceneFail(
      SCENE_CHOICE_MISSING,
      `${itemPath}.choice`,
      'agent scene assembly requires a recorded interview-choice@1 on post_composition',
      MISSING_REMEDY,
    );
  }
  if (!isObject(answer.choice.set) || !pathShape(answer.choice.set.path)) {
    sceneFail(SCENE_CHOICE_MISSING, `${itemPath}.choice.set`, 'post_composition choice requires a retained option set binding', MISSING_REMEDY);
  }
  if (snapshots) sceneBytes(dir, answer.choice.set.path, 'SCENE_CITATION_MISSING', snapshots);
  let set: JsonObject;
  try {
    set = optionFile(dir, answer.choice.set).set;
  } catch {
    return sceneFail(SCENE_CHOICE_MISSING, `${itemPath}.choice.set`, 'post_composition option set is missing or changed', MISSING_REMEDY);
  }
  let selected: ReturnType<typeof selection>;
  let rule: string;
  try {
    if (set.schema !== OPTIONS_SPEC || set.question !== 'post_composition'
      || !text(answer.by) || answer.by.trim().toLowerCase() === 'agent'
      || !text(answer.at) || !Number.isFinite(Date.parse(answer.at))) throw Error('invalid human choice identity');
    rule = sceneChoiceRule(set, answer.choice);
    selected = selection(set, answer.choice);
    if (answer.delegated !== selected.delegated || !equal(answer.asks, selected.asks)
      || !matchesChoiceVerbatim('post_composition', answer, answer.choice, selected, itemPath)) throw Error('choice projection differs');
    if (!ownerDelegationValid('post_composition', set, answer, selected)) throw Error('invalid owner_delegated');
  } catch {
    return sceneFail(SCENE_CHOICE_MISSING, `${itemPath}.choice`, 'post_composition choice does not match its retained option set', MISSING_REMEDY);
  }
  if (citation.delegated === true) {
    if (!selected.delegated || !selected.autos.includes('post_composition')) {
      sceneFail(SCENE_CHOICE_MISSING, `${itemPath}.choice`, 'cited post_composition choice did not delegate post_composition', MISSING_REMEDY);
    }
    return delegatedSceneValue(answer, itemPath, rule, assembleFragments);
  }
  if (selected.delegated || selected.pending.length > 0 || selected.value === undefined || selected.value === null || !sameChoiceValue(answer.value, selected.value)) {
    sceneFail(
      SCENE_CHOICE_MISSING,
      `${itemPath}.value`,
      'post_composition choice must have a resolved non-pending value from the retained option set',
      MISSING_REMEDY,
    );
  }
  if (typeof citation.quote !== 'string' || !citation.quote.trim()
    || !(matchesOwnerChatQuote(answer, citation.quote)
      || typeof answer.verbatim === 'string' && answer.verbatim.includes(citation.quote))) {
    sceneFail(
      SCENE_CHOICE_MISSING,
      `${itemPath}.verbatim`,
      'agent scene citation must quote the exact relayed owner words or the retained post_composition choice verbatim',
      MISSING_REMEDY,
    );
  }
  return { value: answer.value, valuePath: `${itemPath}.value` };
}

/** Resolve the cited post_composition scene spec for an agent scene write before falling back to any stage rect. */
export function resolveAgentCitationSpec(
  dir: string,
  project: JsonObject,
  citation: Json,
  snapshots?: Map<string, Buffer>,
): AgentSceneSpec {
  const collection = loadCollection(dir);
  const items = collectItems(project, { collection });
  const item = items.find(value => value.id === 'post_composition');
  if (!item) sceneFail('SCENE_CITATION_MISSING', 'scene.plates[0].citation', 'cite a recorded post_composition answer or decided delegation');
  if (!sceneCitation(citation)) {
    sceneFail('SCENE_CITATION_MISSING', 'scene.plates[0].citation', 'cite post_composition with asks and a quote or delegated:true');
  }
  const currentAnswer =
    item.state.state === 'user' || item.state.state === 'delegated'
      ? item.state.answer
      : isObject(item.raw)
        ? item.raw
        : null;
  if (!currentAnswer) {
    sceneFail('SCENE_CITATION_MISSING', 'scene.plates[0].citation', 'cite a recorded post_composition answer or decided delegation');
  }
  if (!matchesCitationSurface(currentAnswer, citation)) {
    const historical = answersOf(item, { collection }).some(answer => matchesCitationSurface(answer, citation));
    if (historical) {
      sceneFail(SCENE_CHOICE_MISMATCH, 'scene.plates[0].citation', 'agent scene must cite the current post_composition choice or decided delegation', MISMATCH_REMEDY);
    }
    sceneFail('SCENE_CITATION_MISSING', 'scene.plates[0].citation', 'cite a recorded post_composition answer or decided delegation');
  }
  const { value, valuePath } = resolveAnswerValue(dir, item.path, currentAnswer, citation, snapshots);
  return parseAgentSceneValue(value, valuePath);
}

export function validateAgentPlateRegistration(dir: string, project: JsonObject, plates: JsonObject[], snapshots?: Map<string, Buffer>): void {
  for (const [index, plate] of plates.entries()) {
    const record = isObject(plate) && plateRecord(project, plate);
    const path = `scene.plates[${index}].registered`;
    if (!record || !pathShape(plate.path)) {
      sceneFail('SCENE_PLATE_UNREGISTERED', path, 'register this exact path and sha256 as an input or a prepared-input receipt');
    }
    const { entry, kind, ref } = record;
    if (kind === 'input') {
      const bytes = sceneBytes(dir, plate.path, 'SCENE_PLATE_CHANGED', snapshots);
      if (entry.bytes !== bytes.length || !Number.isSafeInteger(entry.bytes)
        || !text(entry.origin) || !text(entry.at) || !Number.isFinite(Date.parse(entry.at))) {
        sceneFail('SCENE_INPUT_RECEIPT_MISSING', path, 'candidate lacks input-writer metadata {path,sha256,bytes,origin,at}',
          'register a new source name with rig-create input add <path> --origin … and select it in a post_composition choice relayed with rig-create interview-answer post_composition --owner-chat');
      }
      continue;
    }
    if (!isObject(entry.receipt) || typeof entry.receipt.path !== 'string') {
      sceneFail('SCENE_PLATE_UNREGISTERED', path, 'agent scene derived plate requires a bound rig-parts-plate-receipt/1 receipt');
    }
    const receipt = entry.receipt.path;
    const bytes = sceneBytes(dir, receipt, snapshots ? 'SCENE_FILE_CHANGED' : 'SCENE_PLATE_UNREGISTERED', snapshots);
    sceneJson(bytes, receipt, 'SCENE_PLATE_UNREGISTERED');
    const findings: Finding[] = [];
    checkPlateReceipt({ dir, refusals: findings }, entry, ref);
    if (findings.length) sceneFail('SCENE_PLATE_UNREGISTERED', path, 'agent scene derived plate has an invalid rig-parts-plate-receipt/1 receipt');
  }
}

export function validateAgentSceneAuthority(
  dir: string,
  project: JsonObject,
  doc: JsonObject,
  ctx: Ctx,
  snapshots?: Map<string, Buffer>,
  current = false,
): void {
  const plates = doc.plates as JsonObject[];
  validateAgentPlateRegistration(dir, project, plates, snapshots);
  const item = ctx.items.find(value => value.id === 'post_composition');
  if (!item) sceneFail('SCENE_CITATION_MISSING', 'scene.plates[0].citation', 'cite a recorded post_composition answer or decided delegation');
  if (plates.length === 2) {
    const first = plates[0]!.citation as JsonObject;
    const second = plates[1]!.citation as JsonObject;
    if ((first.delegated === true) !== (second.delegated === true)) {
      sceneFail(
        SCENE_CHOICE_MISMATCH,
        'scene.plates[1].citation',
        'background and foreground plates must cite the same post_composition choice or decided delegation',
        MISMATCH_REMEDY,
      );
    }
  }
  const allAnswers = answersOf(item, ctx);
  const currentPool =
    item.state.state === 'user' || item.state.state === 'delegated'
      ? [item.state.answer]
      : isObject(item.raw)
        ? [item.raw]
        : [];
  const pool = current ? currentPool : allAnswers.length > 0 ? allAnswers : currentPool;
  const matching = pool.filter(answer => plates.every(plate => matchesCitationSurface(answer, plate.citation as JsonObject)));
  if (matching.length === 0) {
    if (current && allAnswers.some(answer => plates.every(plate => matchesCitationSurface(answer, plate.citation as JsonObject)))) {
      sceneFail(SCENE_CHOICE_MISMATCH, 'scene.plates[0].citation', 'agent scene must cite the current post_composition choice or decided delegation', MISMATCH_REMEDY);
    }
    if (plates.length === 2 && pool.some(a => matchesCitationSurface(a, plates[0]!.citation as JsonObject)) && pool.some(a => matchesCitationSurface(a, plates[1]!.citation as JsonObject))) {
      sceneFail(
        SCENE_CHOICE_MISMATCH,
        'scene.plates[1].citation',
        'background and foreground plates must cite the same post_composition choice or decided delegation',
        MISMATCH_REMEDY,
      );
    }
    sceneFail('SCENE_CITATION_MISSING', 'scene.plates[0].citation', 'cite a recorded post_composition answer or decided delegation');
  }
  const validSpecs: AgentSceneSpec[] = [];
  let firstError: unknown;
  for (const answer of matching) {
    try {
      const { value, valuePath } = resolveAnswerValue(dir, item.path, answer, plates[0]!.citation as JsonObject, snapshots);
      validSpecs.push(parseAgentSceneValue(value, valuePath));
    } catch (error) {
      if (!firstError) firstError = error;
    }
  }
  if (validSpecs.length === 0) throw firstError;
  let firstMismatch: unknown;
  for (const spec of validSpecs) {
    try {
      assertPlatesMatchSpec(plates, spec);
      return;
    } catch (error) {
      if (!firstMismatch) firstMismatch = error;
    }
  }
  throw firstMismatch;
}
