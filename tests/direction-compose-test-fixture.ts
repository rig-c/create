import { expect } from 'bun:test';
import { rmSync } from 'node:fs';
import { objects, readDirection } from '../src/direction.ts';
import { composeFixture } from './direction-compose-fixture.ts';
import { reviewPackageHash } from '../src/signoff-target.ts';
import { testClock } from './clock.ts';
import type { JsonObject } from '../src/templates.ts';

export const roots: string[] = [];
export function cleanup() { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); testClock.reset(); }
export function fixture(...args: Parameters<typeof composeFixture>) { const f = composeFixture(...args); roots.push(f.dir); return f; }
export function rejected(f: ReturnType<typeof fixture>, code: string, run?: () => unknown) {
  expect(() => {
    if (run) {
      run();
    } else {
      f.publish();
    }
    return readDirection(f.dir, f.load(), 2, true);
  }).toThrow(expect.objectContaining({ code }));
}

export const consumedFiles = (f: ReturnType<typeof fixture>) => objects(objects(f.run.characters)[0]!.files);
export function saveRun(f: ReturnType<typeof fixture>) { f.put('compose-out/compose-run.json', f.run); }
export function reseal(f: ReturnType<typeof fixture>, p: JsonObject) {
  const pkg = objects(p.versions)[0]!.review_package as JsonObject;
  const signoff = objects(p.signoffs).find(s => s.stage === 'rig-review')!;
  ((signoff.target as JsonObject).review_package as JsonObject).sha256 = reviewPackageHash(pkg);
  f.save(p);
}
