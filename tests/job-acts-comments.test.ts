import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject, collectItems, type Finding } from '../src/check.ts';
import { arr, obj } from './fixtures.ts';
import { type PendingJobAct } from '../src/job-acts.ts';
import { testClock } from './clock.ts';
import { jobHash } from '../src/job-outbox.ts';
import { parseCommentsAct } from '@rig-c/review/job-host';
import { interviewAnswerCommand } from '../src/choice-writers.ts';
import { reviewActFindings } from '../src/review-act.ts';
import { seedStoredInterviewPicksAnswer } from './historical-review-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { testTimeoutWithChild } from './child-deadline.ts';
import { registerCleanup, read, write, cli, open, page, expectExit0, snapshot, riggingInterviewRoot, registerQuestion, seedLegacyPicksPage, openMotionQuestion, stalePlanStep, findingPaths } from './helpers/job-acts.ts';

registerCleanup();

test('#846 single ingest routes exact comments and preserves survey, receipt and replay bytes', async () => {
  const { root, view, value } = await openMotionQuestion();
  const cropHash = 'b'.repeat(64);
  const nativeCropHash = 'c'.repeat(64);
  const crop = { path: `comment-crops/${cropHash}.png`, sha256: cropHash, width: 2, height: 3 };
  const nativeCrop = { path: `comment-crops/${nativeCropHash}.png`, sha256: nativeCropHash, width: 4, height: 5 };
  const comments: { text: string; anchor?: JsonObject }[] = [
    { text: '  General owner comment.\r\n' },
    { text: 'On the picture.', anchor: { name: 'reference.png' } },
    { text: 'Pinned here.\n끝', anchor: { name: 'reference.png', imageRegion: { x: 1, y: 2, width: 4, height: 5 }, crop, nativeCrop } },
  ];
  const act6 = await view.act('interview-picks', 'interview-picks', { ...value, comments });
  expect(parseCommentsAct(act6) as unknown).toEqual(act6);
  const act4 = { ...act6, schema: 'rig-review/act@4', value };
  const bytes = JSON.stringify(act6, null, 2) + '\n';
  const file = join(root, 'project.json');
  const before = readFileSync(file);
  const ingest = (bytes: string) => seedStoredInterviewPicksAnswer(root, bytes, { now: testClock.now() });
  const answer = ingest(bytes);
  const at6 = readFileSync(file);
  expect(ingest(bytes)).toBe(answer);
  expect(readFileSync(file)).toEqual(at6);
  expect(() => ingest(bytes.trimEnd())).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_REPLAY_CONFLICT' }));
  expect(readFileSync(file)).toEqual(at6);

  writeFileSync(file, before);
  expect(ingest(JSON.stringify(act4))).toBe(answer);
  const at4 = readFileSync(file);
  const project4 = read(root);
  expect(obj(arr(project4.review_acts).at(-1))).not.toHaveProperty('feedback_route');
  // Golden: only this receipt's act bytes, hash and route differ.
  const strip = (bytes: Buffer) => {
    const project = JSON.parse(bytes.toString('utf8')) as JsonObject;
    const entry = obj(arr(project.review_acts).at(-1));
    delete entry.bytes;
    delete entry.sha256;
    delete entry.feedback_route;
    return JSON.stringify(project);
  };
  expect(strip(at6)).toBe(strip(at4));
  const project6 = JSON.parse(at6.toString('utf8')) as JsonObject;
  const index = arr(project6.review_acts).length - 1;
  const entry = obj(arr(project6.review_acts)[index]);
  expect(entry).toMatchObject({ kind: 'interview-picks', actId: act6.actId, bytes, sha256: jobHash(bytes) });
  expect(entry.feedback_route).toEqual({ question: 'motion', comments: comments.map((comment, i) => ({ order: i + 1, ...comment })) });
  expect(JSON.parse(answer).choice.note).toBe(value.note);
  expect(JSON.parse(answer).choice).not.toHaveProperty('comments');
  expect(JSON.parse(answer).verbatim).not.toContain('General owner comment.');

  const check = checkProject(root, project6, { now: testClock.now(), readOnly: true });
  expect(check.refusals).toEqual(checkProject(root, project4, { now: testClock.now(), readOnly: true }).refusals);
  expect(check.warnings.filter(finding => finding.code.startsWith('REVIEW_ANSWER_COMMENT'))).toEqual([]);
  const routed: Finding[] = [];
  expect(reviewActFindings(project6, undefined, routed)).toEqual([]);
  expect(routed).toEqual(comments.map(({ text, anchor }, i) => {
    const path = `review_acts[${index}].feedback_route.comments[${i}]`;
    return { code: 'REVIEW_ANSWER_COMMENT_ROUTED', path,
      message: `project.json.${path}: interview answer motion, owner comment ${i + 1}\n${text}${anchor === undefined ? '' : `\nAnchor: ${JSON.stringify(anchor)}`}` };
  }));
}, testTimeoutWithChild(30_000));

