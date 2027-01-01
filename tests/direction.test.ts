import { afterEach, expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DIRECTION_CONTRACT,
  directionPostIdentity,
  objects,
  readDirection,
  validateDirectionIdentity,
  validateDirectionShape,
} from '../src/direction.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkProject, directionCommand, handoff, signoffCommand, testClock } from './clock.ts';
import {
  checkDelegatedCitation,
  skipInapplicablePost,
  checkInheritedProvenance,
  limitCameraException,
  refuseBorrowedQuote,
  checkPerAskDecisions,
  refuseLateDecision,
} from './direction-citation-cases.ts';
import {
  replayDescribedClosure,
  blockPendingApproval,
  refuseRemovedPatchFlags,
  checkLegacyPatchWarnings,
  refuseNonPostOutcomes,
  reproduceCorrectionBytes,
} from './direction-correction-cases.ts';
import { preserveOpenPost } from './direction-job-host.ts';
import { checkSeededDocument, checkFixedCameraProject, preserveLegacyAcceptances } from './direction-numbered-projects.ts';
import { setup, write, refuses, checked } from './direction-retained-fixture.ts';

afterEach(() => testClock.reset());

test('seeded direction posts and correction writers replay a described closure on the frozen probe build', replayDescribedClosure);
test('retained post binds exact input bytes and check CLI succeeds', () => {
  const f = setup();
  write(f.dir);
  expect(readFileSync(join(f.dir, 'evidence/input.json'))).toEqual(readFileSync(join(f.dir, 'evidence/direction/v2.json')));
  expect(checked(f.dir)).toEqual([]);
  expect(JSON.parse(directionCommand(['check', '2', f.dir, '--json']).stdout).post).toBe(2);
});

test('#690 retained post opens on job host and later retained post leaves the open page unchanged', preserveOpenPost, 15_000);

test('legacy state and grandfathered posts do not acquire warnings; adoption idempotent', () => {
  const f = setup();
  const before = readFileSync(join(f.dir, 'project.json'));
  directionCommand(['--adopt', f.dir]);
  expect(readFileSync(join(f.dir, 'project.json'))).toEqual(before);
  const p = f.load();
  delete p.direction_contract;
  expect(checked(f.dir, p)).toEqual([]);
  p.versions = [...objects(p.versions), { n: 2, kind: 'post', rig_version: 1, at: '2026-11-04T08:40:00Z' }];
  f.save(p);
  directionCommand(['--adopt', f.dir]);
  expect((f.load().direction_contract as JsonObject).grandfathered_posts).toEqual([2]);
  expect(checked(f.dir)).toEqual([]);
});

test('malformed present adoption never becomes legacy', () => {
  const f = setup();
  const p = f.load();
  p.direction_contract = { schema: DIRECTION_CONTRACT, adopted_at: 'bad', grandfathered_posts: [] };
  expect(checked(f.dir, p)).toEqual(['DIRECTION_CONTRACT_INVALID']);
});

test('new adopted post without direction refuses in the checker and direction reader', () => {
  const f = setup();
  const p = f.load();
  p.versions = [...objects(p.versions), { n: 2, kind: 'post', rig_version: 1, at: new Date(testClock.now()).toISOString() }];
  f.save(p);
  expect(checked(f.dir)).toEqual(['DIRECTION_DOCUMENT_REQUIRED']);
  refuses('DIRECTION_DOCUMENT_REQUIRED', () => readDirection(f.dir, p, 2, true));
  refuses('NUMBERED_WRITER_REMOVED', () => signoffCommand(['direction-review', f.dir, '--by', 'user', '--verbatim-file', join(f.dir, 'words.txt')]));
});

for (const [name, code, mutate] of [
  ['unknown field', 'DIRECTION_SCHEMA', (d: JsonObject) => { d.extra = true; }],
  ['unknown easing', 'DIRECTION_SCHEMA', (d: JsonObject) => { objects((d.camera as JsonObject).keys)[0]!.easing = 'elastic'; }],
  ['bad box', 'DIRECTION_SCHEMA', (d: JsonObject) => { (objects((d.camera as JsonObject).keys)[0]!.box as JsonObject).width = 0; }],
  ['bad duration', 'DIRECTION_SCHEMA', (d: JsonObject) => { (d.take as JsonObject).duration = 0; }],
  ['outside take', 'DIRECTION_KEY_OUTSIDE_TAKE', (d: JsonObject) => { objects((d.camera as JsonObject).keys)[1]!.time = 5; }],
  ['first endpoint', 'DIRECTION_KEY_OUTSIDE_TAKE', (d: JsonObject) => { objects((d.camera as JsonObject).keys)[0]!.time = 1; }],
  ['last timing endpoint', 'DIRECTION_KEY_OUTSIDE_TAKE', (d: JsonObject) => { objects((d.timing as JsonObject).keys)[1]!.time = 3; }],
  ['duplicate time', 'DIRECTION_TIME_NON_MONOTONIC', (d: JsonObject) => { objects((d.camera as JsonObject).keys)[1]!.time = 0; }],
  ['decreasing source', 'DIRECTION_TIME_NON_MONOTONIC', (d: JsonObject) => { objects((d.timing as JsonObject).keys)[0]!.source_time = 5; }],
  ['wrong citation text', 'DIRECTION_CITATION', (d: JsonObject) => { ((d.citations as JsonObject).camera as JsonObject).quote = 'not given'; }],
  ['unknown rig', 'DIRECTION_RIG_UNKNOWN', (d: JsonObject) => { ((d.rig as JsonObject).model as JsonObject).sha256 = 'b'.repeat(64); }],
] as const) {
  test(`${name} refuses in direction readers and checker`, () => {
    const f = setup();
    const d = structuredClone(f.doc);
    mutate(d);
    writeFileSync(join(f.dir, 'evidence/input.json'), JSON.stringify(d));
    write(f.dir);
    expect(checked(f.dir)).toContain(code);
    refuses(code, () => readDirection(f.dir, f.load(), 2, true));
  });
}

