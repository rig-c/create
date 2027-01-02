/** Project explicit picks and later Auto contributions into the answer record. */
import { isDeepStrictEqual as equal } from 'node:util';
import { asArray, isObject } from './review-versions.ts';
import { assemble, checkConstraints, sameChoiceValue } from './choices-fragments.ts';
import type { Json, JsonObject } from './templates.ts';

interface FragmentChecks {
  text: (value: Json | undefined) => value is string;
  badChoice: (why: string) => never;
  invalid: (why: string) => never;
}

interface SelectionChecks extends FragmentChecks {
  spec: string;
}

export function choiceVerbatim(picks: JsonObject[], note?: Json): string {
  const body = picks.map(pick => {
    const shown = pick.shown as JsonObject;
    const other = pick.other_text === undefined ? '' : `\n${String(pick.other_text)}`;
    return `${String(shown.label)}\n${String(shown.effect)}${other}`;
  }).join('\n\n');
  return body + (note === undefined ? '' : `\n${String(note)}`);
}

export interface Selection {
  value?: Json;
  delegated: boolean;
  asks: JsonObject[];
  autos: string[];
  pending: string[];
  fragments: Map<string, Json>;
}

export function projectSelection(set: JsonObject, choice: JsonObject,
  { spec, text, badChoice, invalid }: SelectionChecks): Selection {
  if (choice.spec !== spec || !Array.isArray(choice.picks) || (choice.note !== undefined && typeof choice.note !== 'string')) {
    return badChoice('choice needs spec, ordered picks and optional exact note');
  }
  const entries = asArray(set.asks);
  const asks = entries.filter(isObject);
  const picks = choice.picks.filter(isObject);
  if (!asks.length || asks.length !== entries.length
    || picks.length !== choice.picks.length || !equal(picks.map(p => p.ask), asks.map(a => a.id))) {
    return badChoice('pick exactly once per ask in questionnaire order');
  }
  const fragments = new Map<string, Json>();
  const autos: string[] = [];
  const pending: string[] = [];
  const coverage: JsonObject[] = [];
  for (const [i, pick] of picks.entries()) {
    const ask = asks[i]!;
    const option = text(pick.option_id) ? asArray(ask.options).filter(isObject).find(o => o.id === pick.option_id) : undefined;
    if (!option || !equal(pick.shown, { label: option.label, effect: option.effect })) {
      return badChoice('unknown pick or shown text differs from the retained option');
    }
    const askId = String(ask.id);
    if (option.kind === 'other') {
      if (!text(pick.other_text)) badChoice('Other requires exact nonempty text');
      if (Object.hasOwn(pick, 'other_fragment')) fragments.set(askId, pick.other_fragment as Json);
      else pending.push(askId);
    } else {
      if (Object.hasOwn(pick, 'other_text') || Object.hasOwn(pick, 'other_fragment')) badChoice('only Other has other_text/other_fragment');
      if (option.kind === 'auto') autos.push(askId);
      else fragments.set(askId, option.fragment as Json);
    }
    coverage.push({ id: ask.id as Json, state: option.kind === 'auto' ? 'delegated' : pending.includes(askId) ? 'other-pending' : 'user' });
  }
  const assembly = set.assembly;
  if (!isObject(assembly) || typeof assembly.rule !== 'string') return invalid('assembly.rule must be single, concat or merge');
  const rule = assembly.rule;
  const user = [...fragments.values()];
  const userValue = user.length ? assemble(rule, user, badChoice, invalid) : undefined;
  return { value: pending.length ? null : userValue, delegated: autos.length === asks.length, asks: coverage, autos, pending, fragments };
}

export function recommendedValueOption(options: readonly JsonObject[]): JsonObject | undefined {
  return options.find(o => o.kind === 'value' && o.recommended === true);
}

interface DecisionChecks extends FragmentChecks {
  date: (value: Json | undefined) => number;
  fail: (code: string, why: string) => never;
  validateContextAt: (at: number) => void;
}

export function validateProjectedDecision(set: JsonObject, choice: JsonObject, answer: JsonObject, projected: Selection,
  { date, text, badChoice, invalid, fail, validateContextAt }: DecisionChecks): void {
  const decision = answer.agent_decision;
  const assembly = set.assembly;
  if (!isObject(assembly) || typeof assembly.rule !== 'string') return invalid('assembly.rule must be single, concat or merge');
  const rule = assembly.rule;
  const objects = (value: Json | undefined) => asArray(value).filter(isObject);
  if (isObject(decision) && equal(Object.keys(decision), ['covers']) && decision.covers === projected.autos.join(',') && projected.autos.length) {
    checkConstraints(set, choice, projected.fragments, { objects, asArray, fail });
    return;
  }
  if (decision !== undefined) {
    if (!isObject(decision) || !projected.autos.length || !text(decision.by) || !text(decision.reasoning)
      || date(decision.at) < date(answer.at) || !Number.isFinite(date(decision.at)) || decision.covers !== projected.autos.join(',')
      || !Array.isArray(decision.fragments) || !equal(objects(decision.fragments).map(f => f.ask), projected.autos)
      || objects(decision.fragments).length !== decision.fragments.length || objects(decision.fragments).some(f => !Object.hasOwn(f, 'fragment'))) {
      return badChoice('decision must record exactly the auto asks in order, exact covers, author, clock and reasoning');
    }
    validateContextAt(date(decision.at));
    const entries = objects(decision.fragments);
    const assembled = assemble(rule, entries.map(f => f.fragment as Json), badChoice, invalid);
    if (!sameChoiceValue(decision.value, assembled)) badChoice('agent_decision.value differs from its per-ask fragments');
    for (const entry of entries) projected.fragments.set(String(entry.ask), entry.fragment as Json);
  }
  const asks = objects(set.asks);
  if (projected.fragments.size === asks.length) {
    assemble(rule, asks.map(ask => projected.fragments.get(String(ask.id)) as Json), badChoice, invalid);
  }
  checkConstraints(set, choice, projected.fragments, { objects, asArray, fail });
}
