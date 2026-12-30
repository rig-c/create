import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { plantHistoricalAdvance, plantLegacyReopen } from './fixtures.ts';
import { afterEach, expect, test } from 'bun:test';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { directionHash, objects, readDirection, validateDirectionShape } from '../src/direction.ts';
import { composeRunFixture } from './direction-compose-fixture.ts';
import { directionCommand, testClock } from './clock.ts';
import { seedRetainedDirectionPost } from './numbered-seed.ts';
import type { JsonObject } from '../src/templates.ts';
import { roots, cleanup, fixture, rejected, saveRun } from './direction-compose-test-fixture.ts';

afterEach(cleanup);

test('DIRECTION_COMPOSE_RUN_SCENE compares retained raw scene bytes, including whitespace', () => {
  const f = fixture(); f.put('compose.scene.json', `${JSON.stringify(f.scene, null, 2)}\n`); rejected(f, 'DIRECTION_COMPOSE_RUN_SCENE');
});
test('direction@3 does not reopen the producer scene or build paths', () => {
  const f = fixture(); (f.run.scene as JsonObject).path = 'unavailable-source/scene.json'; saveRun(f);
  expect(f.publish().exit).toBe(0);
  expect(() => readDirection(f.dir, f.load(), 2, true)).not.toThrow();
});
test('direction@3 resolves a nested Parts scene plate without reopening the source', () => {
  const f = fixture();
  const source = 'specs/direction/compose-scene.json';
  for (const plate of objects(f.scene.plates)) plate.image = `../../${String(plate.image)}`;
  const binding = f.put(source, f.scene);
  f.run.scene = binding;
  for (const plate of objects(f.run.plates)) plate.path = `../../${String(plate.path)}`;
  f.report.scene = join(f.dir, source);
  for (const plate of objects(f.report.plates)) plate.image = `../../${String(plate.image)}`;
  f.put('compose-out/scene.json', f.report);
  saveRun(f);
  f.put('evidence/compose-direction.json', f.doc);
  expect(seedRetainedDirectionPost(['write', '2', f.dir, '--file', 'evidence/compose-direction.json', '--rig', '1',
    '--compose-out', 'compose-out', '--compose-scene', source], testClock.now()).exit).toBe(0);
  rmSync(join(f.dir, source));
  expect(directionCommand(['check', '2', f.dir]).exit).toBe(0);
});
for (const target of ['name', 'path', 'hash', 'missing', 'extra', 'legacy']) test(`DIRECTION_COMPOSE_RUN_PLATE refuses ${target} plate binding`, () => {
  const f = fixture();
  if (target === 'name') objects(f.run.plates)[0]!.name = 'different';
  if (target === 'path') objects(f.run.plates)[0]!.path = 'unregistered.png';
  if (target === 'hash') objects(f.run.plates)[0]!.sha256 = '0'.repeat(64);
  if (target === 'missing') f.run.plates = objects(f.run.plates).slice(1);
  if (target === 'extra') (f.run.plates as JsonObject[]).push({ name: 'extra', path: 'background.png', sha256: f.background.sha256! });
  if (target === 'legacy') f.run.plate = { path: 'background.png', sha256: '0'.repeat(64) };
  saveRun(f); rejected(f, 'DIRECTION_COMPOSE_RUN_PLATE');
});
test('direction@3 checks a nonnull legacy run plate against registered bytes too', () => {
  const f = fixture(); f.run.plate = { path: f.background.path!, sha256: f.background.sha256! }; saveRun(f);
  expect(f.publish().exit).toBe(0);
  expect(() => readDirection(f.dir, f.load(), 2, true)).not.toThrow();
});

test('DIRECTION_COMPOSE_INVENTORY refuses an unbound compose file at check', () => {
  const f = fixture(); f.publish(); const p = f.load(); const post = objects(p.versions).find(v => v.n === 2)!;
  post.outputs = objects(post.outputs).filter(o => o.path !== 'outputs/v2/compose/check/build/skeleton.model.json'); f.save(p);
  expect(() => readDirection(f.dir, p, 2)).toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_INVENTORY' }));
});

test('DIRECTION_COMPOSE_SCHEMA validates final seals and forbids legacy camera keys', () => {
  const f = fixture(); f.publish(); const doc = readDirection(f.dir, f.load(), 2);
  (doc.rig as JsonObject).acceptance = {}; expect(() => validateDirectionShape(doc)).toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_SCHEMA' }));
});

