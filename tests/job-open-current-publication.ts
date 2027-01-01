import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { asArray, isObject, type CheckReport } from '../src/check.ts';
import { outputSetHash } from '../src/current.ts';
import { jobHash } from '../src/job-outbox.ts';
import { CURRENT_LIVE_MANIFEST } from '../src/job-publication.ts';
import type { JsonObject } from '../src/templates.ts';
import { run } from './helpers.ts';
import {
  cloneExampleCurrent,
  isolatedGitEnv,
  latestReceipt,
  openBackground,
  openOwnerPage,
  readJson,
  runCli,
} from './job-open-current-fixture.ts';
import { DEFAULT_RIG_CONFIG } from './job-open-current-chest-fixture.ts';

export async function publishPartsAndRigComments() {
  const root = cloneExampleCurrent({ git: true });

  // 1. Open `--current parts` in the background, submit an owner comment, and ingest it with `comment --from-review`.
  const openedParts = await openBackground(root, ['--current', 'parts']);
  const partsReceipt = latestReceipt(root);
  expect(openedParts.lines).toEqual([`job: current parts published (publication ${partsReceipt.publicationId})`]);

  const partsHeadSha = run(['git', 'rev-parse', 'HEAD'], root, isolatedGitEnv()).stdout.trim();
  const partsPage = await openOwnerPage(root, openedParts.url);
  expect(partsPage.asks).toEqual([]);
  expect((partsPage.head.source as JsonObject).selector).toMatchObject({ kind: 'current', output: 'parts' });
  expect((partsPage.head.source as JsonObject).commit).toBe(partsHeadSha);

  const partsCommentReply = await partsPage.submitComment('Check the synthetic hair layering.');
  expect(partsCommentReply).toMatchObject({ ok: true, value: { schema: 'rig-review/act@10', kind: 'comments' } });
  const partsActId = String((partsCommentReply.value as JsonObject).actId);

  const actsList = await runCli(root, ['job', 'acts', root, '--json']);
  expect(actsList.exit).toBe(0);
  const parsedActs = JSON.parse(actsList.stdout) as { acts: { actId: string; command: string }[] };
  expect(parsedActs.acts).toEqual([
    expect.objectContaining({
      actId: partsActId,
      command: `rig-create comment ${root} --from-review ${partsActId}`,
    }),
  ]);

  const ingestedParts = await runCli(root, ['comment', root, '--from-review', partsActId, '--json']);
  expect({ exit: ingestedParts.exit, stderr: ingestedParts.stderr }).toEqual({ exit: 0, stderr: '' });
  const partsIngestedJson = JSON.parse(ingestedParts.stdout) as JsonObject;
  expect(partsIngestedJson.warnings).toBeUndefined();
  expect((partsIngestedJson.entry as JsonObject).record).toEqual({
    sha256: String((partsPage.head.source as JsonObject).projectHash),
    commit: partsHeadSha,
  });

  // 2. Publish `--current rig` into the same running Review host, submit a comment, and ingest it with 0 warnings.
  const switchedRig = await runCli(root, [
    'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'rig',
  ]);
  expect({ exit: switchedRig.exit, stderr: switchedRig.stderr }).toEqual({ exit: 0, stderr: '' });
  const rigReceipt = latestReceipt(root);
  expect(rigReceipt.publicationId).not.toBe(partsReceipt.publicationId);
  expect(switchedRig.stdout.trim().split('\n').slice(1)).toEqual([
    `job: current rig published (publication ${rigReceipt.publicationId})`,
  ]);

  const rigHeadSha = run(['git', 'rev-parse', 'HEAD'], root, isolatedGitEnv()).stdout.trim();
  expect(rigHeadSha).not.toBe(partsHeadSha);
  const rigPage = await openOwnerPage(root, openedParts.url);
  expect(rigPage.asks).toEqual([]);
  expect((rigPage.head.source as JsonObject).selector).toMatchObject({ kind: 'current', output: 'rig' });
  expect((rigPage.head.source as JsonObject).commit).toBe(rigHeadSha);

  const rigCommentReply = await rigPage.submitComment('Torso deform looks clean on idle.');
  expect(rigCommentReply).toMatchObject({ ok: true, value: { schema: 'rig-review/act@10', kind: 'comments' } });
  const rigActId = String((rigCommentReply.value as JsonObject).actId);

  const ingestedRig = await runCli(root, ['comment', root, '--from-review', rigActId, '--json']);
  expect({ exit: ingestedRig.exit, stderr: ingestedRig.stderr }).toEqual({ exit: 0, stderr: '' });
  const rigIngestedJson = JSON.parse(ingestedRig.stdout) as JsonObject;
  expect(rigIngestedJson.warnings).toBeUndefined();
  expect((rigIngestedJson.entry as JsonObject).record).toEqual({
    sha256: String((rigPage.head.source as JsonObject).projectHash),
    commit: rigHeadSha,
  });
}

