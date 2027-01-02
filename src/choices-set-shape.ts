/** Validate the authored asks and their allowed combinations before any pick is projected. */
import { isDeepStrictEqual as equal } from 'node:util';
import { asArray, isObject } from './review-versions.ts';
import { finiteFragment } from './choices-fragments.ts';
import type { Json } from './templates.ts';

interface SetChecks {
  text: (value: Json | undefined) => value is string;
  invalid: (why: string) => never;
  checkOptionId: (value: Json | undefined, index: number) => void;
}

export function validateAsks(entries: Json[], expected: string[], rule: string, constraints: Json | undefined,
  { text, invalid, checkOptionId }: SetChecks): void {
  const asks = entries.filter(isObject);
  if (!asks.length || asks.length !== entries.length || !equal(asks.map(a => a.id), expected) || (rule === 'single' && asks.length !== 1)) {
    return invalid('asks must list exactly the applicable asks in questionnaire order; single is only for one ask');
  }
  for (const ask of asks) {
    const options = asArray(ask.options).filter(isObject);
    if (!text(ask.prompt) || !Array.isArray(ask.options) || options.length !== ask.options.length || new Set(options.map(o => o.id)).size !== options.length) invalid('each ask needs prompt and unique option ids');
    let recommended = 0;
    for (const [i, option] of options.entries()) {
      const missing = [
        ...(option.id === undefined ? ['id'] : []),
        ...(typeof option.kind !== 'string' || !['value', 'other', 'auto'].includes(option.kind) ? ['kind'] : []),
        ...(!text(option.label) ? ['label'] : []),
        ...(!text(option.effect) ? ['effect'] : []),
        ...(typeof option.recommended !== 'boolean' ? ['explicit recommended boolean'] : []),
      ];
      if (missing.length) invalid(`options[${i}] needs ${missing.join(', ')}`);
      checkOptionId(option.id, i);
      if (option.kind === 'value') {
        if (!Object.hasOwn(option, 'fragment')) invalid('value options require fragment');
        if (!finiteFragment(option.fragment)) invalid(`options[${i}].fragment contains a non-finite number; use finite numbers`);
        if ((rule === 'concat' && !Array.isArray(option.fragment)) || (rule === 'merge' && !isObject(option.fragment))) invalid('fragment type does not match assembly rule');
      } else if (Object.hasOwn(option, 'fragment') || option.recommended) invalid('Other and auto have no preset fragment and cannot be recommended');
      if (option.recommended) { recommended++; if (!text(option.reason)) invalid('recommended option requires a reason'); }
    }
    if (recommended !== 1 || options.filter(o => o.kind === 'value').length < 2 || options.filter(o => o.kind === 'other').length !== 1 || options.filter(o => o.kind === 'auto').length !== 1) invalid('each ask needs two value options, one recommendation, one Other and one auto');
  }
  if (constraints !== undefined) {
    if (!Array.isArray(constraints)) return invalid('constraints must be a list');
    for (const constraint of constraints) {
      if (!isObject(constraint) || !Array.isArray(constraint.asks) || constraint.asks.length < 2 || new Set(constraint.asks).size !== constraint.asks.length
        || !Array.isArray(constraint.allowed) || !constraint.allowed.length) return invalid('constraint needs distinct known asks and allowed tuples');
      for (let i = 0; i < constraint.asks.length; i++) {
        if (!Object.hasOwn(constraint.asks, i) || typeof constraint.asks[i] !== 'string' || !expected.includes(constraint.asks[i] as string)) {
          return invalid('constraint needs distinct known asks and allowed tuples');
        }
      }
      const names = constraint.asks;
      for (const tuple of constraint.allowed) {
        if (!Array.isArray(tuple) || tuple.length !== names.length) return invalid('constraint tuple must name a value option on each corresponding ask');
        for (let index = 0; index < tuple.length; index++) {
          if (!Object.hasOwn(tuple, index)) return invalid('constraint tuple must name a value option on each corresponding ask');
          const id = tuple[index];
          const ask = asks.find(a => a.id === names[index]);
          if (!asArray(ask?.options).some(o => isObject(o) && o.kind === 'value' && o.id === id)) {
            return invalid('constraint tuple must name a value option on each corresponding ask');
          }
        }
      }
    }
  }
}
