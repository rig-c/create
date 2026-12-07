import { afterEach, expect, spyOn, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { JOB_COMMENT_ONLY_ACT_SCHEMA } from '@rig-c/review/job-host';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { commentCommand, ingestReviewComment, type CommentHooks } from '../src/comment-act.ts';
import { commentStatus } from '../src/comment-closures.ts';
import { outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { JOB_BINDING_FILE, jobHash, readWriterBinding, writePrivateJson } from '../src/job-outbox.ts';
import { currentJobIdentity, prepareCurrentManifest, readPublished } from '../src/job-publication.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { Refusal } from '../src/refusal.ts';
import { shellWord } from '../src/shell-word.ts';
import { stageIndex } from '../src/stages.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { checkProject, main, testClock } from './clock.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { arr, copyLegacyCurrentExample, fixture, obj, type Mutate } from './fixtures.ts';
import { cli, clockedCli, tempDir } from './helpers.ts';

afterEach(() => testClock.reset());

const JOB = 'synthetic-comment-closure-job';
const ORIGIN = 'http://127.0.0.1:43126';

const load = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
function noChangeReply(dir: string, actSha: string, words: string, saidAt = testClock.iso()) {
  const file = join(dir, 'owner-no-change-reply.txt');
  writeFileSync(file, words);
  return ['--answers-comment', actSha, '--by', 'owner', '--owner-chat', file, '--said-at', saidAt, '--relayed-by', 'operator'];
}
const retainedReply = (actSha: string, words: string) => ({
  by: 'owner', answers_comment: actSha, owner_words: words, said_at: testClock.iso(), relayed_by: 'operator', source: 'owner chat, relayed',
});
const save = (dir: string, project: JsonObject): void => {
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
};

function writeDiskFile(dir: string, rel: string, content: string): string {
  const full = join(dir, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return sha256(Buffer.from(content));
}

function makeCurrentCommentProject(): {
  dir: string;
  modelPath: string;
  manifestPath: string;
  partPath: string;
  modelSha: string;
  manifestSha: string;
  partSha: string;
} {
  const dir = realpathSync(fixture(project => {
    project.stage = 'rigging';
    project.painting = 'inputs/painting.png';
    project.signoffs = arr(project.signoffs).filter(entry => stageIndex(String(obj(entry).stage)) < stageIndex('rigging'));
    project.versions = [];
    delete project.drafts;
    delete project.scenes;
  }));

  const builtAt = new Date(testClock.now() - 10_000).toISOString();
  const modelPath = 'outputs/rig/check/build/skeleton.model.json';
  const manifestPath = 'outputs/parts/rig/parts.json';
  const partPath = 'outputs/parts/rig/parts/sleeve_l.png';
  const modelSha = writeDiskFile(dir, modelPath, '{"skeleton":"initial"}\n');
  writeDiskFile(dir, 'outputs/rig/run.json', '{}\n');
  writeDiskFile(dir, 'outputs/rig/check/check.json', '{"ok":true}\n');
  const manifestSha = writeDiskFile(dir, manifestPath, '{"parts":["sleeve_l"]}\n');
  const partSha = writeDiskFile(dir, partPath, 'initial-sleeve-bytes');

  const rigFiles = treeFiles(dir, 'outputs/rig');
  const rigBinding = (rel: string) => {
    const found = rigFiles.find(file => file.path === rel)!;
    return { path: found.path, sha256: found.sha256 };
  };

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
  project.current = {
    rig: {
      at: builtAt,
      built_by: 'agent',
      built_from: [
        { path: manifestPath, sha256: manifestSha },
        { path: partPath, sha256: partSha },
      ],
      built_with: { '@rig-c/parts': '2.60.0' },
      files: rigFiles.map(({ bytes, path, sha256: hash }) => ({ bytes, path, sha256: hash })),
      files_sha256: outputSetHash(rigFiles),
      rebuild: { recorded: false, note: 'synthetic fixture' },
      report: rigBinding('outputs/rig/check/check.json'),
      run: rigBinding('outputs/rig/run.json'),
    },
  };
  project.review_job = { jobId: JOB, origin: ORIGIN };
  save(dir, project);

  return { dir, modelPath, manifestPath, partPath, modelSha, manifestSha, partSha };
}

function buildCommentAct(
  dir: string,
  files: {
    modelPath: string; modelSha: string; manifestPath: string; manifestSha: string; partSha: string;
    partImage?: string; enumeratorVersion?: string;
  },
  actId = 'comment-act-1',
  text = 'Adjust the left sleeve fold.',
): JsonObject {
  const recordHash = jobHash(readFileSync(join(dir, 'project.json')));
  return {
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA,
    actId,
    jobId: JOB,
    publicationId: 'synthetic-publication',
    kind: 'comments',
    at: testClock.iso(),
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'synthetic-owner', role: 'owner' } },
    source: {
      sourceHash: '1'.repeat(64),
      projectHash: recordHash,
      package: { id: 'synthetic-package', revision: 'one' },
      selector: null,
      model: { path: files.modelPath, sha256: files.modelSha },
      direction: null,
      optionSet: null,
      appliedResult: null,
      plan: null,
      parts: {
        enumeratorVersion: files.enumeratorVersion ?? '2.60.0',
        manifest: { path: files.manifestPath, sha256: files.manifestSha },
        images: [{ role: 'part', path: files.partImage ?? 'parts/sleeve_l.png', sha256: files.partSha }],
      },
    },
    value: { comments: [{ text }] },
  };
}

function ingestComment(dir: string, act: JsonObject): string {
  const hooks: CommentHooks = { fetch: () => ({ bytes: JSON.stringify(act) }) };
  const result = commentCommand(['--from-review', String(act.actId), dir, '--json'], testClock.now(), hooks);
  expect(result.exit).toBe(0);
  const receipt = (load(dir).review_acts as JsonObject[]).find(
    row => row.kind === 'comments' && row.actId === act.actId,
  );
  expect(receipt).toBeDefined();
  return String(receipt!.sha256);
}

function withExplicitCorrection(act: JsonObject, text: string): JsonObject {
  obj(act.value).comments = [{ text, anchor: {
    id: 'rig-placement', frameStart: 0, frameEnd: 0, target: { kind: 'rig', name: 'synthetic-package' },
    category: 'defect', context: { correction: { path: 'described', selector: { kind: 'rig', stage: 'rig-review', version: 1 } } },
  } }];
  return act;
}

function expectRefusedByteIdentical(dir: string, fn: () => unknown, expectedCode: string): Refusal {
  const before = readFileSync(join(dir, 'project.json'));
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(Refusal);
  expect((caught as Refusal).code).toBe(expectedCode);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  return caught as Refusal;
}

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

function currentCommentExample(mutate?: Mutate): string {
  const dir = realpathSync(fixture(project => {
    project.review_job = { jobId: JOB, origin: ORIGIN };
    mutate?.(project);
  }, 'example-current/project.json'));
  bindCurrentExampleCommentJob(dir);
  return dir;
}

function bindCurrentExampleCommentJob(dir: string): void {
  writePrivateJson(join(dir, JOB_BINDING_FILE), {
    schema: 'rig-create/job-binding@1',
    identity: currentJobIdentity({
      root: dir,
      stateDir: 'unused-private-state',
      fingerprint: 'synthetic',
      reviewer: { id: 'synthetic-owner', role: 'owner' },
    }, dir),
    jobId: JOB,
    origin: ORIGIN,
    fetchCapability: 'synthetic-read-grant',
  }, true);
}

function buildCurrentExampleComment(dir: string, actId: string, text: string): JsonObject {
  const current = obj(load(dir).current);
  const rig = obj(current.rig);
  const parts = obj(current.parts);
  const modelPath = 'outputs/rig/check/build/skeleton.model.json';
  const manifestPath = 'outputs/parts/rig/parts.json';
  const partImage = 'parts/face.png';
  const recordedHash = (output: JsonObject, path: string): string => {
    const hash = obj(arr(output.files).find(file => obj(file).path === path)).sha256;
    if (typeof hash !== 'string') throw new Error(`Current example inventory lacks ${path}`);
    return hash;
  };
  const enumeratorVersion = obj(parts.built_with)['@rig-c/parts'];
  if (typeof enumeratorVersion !== 'string') throw new Error('Current example inventory lacks the Parts version');
  const act = buildCommentAct(dir, {
    modelPath,
    modelSha: recordedHash(rig, modelPath),
    manifestPath,
    manifestSha: recordedHash(parts, manifestPath),
    partImage,
    partSha: recordedHash(parts, `outputs/parts/rig/${partImage}`),
    enumeratorVersion,
  }, actId, text);
  // These comment-carrier controls still inject the act bytes. When run
  // under the real direction job, route them through its actual job identity.
  const binding = readWriterBinding(dir);
  if (binding) {
    act.jobId = binding.jobId;
    obj(obj(act.authority).reviewer).id = binding.identity.reviewer.id;
  }
  return act;
}

function currentExampleWithComment(): { dir: string; actSha: string } {
  const dir = currentCommentExample();
  const act = buildCurrentExampleComment(dir, 'current-example-comment', 'Could the face be shifted?');
  return { dir, actSha: ingestComment(dir, act) };
}

function runCommentCli(args: string[]): ReturnType<typeof cli> {
  let stdout = '';
  let stderr = '';
  const out = spyOn(process.stdout, 'write').mockImplementation(chunk => { stdout += String(chunk); return true; });
  const err = spyOn(process.stderr, 'write').mockImplementation(chunk => { stderr += String(chunk); return true; });
  try {
    return { code: main(args), stdout, stderr };
  } finally {
    err.mockRestore();
    out.mockRestore();
  }
}

async function readExampleRigPublication(dir: string) {
  const project = load(dir);
  const record = { path: 'project.json', sha256: jobHash(readFileSync(join(dir, 'project.json'))) };
  const prepared = prepareCurrentManifest(dir, project, 'rig', record.sha256);
  const selector = { kind: 'current', output: 'rig', record: record.sha256 } as const;
  const context = await readPublished({ root: dir, record, result: { path: prepared.path, selector } });
  return { prepared, record, context };
}

const EXAMPLE_RIG_SPEC = 'specs/rig/config.json';

test('#1421 a producer-backed current rig without chest landmarks seals its verified config', async () => {
  const dir = currentCommentExample();
  const bytes = readFileSync(join(dir, EXAMPLE_RIG_SPEC));
  const unbound = 'specs/unrelated/config.json';
  writeDiskFile(dir, unbound, bytes.toString('utf8'));
  const { prepared, context } = await readExampleRigPublication(dir);

  expect(context.chestLandmarks).toBeUndefined();
  expect(prepared.closurePaths).toContain(EXAMPLE_RIG_SPEC);
  expect(context.files).toContainEqual({ path: EXAMPLE_RIG_SPEC, sha256: sha256(bytes) });
  expect(prepared.closurePaths).not.toContain(unbound);
  expect(context.files.map(file => file.path)).not.toContain(unbound);
});

test('#1421 a retained current rig comment without a config binding refuses the edited spec and accepts no-change', async () => {
  const dir = currentCommentExample();
  const { prepared, record, context } = await readExampleRigPublication(dir);
  const manifest = obj(JSON.parse(readFileSync(join(dir, prepared.path), 'utf8')));
  const model = context.files.find(file => file.path === manifest.model);
  if (!model) throw new Error('Current rig publication lacks its compiled model binding');
  // Review's package comment act carries the reviewed model but omits the publication seals.
  const actSha = ingestComment(dir, {
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA,
    actId: 'unbound-current-rig-comment',
    jobId: JOB,
    publicationId: 'synthetic-publication',
    kind: 'comments',
    at: testClock.iso(),
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'synthetic-owner', role: 'owner' } },
    source: {
      sourceHash: '1'.repeat(64),
      projectHash: record.sha256,
      package: { id: manifest.id!, revision: manifest.revision! },
      selector: context.selector as unknown as JsonObject,
      model: { path: model.path, sha256: model.sha256 },
      direction: null,
      optionSet: null,
      appliedResult: null,
      plan: null,
      parts: null,
    },
    value: { comments: [{ text: 'Could the rig motion be adjusted?' }] },
  });
  expect(obj(arr(load(dir).comments)[0]).saw).toEqual([{ path: model.path, sha256: model.sha256 }]);

  const spec = readFileSync(join(dir, EXAMPLE_RIG_SPEC), 'utf8');
  const edited = writeDiskFile(dir, EXAMPLE_RIG_SPEC, spec.replace('"amp": 0.9', '"amp": 1.1'));
  expect(edited).not.toBe(sha256(Buffer.from(spec)));
  const args = ['comment', '--close', '0', dir, '--act-sha256', actSha, '--json'];
  testClock.set(testClock.now() + 1_000);
  const recordFile = join(dir, record.path);
  const before = readFileSync(recordFile);
  const refused = runCommentCli([...args, '--after', `${EXAMPLE_RIG_SPEC}=${edited}`]);
  expect(refused.code, refused.stdout).toBe(1);
  expect(refused.stderr).toContain('COMMENT_CLOSURE_AFTER_UNRELATED');
  expect(readFileSync(recordFile)).toEqual(before);

  writeFileSync(join(dir, EXAMPLE_RIG_SPEC), spec);
  const reason = 'Keep the recorded motion after reviewing the rig.';
  const closed = runCommentCli([...args, '--no-change', '--reason', reason, ...noChangeReply(dir, actSha, reason)]);
  expect(closed.code, closed.stderr).toBe(0);
  expect(load(dir).comment_closures).toEqual([{
    comment: 0, act_sha256: actSha, at: testClock.iso(), after: [], no_change: true, reason, ...retainedReply(actSha, reason),
  }]);
});

