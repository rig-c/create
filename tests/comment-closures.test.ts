import { afterEach, expect, test } from 'bun:test';
import { cpSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { commentCommand, ingestReviewComment } from '../src/comment-act.ts';
import { commentStatus } from '../src/comment-closures.ts';
import { sha256 } from '../src/current.ts';
import { JOB_BINDING_FILE, jobHash, writePrivateJson } from '../src/job-outbox.ts';
import { currentJobIdentity } from '../src/job-publication.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { shellWord } from '../src/shell-word.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { cli, clockedCli, tempDir } from './helpers.ts';
import {
  JOB,
  ORIGIN,
  buildCommentAct,
  expectRefusedByteIdentical,
  ingestComment,
  load,
  makeCurrentCommentProject,
  outputCommentFinding,
  save,
  withExplicitCorrection,
  writeDiskFile,
} from './comment-closures-fixture.ts';

afterEach(() => testClock.reset());

test('#1064 commentStatus is current when all saw files match disk and turns earlier with no refusal when one bound file changes', () => {
  const { dir, modelPath, manifestPath, partPath, modelSha, manifestSha, partSha } = makeCurrentCommentProject();
  const baseline = nextProject(dir, testClock.now());
  const baselineMoves = baseline.moves;
  expect(baselineMoves.length).toBeGreaterThan(0);
  expect(baselineMoves.some(m => m.field === 'stage'), JSON.stringify(baseline)).toBe(true);

  const actSha = ingestComment(dir, buildCommentAct(dir, { modelPath, modelSha, manifestPath, manifestSha, partSha }));
  const entry = (load(dir).comments as JsonObject[])[0]!;
  expect(commentStatus(dir, entry)).toBe('current');

  // Unacted current comment: check has no comment refusal; next offers the agent move alongside unchanged progression moves.
  const checkBefore = checkProject(dir);
  expect(checkBefore.refusals.filter(r => r.path.startsWith('comments') || r.path.startsWith('comment_closures'))).toEqual([]);
  expect(checkBefore.comments).toEqual([expect.objectContaining({ comment: 0, act_sha256: actSha, status: 'current', closed: false })]);

  const nextCurrent = JSON.parse(nextCommand([dir, '--json'], testClock.now()).stdout) as NextReport;
  expect(nextCurrent.comments).toEqual([expect.objectContaining({ comment: 0, act_sha256: actSha, status: 'current', closed: false })]);
  const commentMoves = nextCurrent.moves.filter(m => m.field === 'comments[0]');
  const [commentMove, noChangeMove] = commentMoves;
  expect(commentMoves).toHaveLength(2);
  expect(commentMove).toBeDefined();
  expect(commentMove!.role).toBe('agent');
  const actText = 'Read comment 0 and act on it (project.json.comments[0]).'
    + " For --after, use a changed project-relative file from the comment's saw list with its current SHA-256, or a file and SHA-256 bound by a later recorded rebuild of the same output. Omit project.json and review-live.json. For a Parts mark-only comment, use the marked layer files from saw. Repeat --after for each file."
    + ' For a request to change physics motion, tune inertia, strength, damping, mass, wind, gravity or mix on the affected physics constraints in the rig config.';
  expect(commentMove!.act).toBe(actText);
  expect(commentMove!.command).toContain(`rig-create comment --close 0 ${dir} --act-sha256 ${actSha}`);
  expect(commentMove!.command).toEndWith(" --after '<path>=<sha256>'");
  expect(noChangeMove).toEqual({
    role: 'agent', field: 'comments[0]', awaits: 'comments[0]',
    command: commentMove!.command!.replace(" --after '<path>=<sha256>'",
      " --no-change --reason '<reason>'"),
    act: expect.stringContaining('An owner reply can be added'),
  });
  expect(nextCurrent.moves.indexOf(noChangeMove!)).toBe(nextCurrent.moves.indexOf(commentMove!) + 1);
  expect(nextCurrent.awaits.filter(field => field === 'comments[0]')).toEqual(['comments[0]']);
  // Progression moves remain intact and in their original order.
  expect(nextCurrent.moves.filter(m => m.field !== 'comments[0]')).toEqual(baselineMoves);

  const formattedCurrent = nextCommand([dir], testClock.now()).stdout;
  expect(formattedCurrent).toContain('comment comments[0] [current]: 1 comment(s)');
  expect(formattedCurrent).toContain(`  [agent] (comments[0] -> comments[0]) ${commentMove!.command}\n    ${actText}`);
  expect(formattedCurrent.indexOf(noChangeMove!.command!)).toBeGreaterThan(formattedCurrent.indexOf(commentMove!.command!));
  expect(formattedCurrent).toContain(noChangeMove!.act);

  // Changing just one saw-bound file flips status to `earlier` with zero refusals.
  const changedPartSha = writeDiskFile(dir, partPath, 'updated-sleeve-bytes-after-rebuild');
  expect(commentStatus(dir, (load(dir).comments as JsonObject[])[0]!)).toBe('earlier');

  const checkEarlier = checkProject(dir);
  expect(checkEarlier.refusals.filter(r => r.path.startsWith('comments') || r.path.startsWith('comment_closures'))).toEqual([]);
  expect(checkEarlier.warnings.filter(w => w.path.startsWith('comments'))).toEqual([outputCommentFinding(0)]);
  expect(checkEarlier.comments).toEqual([expect.objectContaining({ comment: 0, status: 'earlier', closed: false })]);

  const nextEarlier = nextProject(dir, testClock.now());
  expect(nextEarlier.comments).toEqual([expect.objectContaining({ comment: 0, status: 'earlier', closed: false })]);
  expect(nextEarlier.awaits).toContain('comments[0]');
  // The stale rebuild and the unanswered comment both need attention.
  expect(nextEarlier.moves.some(m => m.field === 'current.rig')).toBe(true);
  expect(nextCommand([dir], testClock.now()).stdout).toContain('comment comments[0] [earlier]: 1 comment(s)');

  const closeLine = formattedCurrent.split('\n').find(line => line.includes(commentMove!.command!))!;
  const command = closeLine.slice(closeLine.indexOf('rig-create comment --close '));
  const runClose = (binding: string) => {
    const entry = [process.execPath, ...clockedCli()].map(shellWord).join(' ');
    return Bun.spawnSync(['bash', '-c', `rig-create() { ${entry} "$@"; }\n${command.replace("'<path>=<sha256>'", shellWord(binding))}`]);
  };
  const unrelated = 'evidence/unrelated.txt';
  const unrelatedSha = writeDiskFile(dir, unrelated, 'Unrelated synthetic evidence.');
  const before = readFileSync(join(dir, 'project.json'));
  const refused = runClose(`${unrelated}=${unrelatedSha}`);
  expect(refused.exitCode).toBe(1);
  expect(refused.stderr.toString()).toContain('COMMENT_CLOSURE_AFTER_UNRELATED');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  const close = runClose(`${partPath}=${changedPartSha}`);
  expect(close.exitCode, close.stderr.toString()).toBe(0);
  expect(checkProject(dir).comments).toEqual([expect.objectContaining({ comment: 0, status: 'earlier', closed: true })]);
}, 15_000);

test('#1425 a rig rebuild leaves its change request awaited until closure', () => {
  testClock.set(EXAMPLE_NOW);
  const dir = join(realpathSync(tempDir()), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  const legacy = load(dir);
  delete obj(arr(legacy.advances).at(-1)).comment_dispositions;
  save(dir, legacy);
  const parts = 'outputs/parts/rig';
  const manifestPath = `${parts}/parts.json`;
  const partImage = 'parts/lantern.png';
  const modelPath = 'outputs/rig/check/build/skeleton.model.json';
  const hash = (path: string) => sha256(readFileSync(join(dir, path)));
  const before = hash(modelPath);
  const text = 'Move the body bone two pixels right.';
  const act = withExplicitCorrection(buildCommentAct(dir, { modelPath, modelSha: before,
    manifestPath, manifestSha: hash(manifestPath), partImage, partSha: hash(`${parts}/${partImage}`) },
    'rig-change-request', text), text);
  const bytes = JSON.stringify(act);
  expect(ingestReviewComment(dir, { actId: String(act.actId), json: true }, testClock.now(), { fetch: () => ({ bytes }) }, {
    transport: () => ({ origin: ORIGIN, jobId: JOB, actId: String(act.actId), fetchCapability: 'synthetic-read-grant' }),
    verify: () => {},
  }).exit).toBe(0);
  expect(nextProject(dir, testClock.now()).awaits).toContain('comments[0]');

  const config = 'specs/rig/config.json';
  const staged = 'outputs/rig.next';
  const settings = JSON.parse(readFileSync(join(dir, config), 'utf8')) as JsonObject;
  obj(arr(settings.bones)[0]).at = [66, 64];
  writeFileSync(join(dir, config), JSON.stringify(settings));
  const installed = join(TEMPLATES_DIR, '../node_modules');
  const runParts = (...args: string[]) => {
    const result = Bun.spawnSync([process.execPath, join(installed, '@rig-c/parts/bin/rig-parts.cjs'), ...args], {
      cwd: dir, env: { ...process.env, PATH: `${join(installed, '.bin')}${delimiter}${process.env.PATH ?? ''}`,
        SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH }, stdout: 'pipe', stderr: 'pipe', timeout: 90_000, killSignal: 'SIGKILL',
    });
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
  };
  runParts('rig', '--config', config, '--parts', parts, '--out', staged);
  runParts('check', '--rig', staged, '--parts', parts, '--source', 'inputs/painting.png', '--requirements',
    'specs/rig/interview-requirements.json', '--out', `${staged}/check`, '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
  expect(recordCommand(['rig', dir, '--from', staged, '--config', config], testClock.now() + 1000).exit).toBe(0);
  const after = hash(modelPath);
  expect(after).not.toBe(before);

  const now = testClock.now() + 3000;
  testClock.set(now);
  const rebuilt = nextProject(dir, now);
  expect(rebuilt.comments).toMatchObject([{ comment: 0, status: 'earlier', closed: false }]);
  expect(checkProject(dir).warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_COMMENT_OPEN', path: 'comments[0]' }));
  expect(rebuilt.refusals).not.toContainEqual(expect.objectContaining({ code: 'OUTPUT_COMMENT_OPEN' }));
  expect(rebuilt.awaits).toContain('current.motion');
  expect(rebuilt.awaits.filter(field => field === 'comments[0]')).toEqual(['comments[0]']);
  expect(rebuilt.moves.filter(move => move.field === 'comments[0]').map(move => move.command)).toEqual([
    expect.stringContaining(" --after '<path>=<sha256>'"),
    expect.stringContaining(" --owner-chat '<file>'"),
  ]);
  expect(commentCommand(['--close', '0', dir, '--act-sha256', jobHash(bytes), '--after', `${modelPath}=${after}`],
    now - 1000).exit).toBe(0);
  const closed = nextProject(dir, now);
  expect(closed.comments).toMatchObject([{ comment: 0, status: 'earlier', closed: true }]);
  expect(checkProject(dir).warnings).not.toContainEqual(expect.objectContaining({ code: 'OUTPUT_COMMENT_OPEN' }));
  expect(closed.awaits).toEqual(rebuilt.awaits.filter(field => field !== 'comments[0]'));
  expect(closed.moves.some(move => move.field === 'comments[0]')).toBe(false);
}, 120_000);

test('#1064 closing with a changed shown file binds the comment, act and file hash and replays cleanly', () => {
  const { dir, modelPath, manifestPath, partPath, modelSha, manifestSha, partSha } = makeCurrentCommentProject();
  const actSha = ingestComment(dir, buildCommentAct(dir, { modelPath, modelSha, manifestPath, manifestSha, partSha }));

  expect(nextProject(dir, testClock.now()).moves.some(move => move.field === 'comments[0]')).toBe(true);

  testClock.set(testClock.now() + 5_000);
  const reason = 'Adjusted the shown left sleeve.';
  const changedPartSha = writeDiskFile(dir, partPath, 'adjusted-sleeve-bytes');
  const beforeClose = nextProject(dir, testClock.now());
  expect(beforeClose.comments).toEqual([expect.objectContaining({ comment: 0, status: 'earlier', closed: false })]);
  expect(beforeClose.moves.some(move => move.field === 'current.rig')).toBe(true);

  const closeRes = commentCommand(
    ['--close', '0', dir, '--act-sha256', actSha, '--after', `${partPath}=${changedPartSha}`, '--reason', reason, '--json'],
    testClock.now(),
  );
  expect(closeRes.exit).toBe(0);
  const parsed = JSON.parse(closeRes.stdout) as JsonObject;
  expect(parsed).toMatchObject({
    closure: 'comment_closures[0]',
    comment: 'comments[0]',
    entry: {
      comment: 0,
      act_sha256: actSha,
      by: 'agent',
      reason,
      after: [{ path: partPath, sha256: changedPartSha }],
    },
  });

  const entry = {
    comment: 0,
    act_sha256: actSha,
    by: 'agent',
    after: [{ path: partPath, sha256: changedPartSha }],
    response_scope_required: true,
    reason,
    at: testClock.iso(),
  };
  expect(closeRes.stdout).toBe(JSON.stringify({
    closure: 'comment_closures[0]',
    comment: 'comments[0]',
    entry,
  }, null, 2));
  expect(JSON.stringify(load(dir).comment_closures)).toBe(JSON.stringify([entry]));

  const checked = checkProject(dir);
  expect(checked.refusals.filter(r => r.code.startsWith('COMMENT_CLOSURE_'))).toEqual([]);
  expect(checked.warnings.filter(w => w.code.startsWith('COMMENT_CLOSURE_'))).toEqual([]);
  expect(checked.comments).toEqual([expect.objectContaining({ comment: 0, status: 'earlier', closed: true })]);

  const afterClose = nextProject(dir, testClock.now());
  expect(afterClose.comments).toEqual([expect.objectContaining({ comment: 0, status: 'earlier', closed: true })]);
  expect(afterClose.moves.filter(m => m.field.startsWith('comments['))).toEqual([]);
  // Closing removes only the open comment's moves.
  expect(beforeClose.moves.some(move => move.field === 'comments[0]')).toBe(true);
  expect(afterClose.moves).toEqual(beforeClose.moves.filter(move => !move.field.startsWith('comments[')));
  const closeJson = JSON.parse(nextCommand([dir, '--json'], testClock.now()).stdout) as NextReport;
  expect(closeJson.comments).toEqual(afterClose.comments);
  expect(nextCommand([dir], testClock.now()).stdout).not.toContain('comment comments[0]');

  // Idempotent replay leaves project.json byte-identical.
  const bytesAfterFirstClose = readFileSync(join(dir, 'project.json'));
  const replayRes = commentCommand(
    ['--close', '0', dir, '--act-sha256', actSha, '--after', `${partPath}=${changedPartSha}`, '--reason', reason, '--json'],
    testClock.now() + 1_000,
  );
  expect(JSON.parse(replayRes.stdout)).toMatchObject({ closure: 'comment_closures[0]', replayed: true });
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytesAfterFirstClose);

  // Subsequent edits to the changed file in later work do not break historical closure validation in check.
  writeDiskFile(dir, partPath, 'later-sleeve-bytes');
  const rechecked = checkProject(dir);
  expect(rechecked.refusals.filter(r => r.code.startsWith('COMMENT_CLOSURE_'))).toEqual([]);
  expect(rechecked.warnings.filter(w => w.code.startsWith('COMMENT_CLOSURE_'))).toEqual([]);
  expect(rechecked.comments).toEqual([expect.objectContaining({ comment: 0, status: 'earlier', closed: true })]);
  expectRefusedByteIdentical(dir, () => commentCommand(
    ['--close', '0', dir, '--act-sha256', actSha, '--after', `${partPath}=${changedPartSha}`, '--reason', reason],
    testClock.now() + 2_000,
  ), 'COMMENT_CLOSURE_INVALID');
});

test('#1064 mismatched comment id, act sha256 or file hashes refuse COMMENT_CLOSURE_INVALID and leave project.json byte-identical', () => {
  const { dir, modelPath, manifestPath, partPath, modelSha, manifestSha, partSha } = makeCurrentCommentProject();
  const actSha = ingestComment(dir, buildCommentAct(dir, { modelPath, modelSha, manifestPath, manifestSha, partSha }));
  testClock.set(testClock.now() + 2_000);

  const changedPartSha = writeDiskFile(dir, partPath, 'updated-sleeve-bytes');

  // 1. Mismatched comment index.
  expectRefusedByteIdentical(
    dir,
    () => commentCommand(['--close', '1', dir, '--act-sha256', actSha, '--after', `${partPath}=${changedPartSha}`], testClock.now()),
    'COMMENT_CLOSURE_INVALID',
  );

  // 2. Mismatched act_sha256.
  expectRefusedByteIdentical(
    dir,
    () => commentCommand(['--close', '0', dir, '--act-sha256', 'f'.repeat(64), '--after', `${partPath}=${changedPartSha}`], testClock.now()),
    'COMMENT_CLOSURE_INVALID',
  );

  // 3. Mismatched file hash vs disk bytes.
  expectRefusedByteIdentical(
    dir,
    () => commentCommand(['--close', '0', dir, '--act-sha256', actSha, '--after', `${partPath}=${'a'.repeat(64)}`], testClock.now()),
    'COMMENT_CLOSURE_INVALID',
  );

  // 4. A shown file is missing on disk.
  unlinkSync(join(dir, partPath));
  expectRefusedByteIdentical(
    dir,
    () => commentCommand(['--close', '0', dir, '--act-sha256', actSha, '--after', `${partPath}=${changedPartSha}`], testClock.now()),
    'COMMENT_CLOSURE_INVALID',
  );

  // 5. The shown file still carries its original hash.
  writeDiskFile(dir, partPath, 'initial-sleeve-bytes');
  expectRefusedByteIdentical(
    dir,
    () => commentCommand(['--close', '0', dir, '--act-sha256', actSha, '--after', `${partPath}=${partSha}`], testClock.now()),
    'COMMENT_CLOSURE_INVALID',
  );

  // 6. Non-agent --by refused.
  writeDiskFile(dir, partPath, 'updated-sleeve-bytes');
  expectRefusedByteIdentical(
    dir,
    () => commentCommand(['--close', '0', dir, '--act-sha256', actSha, '--after', `${partPath}=${changedPartSha}`, '--by', 'user'], testClock.now()),
    'COMMENT_CLOSURE_INVALID',
  );

  // 7. Direct record tampering is caught by the same check function.
  const tamperedId = structuredClone(load(dir));
  tamperedId.comment_closures = [{
    comment: 0,
    act_sha256: 'e'.repeat(64),
    by: 'agent',
    at: testClock.iso(),
    after: [{ path: partPath, sha256: changedPartSha }],
  }];
  expect(checkProject(dir, tamperedId).refusals.map(r => r.code)).toContain('COMMENT_CLOSURE_INVALID');

  const tamperedUnchangedSaw = structuredClone(load(dir));
  tamperedUnchangedSaw.comment_closures = [{
    comment: 0,
    act_sha256: actSha,
    by: 'agent',
    at: testClock.iso(),
    after: [{ path: partPath, sha256: partSha }],
  }];
  expect(checkProject(dir, tamperedUnchangedSaw).refusals.map(r => r.code)).toContain('COMMENT_CLOSURE_INVALID');
});

test('#1064 numbered non-current projects get no current-comment moves', () => {
  const dir = realpathSync(fixture());
  const modelPath = 'outputs/rig/check/build/skeleton.model.json';
  const manifestPath = 'outputs/parts/rig/parts.json';
  const partPath = 'outputs/parts/rig/parts/sleeve_l.png';
  const modelSha = writeDiskFile(dir, modelPath, '{"skeleton":"numbered"}\n');
  const manifestSha = writeDiskFile(dir, manifestPath, '{"parts":["sleeve_l"]}\n');
  const partSha = writeDiskFile(dir, partPath, 'numbered-sleeve');

  const identity = currentJobIdentity({
    root: dir,
    stateDir: 'unused-private-state',
    fingerprint: 'synthetic',
    reviewer: { id: 'synthetic-owner', role: 'owner' },
  }, dir);
  writePrivateJson(join(dir, JOB_BINDING_FILE), {
    schema: 'rig-create/job-binding@1',
    identity,
    jobId: JOB,
    origin: ORIGIN,
    fetchCapability: 'synthetic-read-grant',
  }, true);

  const project = load(dir);
  expect(project.current).toBeUndefined();
  expect((project.versions as unknown[]).length).toBeGreaterThan(0);
  project.review_job = { jobId: JOB, origin: ORIGIN };
  save(dir, project);

  ingestComment(dir, buildCommentAct(dir, { modelPath, modelSha, manifestPath, manifestSha, partSha }));
  const report = nextProject(dir, testClock.now());
  expect(report.comments).toBeUndefined();
  expect(report.moves.filter(m => m.field.startsWith('comments['))).toEqual([]);
});

test('#1421 the CLI refuses unattested response files and stored closures refuse only when stamped', () => {
  const cutoff = Date.parse('2026-12-04T04:00:00Z');
  testClock.set(cutoff - 2_000);
  const files = makeCurrentCommentProject();
  const { dir } = files;
  const actSha = ingestComment(dir, buildCommentAct(dir, files));
  const path = 'evidence/comments/sleeve.txt';
  const digest = writeDiskFile(dir, path, 'The office kettle is blue.\n');
  const code = 'COMMENT_CLOSURE_RESPONSE_UNATTESTED';
  const args = ['comment', '--close', '0', dir, '--act-sha256', actSha, '--after', path + '=' + digest, '--json'];
  const record = join(dir, 'project.json');
  const original = readFileSync(record);

  for (const at of [cutoff - 1, cutoff]) {
    testClock.set(at);
    const refused = cli(args, dir, {});
    expect(refused.code, refused.stdout).toBe(1);
    expect(refused.stderr).toContain(code);
    expect(readFileSync(record)).toEqual(original);
  }

  const open = checkProject(dir);
  expect(open.comments).toEqual([expect.objectContaining({ comment: 0, status: 'current', closed: false })]);
  const project = load(dir);
  const closure = { comment: 0, act_sha256: actSha, by: 'agent', after: [{ path, sha256: digest }] };
  project.comment_closures = [{ ...closure, at: new Date(cutoff - 1).toISOString() }];
  save(dir, project);
  const historical = checkProject(dir);
  expect(historical.refusals).toEqual(open.refusals);
  expect(historical.warnings.filter(row => row.code === code)).toEqual([
    expect.objectContaining({ path: 'comment_closures[0].after[0]' }),
  ]);
  expect(historical.comments).toEqual([expect.objectContaining({ comment: 0, status: 'current', closed: true })]);
  const historicalNext = nextProject(dir, testClock.now());
  expect(historicalNext.comments).toEqual(historical.comments);
  expect(historicalNext.moves.some(move => move.field === 'comments[0]')).toBe(false);

  project.comment_closures = [{ ...closure, at: new Date(cutoff).toISOString(), response_scope_required: true }];
  save(dir, project);
  const dated = checkProject(dir);
  expect(dated.refusals.filter(row => row.code === code)).toEqual([
    expect.objectContaining({ path: 'comment_closures[0]' }),
  ]);
  expect(dated.warnings.filter(row => row.code === code)).toEqual([]);
  expect(dated.comments).toEqual(open.comments);
  expect(nextProject(dir, testClock.now()).moves.some(move => move.field === 'comments[0]')).toBe(true);
});

test('#1064 multiple comments track independent closure and CLI option misuse refuses COMMENT_OPTION_INVALID', () => {
  const files = makeCurrentCommentProject();
  const { dir, manifestPath, partPath } = files;
  const actSha0 = ingestComment(dir, buildCommentAct(dir, files, 'comment-act-1', 'First comment.'));
  testClock.set(testClock.now() + 1_000);
  const partImage = 'parts/sleeve_r.png';
  const partSha = writeDiskFile(dir, join(dirname(manifestPath), partImage), 'initial-right-sleeve-bytes');
  const actSha1 = ingestComment(dir, buildCommentAct(dir, { ...files, partImage, partSha }, 'comment-act-2', 'Second comment.'));

  const bothOpen = nextProject(dir, testClock.now());
  const openMoves = bothOpen.moves.filter(m => m.field.startsWith('comments['));
  expect(openMoves.map(move => move.field)).toEqual(['comments[0]', 'comments[0]', 'comments[1]', 'comments[1]']);

  testClock.set(testClock.now() + 1_000);
  const changedPartSha = writeDiskFile(dir, partPath, 'changed-left-sleeve-bytes');
  expect(commentCommand(['--close', '0', dir, '--act-sha256', actSha0, '--after', partPath + '=' + changedPartSha], testClock.now()).exit).toBe(0);

  const oneLeft = nextProject(dir, testClock.now());
  expect(oneLeft.comments).toEqual([
    expect.objectContaining({ comment: 0, act_sha256: actSha0, status: 'earlier', closed: true }),
    expect.objectContaining({ comment: 1, act_sha256: actSha1, status: 'current', closed: false }),
  ]);
  const remaining = oneLeft.moves.filter(m => m.field.startsWith('comments['));
  expect(remaining).toEqual(openMoves.slice(2));

  const invalidOpt = expectRefusedByteIdentical(
    dir,
    () => commentCommand(['--from-review', 'comment-act-1', '--close', '0', dir], testClock.now()),
    'COMMENT_OPTION_INVALID',
  );
  expect(invalidOpt.exitCode).toBe(2);
});

test.each(['duplicate', 'traversal'] as const)('#1676 a %s after path leaves the comment open and the record intact', mode => {
  const files = makeCurrentCommentProject();
  const { dir, partPath } = files;
  const actSha = ingestComment(dir, buildCommentAct(dir, files));
  testClock.set(testClock.now() + 1_000);
  const hash = writeDiskFile(dir, partPath, 'revised sleeve');
  const path = mode === 'duplicate' ? partPath : 'outputs/../' + partPath;
  const args = ['--close', '0', dir, '--act-sha256', actSha, '--after', partPath + '=' + hash];
  const refused = expectRefusedByteIdentical(dir, () =>
    commentCommand([...args, '--after', path + '=' + hash], testClock.now()), 'COMMENT_CLOSURE_INVALID');
  expect(refused.exitCode).toBe(1);
  expect(nextProject(dir, testClock.now()).comments).toMatchObject([{ comment: 0, closed: false }]);
  expect(commentCommand(args, testClock.now()).exit).toBe(0);
  expect(nextProject(dir, testClock.now()).comments).toMatchObject([{ comment: 0, closed: true }]);
});