test('key bounds accept last camera hold, timing holds, positive finite world coordinates', () => {
  const f = setup();
  (f.doc.camera as JsonObject).keys = [{ time: 0, box: { x: -1e5, y: 1e5, width: 1, height: 2 }, easing: 'hold' }];
  objects((f.doc.timing as JsonObject).keys)[1]!.source_time = 0;
  validateDirectionShape(f.doc);
});

test('invalid flags on surviving direction commands use frozen usage code', () => {
  const f = setup();
  for (const args of [
    ['write', f.dir, '--file'],
    ['--adopt', f.dir, '--rig', '1'],
    ['check', '2', f.dir, '--rig', '1'],
    ['check', '2', f.dir, '--json', '--json'],
    ['check', 'NaN', f.dir],
  ]) refuses('DIRECTION_USAGE', () => directionCommand(args));
});

test('document missing vs changed bytes differ; explicit legacy document is still checked', () => {
  const f = setup();
  write(f.dir);
  const p = f.load();
  delete p.direction_contract;
  expect(checked(f.dir, p)).toEqual([]);
  writeFileSync(join(f.dir, 'evidence/direction/v2.json'), '{}');
  expect(checked(f.dir, p)).toEqual(['DIRECTION_HASH']);
  rmSync(join(f.dir, 'evidence/direction/v2.json'));
  expect(checked(f.dir, p)).toEqual(['DIRECTION_FILE']);
});

test('binding must agree with post rig_version', () => {
  const f = setup();
  write(f.dir);
  const p = f.load();
  objects(p.versions)[1]!.rig_version = 99;
  expect(checked(f.dir, p)).toEqual(['DIRECTION_RIG_STALE']);
});

test('rig model unavailable or mismatched is not regenerated', () => {
  const f = setup();
  write(f.dir);
  const model = join(f.dir, 'derived/review/v1/out/check/build/skeleton.model.json');
  writeFileSync(model, 'changed');
  expect(checked(f.dir)).toEqual(['DIRECTION_HASH']);
  rmSync(model);
  expect(checked(f.dir)).toEqual(['DIRECTION_FILE']);
});

test('stale rig refuses current post but historical reading remains possible', () => {
  const f = setup();
  write(f.dir);
  const p = f.load();
  const rig = structuredClone(objects(p.versions)[0]!);
  rig.n = 3;
  p.versions = [...objects(p.versions), rig];
  f.save(p);
  expect(checked(f.dir)).toEqual(['DIRECTION_RIG_STALE']);
  expect(readDirection(f.dir, p, 2, false).schema).toBe('rig-create/direction@1');
});

test('handoff bootstraps direction without demanding a future document', () => {
  const f = setup();
  expect(handoff(f.dir, 1).rig_version).toBe(1);
});

test('direction reader accepts a handoff without a historical still', () => {
  const f = setup();
  const project = f.load();
  objects(project.versions)[0]!.evidence = [];
  f.save(project);
  expect(write(f.dir).exit).toBe(0);
  expect(checked(f.dir)).toEqual([]);
});
test('current direction reader requires current step hashes', () => {
  const f = setup();
  write(f.dir);
  const p = f.load();
  objects((p.plan as JsonObject).steps)[0]!.does = 'changed';
  f.save(p);
  refuses('DIRECTION_CITATION', () => readDirection(f.dir, p, 2, true));
});

test('pending described correction warns and blocks direct approval gate', blockPendingApproval);

test('removed direction patch flags refuse byte-identically on both correction and direction writers', refuseRemovedPatchFlags);

test('legacy direction_origin.patch and correction patch bindings warn under DIRECTION_PATCH_SINCE without reopening the old file', checkLegacyPatchWarnings);

for (const kind of ['rig', 'draft', 'parts'] as const) {
  test(`direction identity cannot be ${kind}`, () => {
    const f = setup();
    write(f.dir);
    const identity = directionPostIdentity(f.dir, f.load(), 2);
    identity.kind = kind;
    refuses('DIRECTION_CORRECTION_OUTCOME', () => validateDirectionIdentity(f.dir, f.load(), identity));
  });
}