test('#1354 no-change CLI closure checks clean and replays exactly', () => {
  const { dir, actSha } = currentExampleWithComment();
  const open = { comment: 0, act_sha256: actSha, status: 'current', closed: false };
  const initialNext = nextProject(dir, testClock.now());
  expect(initialNext.comments).toEqual([expect.objectContaining(open)]);
  expect(initialNext.moves.some(move => move.field === 'comments[0]')).toBe(true);

  const reason = 'The face already aligns with the painting.';
  testClock.set(testClock.now() + 1_000);
  const args = ['comment', '--close', '0', dir, '--act-sha256', actSha, '--no-change',
    '--reason', reason, ...noChangeReply(dir, actSha, reason), '--json'];
  const close = cli(args, dir, {});
  expect(close.code, close.stderr).toBe(0);
  const entry = { comment: 0, act_sha256: actSha, after: [], no_change: true, reason, at: testClock.iso(), ...retainedReply(actSha, reason) };
  expect(load(dir).comment_closures).toEqual([entry]);
  const result = { closure: 'comment_closures[0]', comment: 'comments[0]', entry };
  expect(JSON.parse(close.stdout)).toEqual(result);

  const file = join(dir, 'project.json');
  const closedBytes = readFileSync(file);
  testClock.set(testClock.now() + 1_000);
  const replay = runCommentCli(args);
  expect(replay.code, replay.stderr).toBe(0);
  expect(JSON.parse(replay.stdout)).toEqual({ ...result, replayed: true });
  expect(readFileSync(file)).toEqual(closedBytes);

  const next = nextProject(dir, testClock.now());
  const closed = { ...open, closed: true };
  expect(next.comments).toEqual([expect.objectContaining(closed)]);
  expect(next.moves.filter(move => move.field.startsWith('comments['))).toEqual([]);

  const check = cli(['interview', '--check', dir, '--json'], dir, {});
  expect(check.code, check.stderr || check.stdout).toBe(0);
  // The synthetic Review binding has no live host to list pending comments.
  expect(JSON.parse(check.stdout)).toMatchObject({
    ok: true, refusals: [], warnings: [expect.objectContaining({ code: 'JOB_ACTS_READ_REFUSED', path: 'project.json' })],
    comments: [expect.objectContaining(closed)],
  });
});

