/** Assembly and constraint matching operate on JSON contributions without reading the project. */
import { isDeepStrictEqual as equal } from 'node:util';
import type { Json, JsonObject } from './templates.ts';

type Refuse = (why: string) => never;

// JSON.stringify would silently turn a non-finite number anywhere in the contribution into null.
export function finiteFragment(value: Json): boolean {
  const pending = [value];
  while (pending.length) {
    const entry = pending.pop();
    if (typeof entry === 'number' && !Number.isFinite(entry)) return false;
    if (entry !== null && typeof entry === 'object') {
      for (const child of Object.values(entry)) pending.push(child);
    }
  }
  return true;
}

export function assemble(rule: string, fragments: Json[], badChoice: Refuse, invalid: Refuse): Json {
  if (!fragments.every(finiteFragment)) badChoice('use finite numbers in choice fragments');
  if (rule === 'single') {
    if (fragments.length !== 1) badChoice('single needs exactly one contribution');
    return fragments[0] as Json;
  }
  if (rule === 'concat') {
    if (fragments.some(f => !Array.isArray(f))) badChoice('concat contributions must be arrays');
    return fragments.flatMap(f => f as Json[]);
  }
  if (rule === 'merge') {
    const result: JsonObject = {};
    for (const fragment of fragments) {
      if (fragment === null || typeof fragment !== 'object' || Array.isArray(fragment)) badChoice('merge contributions must be objects');
      for (const [key, value] of Object.entries(fragment)) {
        if (Object.hasOwn(result, key)) badChoice(`merge key collision: ${key}`);
        Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true });
      }
    }
    return result;
  }
  return invalid('assembly.rule must be single, concat or merge');
}

// JSON.stringify stores -0 as 0. Retained input files still parse their original numbers.
function normalizeChoiceZero(value: Json): Json {
  if (value === 0) return 0;
  if (Array.isArray(value)) return value.map(normalizeChoiceZero);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, normalizeChoiceZero(entry)]));
  return value;
}

export function sameChoiceValue(left: Json | undefined, right: Json | undefined): boolean {
  return equal(left, right) || (left !== undefined && right !== undefined && equal(normalizeChoiceZero(left), normalizeChoiceZero(right)));
}

interface ConstraintChecks {
  objects: (value: Json | undefined) => JsonObject[];
  asArray: (value: Json | undefined) => Json[];
  fail: (code: string, why: string) => never;
}

export function checkConstraints(set: JsonObject, choice: JsonObject, fragments: Map<string, Json>,
  { objects, asArray, fail }: ConstraintChecks): void {
  const asks = objects(set.asks); const picks = objects(choice.picks);
  for (const constraint of objects(set.constraints)) {
    const names = asArray(constraint.asks).map(String);
    const tuple = names.map(name => {
      const fragment = fragments.get(name);
      if (fragment === undefined) return undefined; // Check every landed contribution even while another is pending.
      const ask = asks.find(a => a.id === name);
      const pick = picks.find(p => p.ask === name);
      const option = ask && pick ? objects(ask.options).find(o => o.id === pick.option_id) : undefined;
      if (!ask || !pick || !option) return fail('INTERVIEW_CHOICE_CONSTRAINT', `ask ${name}: missing ask, pick, or option binding`);
      if (option.kind === 'value') return option.id;
      const options = objects(ask.options).filter(o => o.kind === 'value');
      const matchesFor = (value: Json | undefined): JsonObject[] => {
        // Existing constraints resolve an exact match by its retained option ID.
        const exact = options.filter(o => equal(o.fragment, value));
        return exact.length ? exact : options.filter(o => sameChoiceValue(o.fragment, value));
      };
      const matches = matchesFor(fragment);
      if (matches.length !== 1) fail('INTERVIEW_CHOICE_CONSTRAINT', `ask ${name}: fragment resolves to ${matches.length} value options; redraft the set to offer that option`);
      const stored = normalizeChoiceZero(fragment);
      if (!equal(stored, fragment)) {
        const storedMatches = matchesFor(stored);
        if (storedMatches.length !== 1 || storedMatches[0] !== matches[0]) {
          fail('INTERVIEW_CHOICE_CONSTRAINT', `ask ${name}: writing the fragment would change its matched option; pick the offered option by id or redraft the set`);
        }
      }
      return matches[0]?.id;
    });
    if (tuple.some(id => id === undefined)) continue;
    if (!asArray(constraint.allowed).some(t => equal(t, tuple))) fail('INTERVIEW_CHOICE_CONSTRAINT', 'chosen combination is not allowed; choose an offered allowed combination or redraft the set to offer that option');
  }
}
