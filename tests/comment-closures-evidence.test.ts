import { afterEach, expect, test } from 'bun:test';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commentCommand } from '../src/comment-act.ts';
import { outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { nextProject } from '../src/next.ts';
import { checkProject, testClock } from './clock.ts';
import { arr, obj } from './fixtures.ts';
import {
  buildCommentAct,
  expectRefusedByteIdentical,
  ingestComment,
  load,
  makeCurrentCommentProject,
  noChangeReply,
  retainedReply,
  save,
  writeDiskFile,
} from './comment-closures-fixture.ts';

afterEach(() => testClock.reset());

function rigConfigComment(sealed: boolean) {
  const files = makeCurrentCommentProject();
  const { dir } = files;
  const path = 'specs/rig/rig.json';
  const before = writeDiskFile(dir, path, '{"pose":"before"}\n');
  const act = buildCommentAct(dir, files);
  const source = obj(act.source);
  source.selector = { kind: 'current', output: 'rig', record: source.projectHash! };
  if (sealed) source.files = [{ path, sha256: before }];
  const actSha = ingestComment(dir, act);
  const closeArgs = ['--close', '0', dir, '--act-sha256', actSha];
  const closeAfter = (path: string, hash: string) => commentCommand(
    [...closeArgs, '--after', `${path}=${hash}`], testClock.now(),
  );
  return { ...files, path, before, closeArgs, closeAfter };
}

test('#1485 #1522 a sealed rig config alone cannot close a current rig comment', () => {
  const { dir, path, before, closeAfter } = rigConfigComment(true);
  expect(obj(arr(load(dir).comments)[0]).saw).toContainEqual({ path, sha256: before });
  expect(checkProject(dir).comments).toEqual([expect.objectContaining({ status: 'current', closed: false })]);
  expectRefusedByteIdentical(dir, () => closeAfter(path, before), 'COMMENT_CLOSURE_INVALID');

  const unrelated = 'evidence/comments/unsealed.json';
  const after = writeDiskFile(dir, path, '{"pose":"before"}\n\n');
  const unrelatedHash = writeDiskFile(dir, unrelated, '{"pose":"after"}\n');
  expectRefusedByteIdentical(dir, () => closeAfter(unrelated, unrelatedHash), 'COMMENT_CLOSURE_RESPONSE_UNATTESTED');
  expectRefusedByteIdentical(dir, () => closeAfter(path, '0'.repeat(64)), 'COMMENT_CLOSURE_INVALID');
  expectRefusedByteIdentical(dir, () => closeAfter(path, after), 'COMMENT_CLOSURE_OUTPUT_UNCHANGED');
  const checked = checkProject(dir);
  expect(checked.refusals.filter(row => row.code.startsWith('COMMENT_CLOSURE_'))).toEqual([]);
  expect(checked.comments).toEqual([expect.objectContaining({ status: 'earlier', closed: false })]);
});

test('#1522 a Direction close accepts a recorded change to the published camera track alone', () => {
  const files = makeCurrentCommentProject();
  const { dir } = files;
  const input = 'specs/direction/compose-camera.json';
  const report = 'outputs/direction/scene.json';
  const model = 'outputs/direction/check/build/skeleton.model.json';
  const config = (x: number) => ({ backdrop: 'backdrop', tracks: { idle: [{ t: 0, pan: [x, 0], zoom: 1 }] } });
  const modelSha = writeDiskFile(dir, model, '{"skeleton":"unchanged"}');
  const cameraReport = (x: number) => ({
    spec: 'spine-parts-scene-report/2',
    camera: { backdrop: 'backdrop', model_sha256: modelSha,
      tracks: { idle: { duration: 4, compiled_duration: 4, loop: true, keys: config(x).tracks.idle } } },
  });
  const inputSha = writeDiskFile(dir, input, JSON.stringify({ camera: config(0) }));
  const reportSha = writeDiskFile(dir, report, JSON.stringify(cameraReport(0)));
  const act = buildCommentAct(dir, { ...files, modelPath: model, modelSha }, 'camera-comment', 'Pan the backdrop farther.');
  const source = obj(act.source);
  source.selector = { kind: 'current', output: 'direction', record: source.projectHash! };
  source.files = [{ path: report, sha256: reportSha }, { path: input, sha256: inputSha }];
  const actSha = ingestComment(dir, act);

  const changedInput = { path: input, sha256: writeDiskFile(dir, input, JSON.stringify({ camera: config(2) })) };
  const changedReportSha = writeDiskFile(dir, report, JSON.stringify(cameraReport(2)));
  expect(changedReportSha).not.toBe(reportSha);
  testClock.set(testClock.now() + 1000);
  const project = load(dir);
  obj(project.current).direction = {
    at: testClock.iso(), built_from: [changedInput], files: treeFiles(dir, 'outputs/direction'),
  };
  save(dir, project);

  const closed = commentCommand(['--close', '0', dir, '--act-sha256', actSha,
    '--after', `${changedInput.path}=${changedInput.sha256}`], testClock.now());
  expect(closed.exit).toBe(0);
  expect(sha256(readFileSync(join(dir, model)))).toBe(modelSha);
  expect(arr(load(dir).comment_closures)[0]).toEqual({
    comment: 0, act_sha256: actSha, by: 'agent', at: testClock.iso(),
    after: [changedInput], response_scope_required: true,
  });
});

test('#1485 an older rig comment cannot close on an unsealed config and can still close with no change', () => {
  const { dir, path, closeArgs, closeAfter } = rigConfigComment(false);
  const after = writeDiskFile(dir, path, '{"pose":"after"}\n');
  expectRefusedByteIdentical(dir, () => closeAfter(path, after), 'COMMENT_CLOSURE_AFTER_UNRELATED');
  testClock.set(testClock.now() + 1_000);
  const reason = 'Keep the reviewed rig as is.';
  expect(commentCommand([...closeArgs, '--no-change', '--reason', reason, ...noChangeReply(dir, closeArgs[4]!, reason)], testClock.now()).exit).toBe(0);
  expect(checkProject(dir).comments).toEqual([expect.objectContaining({ status: 'current', closed: true })]);
});

test('#1485 a stored closure on a previously shown model checks without act seals', () => {
  testClock.set(Date.parse('2026-12-04T04:00:00Z') - 1_000);
  const { dir, modelPath, closeAfter } = rigConfigComment(false);
  const after = writeDiskFile(dir, modelPath, '{"skeleton":"edited"}\n');
  expect(closeAfter(modelPath, after).exit).toBe(0);
  const stored = readFileSync(join(dir, 'project.json'));
  const checked = checkProject(dir);
  expect(checked.refusals.filter(row => row.code.startsWith('COMMENT_CLOSURE_'))).toEqual([]);
  expect(checked.warnings.filter(row => row.code.startsWith('COMMENT_CLOSURE_'))).toEqual([]);
  expect(checked.comments).toEqual([expect.objectContaining({ status: 'earlier', closed: true })]);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(stored);
});

test('#1387 new unrelated closures refuse at any clock and retained closures refuse only when stamped', () => {
  const cutoff = Date.parse('2026-12-03T20:05:00Z');
  testClock.set(cutoff - 2_000);
  const files = makeCurrentCommentProject();
  const { dir } = files;
  const actSha = ingestComment(dir, buildCommentAct(dir, files));
  const path = 'AGENT-REFERENCE.md';
  const hash = writeDiskFile(dir, path, 'Unrelated agent reference notes.\n');
  const code = 'COMMENT_CLOSURE_AFTER_UNRELATED';
  const args = ['--close', '0', dir, '--act-sha256', actSha, '--after', `${path}=${hash}`, '--json'];
  const close = () => commentCommand(args, testClock.now());

  testClock.set(cutoff - 1);
  expectRefusedByteIdentical(dir, close, code);
  const beforeClosure = checkProject(dir);
  expect(beforeClosure.comments).toEqual([expect.objectContaining({ comment: 0, status: 'current', closed: false })]);
  const open = nextProject(dir, testClock.now());
  const progression = open.moves.filter(move => move.field !== 'comments[0]');
  expect(progression).toContainEqual(expect.objectContaining({ field: 'stage' }));
  expect(open.moves.some(move => move.field === 'comments[0]')).toBe(true);

  const legacy = {
    comment: 0, act_sha256: actSha, by: 'agent', at: testClock.iso(),
    after: [{ path, sha256: hash }],
  };
  testClock.set(cutoff);
  expectRefusedByteIdentical(dir, close, code);
  const similarPrefix = 'evidence/comments-extra/response.md';
  const similarHash = writeDiskFile(dir, similarPrefix, 'Outside the comments evidence tree.\n');
  expectRefusedByteIdentical(dir, () => commentCommand(
    ['--close', '0', dir, '--act-sha256', actSha, '--after', `${similarPrefix}=${similarHash}`], testClock.now(),
  ), code);

  const project = load(dir);
  const edited = structuredClone(project);
  arr(obj(arr(edited.comments)[0]).saw).push({ path, sha256: 'a'.repeat(64) });
  save(dir, edited);
  expectRefusedByteIdentical(dir, close, 'COMMENT_CLOSURE_INVALID');

  project.comment_closures = [legacy];
  save(dir, project);
  const historical = checkProject(dir);
  expect(historical.refusals).toEqual(beforeClosure.refusals);
  expect(historical.warnings.filter(w => w.code === code)).toEqual([
    expect.objectContaining({ path: 'comment_closures[0].after[0]' }),
  ]);
  expect(historical.comments).toEqual([expect.objectContaining({ comment: 0, status: 'current', closed: true })]);
  const historicalNext = nextProject(dir, testClock.now());
  expect(historicalNext.moves).toEqual(progression);
  expect(historicalNext.awaits).toEqual(open.awaits.filter(field => field !== 'comments[0]'));
  expect(historicalNext.comments).toEqual(historical.comments);

  const retained = readFileSync(join(dir, 'project.json'));
  const replay = close();
  expect(replay.exit).toBe(0);
  expect(JSON.parse(replay.stdout)).toEqual({
    comment: 'comments[0]', closure: 'comment_closures[0]', entry: legacy, replayed: true,
  });
  expect(readFileSync(join(dir, 'project.json'))).toEqual(retained);
  writeDiskFile(dir, path, 'Later unrelated notes.\n');
  expectRefusedByteIdentical(dir, close, 'COMMENT_CLOSURE_INVALID');

  project.comment_closures = [{ ...legacy, at: testClock.iso(), response_scope_required: true }];
  save(dir, project);
  const dated = checkProject(dir);
  expect(dated.refusals.filter(r => r.code === code)).toHaveLength(1);
  expect(dated.warnings.filter(w => w.code === code)).toEqual([]);
  expect(dated.comments).toEqual([expect.objectContaining({ comment: 0, status: 'current', closed: false })]);
  expect(nextProject(dir, testClock.now()).moves.filter(move => move.field === 'comments[0]')).toHaveLength(2);
});

test('#1387 a new file must match a newer inventory of the output attested by the comment', () => {
  const files = makeCurrentCommentProject();
  const { dir } = files;
  const act = buildCommentAct(dir, files);
  const source = obj(act.source);
  source.selector = { kind: 'current', output: 'rig', record: source.projectHash! };
  const rigAct = ingestComment(dir, act);
  const unselectedAct = ingestComment(dir, buildCommentAct(dir, files, 'comment-without-output'));
  const commentedAt = testClock.iso();
  const code = 'COMMENT_CLOSURE_AFTER_UNRELATED';
  const path = 'outputs/rig/check/build/sleeve-atlas.png';
  const rebuiltBytes = 'new atlas page from the rebuild';
  const hash = writeDiskFile(dir, path, rebuiltBytes);
  const close = (comment = '0', actSha = rigAct, afterHash = hash, afterPath = path) =>
    commentCommand(['--close', comment, dir, '--act-sha256', actSha, '--after', `${afterPath}=${afterHash}`], testClock.now());

  testClock.set(testClock.now() + 1_000);
  expectRefusedByteIdentical(dir, () => close(), code);

  const project = load(dir);
  const rig = obj(obj(project.current).rig);
  const rebuiltInventory = treeFiles(dir, 'outputs/rig');
  rig.files = rebuiltInventory;
  rig.files_sha256 = outputSetHash(rebuiltInventory);
  rig.at = commentedAt;
  save(dir, project);
  expectRefusedByteIdentical(dir, () => close(), code);

  rig.at = testClock.iso();
  save(dir, project);
  expectRefusedByteIdentical(dir, () => close('1', unselectedAct), code);
  const unlistedPath = 'outputs/rig/check/build/unlisted-atlas.png';
  writeDiskFile(dir, unlistedPath, rebuiltBytes);
  expectRefusedByteIdentical(dir, () => close('0', rigAct, hash, unlistedPath), code);
  unlinkSync(join(dir, unlistedPath));
  const changedHash = writeDiskFile(dir, path, 'unrecorded edits to the new atlas page');
  expectRefusedByteIdentical(dir, () => close('0', rigAct, changedHash), code);
  writeDiskFile(dir, path, rebuiltBytes);
  expect(close().exit).toBe(0);

  // A later recorded rig can omit this file without invalidating the stored closure.
  unlinkSync(join(dir, path));
  testClock.set(testClock.now() + 1_000);
  const later = load(dir);
  const laterRig = obj(obj(later.current).rig);
  const inventory = treeFiles(dir, 'outputs/rig');
  laterRig.at = testClock.iso();
  laterRig.files = inventory;
  laterRig.files_sha256 = outputSetHash(inventory);
  save(dir, later);
  const checked = checkProject(dir);
  expect(checked.refusals.filter(r => r.code.startsWith('COMMENT_CLOSURE_'))).toEqual([]);
  expect(checked.warnings.filter(w => w.code.startsWith('COMMENT_CLOSURE_'))).toEqual([]);
  expect(checked.comments).toEqual([
    expect.objectContaining({ comment: 0, closed: true }),
    expect.objectContaining({ comment: 1, closed: false }),
  ]);
});

test('#1387 candidate saw paths are package-relative and a reasoned no-change closure replays byte-identically', () => {
  const files = makeCurrentCommentProject();
  const { dir } = files;
  const path = 'skeleton.model.json';
  const act = buildCommentAct(dir, { ...files, modelPath: path });
  const source = obj(act.source);
  source.selector = { kind: 'candidate', setSha256: 'a'.repeat(64), askId: 'camera', optionId: 'baseline',
    receipt: { path: 'candidate.json', sha256: 'b'.repeat(64) } };
  source.parts = null;
  const actSha = ingestComment(dir, act);
  expect(arr(load(dir).comments)[0]).toMatchObject({
    subject: { kind: 'candidate' }, saw: [{ path, sha256: files.modelSha }],
  });
  const close = (file: string, hash: string) => commentCommand(
    ['--close', '0', dir, '--act-sha256', actSha, '--after', `${file}=${hash}`], testClock.now(),
  );

  const collision = writeDiskFile(dir, path, '{"skeleton":"unrelated local model"}\n');
  expectRefusedByteIdentical(dir, () => close(path, collision), 'COMMENT_CLOSURE_AFTER_UNRELATED');
  testClock.set(testClock.now() + 1_000);
  const reason = 'Keep the baseline framing because it already includes the whole figure.';
  const args = ['--close', '0', dir, '--act-sha256', actSha, '--no-change', '--reason', reason, ...noChangeReply(dir, actSha, reason), '--json'];
  const closed = commentCommand(args, testClock.now());
  const entry = { comment: 0, act_sha256: actSha, after: [], no_change: true, reason, at: testClock.iso(), ...retainedReply(actSha, reason) };
  const result = { closure: 'comment_closures[0]', comment: 'comments[0]', entry };
  expect(closed.exit).toBe(0);
  expect(JSON.parse(closed.stdout)).toEqual(result);
  expect(load(dir).comment_closures).toEqual([entry]);
  expect(checkProject(dir).comments).toEqual([expect.objectContaining({ comment: 0, closed: true })]);

  const record = join(dir, 'project.json');
  const closedBytes = readFileSync(record);
  const replay = commentCommand(args, testClock.now() + 1_000);
  expect(replay.exit).toBe(0);
  expect(JSON.parse(replay.stdout)).toEqual({ ...result, replayed: true });
  expect(readFileSync(record)).toEqual(closedBytes);
});

test('#1387 metadata files cannot close a comment even when the act lists them in saw', () => {
  const files = makeCurrentCommentProject();
  const { dir } = files;
  const projectPath = 'project.json';
  const reviewPath = 'review-live.json';
  const beforeProjectHash = sha256(readFileSync(join(dir, projectPath)));
  const beforeReviewHash = writeDiskFile(dir, reviewPath, '{"revision":"shown"}\n');
  const act = buildCommentAct(dir, { ...files, modelPath: projectPath, modelSha: beforeProjectHash });
  obj(act.source).direction = { path: reviewPath, sha256: beforeReviewHash };
  const actSha = ingestComment(dir, act);
  expect(arr(load(dir).comments)[0]).toMatchObject({
    saw: expect.arrayContaining([
      { path: projectPath, sha256: beforeProjectHash },
      { path: reviewPath, sha256: beforeReviewHash },
    ]),
  });

  const afterProjectHash = sha256(readFileSync(join(dir, projectPath)));
  const afterReviewHash = writeDiskFile(dir, reviewPath, '{"revision":"updated"}\n');
  expect(afterProjectHash).not.toBe(beforeProjectHash);
  for (const [path, hash] of [[projectPath, afterProjectHash], [reviewPath, afterReviewHash]] as const) {
    expectRefusedByteIdentical(dir, () => commentCommand(
      ['--close', '0', dir, '--act-sha256', actSha, '--after', `${path}=${hash}`], testClock.now(),
    ), 'COMMENT_CLOSURE_AFTER_UNRELATED');
  }
});

test('#1387 a PartsIssue-only comment binds the marked layer while a mixed comment can bind another shown layer', () => {
  const files = makeCurrentCommentProject();
  const { dir, partPath, partSha } = files;
  const otherPartImage = 'parts/sleeve_r.png';
  const otherPartPath = `${dirname(files.manifestPath)}/${otherPartImage}`;
  const otherPartSha = writeDiskFile(dir, otherPartPath, 'initial-right-sleeve-bytes');
  const act = buildCommentAct(dir, files);
  const source = obj(act.source);
  arr(obj(source.parts).images).push({ role: 'part', path: otherPartImage, sha256: otherPartSha });
  const cropSha = 'c'.repeat(64);
  const marked = {
    text: 'Adjust the left sleeve fold.',
    anchor: {
      schema: 'rig-review-parts-comment/2',
      id: 'sleeve-fold',
      parts: [{ name: 'sleeve_l', imageHash: partSha }],
      sourceHash: source.sourceHash!,
      rigRegion: { x: 0, y: 0, width: 8, height: 8 },
      imageRegion: null,
      view: {
        mode: 'assembled',
        camera: { zoom: 1, center: { x: 0, y: 0 }, viewport: { width: 800, height: 600 } },
        cameraSync: true, referenceCamera: null, background: 'checker', alpha: false, footprints: true, mesh: false,
      },
      crop: { path: `comment-crops/${cropSha}.png`, sha256: cropSha, width: 8, height: 8 },
      nativeCrop: null,
    },
  };
  act.value = { comments: [marked] };
  const actSha = ingestComment(dir, act);
  const mixed = buildCommentAct(dir, files, 'mixed-comment');
  obj(mixed.source).parts = source.parts!;
  mixed.value = { comments: [marked, { text: 'Also check the whole sleeve shape.' }] };
  const mixedSha = ingestComment(dir, mixed);
  expect(arr(load(dir).comments)[0]).toMatchObject({
    comments: [marked],
    saw: expect.arrayContaining([{ path: partPath, sha256: partSha }, { path: otherPartPath, sha256: otherPartSha }]),
  });

  const close = (index: string, sha: string, path: string, hash: string) => commentCommand(
    ['--close', index, dir, '--act-sha256', sha, '--after', `${path}=${hash}`], testClock.now(),
  );
  const otherHash = writeDiskFile(dir, otherPartPath, 'changed-right-sleeve-bytes');
  expectRefusedByteIdentical(dir, () => close('0', actSha, otherPartPath, otherHash), 'COMMENT_CLOSURE_AFTER_UNRELATED');
  expect(close('1', mixedSha, otherPartPath, otherHash).exit).toBe(0);
  const changedPartSha = writeDiskFile(dir, partPath, 'changed-left-sleeve-bytes');
  expect(close('0', actSha, partPath, changedPartSha).exit).toBe(0);
  const checked = checkProject(dir);
  expect(checked.refusals.filter(r => r.code.startsWith('COMMENT_CLOSURE_'))).toEqual([]);
  expect(checked.comments).toEqual([
    expect.objectContaining({ comment: 0, closed: true }),
    expect.objectContaining({ comment: 1, closed: true }),
  ]);
});