test('#846 the ledger refuses tampered routes and warns for missing routes at any act date', async () => {
  const { root, view, value } = await openMotionQuestion();
  const act = await view.act('interview-picks', 'interview-picks', { ...value, comments: [
    { text: 'First synthetic comment.' },
    { text: 'Second synthetic comment.', anchor: { name: 'reference.png' } },
  ] });
  const bytes = JSON.stringify(act);
  const file = join(root, 'project.json');
  const ingest = () => seedStoredInterviewPicksAnswer(root, bytes, { now: testClock.now() });
  const answer = ingest();
  const project = read(root);
  const index = arr(project.review_acts).length - 1;
  const entryAt = (record: JsonObject) => obj(arr(record.review_acts)[index]);
  const route = obj(entryAt(project).feedback_route);
  const [first, second] = arr(route.comments).map(obj);
  for (const feedback_route of [
    null,
    { ...route, question: 'bones' },
    { ...route, comments: [second, first] },
    { ...route, comments: [{ ...first, order: 2 }, second] },
    { ...route, comments: [{ ...first, text: String(first.text) + ' ' }, second] },
    { ...route, comments: [first, { ...second, anchor: { name: 'other.png' } }] },
    { ...route, comments: [first] },
    { ...route, extra: true },
  ]) {
    const tampered = structuredClone(project);
    entryAt(tampered).feedback_route = feedback_route;
    const routed: Finding[] = [];
    expect(reviewActFindings(tampered, undefined, routed).map(finding => finding.code)).toEqual(['REVIEW_FEEDBACK_ROUTE_INVALID']);
    expect(routed).toEqual([]);
  }
  const tampered = structuredClone(project);
  entryAt(tampered).feedback_route = { ...route, comments: [] };
  write(root, tampered);
  const beforeRefusal = readFileSync(file);
  expect(ingest).toThrow(expect.objectContaining({ code: 'REVIEW_FEEDBACK_ROUTE_INVALID' }));
  expect(readFileSync(file)).toEqual(beforeRefusal);

  const unrouted = structuredClone(project);
  // Reader control: Create 1.0.0–1.27.0 pins never persist commented record picks without a route (REVIEW_ANSWER_COMMENTS_UNROUTED; Review 4.24.0 refuses picks with JOB_ACT_KIND_DISABLED).
  delete entryAt(unrouted).feedback_route;
  const check = checkProject(root, unrouted, { now: testClock.now(), readOnly: true });
  expect(check.warnings.map(finding => finding.code)).toContain('REVIEW_ANSWER_COMMENTS_UNROUTED');
  write(root, unrouted);
  const beforeReplay = readFileSync(file);
  expect(ingest()).toBe(answer);
  expect(readFileSync(file)).toEqual(beforeReplay);
  for (const at of ['2020-01-01T00:00:00Z', '2099-01-01T00:00:00Z']) {
    const entry = entryAt(unrouted);
    entry.bytes = JSON.stringify({ ...JSON.parse(bytes), at });
    entry.sha256 = jobHash(String(entry.bytes));
    obj(collectItems(unrouted, { collection: null }).find(item => item.id === 'motion')!.raw).at = at;
    const warnings: Finding[] = [];
    const routed: Finding[] = [];
    expect(reviewActFindings(unrouted, warnings, routed)).toEqual([]);
    expect(warnings).toContainEqual({ code: 'REVIEW_ANSWER_COMMENTS_UNROUTED', path: `review_acts[${index}]`,
      message: expect.stringContaining('2 owner comments on interview answer motion retained, not routed') });
    expect(routed).toEqual([]);
  }
}, testTimeoutWithChild(30_000));

