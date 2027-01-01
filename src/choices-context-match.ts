/** Compare the context shown at drafting and selection, preserving the historical scene rule. */
import { isDeepStrictEqual as equal } from 'node:util';
import type { Json, JsonObject } from './templates.ts';

interface MatchRules {
  expectedAt: (time: number, legacyScene: boolean) => JsonObject;
  isObject: (value: Json | undefined) => value is JsonObject;
  fail: (code: string, why: string) => never;
  isChoiceError: (error: unknown) => error is Error;
  sceneContextSince: string;
  warn?: (why: string) => void;
}

function contextDifference(expected: Json | undefined, actual: Json | undefined, path: string, isObject: MatchRules['isObject']): string {
  const arrays = Array.isArray(expected) && Array.isArray(actual);
  if (arrays || (isObject(expected) && isObject(actual))) {
    const fields = { ...expected } as JsonObject;
    const supplied = { ...actual } as JsonObject;
    for (const key of new Set([...Object.keys(fields), ...Object.keys(supplied)])) {
      const segment = arrays ? `[${key}]` : /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
      const field = path + segment;
      if (!Object.hasOwn(supplied, key)) return `${field} is missing`;
      if (!Object.hasOwn(fields, key)) return `${field} is different`;
      if (!equal(fields[key], supplied[key])) return contextDifference(fields[key], supplied[key], field, isObject);
    }
  }
  return `${path} is different`;
}

export function matchContext(set: JsonObject, drafted: number, at: number, rules: MatchRules): void {
  const { expectedAt, isObject, fail, isChoiceError, sceneContextSince, warn } = rules;
  const kind = isObject(set.context) ? set.context.kind : undefined;
  const live = (legacyScene: boolean): void => {
    for (const time of [drafted, at]) {
      const expected = expectedAt(time, legacyScene);
      const comparable = time === at && (kind === 'current-rig' || kind === 'current-parts')
        && isObject(set.context) && set.context.signoff_at === undefined && expected.signoff_at !== undefined
        ? (({ signoff_at: _signoffAt, ...unsigned }) => unsigned)(expected)
        : expected;
      if (!equal(comparable, set.context)) {
        const difference = contextDifference(comparable, set.context, 'context', isObject);
        const remedy = comparable.kind === 'current-rig' || comparable.kind === 'adopted-rig'
          ? `redraft with ${comparable.kind} context from rig-create next`
          : 'redraft against current accepted inputs';
        fail('INTERVIEW_OPTIONS_STALE', `options no longer match the live context: ${difference}; ${remedy}`);
      }
    }
  };
  if (!isObject(set.context) || set.context.kind !== 'scene' || !(drafted < Date.parse(sceneContextSince))) live(false);
  else {
    try { live(false); }
    catch (error) {
      if (!isChoiceError(error)) throw error;
      live(true);
      warn?.(`drafted before ${sceneContextSince} on a scene that was not current (${error.message})`);
    }
  }
}