test('#1354 no-change CLI closure reads the reason file verbatim', () => {
  const { dir, actSha } = currentExampleWithComment();
  const reason = 'The face already aligns with the painting.\n';
  const path = join(dir, 'closure-reason.txt');
  writeFileSync(path, reason);
  testClock.set(testClock.now() + 1_000);
  const words = 'Keep the face alignment as it is.\r\n';
  const close = runCommentCli(['comment', '--close', '0', dir, '--act-sha256', actSha,
    '--no-change', '--reason-file', path, ...noChangeReply(dir, actSha, words)]);
  expect(close.code, close.stderr).toBe(0);
  expect(close.stdout.trimEnd()).toBe('comment: closed comments[0] at comment_closures[0] (no change)');
  expect(load(dir).comment_closures).toEqual([
    { comment: 0, act_sha256: actSha, after: [], no_change: true, reason, at: testClock.iso(), ...retainedReply(actSha, words) },
  ]);
});

test('#1543 a plain remark closes without a second owner reply', () => {
  const dir = currentCommentExample();
  const text = 'Looks good.';
  const actSha = ingestComment(dir, buildRecordedRigComment(dir, 'plain-remark', text));
  testClock.set(testClock.now() + 1_000);
  const reason = 'The remark asks for no change.';
  const listed = runCommentCli(['next', dir, '--json']);
  expect(listed.code, listed.stderr).toBe(0);
  const next: NextReport = JSON.parse(listed.stdout);
  const keep = next.moves.find(move => move.field === 'comments[0]' && move.command?.includes(' --no-change '));
  expect(keep).toMatchObject({ role: 'agent', field: 'comments[0]', awaits: 'comments[0]',
    command: `rig-create comment --close 0 ${shellWord(dir)} --act-sha256 ${actSha} --no-change --reason '<reason>'`,
    act: expect.stringContaining('If the comment asks for no change, record why the output was kept.'),
  });
  expect(keep?.act).not.toContain('based on that reply.');
  const args = ['comment', '--close', '0', dir, '--act-sha256', actSha, '--no-change', '--reason', reason];
  const result = runCommentCli(args);
  expect(result.code, result.stderr).toBe(0);
  expect(load(dir).comment_closures).toEqual([
    { comment: 0, act_sha256: actSha, by: 'agent', no_change: true, after: [], reason, at: testClock.iso() },
  ]);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [], comments: [
    expect.objectContaining({ comment: 0, closed: true }),
  ] });
  const record = join(dir, 'project.json');
  const after = readFileSync(record);
  expect(runCommentCli(args).code).toBe(0);
  expect(readFileSync(record)).toEqual(after);
  const handoff = runCommentCli(['handoff', dir]);
  expect(handoff.code, handoff.stderr).toBe(0);
  expect(handoff.stdout).toContain(`comments[0] closed by agent: "${text}" — ${reason}`);
  const jsonHandoff = runCommentCli(['handoff', dir, '--json']);
  expect(jsonHandoff.code, jsonHandoff.stderr).toBe(0);
  expect(JSON.parse(jsonHandoff.stdout)).not.toHaveProperty('comment_dispositions');
});