export async function keepUnrecompiledRigCommentOpen() {
  const root = cloneExampleCurrent({ git: true });
  const configPath = join(root, DEFAULT_RIG_CONFIG);
  const before = { path: DEFAULT_RIG_CONFIG, sha256: jobHash(readFileSync(configPath)) };
  const openedRig = await openBackground(root, ['--current', 'rig']);
  const page = await openOwnerPage(root, openedRig.url);
  expect((page.head.source as JsonObject).selector).toMatchObject({ kind: 'current', output: 'rig' });

  const reply = await page.submitComment('Move the first setup bone.');
  expect(reply).toMatchObject({ ok: true, value: { schema: 'rig-review/act@10', kind: 'comments' } });
  const act = reply.value as JsonObject;
  const source = act.source as JsonObject;
  expect(source.files, JSON.stringify(source.files)).toContainEqual(before);

  const ingested = await runCli(root, ['comment', root, '--from-review', String(act.actId), '--json']);
  expect(ingested.exit, ingested.stderr).toBe(0);
  const project = readJson(root, 'project.json');
  const receipt = asArray(project.review_acts).filter(isObject).find(row => row.actId === act.actId)!;
  const index = Number(receipt.comment);
  expect(JSON.parse(String(receipt.bytes))).toEqual(act);
  expect(asArray(project.comments)[index]).toMatchObject({ saw: expect.arrayContaining([before]) });

  const config = readJson(root, DEFAULT_RIG_CONFIG);
  const bone = (config.bones as JsonObject[])[0]!.at as number[];
  bone[0] = bone[0]! + 1;
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  const after = { path: DEFAULT_RIG_CONFIG, sha256: jobHash(readFileSync(configPath)) };
  expect(after.sha256).not.toBe(before.sha256);

  const unrelated = 'evidence/comments/unsealed-config.json';
  expect(asArray(source.files).filter(isObject).map(file => file.path)).not.toContain(unrelated);
  mkdirSync(dirname(join(root, unrelated)), { recursive: true });
  cpSync(configPath, join(root, unrelated));
  const close = (path: string) => runCli(root, [
    'comment', '--close', String(index), root, '--act-sha256', String(receipt.sha256),
    '--after', `${path}=${after.sha256}`, '--json',
  ]);
  const original = readFileSync(join(root, 'project.json'));
  const refused = await close(unrelated);
  expect(refused.exit, refused.stdout + refused.stderr).toBe(1);
  expect(refused.stderr).toContain('COMMENT_CLOSURE_RESPONSE_UNATTESTED');
  expect(readFileSync(join(root, 'project.json'))).toEqual(original);

  const closed = await close(after.path);
  expect(closed.exit, closed.stdout + closed.stderr).toBe(1);
  expect(closed.stderr).toContain('COMMENT_CLOSURE_OUTPUT_UNCHANGED');
  expect(readFileSync(join(root, 'project.json'))).toEqual(original);

  const checked = await runCli(root, ['interview', '--check', root, '--json']);
  expect(checked.exit, checked.stdout + checked.stderr).toBe(1);
  const report = JSON.parse(checked.stdout) as CheckReport;
  expect(report.refusals).toEqual([expect.objectContaining({ code: 'OUTPUT_COMMENT_OPEN', path: `comments[${index}]` })]);
  expect(report.comments).toContainEqual(expect.objectContaining({
    comment: index, act_sha256: receipt.sha256, status: 'earlier', closed: false,
  }));
  // The edited config still needs a rebuild.
  expect(report.warnings).toEqual([
    ...['rig', 'motion', 'direction'].map(kind => expect.objectContaining({ code: 'OUTPUT_STALE', path: `current.${kind}` })),
    expect.objectContaining({ code: 'OUTPUT_CONFIG_UNAFFECTED', path: 'current.parts' }),
  ]);
}