test('current citation refuses pending delegation; decided delegation validates through provenance', checkDelegatedCitation);

test('historical direction adds its named scene warning to the legacy warnings', () => {
  const f = setup();
  const before = checkProject(f.dir).warnings.map(f => f.code);
  write(f.dir);
  expect(checkProject(f.dir).warnings.map(f => f.code)).toEqual([...before, 'DIRECTION_SCENE_REQUIRED']);
});

test('new post dates after setup contract still do not invent parts requirements', () => {
  const f = setup();
  testClock.set(new Date('2026-11-07T09:00:00Z'));
  write(f.dir);
  expect(checked(f.dir)).toEqual([]);
  expect(checkProject(f.dir).refusals.filter(r => r.path.includes('versions[v2]') && r.code.startsWith('SETUP_PAINTING'))).toEqual([]);
});

test('reopen releases closed review; adopted empty post list stays valid', () => {
  const f = setup();
  const p = f.load();
  p.signoffs = [...objects(p.signoffs), { stage: 'direction-review', checkpoint: null, by: 'user', at: '2026-11-04T08:50:00Z', verbatim: 'Accept' }];
  p.reopens = [{ stage: 'direction-review', from_stage: 'direction-review', by: 'user', at: '2026-11-04T08:55:00Z', verbatim: 'Redo camera', steps_before: [] }];
  f.save(p);
  write(f.dir);
  expect(checked(f.dir)).toEqual([]);
});

test('post → rig / post → draft / post → parts outcomes cannot close direction artifact', refuseNonPostOutcomes);
test('direction reader refuses after the document hash changes', () => {
  const f = setup();
  write(f.dir);
  writeFileSync(join(f.dir, 'evidence/direction/v2.json'), '{}');
  const before = readFileSync(join(f.dir, 'project.json'));
  refuses('DIRECTION_HASH', () => readDirection(f.dir, f.load(), 2, true));
  expect(readFileSync(join(f.dir, 'project.json'))).toEqual(before);
});

test('all post items N/A permits skipping without a document; no authoring from silence', skipInapplicablePost);

test('API correction bytes reproduce through writers while legacy fixtures remain retained', reproduceCorrectionBytes);

test('world-space data is never rendered or coerced to frame indices', () => {
  const f = setup();
  objects((f.doc.timing as JsonObject).keys)[1]!.source_time = 123.456;
  writeFileSync(join(f.dir, 'evidence/input.json'), JSON.stringify(f.doc));
  write(f.dir);
  expect(objects((readDirection(f.dir, f.load(), 2).timing as JsonObject).keys)[1]!.source_time).toBe(123.456);
});

test('current inherited answers and their historical words retain provenance semantics', checkInheritedProvenance);

test('not-applicable camera can be fixed, but a moving camera cannot use the exception', limitCameraException);

test('pending Other cannot borrow a historical quote for current authoring', refuseBorrowedQuote);

test('current per-ask Other with fragment and auto decided pass; their pending counterparts refuse', checkPerAskDecisions);

test('seeded document integrates into filled project with no refusals and changed model bytes refuse', checkSeededDocument);

test('direct authoring and approval readers refuse an answer decided after its approval', refuseLateDecision);

test('direction check on a current stale take refuses instead of blessing it as historical', () => {
  const f = setup();
  write(f.dir);
  const p = f.load();
  const rig = structuredClone(objects(p.versions)[0]!);
  rig.n = 3;
  p.versions = [...objects(p.versions), rig];
  f.save(p);
  refuses('DIRECTION_RIG_STALE', () => directionCommand(['check', '2', f.dir]));
});

test('N/A fixed camera validates through checkProject; two keys refuse citation validation', checkFixedCameraProject);

test('direction adoption is refused on a record whose stage check stopped early', () => {
  const f = setup();
  const p = f.load();
  delete p.direction_contract;
  p.stage = 'no-such-stage';
  f.save(p);
  expect(checkProject(f.dir).refusals.map(r => r.code)).toEqual(['STAGE_UNKNOWN']);
  const before = readFileSync(join(f.dir, 'project.json'));
  refuses('STAGE_UNKNOWN', () => directionCommand(['--adopt', f.dir]));
  expect(readFileSync(join(f.dir, 'project.json'))).toEqual(before);
});

test('legacy rig direction acceptances remain intact while a later rig authors direction', preserveLegacyAcceptances);

test('#981 an accepted post direction takes a new retained direction version without a reopen', () => {
  const f = setup();
  write(f.dir);
  const p = f.load();
  p.stage = 'direction-review';
  objects(p.versions).find(v => v.n === 2)!.verdicts = [{ review: 'direction-review', verdict: 'accepted', by: 'user', at: '2026-11-04T09:01:00Z', verbatim: 'Accept the synthetic post' }];
  f.save(p);
  expect(write(f.dir, 3).exit).toBe(0);
  expect(existsSync(join(f.dir, 'evidence/direction/v3.json'))).toBe(true);
  expect(f.load().reopens).toBeUndefined();
  expect(checked(f.dir)).toEqual([]);
});