test.each(['anchored', 'mixed'] as const)('#1543 %s comments require an owner reply for no change', kind => {
  const dir = currentCommentExample();
  const text = 'Here on the displayed rig.';
  const act = buildRecordedRigComment(dir, `${kind}-remark`, text);
  const pin = { text, anchor: {
    id: 'rig-location', frameStart: 0, frameEnd: 0, target: { kind: 'rig', name: 'synthetic-package' },
    category: 'defect', context: { mode: 'setup', tab: 'view', part: 'face' },
  } };
  // Put the pin second in the mixed act so testing only the first row would miss it.
  obj(act.value).comments = kind === 'mixed' ? [{ text: 'Looks good overall.' }, pin] : [pin];
  const actSha = ingestComment(dir, act);
  testClock.set(testClock.now() + 1_000);
  const file = join(dir, 'project.json');
  const before = readFileSync(file);

  const args = ['comment', '--close', '0', dir, '--act-sha256', actSha, '--no-change', '--reason', 'Keep the displayed rig.'];
  const refused = runCommentCli(args);
  expect(refused.code, refused.stderr).toBe(1);
  expect(refused.stderr).toContain('COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED');
  expect(readFileSync(file)).toEqual(before);
  const listed = runCommentCli(['next', dir, '--json']);
  expect(listed.code, listed.stderr).toBe(0);
  const next: NextReport = JSON.parse(listed.stdout);
  const moves = next.moves.filter(move => move.field === 'comments[0]');
  const close = `rig-create comment --close 0 ${shellWord(dir)} --act-sha256 ${actSha}`;
  const keep = `${close} --no-change --reason '<reason>' --answers-comment ${actSha} --by '<owner>' --owner-chat '<file>' --said-at '<ISO>' --relayed-by '<operator>'`;
  const hint = "If the owner answers comment 0 (project.json.comments[0]) and asks to keep the output, relay their exact reply to close it. For --reason, write a brief explanation of why the output was kept, based on that reply. Put the exact reply in the --owner-chat file.";
  expect(moves.map(move => move.command)).toEqual([`${close} --after '<path>=<sha256>'`, keep]);
  expect(moves[1]).toMatchObject({ role: 'agent', field: 'comments[0]', awaits: 'comments[0]', act: hint });
  const plain = runCommentCli(['next', dir]);
  expect(plain.code, plain.stderr).toBe(0);
  expect(plain.stdout).toContain(`  [agent] (comments[0] -> comments[0]) ${keep}\n    ${hint}`);
  expect(readFileSync(file)).toEqual(before);

  const words = 'Keep the face where it is.  \r\n';
  const reason = 'The owner confirmed the current face placement.';
  const reply = noChangeReply(dir, actSha, words);
  const substitutions = [reason, 'owner', reply[5]!, testClock.iso(), 'operator'];
  const command = moves[1]!.command!.replace(/'<(?:reason|owner|file|ISO|operator)>'/g, () => shellWord(substitutions.shift()!));
  expect(substitutions).toEqual([]);
  const entry = [process.execPath, ...jobRuntimeExecArgv(), ...clockedCli()].map(shellWord).join(' ');
  const result = Bun.spawnSync(['/bin/sh', '-c', `rig-create() { ${entry} "$@"; }\n${command} --json`], { cwd: dir });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const closure = { comment: 0, act_sha256: actSha, at: testClock.iso(), after: [], no_change: true, reason, ...retainedReply(actSha, words) };
  expect(JSON.parse(result.stdout.toString())).toMatchObject({ entry: closure });
  expect(load(dir).comment_closures).toEqual([closure]);
  const after = runCommentCli(['next', dir, '--json']);
  expect(after.code, after.stderr).toBe(0);
  const closed: NextReport = JSON.parse(after.stdout);
  expect(closed.comments).toContainEqual(expect.objectContaining({ comment: 0, closed: true }));
  expect(closed.moves.some(move => move.field === 'comments[0]')).toBe(false);
});

