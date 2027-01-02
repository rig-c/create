import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '../src/templates.ts';
import { arr, fixture, obj, version, type Mutate } from './fixtures.ts';
import { gitEnv } from './helpers.ts';

export const historical = JSON.parse(readFileSync(join(import.meta.dir, 'data/pre-interview.json'), 'utf8')) as {
  versions: JsonObject[];
  files: Record<string, string>;
};

/** Two historical rigs followed by the example's create-built post versions. */
export function migrated(mutate: Mutate = () => {}): string {
  return fixture((p) => {
    p.versions = [...structuredClone(historical.versions), version(p, 3), version(p, 4)];
    // The first create build answers both the earlier bounce and the carried timing item.
    version(p, 3).answers_feedback = [{ version: 1, verdict: 0 }, { version: 2, verdict: 0 }];
    mutate(p);
  }, 'legacy-example-project.json', historical.files);
}

export const verdict = (p: JsonObject, n = 2, index = 0): JsonObject => obj(arr(version(p, n).verdicts)[index]);
export const original = (p: JsonObject, n = 2, index = 0): JsonObject => obj(arr(version(p, n).original_verdicts)[index]);
export const env = gitEnv(undefined, { scope: 'suite' });
