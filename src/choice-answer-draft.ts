import { readOwnerChat } from './owner-chat.ts';
import { validateCameraOptions, validateOtherCameraFragments } from './camera-choice.ts';
import { overrideFindings } from './overrides.ts';
import { readFileSync } from 'node:fs';
import { acknowledgedInterviewCitation } from './job-outbox.ts';
import { isDeepStrictEqual as equal } from 'node:util';
import { answered, asArray, checkProject, isObject, loadCollection, collectionAnswer, type Item } from './check.ts';
import { CURRENT_POST_QUESTION, SECTIONLESS_POST_ITEMS } from './waypoints.ts';
import { refuse } from './refusal.ts';
import { baselineOf } from './refusal-baseline.ts';
import { CHOICE_SPEC, ChoiceError, choiceVerbatim, compositionPickTimeFinding, interviewPickTimeFinding, literalFile, optionFile, recommendedValueOption, selection, sha256, validateChoice, validateContext, validateSet } from './choices.ts';
import { trackableBoundPaths } from './structure.ts';
import type { Json, JsonObject } from './templates.ts';
import { type Args, usage, itemAt, readText, jsonFile, checkNewAnswer } from './choice-writer-input.ts';
import { validateTiledTiming } from './choice-writer-timing.ts';

interface AnswerDraft {
  item: Item;
  answer: JsonObject;
  correction: boolean;
  assets: string[];
  validateTiming: () => void;
  warning?: { code: string; message: string };
}

