import { asArray, isObject } from './job-publication-json.ts';
import type { Json, JsonObject } from './templates.ts';

export interface PhysicsOnlyClip {
  name: string;
  duration: number;
  constraints: readonly string[];
}

export type PhysicsOnlyClips = (motion: unknown) => readonly PhysicsOnlyClip[];

export function composeOf(value: Json | undefined): JsonObject | undefined {
  return isObject(value) && isObject(value.compose) ? value.compose : undefined;
}

export function characterOf(compose: JsonObject | undefined): JsonObject | undefined {
  return isObject(compose?.character) ? compose.character : undefined;
}

export function composeTilesIdle(compose: { character?: unknown } | undefined): boolean {
  const character = compose?.character as Json | undefined;
  if (!isObject(character)) return false;
  const counts = isObject(character.with_idle) ? Object.values(character.with_idle) : [];
  return (typeof character.idle_repeats === 'number' && character.idle_repeats > 1)
    || counts.some(count => typeof count === 'number' && count > 1);
}

export function declarationOf(value: Json | undefined): Json | undefined {
  return characterOf(composeOf(value))?.with_idle;
}

export function windOptions(set: JsonObject): JsonObject[] {
  if (set.question !== 'post_composition') return [];
  return asArray(set.asks).filter(isObject)
    .flatMap(ask => asArray(ask.options).filter(isObject).filter(option => option.kind === 'value'));
}

/** Require the take's literal number with a seconds unit in the displayed reason. */
export function reasonStatesDuration(reason: Json | undefined, duration: Json | undefined, language?: string): boolean {
  if (typeof reason !== 'string' || typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return false;
  const units = ['s', 'sec', 'second', 'seconds', '초'];
  if (language) {
    try {
      for (const unitDisplay of ['short', 'long'] as const) {
        const label = new Intl.NumberFormat(language, { style: 'unit', unit: 'second', unitDisplay })
          .formatToParts(duration).find(part => part.type === 'unit')?.value;
        if (label) units.push(label);
      }
    } catch { /* The standard seconds notation remains available for every reason. */ }
  }
  for (const match of reason.matchAll(/[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/g)) {
    if (match[0] !== String(duration)) continue;
    const suffix = reason.slice(match.index + match[0].length).trimStart();
    if (units.some(unit => suffix.toLowerCase().startsWith(unit.toLowerCase())
      && (!/\p{Script=Latin}$/u.test(unit) || !/^\p{Script=Latin}/u.test(suffix.slice(unit.length))))) return true;
  }
  return false;
}

export function undeclaredComposeWind(value: Json | undefined, clips: readonly PhysicsOnlyClip[]): string[] {
  const declaration = declarationOf(value);
  return clips.filter(({ name }) => {
    const count = isObject(declaration) && Object.hasOwn(declaration, name) ? declaration[name] : undefined;
    return count !== false && !(typeof count === 'number' && Number.isSafeInteger(count) && count > 0);
  }).map(({ name }) => name);
}