test('#1486 no-change requires the owner’s later reply to the same explicit correction', () => {
  const dir = currentCommentExample();
  const text = 'Adjust the face placement.';
  const correction = withExplicitCorrection(buildRecordedRigComment(dir, 'explicit-correction', text), text);
  const actSha = ingestComment(dir, correction);
  expect(obj(arr(load(dir).comments)[0]).comments).toEqual(obj(correction.value).comments!);
  const otherSha = ingestComment(dir, buildRecordedRigComment(dir, 'another-comment', 'Adjust the head placement.'));
  const actAt = testClock.now();
  testClock.set(actAt + 1_000);
  const record = join(dir, 'project.json');
  const before = readFileSync(record);
  const args = ['comment', '--close', '0', dir, '--act-sha256', actSha,
    '--no-change', '--reason', 'Keep the face alignment.'];
  const words = 'Keep the face alignment as it is.';
  for (const relay of [
    [],
    noChangeReply(dir, actSha, words, new Date(actAt - 1).toISOString()),
    noChangeReply(dir, actSha, words, new Date(actAt).toISOString()),
    noChangeReply(dir, otherSha, words),
  ]) {
    const result = runCommentCli([...args, ...relay]);
    expect(result.code, result.stderr).toBe(1);
    expect(result.stderr).toContain('COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED');
    expect(result.stderr).toContain('--owner-chat');
    expect(readFileSync(record)).toEqual(before);
  }
  const result = runCommentCli([...args, ...noChangeReply(dir, actSha, words)]);
  expect(result.code, result.stderr).toBe(0);
  expect(arr(load(dir).comment_closures)).toMatchObject([retainedReply(actSha, words)]);
  expect(checkProject(dir).comments).toMatchObject([{ comment: 0, closed: true }, { comment: 1, closed: false }]);
});

