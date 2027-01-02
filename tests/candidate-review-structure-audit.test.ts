import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listCandidateActs } from '../src/candidate-runtime.ts';
import { checkReviews, readVersions, type ReviewCtx } from '../src/review.ts';
import { handoff } from '../src/review-handoff.ts';
import { acceptsStructureDelta, retainedCurrentPartsStructure, STRUCTURE_SCHEMA, structureDelta } from '../src/structure.ts';
import { tempDir } from './helpers.ts';

const digest = 'a'.repeat(64);
const at = '2025-01-01T00:00:00Z';
const accepted = { review: 'rig-review', by: 'owner', verdict: 'accepted', at };
const rig = { kind: 'rig', n: 1, at, verdicts: [accepted] };

test('candidate scan ignores malformed names, orphan options and stale links without a host', async () => {
  const root = realpathSync(tempDir());
  const batch = join(root, 'scratch/candidates', digest);
  for (const name of ['constructor', '__proto__', 'option-stale', 'option-' + digest]) {
    mkdirSync(join(batch, name), { recursive: true });
  }
  expect((await listCandidateActs(root, {})).acts).toEqual([]);
  const link = join(batch, 'option-' + digest, 'link.json');
  writeFileSync(link, '{"url":"../../outside","constructor":{},"__proto__":{}}', { mode: 0o600 });
  expect((await listCandidateActs(root, {})).acts).toEqual([]);
  const host = join(batch, 'option-' + digest, 'host.json');
  writeFileSync(host, '{"binding":{"root":"../old","stateDir":"../../outside"}}', { mode: 0o600 });
  await expect(listCandidateActs(root, {})).rejects.toMatchObject({ code: 'JOB_BINDING_INVALID' });
  writeFileSync(link, '{');
  await expect(listCandidateActs(root, {})).rejects.toThrow(SyntaxError);
});

test('candidate scan refuses a traversal through a linked option', async () => {
  const root = realpathSync(tempDir());
  const batch = join(root, 'scratch/candidates', digest);
  mkdirSync(batch, { recursive: true });
  symlinkSync('../../..', join(batch, 'option-' + digest));
  await expect(listCandidateActs(root, {})).rejects.toMatchObject({ code: 'JOB_PRIVATE_STORAGE_INVALID' });
});

test('only the last dated human rig verdict can authorize the numbered handoff', () => {
  const verdicts = [accepted, accepted, { ...accepted, verdict: 'bounced' }];
  const read = () => readVersions({ versions: [{ ...rig, verdicts }] });
  expect(read().rigs[0]?.accepted).toBeNull();
  verdicts.push(accepted);
  expect(read().rigs[0]?.accepted?.verdict).toBe(3);
  verdicts.push({ ...accepted, at: 'bad' });
  const refusals: ReviewCtx['refusals'] = [];
  checkReviews({ project: { versions: [{ ...rig, verdicts }] }, effectiveStage: 'rig-review', refusals });
  expect(refusals).toContainEqual(expect.objectContaining({ code: 'VERSION_MALFORMED', path: 'versions[v1].verdicts[4].at' }));
  expect(read().rigs[0]?.accepted).toBeNull();
});

test('unbound and prototype review names cannot authorize a rig', () => {
  for (const review of ['constructor', '__proto__', 'direction-review', '']) {
    const versions = [{ ...rig, verdicts: [{ ...accepted, review }] }];
    expect(readVersions({ versions }).rigs[0]?.accepted).toBeNull();
  }
});

test('numbered handoff refuses missing acceptance and a newer unaccepted rig', () => {
  const root = tempDir();
  const partial = { ...rig, n: 2, verdicts: [] };
  for (const versions of [[partial], [rig, partial]]) {
    writeFileSync(join(root, 'project.json'), JSON.stringify({ versions }));
    expect(() => handoff(root, null, Date.parse(at))).toThrow(expect.objectContaining({ code: 'RIG_VERSION_UNACCEPTED' }));
  }
});

test('retained structure rejects truncated, incomplete and digest-mismatched snapshots', () => {
  const root = tempDir();
  const path = 'snapshot.json';
  const snapshot = { schema: STRUCTURE_SCHEMA, target: {}, run: {}, config: {}, entries: [] };
  const retain = (bytes: string) => {
    writeFileSync(join(root, path), bytes);
    return { path, sha256: createHash('sha256').update(bytes).digest('hex') };
  };
  const binding = retain(JSON.stringify(snapshot));
  expect(retainedCurrentPartsStructure(root, binding)).toEqual(snapshot);
  const invalid = expect.objectContaining({ code: 'STRUCTURE_DECISIONS_INVALID' });
  expect(() => retainedCurrentPartsStructure(root, { path, sha256: digest })).toThrow(invalid);
  for (const bytes of ['{', '{}', '{"entries":[]}']) {
    const corrupt = retain(bytes);
    expect(() => retainedCurrentPartsStructure(root, corrupt)).toThrow(invalid);
  }
});

test('a later signoff cannot cover a missing meshes guide date', () => {
  const signoffs = [{ stage: 'rigging-interview', checkpoint: null, at: '2025-01-03', by: 'owner', verbatim: 'yes' }];
  const accepts = (guide: { at?: string }) => acceptsStructureDelta({
    signoffs, interview: { waypoints: [{ id: 'meshes', guide }] },
  }, { at });
  expect(accepts({ at: '2025-01-02' })).toBe(true);
  expect(accepts({})).toBe(false);
});

test('non-finite bounds and coordinates cannot compare equal to finite declarations', () => {
  const entries = [{ path: '/meshes/part', value: { x: 0, bounds: [1] } }];
  for (const part of [{ x: NaN, bounds: [1] }, { x: 0, bounds: [Infinity] }]) {
    expect(structureDelta({ entries }, { meshes: { part } })).toHaveLength(1);
  }
});

test('absent mesh declarations yield null even for prototype names', () => {
  for (const name of ['constructor', '__proto__']) {
    const path = '/meshes/' + name;
    const value = { x: 1 };
    const entries = [{ path, value }];
    expect(structureDelta({ entries }, { meshes: { [name]: value } })).toEqual([]);
    expect(structureDelta({ entries }, { meshes: {} })).toEqual([{ entry: path, snapshot: value, version: null }]);
  }
});
