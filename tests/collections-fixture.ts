import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type Json, type JsonObject } from '../src/templates.ts';
import { cli, gitEnv, run, tempDir, type TempDirScope } from './helpers.ts';
import { testClock } from './clock.ts';
import { dispatchCli } from './dispatch-cli.ts';

export function readJson(file: string): JsonObject {
  return JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
}
export function writeJson(file: string, value: JsonObject): void {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}
export function obj(v: Json | undefined): JsonObject {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) throw new Error('expected an object');
  return v;
}
export function arr(v: Json | undefined): Json[] {
  if (!Array.isArray(v)) throw new Error('expected an array');
  return v;
}
export function byId(list: Json | undefined, id: string): JsonObject {
  const found = arr(list).find((x) => obj(x).id === id);
  if (found === undefined) throw new Error(`no item ${id}`);
  return obj(found);
}
export const sha = (bytes: string): string => createHash('sha256').update(bytes).digest('hex');

export const ANSWER = (verbatim: string): JsonObject => ({ delegated: false, by: 'user', at: '2026-11-11T15:00:00Z', verbatim, value: verbatim, source: 'interview, chat' });

/** Every collection question, framing answer and waypoint guide answered: the collection interview is complete. */
export function answerAll(c: JsonObject): void {
  const interview = obj(c.interview);
  for (const q of arr(interview.questions)) obj(q).answer = ANSWER(`question ${String(obj(q).id)}`);
  for (const q of arr(interview.framing)) obj(q).answer = ANSWER(`framing ${String(obj(q).id)}`);
  for (const w of arr(interview.waypoints)) obj(w).guide = ANSWER(`guide ${String(obj(w).id)}`);
}

/** A member rig build: outputs/v<n>/ files and derived/v<n>/config.json on disk, recorded as versions[] entry n. */
export function build(collectionDir: string, member: string, n: number, flavour: string): void {
  const dir = join(collectionDir, 'members', member);
  const files: Record<string, string> = {
    [`outputs/v${n}/skeleton.json`]: `{"skeleton":"${member} ${flavour}"}`,
    [`outputs/v${n}/atlas.atlas`]: `atlas ${member} ${flavour}`,
    [`outputs/v${n}/atlas.png`]: `png ${member} ${flavour}`,
    [`outputs/v${n}/take.mp4`]: `take ${member} ${flavour}`,
    [`derived/v${n}/config.json`]: `{"config":"${member} ${flavour}"}`,
  };
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), bytes);
  }
  const project = readJson(join(dir, 'project.json'));
  const outputs = Object.entries(files)
    .filter(([p]) => p.startsWith('outputs/'))
    .map(([path, bytes]) => ({ path, sha256: sha(bytes), bytes: bytes.length }));
  const configPath = `derived/v${n}/config.json`;
  project.versions = [
    ...arr(project.versions ?? []),
    {
      n,
      kind: 'rig',
      rig_version: null,
      at: '2026-11-12T18:00:00Z',
      built_by: 'agent',
      outputs,
      provenance: { config: { path: configPath, sha256: sha(files[configPath] as string) }, sections: {} },
      verdicts: [],
    },
  ];
  writeJson(join(dir, 'project.json'), project);
}

export function collectionOutput(dir: string, n: number): void {
  mkdirSync(join(dir, 'outputs', `v${n}`), { recursive: true });
  writeFileSync(join(dir, 'outputs', `v${n}`, 'lineup.png'), `lineup v${n}`);
}

export function collectionFixture() {
  const ENV = gitEnv({ name: 'Test User', email: 'test@example.com' }, { scope: 'suite' });

  function fixtureCli(args: string[], dir: string) {
    return dispatchCli(args, dir, testClock.now(), ENV);
  }

  function initCollection(options?: { scope?: TempDirScope; throughCli?: boolean }): string {
    const dir = join(tempDir('rig-create-test-', options), 'harbour');
    const args = ['init', '--collection', dir, '--no-install'];
    const made = options?.throughCli ? cli(args, dirname(dir), ENV) : fixtureCli(args, dirname(dir));
    expect(made.stderr).toBe('');
    expect(made.code).toBe(0);
    return dir;
  }

  /** Edits collection.json and commits it, as a person would before adding a member. */
  function editCollection(dir: string, edit: (c: JsonObject) => void): void {
    const file = join(dir, 'collection.json');
    const c = readJson(file);
    edit(c);
    writeJson(file, c);
    expect(run(['git', 'commit', '-q', '-m', 'answers', '--', 'collection.json'], dir, ENV).code).toBe(0);
  }

  function addMember(dir: string, name: string) {
    return cli(['init', '--member', dir, name], dir, ENV);
  }

  return { ENV, fixtureCli, initCollection, editCollection, addMember };
}