test('#1354 invalid no-change closures refuse without writing project.json', () => {
  const { dir, actSha } = currentExampleWithComment();
  const file = join(dir, 'project.json');
  const close = ['comment', '--close', '0', dir, '--act-sha256', actSha, '--no-change'];
  const reason = 'The face already aligns with the painting.';
  const path = 'outputs/parts/rig/parts/face.png';
  const original = readFileSync(join(dir, path));
  const hash = writeDiskFile(dir, path, 'Changed shown face bytes.');
  const before = readFileSync(file);
  for (const extra of [[], ['--reason', ' \t\n'], ['--reason', reason, '--after', `${path}=${hash}`]]) {
    const refusal = runCommentCli([...close, ...extra]);
    expect(refusal.code, refusal.stderr).not.toBe(0);
    expect(refusal.stderr).toContain('COMMENT_CLOSURE_INVALID');
    expect(readFileSync(file)).toEqual(before);
  }

  const malformed = load(dir);
  // Keep the project inventory intact while exercising the stored malformed marker.
  writeFileSync(join(dir, path), original);
  obj(arr(malformed.advances).at(-1)).comment_dispositions = [];
  malformed.comment_closures = [{
    comment: 0, act_sha256: actSha, by: 'agent', at: testClock.iso(),
    after: [{ path, sha256: hash }], no_change: false, reason,
  }];
  save(dir, malformed);
  const retainedBytes = readFileSync(file);
  const check = runCommentCli(['interview', '--check', dir, '--json']);
  expect(check.code, check.stderr || check.stdout).toBe(1);
  expect(JSON.parse(check.stdout)).toMatchObject({
    ok: false,
    refusals: [
      expect.objectContaining({ code: 'OUTPUT_COMMENT_OPEN', path: 'comments[0]' }),
      expect.objectContaining({ code: 'COMMENT_CLOSURE_INVALID', path: 'comment_closures[0]' }),
    ],
  });
  expect(readFileSync(file)).toEqual(retainedBytes);
  const refusal = runCommentCli([...close, '--reason', reason]);
  expect(refusal.code, refusal.stderr).not.toBe(0);
  expect(refusal.stderr).toContain('COMMENT_CLOSURE_INVALID');
  expect(readFileSync(file)).toEqual(retainedBytes);
});

const dispositionCutoff = Date.parse('2026-12-04T04:00:00Z');
const openCommentCode = 'OUTPUT_COMMENT_OPEN';

function readyForAcceptance(): string {
  return realpathSync(fixture(project => {
    project.stage = 'direction';
    project.advances = arr(project.advances).filter(move => obj(move).stage !== 'accepted');
  }, 'example-current/project.json'));
}

function buildRecordedRigComment(dir: string, actId: string, text: string): JsonObject {
  const act = buildCurrentExampleComment(dir, actId, text);
  const source = obj(act.source);
  source.selector = { kind: 'current', output: 'rig', record: source.projectHash! };
  return act;
}

function expectOutputCommentRefusal(dir: string, args: string[], index: number, actSha: string): void {
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const result = runCommentCli(args);
  expect(result.code, result.stderr || result.stdout).toBe(1);
  expect(result.stderr).toContain(`${openCommentCode}:`);
  expect(result.stderr).toContain(`project.json.comments[${index}]:`);
  const close = `rig-create comment --close ${index} ${shellWord(dir)} --act-sha256 ${actSha}`;
  expect(result.stderr).toContain(`${close} --after '<path>=<sha256>'`);
  expect(result.stderr).toContain(`${close} --no-change --reason '<reason>' --answers-comment ${actSha} --by '<owner>' --owner-chat '<file>' --said-at '<ISO>' --relayed-by '<operator>'`);
  expect(readFileSync(file)).toEqual(before);
}

function outputCommentFinding(index: number) {
  return expect.objectContaining({ code: openCommentCode, path: `comments[${index}]` });
}

function expectAcceptedOutputCommentWarning(dir: string, index: number): void {
  const finding = outputCommentFinding(index);
  const check = checkProject(dir);
  expect(check).toMatchObject({ stage: 'accepted', ok: true, refusals: [] });
  expect(check.warnings.filter(warning => warning.code === openCommentCode)).toEqual([finding]);

  const handoffJson = runCommentCli(['handoff', dir, '--json']);
  expect(handoffJson.code, handoffJson.stderr).toBe(0);
  expect(JSON.parse(handoffJson.stdout)).toMatchObject({
    ok: true, record: 'current.rig', warnings: expect.arrayContaining([finding]),
  });
  const handoffText = runCommentCli(['handoff', dir]);
  expect(handoffText.code, handoffText.stderr).toBe(0);
  expect(handoffText.stdout).toContain('handoff: post work is on current.rig');
  expect(handoffText.stdout + handoffText.stderr).toContain(`${openCommentCode}:`);
  expect(handoffText.stdout + handoffText.stderr).toContain(`project.json.comments[${index}]:`);

  const checkText = runCommentCli(['interview', '--check', dir]);
  expect(checkText.code, checkText.stderr).toBe(0);
  expect(checkText.stdout).toMatch(/^open output comments: /m);
  expect(checkText.stdout).not.toMatch(/^clean: /m);
}

function expectAcceptedOutputCommentRefusal(dir: string, index: number, actSha: string): void {
  const check = runCommentCli(['interview', '--check', dir, '--json']);
  expect(check.code, check.stderr || check.stdout).toBe(1);
  expect(JSON.parse(check.stdout)).toMatchObject({ stage: 'accepted', ok: false, refusals: [outputCommentFinding(index)] });
  for (const args of [['handoff', dir], ['handoff', dir, '--json']]) {
    expectOutputCommentRefusal(dir, args, index, actSha);
  }
}