test('#860 act@6 interview feedback preserves a rig point and check refuses an edited anchor', async () => {
  const { root, url, view, value } = await openMotionQuestion();
  const png = readFileSync(join(root, 'evidence/scene-background.png'));
  const sha256 = jobHash(png);
  const sourceHash = obj(view.head.source).sourceHash;
  const modelHash = 'd'.repeat(64);
  const comment = {
    text: 'Review this point on the rig.',
    anchor: {
      id: 'synthetic-rig-point', frameStart: 3, frameEnd: 3, target: { kind: 'rig', name: 'synthetic-rig' }, category: 'quality',
      context: { comment: {
        schema: 'rig-review-comment/1', mode: 'animate', viewport: 'rig', frame: { index: 3, basis: 'producer' },
        time: 0.25, animation: null, sourceHash, modelHash, referenceHash: null, referenceId: null,
        camera: { space: 'world', center: { x: 0, y: 0 }, zoom: 1,
          viewport: { width: 100, height: 100 }, visible: { x: -50, y: -50, width: 100, height: 100 } },
        screen: { x: 50, y: 50, width: 0, height: 0 }, world: { x: 0, y: 0, width: 0, height: 0 }, slots: [],
        crop: { path: `comment-crops/${sha256}.png`, sha256, png: `data:image/png;base64,${png.toString('base64')}`,
          width: png.readUInt32BE(16), height: png.readUInt32BE(20) },
        bookmark: { schema: 'rig-review-inspection/1', binding: { mode: 'single', sourceHash, rigs: [modelHash] },
          selection: { inspector: 'playback' } },
      } },
    },
  };
  const act = await view.act('interview-picks', 'interview-picks', { ...value, comments: [comment] });
  const decoded = parseCommentsAct(act);
  expect(decoded.kind).toBe('interview-picks');
  expect(decoded.value).toMatchObject({ comments: [comment] });
  const beforeListing = snapshot(root);
  const compact = await cli(root, ['job', 'acts', root, '--json', '--omit-images']);
  expectExit0(compact);
  const submittedMark = comment.anchor.context.comment;
  const { png: inlinePng, ...crop } = submittedMark.crop;
  expect(compact.stdout.includes(inlinePng)).toBe(false);
  const full = await cli(root, ['job', 'acts', root, '--json']);
  expectExit0(full);
  const fullResult = JSON.parse(full.stdout) as { acts: PendingJobAct[] };
  expect(fullResult.acts).toHaveLength(1);
  expect(JSON.stringify(fullResult.acts[0]!.value)).toBe(JSON.stringify(decoded.value));
  const compatible = await cli(root, ['job', 'acts', root, '--json', '--include-images']);
  expectExit0(compatible);
  expect(compatible.stdout).toBe(full.stdout);
  const compactComment = { ...comment, anchor: { ...comment.anchor, context: { comment: {
    ...submittedMark, crop: { ...crop, png_omitted: true },
  } } } };
  expect(JSON.parse(compact.stdout)).toEqual({ ...fullResult, acts: [{
    ...fullResult.acts[0], value: { ...decoded.value, comments: [compactComment] },
  }] });
  const response = await fetch(new URL(crop.path, url), {
    headers: { 'X-Review-Capability': url.hash.replace('#cap=', '') },
  });
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
  expect(snapshot(root)).toEqual(beforeListing);
  const retired = await cli(root, ['interview-answer', 'motion', root, '--from-review', decoded.actId]);
  expect(retired.exit).toBe(2);
  expect(retired.stderr).toContain('SIGNOFF_FROM_REVIEW_REMOVED');
  seedStoredInterviewPicksAnswer(root, JSON.stringify(decoded), { now: testClock.now() });

  const project = read(root);
  const entry = obj(arr(project.review_acts).at(-1));
  expect(entry.feedback_route).toEqual({ question: 'motion', comments: [{ order: 1, ...comment }] });
  const check = () => checkProject(root, project, { now: testClock.now(), readOnly: true });
  expect(findingPaths(check().refusals)).toEqual([stalePlanStep('motion')]);

  const routed = obj(arr(obj(entry.feedback_route).comments)[0]);
  const mark = obj(obj(obj(routed.anchor).context).comment);
  obj(mark.world).x = 1;
  const after = check();
  expect(after.ok).toBe(false);
  expect(findingPaths(after.refusals)).toEqual([
    { code: 'REVIEW_FEEDBACK_ROUTE_INVALID', path: 'signoffs[3].evidence' },
    stalePlanStep('motion'),
    { code: 'REVIEW_FEEDBACK_ROUTE_INVALID', path: `review_acts[${arr(project.review_acts).length - 1}]` },
  ]);
}, testTimeoutWithChild(30_000));

