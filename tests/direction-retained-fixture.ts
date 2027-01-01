import { expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from '../src/check.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkDirections, testClock } from './clock.ts';
import { directionFixture } from './direction-fixture.ts';
import { tempDir } from './helpers.ts';
import { seedRetainedDirectionPost } from './numbered-seed.ts';

export function setup() { const dir = join(tempDir(), 'tiny'); const f = directionFixture(dir); return { dir, ...f }; }

export function write(dir: string, n = 2) { return seedRetainedDirectionPost(['write', String(n), dir, '--file', 'evidence/input.json', '--rig', '1'], testClock.now()); }

export function refuses(code: string, fn: () => unknown) { try { fn(); throw Error(`expected ${code}`); } catch (e) { expect((e as { code: string }).code).toBe(code); } }

export function checked(dir: string, p?: JsonObject) { const ctx = { dir, project: p ?? JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')), refusals: [] as Finding[] }; checkDirections(ctx); return ctx.refusals.map(f => f.code); }