test('#1446 direction-stage handoff warns and a new acceptance refuses open recorded feedback', async () => {
  const dir = readyForAcceptance();
  await withPublishedCurrentDirection(dir, EXAMPLE_NOW - 1_000, () => {
    const advance = ['advance', 'accepted', dir];
    const handoff = ['handoff', dir, '--json'];
    testClock.set(EXAMPLE_NOW - 1_000);
    const actSha = ingestComment(dir, buildRecordedRigComment(dir, 'rig-change', 'Please clarify the planned face adjustment.'));
    expect(checkProject(dir)).toMatchObject({ stage: 'direction', refusals: [], warnings: [outputCommentFinding(0)],
      comments: [expect.objectContaining({ comment: 0, status: 'current', closed: false })] });

    testClock.set(EXAMPLE_NOW);
    expectOutputCommentRefusal(dir, advance, 0, actSha);
    const warned = runCommentCli(handoff);
    expect(warned.code, warned.stderr).toBe(0);
    expect(JSON.parse(warned.stdout).warnings).toContainEqual(outputCommentFinding(0));

    const closed = runCommentCli(['comment', '--close', '0', dir, '--act-sha256', actSha, '--no-change',
      '--reason', 'The owner confirmed the existing face position.', ...noChangeReply(dir, actSha, 'Keep the face where it is.')]);
    expect(closed.code, closed.stderr).toBe(0);
    const accepted = runCommentCli(advance);
    expect(accepted.code, accepted.stderr).toBe(0);
    expect(obj(arr(load(dir).advances).at(-1)).comment_dispositions).toEqual([
      { comment: 0, act_sha256: actSha, closure: 0, disposition: 'no-change' },
    ]);
    expect(checkProject(dir)).toMatchObject({ stage: 'accepted', refusals: [], warnings: [],
      comments: [expect.objectContaining({ comment: 0, closed: true })] });
    const handedOff = runCommentCli(handoff);
    expect(handedOff.code, handedOff.stderr).toBe(0);
    expect(JSON.parse(handedOff.stdout)).toMatchObject({ ok: true, record: 'current.rig' });
  });
}, 70_000);

test('#1446 informational feedback needs a no-change disposition and candidate feedback can remain open', async () => {
  const dir = readyForAcceptance();
  await withPublishedCurrentDirection(dir, EXAMPLE_NOW, () => {
    const advance = ['advance', 'accepted', dir];
    testClock.set(EXAMPLE_NOW);
    const candidate = buildCurrentExampleComment(dir, 'candidate-comment', 'Try this angle in another candidate.');
    const source = obj(candidate.source);
    source.selector = { kind: 'candidate', setSha256: 'a'.repeat(64), askId: 'camera', optionId: 'baseline',
      receipt: { path: 'candidate.json', sha256: 'b'.repeat(64) } };
    source.parts = null;
    obj(source.model).path = 'skeleton.model.json';
    ingestComment(dir, candidate);
    const actSha = ingestComment(dir, buildRecordedRigComment(dir, 'informational-comment', 'The face alignment looks good.'));
    expectOutputCommentRefusal(dir, advance, 1, actSha);

    testClock.set(EXAMPLE_NOW + 1_000);
    const closed = runCommentCli(['comment', '--close', '1', dir, '--act-sha256', actSha, '--no-change',
      '--reason', 'The remark confirms the existing face alignment.']);
    expect(closed.code, closed.stderr).toBe(0);
    expect(load(dir).comment_closures).toEqual([expect.objectContaining({ comment: 1, no_change: true, after: [] })]);
    const accepted = runCommentCli(advance);
    expect(accepted.code, accepted.stderr).toBe(0);
    expect(accepted.stdout).toContain('comments[1] closed by agent: "The face alignment looks good."');
    expect(obj(arr(load(dir).advances).at(-1)).comment_dispositions).toEqual([
      { comment: 1, act_sha256: actSha, closure: 0, disposition: 'no-change' },
    ]);
    expect(checkProject(dir)).toMatchObject({ stage: 'accepted', refusals: [], warnings: [], comments: [
      expect.objectContaining({ comment: 0, subject: expect.objectContaining({ kind: 'candidate' }), closed: false }),
      expect.objectContaining({ comment: 1, closed: true }),
    ] });
    const handedOff = runCommentCli(['handoff', dir, '--json']);
    expect(handedOff.code, handedOff.stderr).toBe(0);
  });
}, 70_000);