test('#846 batch ingest routes comments atomically and omits the route for an empty act', async () => {
  const root = riggingInterviewRoot();
  const values = [await registerQuestion(root, 'motion'), await registerQuestion(root, 'bones')];
  const { url } = await open(root, ['--question', 'motion', '--question', 'bones']);
  await page(root, url, 0);
  const view = seedLegacyPicksPage(root);
  const acts: JsonObject[] = [];
  for (const value of values) {
    const ask = view.asks.find(row => obj(row.subject).questionId === value.questionId)!;
    const comments = value.questionId === 'motion' ? [{ text: 'Synthetic motion feedback.' }] : [];
    acts.push(await view.act('interview-picks', 'interview-picks', { ...value, comments }, { askId: ask.askId }));
  }
  const [motion, bones] = acts;
  const motionId = String(motion.actId);
  const bonesId = String(bones.actId);
  const args = ['--batch', root, '--from-review', motionId, '--from-review', bonesId];
  expect(() => interviewAnswerCommand(args, testClock.now()))
    .toThrow(expect.objectContaining({ code: 'SIGNOFF_FROM_REVIEW_REMOVED', exitCode: 2 }));
  const bytes = new Map(acts.map(act => [String(act.actId), JSON.stringify(act)]));
  const ingest = () => JSON.stringify([
    JSON.parse(seedStoredInterviewPicksAnswer(root, bytes.get(motionId)!, { now: testClock.now() })),
    JSON.parse(seedStoredInterviewPicksAnswer(root, bytes.get(bonesId)!, { now: testClock.now() })),
  ]);
  const file = join(root, 'project.json');
  const before = readFileSync(file);
  const bonesBytes = bytes.get(bonesId)!;
  bytes.set(bonesId, JSON.stringify({ ...bones, at: new Date(testClock.now() + 10_000).toISOString() }));
  expect(() => seedStoredInterviewPicksAnswer(root, bytes.get(bonesId)!, { now: testClock.now() }))
    .toThrow(expect.objectContaining({ code: 'REVIEW_ACT_INVALID' }));
  expect(readFileSync(file)).toEqual(before);
  bytes.set(bonesId, bonesBytes);

  const answers = ingest();
  const after = readFileSync(file);
  const project = read(root);
  const [motionEntry, bonesEntry] = arr(project.review_acts).slice(-2).map(obj);
  expect(motionEntry).toMatchObject({ question: 'motion', bytes: bytes.get(motionId),
    feedback_route: { question: 'motion', comments: [{ order: 1, text: 'Synthetic motion feedback.' }] } });
  expect(bonesEntry).toMatchObject({ question: 'bones', bytes: bonesBytes, sha256: jobHash(bonesBytes) });
  expect(bonesEntry).not.toHaveProperty('feedback_route');
  expect(ingest()).toBe(answers);
  expect(readFileSync(file)).toEqual(after);
  const warnings: Finding[] = [];
  const routed: Finding[] = [];
  expect(reviewActFindings(project, warnings, routed)).toEqual([]);
  expect(warnings.filter(finding => finding.code.startsWith('REVIEW_ANSWER_COMMENT'))).toEqual([]);
  expect(routed.map(finding => finding.path)).toEqual([`review_acts[${arr(project.review_acts).length - 2}].feedback_route.comments[0]`]);
  bonesEntry.feedback_route = { question: 'bones', comments: [] };
  expect(reviewActFindings(project).map(finding => finding.code)).toEqual(['REVIEW_FEEDBACK_ROUTE_INVALID']);
}, testTimeoutWithChild(30_000));