export function prepareInterviewAnswer(
  dir: string, project: JsonObject, item: Item, opts: Args, now: number,
  chat: ReturnType<typeof readOwnerChat>, original: Buffer,
): AnswerDraft {
  const correction = answered(item.state);
  checkNewAnswer(dir,project,item);
  const binding = {path:opts.one['--set'] as string,sha256:opts.one['--sha256'] as string};
  const registered = item.record.pending_options;
  if (isObject(registered) && binding.sha256 !== registered.sha256) refuse('INTERVIEW_OPTIONS_STALE',`${item.path}: displayed set sha differs from the registered set; refresh the questionnaire`);
  if (!equal(registered,binding)) refuse('INTERVIEW_CHOICE_INVALID',`${item.path}: displayed set is not the registered pending set; register/refresh the shown options`);
  if (item.id === CURRENT_POST_QUESTION && item.record.pending_options_registered_at === undefined) {
    // Without a registration time, only the earlier release's unchanged bytes identify what the owner saw.
    let unchanged = false;
    try { unchanged = sha256(readFileSync(literalFile(dir, binding.path))) === binding.sha256; } catch { /* Refused below. */ }
    if (!unchanged) {
      refuse('INTERVIEW_OPTIONS_FILE', `${item.path}.pending_options: ${binding.path} changed after an earlier release registered it without a registration time; restore its original bytes and re-register it with rig-create interview-options ${item.id} <dir> --file ${binding.path}, which records the registration time, or register a fresh set`);
    }
  }
  const {set} = optionFile(dir,binding);
  if (item.id === CURRENT_POST_QUESTION) {
    const selectedId = opts.many['--pick']?.get(CURRENT_POST_QUESTION);
    const postAsk = asArray(set.asks).filter(isObject).find(a => a.id === CURRENT_POST_QUESTION);
    const postOptions = postAsk ? asArray(postAsk.options).filter(isObject) : [];
    const pickedPostOption = selectedId !== undefined ? postOptions.find(o => o.id === selectedId) : undefined;
    if (pickedPostOption?.kind === 'auto') {
      if (!recommendedValueOption(postOptions)) {
        refusePostDelegationNoRecommended(item, set, binding, selectedId!, postOptions);
      }
      if (!chat) {
        const relay = ownerChatRelayCommand(item.id, `${item.id}=${selectedId!}`, binding);
        refuse('POST_OWNER_CHOICE_REQUIRED', `${item.path}: option ${JSON.stringify(selectedId!)} delegates ${item.id}, and a delegated pick must be relayed with the owner's words; pass --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator> (${relay})`);
      }
    }
  }
  validateSet(project,item,set,loadCollection(dir)); validateContext(dir,project,set,now,true);
  validateCameraOptions(dir, set);
  const offered = asArray(set.asks).filter(isObject);
  const selected = opts.many['--pick'] ?? new Map<string,string>();
  if (selected.size !== offered.length || [...selected.keys()].some(k => !offered.some(a => a.id === k))) throw new ChoiceError('INTERVIEW_CHOICE_INVALID','pick exactly once per applicable ask in questionnaire order');
  let ownerDelegationReason: string | undefined;
  const picks: JsonObject[] = offered.map(ask => {
    const askOptions = asArray(ask.options).filter(isObject);
    const askId = String(ask.id);
    const selectedId = selected.get(askId);
    const pickedOption = askOptions.find(o => o.id === selectedId);
    if (!pickedOption) {
      const optionIds = askOptions.map(option => JSON.stringify(option.id)).join(', ');
      refuse('INTERVIEW_CHOICE_INVALID', `${item.path}: unknown option ${JSON.stringify(selectedId)} for ${askId}; choose a displayed option ID for --pick ${askId}=<option>: ${optionIds}`);
    }
    let option = pickedOption;
    if (option.kind === 'auto' && item.id === CURRENT_POST_QUESTION) {
      // validateSet guarantees asks === ['post_composition'] with one recommended value option.
      option = recommendedValueOption(askOptions)!;
      ownerDelegationReason = String(option.reason);
    }
    const pick: JsonObject = {ask:ask.id as Json,option_id:option.id as Json,shown:{label:option.label as Json,effect:option.effect as Json}};
    if (option.kind === 'other') {
      const textPath = opts.many['--other']?.get(String(ask.id)); const fragment = opts.many['--other-fragment']?.get(String(ask.id));
      const words = textPath ? readText(textPath) : undefined;
      if (typeof words !== 'string' || !words.trim()) throw new ChoiceError('INTERVIEW_CHOICE_INVALID','Other requires exact nonempty text');
      pick.other_text = words;
      if (fragment) pick.other_fragment = jsonFile(fragment);
    }
    return pick;
  });
  for (const flag of ['--other','--other-fragment']) for (const ask of opts.many[flag]?.keys() ?? []) if (!picks.some(p => p.ask === ask && 'other_text' in p)) usage(`${flag} supplied for non-Other ask ${ask}`);
  const otherScenes = validateOtherCameraFragments(dir, item.id, picks);
  const choice: JsonObject = {spec:CHOICE_SPEC,set:binding,picks};
  if (chat && item.id === CURRENT_POST_QUESTION && item.record.pending_options_registered_at !== undefined) {
    choice.registered_at = item.record.pending_options_registered_at;
  }
  if (ownerDelegationReason !== undefined) choice.delegation_reason = ownerDelegationReason;
  if (opts.one['--publication'] !== undefined) {
    const publication = acknowledgedInterviewCitation(dir, opts.one['--job']!, opts.one['--publication'],
      { questionId: item.id, setId: String(set.id), ...binding }, original);
    if (!publication) refuse('INTERVIEW_PUBLICATION_INVALID', `${item.path}.choice.publication: the cited Review publication does not seal this exact question and option set; use its original --job and --publication IDs and the shown --set and --sha256`);
    choice.publication = publication;
  }
  if (opts.one['--note-file']) choice.note = readText(opts.one['--note-file']);
  const result = selection(set,choice);
  if (result.autos.length && SECTIONLESS_POST_ITEMS.includes(item.id)) {
    const askOptions = asArray(offered[0]?.options).filter(isObject);
    const valueIds = askOptions.filter(o => o.kind === 'value' && typeof o.id === 'string').map(o => String(o.id));
    refusePostOwnerChoice(item.id, selected.get(item.id), valueIds, binding);
  }
  const ownerRelayVerbatim = choice.registered_at !== undefined || ownerDelegationReason !== undefined || result.autos.length > 0;
  const verbatim = chat && ownerRelayVerbatim ? chat.owner_words! : choiceVerbatim(picks, choice.note);
  const answer: JsonObject = {delegated:result.delegated,...(ownerDelegationReason !== undefined ? {owner_delegated:true} : {}),by:opts.one['--by'],at:new Date(now).toISOString(),verbatim,source:opts.one['--source'] ?? 'review questionnaire',choice,asks:result.asks};
  if (chat) {
    answer.owner_words = chat.owner_words!;
    answer.said_at = chat.said_at!;
    answer.relayed_by = chat.relayed_by!;
    answer.source = chat.source!;
    answer.relay_chronology_checked = true;
  }
  if (result.value !== undefined) answer.value = result.value;
  if (result.autos.length) answer.agent_decision = {covers:result.autos.join(',')};
  if (isObject(item.raw) && typeof item.raw.basis === 'string') answer.basis = item.raw.basis === 'inherited' ? (item.state.state === 'silent' ? 'own' : 'overridden') : item.raw.basis;
  if (answer.basis === 'overridden') {
    const collection = loadCollection(dir);
    const prior = item.raw as JsonObject;
    const inherited = prior.basis === 'inherited' ? prior : prior.overrides === undefined ? asArray(item.record.history).filter(isObject).reverse().find(a => a.basis === 'inherited') : undefined;
    if (inherited !== undefined) {
      const from = isObject(inherited.from) ? inherited.from : {};
      const source = collection !== null && typeof from.question === 'string' ? collectionAnswer(collection, from.question) : undefined;
      answer.overrides = { collection: from.collection ?? null, question: from.question ?? null, collection_answer_at: isObject(source) ? source.at ?? null : null };
    } else if (prior.overrides !== undefined) answer.overrides = structuredClone(prior.overrides);
    answer.why_verbatim = null;
    if (opts.one['--why-file']) {
      try { answer.why_verbatim = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(opts.one['--why-file'])); }
      catch { refuse('OVERRIDE_REASON_MISSING', `${item.path}: --why-file must be readable UTF-8; ask for and retain the user's exact nonblank reason`); }
    }
    const findings = overrideFindings(answer, collection, item.path);
    if (findings.length) refuse(findings[0]!.code, findings[0]!.message);
  } else if (opts.one['--why-file']) usage('--why-file applies only to a member override');
  if (result.autos.length || result.pending.length) {
    answer.refusal_baseline = [...baselineOf(checkProject(dir,project,{now}))].map(([key,count]) => {
      const [code,path] = JSON.parse(key) as [string,string];
      return {code,path,count};
    });
  }
  const checkedSet = validateChoice(dir,project,item,answer);
  const timing = interviewPickTimeFinding(answer, checkedSet, item.path) ?? compositionPickTimeFinding(project, answer, checkedSet, item.path, true);
  // An unstamped pending set was registered by an earlier release; its other times still bind the pick.
  const earlierRegistration = timing?.code === 'POST_COMPOSITION_PICK_CHRONOLOGY' && choice.registered_at === undefined
    && timing.path === `${item.path}.choice.registered_at`;
  if (timing && !earlierRegistration) refuse(timing.code, timing.message);
  const timingValues = !result.pending.length && answer.value !== undefined ? [{ value: answer.value, path: `${item.path}.value` }] : [];
  const validateTiming = () => validateTiledTiming(dir, project, item.id, timingValues, now);
  validateTiming();
  return { item, answer, correction, assets: trackableBoundPaths(dir, otherScenes.map(scene => scene.path)), validateTiming,
    ...(timing && earlierRegistration ? { warning: timing } : {}) };
}