test('#1446 a pre-cutoff acceptance warns on open recorded feedback whether it predates or follows acceptance', () => {
  const dir = join(realpathSync(tempDir()), 'project');
  copyLegacyCurrentExample(dir);
  const historical = load(dir);
  historical.review_job = { jobId: JOB, origin: ORIGIN };
  save(dir, historical);
  bindCurrentExampleCommentJob(dir);

  const advance = ['advance', 'accepted', dir, '--json'];
  const acceptance = obj(arr(historical.advances).at(-1));
  expect(acceptance.stage).toBe('accepted');
  const acceptedAt = Date.parse(String(acceptance.at));
  const rebuiltAt = Date.parse(String(obj(obj(historical.current).rig).at));
  expect(rebuiltAt).toBeLessThan(acceptedAt);
  expect(acceptedAt).toBeLessThan(dispositionCutoff);
  testClock.set(acceptedAt);
  const priorView = buildRecordedRigComment(dir, 'prior-rig-comment', 'Please adjust the head placement.');
  const model = obj(obj(priorView.source).model);
  const rebuiltModel = `${String(model.path)}=${String(model.sha256)}`;
  // The fixture keeps the recorded rebuild. The Review receipt describes the rig shown before it.
  priorView.at = new Date(rebuiltAt - 1).toISOString();
  model.sha256 = sha256('Synthetic model bytes from the previous rig publication.\n');
  const earlierSha = ingestComment(dir, priorView);
  expect(checkProject(dir).comments).toEqual([expect.objectContaining({ comment: 0, status: 'earlier', closed: false })]);

  testClock.set(dispositionCutoff - 1);
  expectAcceptedOutputCommentWarning(dir, 0);

  testClock.set(dispositionCutoff);
  expectAcceptedOutputCommentWarning(dir, 0);
  expectOutputCommentRefusal(dir, advance, 0, earlierSha);

  // A 3.0.0 acceptance keeps warning even when recorded after the old cutoff.
  const beforeCutoff = load(dir);
  const atCutoff = load(dir);
  obj(arr(atCutoff.advances).at(-1)).at = new Date(dispositionCutoff + 1).toISOString();
  testClock.set(dispositionCutoff + 1);
  save(dir, atCutoff);
  expectAcceptedOutputCommentWarning(dir, 0);
  save(dir, beforeCutoff);

  testClock.set(EXAMPLE_NOW);
  const closedEarlier = runCommentCli(['comment', '--close', '0', dir, '--act-sha256', earlierSha, '--after', rebuiltModel]);
  expect(closedEarlier.code, closedEarlier.stderr).toBe(0);
  const laterSha = ingestComment(dir, buildRecordedRigComment(dir, 'after-acceptance', 'The head now looks right.'));
  expect(checkProject(dir).comments).toEqual([
    expect.objectContaining({ comment: 0, status: 'earlier', closed: true }),
    expect.objectContaining({ comment: 1, closed: false }),
  ]);
  expectAcceptedOutputCommentWarning(dir, 1);
  expectOutputCommentRefusal(dir, advance, 1, laterSha);

  testClock.set(EXAMPLE_NOW + 1_000);
  const closedLater = runCommentCli(['comment', '--close', '1', dir, '--act-sha256', laterSha, '--no-change',
    '--reason', 'The owner confirmed the rebuilt head placement.', ...noChangeReply(dir, laterSha, 'Keep the rebuilt placement.')]);
  expect(closedLater.code, closedLater.stderr).toBe(0);
  const cleared = checkProject(dir);
  expect(cleared).toMatchObject({ stage: 'accepted', ok: true, refusals: [] });
  expect(cleared.warnings.some(warning => warning.code === openCommentCode)).toBe(false);
  const handedOff = runCommentCli(['handoff', dir, '--json']);
  expect(handedOff.code, handedOff.stderr).toBe(0);
  expect(handedOff.stdout).not.toContain(openCommentCode);
});

test('#1446 the Review comment writer can ingest after post-cutoff acceptance; each open comment still blocks check and handoff', async () => {
  const dir = readyForAcceptance();
  await withPublishedCurrentDirection(dir, EXAMPLE_NOW, () => {
    testClock.set(EXAMPLE_NOW);
    expect(testClock.now()).toBeGreaterThan(dispositionCutoff);
    const advance = ['advance', 'accepted', dir, '--json'];
    const accepted = runCommentCli(advance);
    expect(accepted.code, accepted.stderr).toBe(0);
    expect(JSON.parse(accepted.stdout)).toMatchObject({ from_stage: 'direction', stage: 'accepted', at: testClock.iso(), comment_dispositions: [] });

    testClock.set(EXAMPLE_NOW + 1_000);
    const firstSha = ingestComment(dir, buildRecordedRigComment(dir, 'first-late-comment', 'Please check the face alignment.'));
    expectAcceptedOutputCommentRefusal(dir, 0, firstSha);
    testClock.set(EXAMPLE_NOW + 2_000);
    const secondSha = ingestComment(dir, buildRecordedRigComment(dir, 'second-late-comment', 'Please check the head placement.'));
    expectAcceptedOutputCommentRefusal(dir, 0, firstSha);

    testClock.set(EXAMPLE_NOW + 3_000);
    const close = (index: number, actSha: string, reason: string) => {
      const result = runCommentCli(['comment', '--close', String(index), dir, '--act-sha256', actSha,
        '--no-change', '--reason', reason, ...noChangeReply(dir, actSha, reason)]);
      expect(result.code, result.stderr).toBe(0);
    };
    close(0, firstSha, 'The face already aligns with the painting.');
    expectAcceptedOutputCommentRefusal(dir, 1, secondSha);
    expectOutputCommentRefusal(dir, advance, 1, secondSha);

    close(1, secondSha, 'The head already matches the requested placement.');
    expect(checkProject(dir)).toMatchObject({ stage: 'accepted', ok: true, refusals: [], warnings: [], comments: [
      expect.objectContaining({ comment: 0, closed: true }),
      expect.objectContaining({ comment: 1, closed: true }),
    ] });
    const handoffJson = runCommentCli(['handoff', dir, '--json']);
    expect(handoffJson.code, handoffJson.stderr).toBe(0);
    expect(JSON.parse(handoffJson.stdout)).toMatchObject({ ok: true, record: 'current.rig' });
    expect(handoffJson.stdout).not.toContain(openCommentCode);
    const handoffText = runCommentCli(['handoff', dir]);
    expect(handoffText.code, handoffText.stderr).toBe(0);
    expect(handoffText.stdout + handoffText.stderr).not.toContain(openCommentCode);
  });
}, 70_000);