test('direction@3 retains a bounced post citation when the owner re-answers composition', async () => {
  const { fixture: filled } = await import('./fixtures.ts');
  const { cpSync, writeFileSync } = await import('node:fs');
  const { collectItems } = await import('../src/check.ts');
  const { optionContext } = await import('../src/choices.ts');
  const { checkProject, signoffCommand, inputCommand, planCommand, interviewAnswerCommand,
    interviewCommand, interviewOptionsCommand, stepStatusCommand } = await import('./clock.ts');
  const f = fixture();
  const dir = filled(() => {}, 'example-numbered/example-project.json'); roots.push(dir);
  testClock.set(EXAMPLE_NOW);
  writeFileSync(join(dir, 'words.txt'), 'Revise the synthetic composed take.');
  plantLegacyReopen(dir, 'post-interview', { by: 'user', wordsFile: join(dir, 'words.txt') });
  const load = () => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const save = (p: JsonObject) => writeFileSync(join(dir, 'project.json'), `${JSON.stringify(p, null, 2)}\n`);
  for (const name of ['background.png', 'foreground.png']) {
    cpSync(join(f.dir, name), join(dir, name));
    inputCommand(['add', name, dir, '--origin', 'synthetic plate']);
  }
  const p = load();
  const accepted = objects(p.versions).find(v => v.n === 2)!;
  const pkg = accepted.review_package as JsonObject;
  accepted.outputs = [...objects(accepted.outputs), ...objects(pkg.files).filter(row => typeof row.path === 'string' && row.path.startsWith('out/')
    && (['parts.json', 'rig/rig.json', 'rig/motion.json'].includes(row.path.slice(4)) || row.path.startsWith('out/rig/images/')))
    .map(row => ({ path: `${String(pkg.from)}/${String(row.path).slice(4)}`, sha256: row.sha256! }))];
  const context = optionContext(p, 'post-interview', testClock.now(), dir);
  const items = collectItems(p, { collection: null });
  for (const [id, value] of [['post_composition', { compose: f.value }], ['post_timing', { seconds: 4, loop: true, beats: [] }]] as const) {
    const item = items.find(i => i.id === id)!; const old = structuredClone(item.raw as JsonObject);
    const answer = item.raw as JsonObject; const oldChoice = answer.choice as JsonObject;
    const set = JSON.parse(readFileSync(join(dir, String((oldChoice.set as JsonObject).path)), 'utf8')) as JsonObject;
    set.id = `composed-${id}`; set.context = context; set.drafted_at = testClock.iso();
    const selected = objects(objects(set.asks)[0]!.options).find(o => o.id === 'keep')!; selected.fragment = value as unknown as JsonObject;
    const path = `evidence/interview/composed-${id}.json`; const bytes = Buffer.from(JSON.stringify(set)); writeFileSync(join(dir, path), bytes);
    item.record.history = [...objects(item.record.history), old];
    answer.at = testClock.iso(); answer.value = value as unknown as JsonObject;
    answer.choice = { ...oldChoice, set: { path, sha256: directionHash(bytes) } };
  }
  save(p);
  const plan = p.plan as JsonObject;
  const retained = [...objects(plan.replaced)];
  for (const id of ['timing', 'composition']) {
    const step = objects(plan.steps).find(candidate => candidate.id === id)!;
    testClock.set(testClock.now() + 1_000);
    expect(planCommand(['remove', id, dir, '--by', 'agent']).exit).toBe(0);
    retained.push(expect.objectContaining({ step, action: 'removed' }));
    testClock.set(testClock.now() + 1_000);
    expect(planCommand(['add', id, dir, '--by', 'agent', '--phase', String(step.phase), '--order', String(step.order),
      '--does', String(step.does), '--produces', String(step.produces), '--rests-on', (step.rests_on as string[]).join(','),
      '--bar', String(step.bar)]).exit).toBe(0);
  }
  expect((load().plan as JsonObject).replaced).toEqual(retained);
  testClock.set(EXAMPLE_NOW + 60_000);
  signoffCommand(['post-interview', dir, '--by', 'user', '--verbatim-file', join(dir, 'words.txt')]);
  const post = load();
  plantHistoricalAdvance(dir, post, 'post', testClock.now());
  expect(checkProject(dir, post, { forwardWrite: true }).refusals).toEqual([]);
  save(post);
  cpSync(join(f.dir, 'compose-out'), join(dir, 'compose-out'), { recursive: true }); cpSync(join(f.dir, 'compose.scene.json'), join(dir, 'compose.scene.json'));
  writeFileSync(join(dir, 'compose-out/compose-run.json'), JSON.stringify(composeRunFixture(dir, load(), 2, f.scene)));
  const doc = structuredClone(f.doc); doc.rig = { version: 2 };
  const citations = doc.citations as JsonObject;
  for (const [key, id] of [['camera', 'camera_depth'], ['timing', 'post_timing'], ['composition', 'post_composition']]) citations[key!] = { guide: id!, asks: [id!], quote: (items.find(i => i.id === id)!.raw as JsonObject).verbatim! };
  writeFileSync(join(dir, 'evidence/composed-direction.json'), JSON.stringify(doc));
  seedRetainedDirectionPost(['write', '5', dir, '--file', 'evidence/composed-direction.json', '--rig', '2', '--compose-out', 'compose-out', '--compose-scene', 'compose.scene.json'], testClock.now());
  expect(checkProject(dir).refusals).toEqual([]);
  const { checkProject: recordedCheck } = await import('../src/check.ts');
  const recorded = recordedCheck(dir, undefined, { now: testClock.now(), readOnly: true, recordReads: true });
  expect(recorded.refusals).toEqual([]);
  expect(recorded.reads!.map(row => row.path)).toContain('outputs/v5/compose/check/build/page.png');
  expect(recorded.reads!.map(row => row.path)).toContain('evidence/compose-src/v5/scene.json');
  expect(recorded.reads!.map(row => row.path)).toContain('outputs/v2/out/rig/images/face.png');
  const { nextProject } = await import('../src/next.ts');
  const moves = nextProject(dir, testClock.now());
  expect(JSON.stringify(moves)).not.toContain('scenes[n=1]');
  expect(JSON.stringify(moves)).not.toContain('rig-create scene write');

  for (const step of objects((load().plan as JsonObject).steps).filter(step => step.phase === 'post' && step.status !== 'done')) {
    for (const status of ['in-progress', 'done']) {
      testClock.set(testClock.now() + 1_000);
      stepStatusCommand([String(step.id), status, dir, '--by', 'agent']);
    }
  }
  testClock.set(testClock.now() + 1_000);
  const bounced = load();
  // The status writer normalizes the cursor. The retained numbered move uses its raw arrival stage.
  const historicalPost = objects(bounced.advances).at(-1)!;
  expect(historicalPost.stage).toBe('post');
  bounced.stage = historicalPost.stage!;
  plantHistoricalAdvance(dir, bounced, 'direction-review', testClock.now());
  expect(checkProject(dir, bounced, { forwardWrite: true }).refusals).toEqual([]);
  objects(bounced.versions).find(version => version.n === 5)!.verdicts = [{
    review: 'direction-review', verdict: 'bounced', by: 'user', at: testClock.iso(), verbatim: 'Revise the composed post.', on_items: [],
  }];
  save(bounced);
  const composition = collectItems(bounced, { collection: null }).find(item => item.id === 'post_composition')!;
  const priorAnswer = composition.raw as JsonObject;
  const setBinding = (priorAnswer.choice as JsonObject).set as JsonObject;
  const set = JSON.parse(readFileSync(join(dir, String(setBinding.path)), 'utf8')) as JsonObject;
  testClock.set(testClock.now() + 1_000);
  set.id = 'revised-composition';
  set.drafted_at = testClock.iso();
  set.context = optionContext(bounced, 'post-interview', testClock.now(), dir);
  const pick = objects(objects(set.asks)[0]!.options).find(option => option.id === 'keep')!;
  pick.label = 'Use the composition for the revised post';
  const setPath = 'evidence/interview/revised-composition.json';
  const bytes = Buffer.from(JSON.stringify(set));
  writeFileSync(join(dir, setPath), bytes);
  interviewOptionsCommand(['post_composition', dir, '--file', setPath]);
  const baseline = checkProject(dir).refusals;
  testClock.set(testClock.now() + 1_000);
  const answer = JSON.parse(interviewAnswerCommand(['post_composition', dir, '--set', setPath, '--sha256', directionHash(bytes),
    '--by', 'user', '--pick', 'post_composition=keep'])) as JsonObject;
  expect(answer.verbatim).not.toBe(priorAnswer.verbatim);
  expect(checkProject(dir).refusals.map(finding => finding.code)).toEqual(['SIGNOFF_ANSWERS_STALE']);
  expect(directionCommand(['check', '5', dir]).exit).toBe(0);

  testClock.set(testClock.now() + 1_000);
  signoffCommand(['post-interview', dir, '--by', 'user', '--steps', 'composition', '--verbatim-file', join(dir, 'words.txt')]);
  const checked = interviewCommand(['--check', dir, '--json']);
  expect(checked.exit).toBe(0);
  expect(JSON.parse(checked.stdout).refusals).toEqual(baseline);

  const writeArgs = ['write', '6', dir, '--file', 'evidence/composed-direction.json', '--rig', '2',
    '--compose-out', 'compose-out', '--compose-scene', 'compose.scene.json', '--answers', '5:0'];
  const before = readFileSync(join(dir, 'project.json'));
  seedRetainedDirectionPost(writeArgs, testClock.now());
  expect(() => readDirection(dir, load(), 6, true)).toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_CITATION' }));
  writeFileSync(join(dir, 'project.json'), before);
  rmSync(join(dir, 'outputs/v6'), { recursive: true, force: true });
  rmSync(join(dir, 'evidence/compose-src/v6'), { recursive: true, force: true });
  rmSync(join(dir, 'evidence/direction/v6.json'), { force: true });
  citations.composition = { guide: 'post_composition', asks: ['post_composition'], quote: answer.verbatim! };
  writeFileSync(join(dir, 'evidence/composed-direction.json'), JSON.stringify(doc));
  expect(seedRetainedDirectionPost(writeArgs, testClock.now()).exit).toBe(0);
  expect(checkProject(dir).refusals).toEqual([]);
}, 30_000);