export function applyInterviewAnswer(dir: string, next: JsonObject, draft: AnswerDraft): void {
  const item = itemAt(next, dir, draft.item.id);
  if (item.raw !== null && item.raw !== undefined) {
    const prior = [item.raw];
    if (isObject(item.raw) && item.raw.basis === 'inherited' && (item.state.state === 'user' || item.state.state === 'delegated')) prior.push(structuredClone(item.state.answer));
    item.record.history = [...asArray(item.record.history),...prior];
  }
  item.record[item.kind === 'framing' ? 'answer' : 'guide'] = draft.answer;
  delete item.record.pending_options;
  delete item.record.pending_options_registered_at;
}

export const INTERVIEW_OWNER_CHAT_REMEDY = 'interview-answer <question> --set <id> --sha256 <hash> --pick <option> --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator>';

function ownerChatRelayCommand(id: string, option = `${id}=<option>`, binding?: { path: string; sha256: string }): string {
  return INTERVIEW_OWNER_CHAT_REMEDY
    .replace('<question>', id)
    .replace('<id>', binding?.path ?? '<id>')
    .replace('<hash>', binding?.sha256 ?? '<hash>')
    .replace('<option>', option);
}

function refusePostDelegationNoRecommended(
  item: Item, set: JsonObject, binding: { path: string; sha256: string }, pickedOptionId: string, options: JsonObject[],
): never {
  const concreteIds = options.filter(o => o.kind !== 'auto' && typeof o.id === 'string').map(o => String(o.id));
  const relay = ownerChatRelayCommand(item.id, `${item.id}=<option>`, binding);
  refuse('POST_DELEGATION_NO_RECOMMENDED', `${item.path}: option set ${String(set.id ?? binding.path)} has no recommended option for delegated pick ${JSON.stringify(pickedOptionId)} (available options: ${concreteIds.join(', ') || 'none'}); ask the owner in chat for a concrete pick and relay one of those option ids with ${relay}`);
}

export function refusePostOwnerChoice(
  id: string, refusedOptionId?: string, valueIds?: readonly string[], binding?: { path: string; sha256: string },
): never {
  if (refusedOptionId !== undefined) {
    const listed = valueIds?.length ? ` (${valueIds.join(', ')})` : '';
    const relay = ownerChatRelayCommand(id, `${id}=<value-option>`, binding);
    refuse('POST_OWNER_CHOICE_REQUIRED', `interview.post.items[${id}].guide: option ${JSON.stringify(refusedOptionId)} delegates ${id}, which requires a concrete owner choice; ask the owner in chat for a value option${listed} (or Other with their words) and relay that pick with ${relay}`);
  }
  refuse('POST_OWNER_CHOICE_REQUIRED', `interview.post.items[${id}].guide: interview-decision cannot decide ${id}; ask the owner in chat and relay their pick with ${ownerChatRelayCommand(id)}`);
}