export async function republishOnlyChangedOutput() {
  const root = cloneExampleCurrent({ git: true });
  const openedRig = await openBackground(root, ['--current', 'rig']);
  const firstReceipt = latestReceipt(root);
  const firstManifestBytes = readFileSync(join(root, CURRENT_LIVE_MANIFEST));
  const page = await openOwnerPage(root, openedRig.url);

  // 1. Mutate project.json via an agent writer (`owner-language set en-US`) without changing `outputs/rig/`.
  const beforeProjectBytes = readFileSync(join(root, 'project.json'));
  const langUpdate = await runCli(root, ['owner-language', 'set', 'en-US', root]);
  expect({ exit: langUpdate.exit, stderr: langUpdate.stderr }).toEqual({ exit: 0, stderr: '' });
  expect(readFileSync(join(root, 'project.json')).equals(beforeProjectBytes)).toBe(false);

  // 2. Re-running `job open --current rig` MUST NOT republish or rewrite `review-live.json`.
  const skipped = await runCli(root, [
    'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'rig',
  ]);
  expect({ exit: skipped.exit, stderr: skipped.stderr }).toEqual({ exit: 0, stderr: '' });
  expect(skipped.stdout.trim().split('\n').slice(1)).toEqual([
    `job: current rig already published (publication ${firstReceipt.publicationId})`,
  ]);
  expect(latestReceipt(root).publicationId).toBe(firstReceipt.publicationId);
  expect(readFileSync(join(root, CURRENT_LIVE_MANIFEST)).equals(firstManifestBytes)).toBe(true);

  // 3. The already-open owner page stays live and accepts comments across the project.json rewrite!
  const commentAfterRewrite = await page.submitComment('Still live after agent project.json write.');
  expect(commentAfterRewrite).toMatchObject({
    ok: true,
    value: { schema: 'rig-review/act@10', publicationId: firstReceipt.publicationId },
  });
  const rewriteActId = String((commentAfterRewrite.value as JsonObject).actId);
  const ingestedAfterRewrite = await runCli(root, ['comment', root, '--from-review', rewriteActId]);
  expect({ exit: ingestedAfterRewrite.exit, stderr: ingestedAfterRewrite.stderr }).toEqual({ exit: 0, stderr: '' });

  // 4. Now change an output file in `outputs/rig/` and update `current.rig` bindings -> `job open --current rig` republishes!
  const modelRel = 'outputs/rig/check/build/skeleton.model.json';
  const modelAbs = join(root, modelRel);
  const mutatedModel = Buffer.from(`${readFileSync(modelAbs, 'utf8').trimEnd()}\n`);
  // Ensure a real content change in skeleton.model.json (pretty-format vs compact).
  const parsedModel = JSON.parse(mutatedModel.toString('utf8')) as JsonObject;
  const updatedModelBytes = Buffer.from(`${JSON.stringify(parsedModel)}\n`);
  expect(updatedModelBytes.equals(readFileSync(modelAbs))).toBe(false);
  writeFileSync(modelAbs, updatedModelBytes);
  const updatedModelSha = createHash('sha256').update(updatedModelBytes).digest('hex');

  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const currentRig = (project.current as JsonObject).rig as JsonObject;
  const files = asArray(currentRig.files).filter(isObject).map(entry =>
    entry.path === modelRel
      ? { path: modelRel, sha256: updatedModelSha, bytes: updatedModelBytes.length }
      : { path: String(entry.path), sha256: String(entry.sha256), bytes: Number(entry.bytes) },
  );
  currentRig.files = files;
  currentRig.files_sha256 = outputSetHash(files);
  // Keep check-report's model_sha256 and report binding consistent with currentShapeFindings.
  const reportRel = String((currentRig.report as JsonObject).path);
  const reportAbs = join(root, reportRel);
  const reportJson = JSON.parse(readFileSync(reportAbs, 'utf8')) as JsonObject;
  if (isObject(reportJson.build)) reportJson.build.model_sha256 = updatedModelSha;
  const updatedReportBytes = Buffer.from(`${JSON.stringify(reportJson, null, 2)}\n`);
  writeFileSync(reportAbs, updatedReportBytes);
  const updatedReportSha = createHash('sha256').update(updatedReportBytes).digest('hex');
  const updatedFiles = files.map(entry =>
    entry.path === reportRel
      ? { path: reportRel, sha256: updatedReportSha, bytes: updatedReportBytes.length }
      : entry,
  );
  currentRig.files = updatedFiles;
  currentRig.files_sha256 = outputSetHash(updatedFiles);
  currentRig.report = { path: reportRel, sha256: updatedReportSha };
  writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

  const republished = await runCli(root, [
    'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'rig',
  ]);
  expect({ exit: republished.exit, stderr: republished.stderr }).toEqual({ exit: 0, stderr: '' });
  const secondReceipt = latestReceipt(root);
  expect(secondReceipt.publicationId).not.toBe(firstReceipt.publicationId);
  expect(republished.stdout.trim().split('\n').slice(1)).toEqual([
    expect.stringContaining('WARN PROJECT_COMMIT_FAILED:'),
    `job: current rig published (publication ${secondReceipt.publicationId})`,
  ]);

  // And the stale page from the earlier publication now refuses with JOB_GENERATION_STALE or JOB_ACT_SOURCE_STALE.
  const staleAttempt = await page.submitComment('Comment from superseded page.');
  expect(staleAttempt.ok).toBe(false);
}
