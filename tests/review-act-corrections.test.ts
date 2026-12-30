import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_COMMENT_ONLY_ACT_SCHEMA } from '@rig-c/review/job-host';
import { jobHash } from '../src/job-outbox.ts';
import { prepareLiveManifest } from '../src/job-publication.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { decodeReviewAct, reviewActFindings } from '../src/review-act.ts';
import { commentCommand } from '../src/comment-act.ts';
import { checkCommentClosures } from '../src/comment-closures.ts';
import { recordCommand } from '../src/record.ts';
import { nextProject, type NextReport } from '../src/next.ts';
import { shellWord } from '../src/shell-word.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { clockedCli } from './helpers.ts';
import { copyWithRunningCreatePin } from './copied-create-pin.ts';
import { meshEdits } from './mesh-edit-fixture.ts';
import { EXAMPLE_REOPEN_AT } from '../scripts/example-time.ts';
import { registerCleanup, legacyMeshCutoff, historicalMeshAt, temporary, projectAt, putProject, published, command, workingConfig, frozenConfig, publishedChest, treeSnapshot } from './helpers/review-act.ts';

registerCleanup();

/** A finalized act@10 on the displayed publication of `view`: no ask, no still, no verdict (#982). */
function commentOnlyAct(view: { act: { jobId: string; publicationId: string; at: string; authority: unknown; source: unknown } }, actId: string, carriers: JsonObject[]): JsonObject {
  return { schema: JOB_COMMENT_ONLY_ACT_SCHEMA, actId, jobId: view.act.jobId, publicationId: view.act.publicationId, kind: 'comments',
    authority: view.act.authority as JsonObject, at: view.act.at, source: view.act.source as JsonObject,
    value: { comments: [{ text: 'Move the torso hull out a little.' }], ...(carriers.length ? { carriers } : {}) } };
}

test('#982 a comment act carrying mesh edits records the corrections with no verdict', async () => {
  testClock.set(EXAMPLE_REOPEN_AT);
  const root = temporary('create-comment-mesh-');
  copyWithRunningCreatePin(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review'), root);
  const initial = projectAt(root);
  const provenance = (initial.versions as JsonObject[])[0]!.provenance as JsonObject;
  const { path, sha256 } = provenance.config as JsonObject;
  provenance.config = { path, sha256, bytes: readFileSync(join(root, String(path))).length };
  putProject(root, initial);
  const view = await published('3-rig-review', 1, 'owner', '', 'changes-requested', 1, false, { root, rigVersion: 1 });
  const source = view.act.source as unknown as JsonObject;
  const edits = meshEdits(root, source);
  const act = commentOnlyAct(view, 'comment-mesh', [{ kind: 'mesh-edits', file: source.model as JsonObject, meshEdits: edits }]);
  act.at = historicalMeshAt;
  const verdictsBefore = (projectAt(root).versions as JsonObject[])[0]!.verdicts;
  const bytes = JSON.stringify(act);
  const ingest = (now: number, raw = bytes) => commentCommand(['--from-review', 'comment-mesh', root, '--json'], now, { fetch: () => ({ bytes: raw }) });
  const unrecorded = treeSnapshot(root);
  expect(() => ingest(legacyMeshCutoff)).toThrow(expect.objectContaining({ code: 'CORRECTION_LEGACY_VIEW_READ_ONLY',
    message: expect.stringContaining('project.json.review_acts.source.selector') }));
  expect(treeSnapshot(root)).toEqual(unrecorded);
  const result = ingest(legacyMeshCutoff - 1);
  const project = projectAt(root);
  const entry = (project.comments as JsonObject[])[0]!;
  expect(result.exit).toBe(0);
  expect(result.stdout).toBe(JSON.stringify({ comment: 'comments[0]', entry, corrections: 1 }, null, 2));
  expect((project.review_acts as JsonObject[]).at(-1)).toEqual({
    schema: 'rig-create/review-act@1', kind: 'comments', jobId: act.jobId, actId: 'comment-mesh',
    bytes, sha256: jobHash(bytes), comment: 0,
  });
  expect((project.versions as JsonObject[])[0]!.verdicts).toEqual(verdictsBefore);
  const corrections = (project.corrections as JsonObject[]).filter(row => row.source === `review act ${act.jobId}/comment-mesh`);
  expect(corrections).toHaveLength(1);
  expect(corrections[0]).toMatchObject({ by: 'user', verbatim: '[general]\nMove the torso hull out a little.',
    artifact: { kind: 'mesh-delta', actId: 'comment-mesh', payloadSha256: edits[0]!.sha256 } });
  expect((project.comments as JsonObject[])[0]!.carriers).toEqual([{ kind: 'mesh-edits', file: source.model, edits: 1 }]);
  const beforeClose = readFileSync(join(root, 'project.json'));
  expect(() => commentCommand(['--close', '0', root, '--act-sha256', jobHash(bytes), '--no-change', '--reason', 'Keep the output.'],
    legacyMeshCutoff)).toThrow(expect.objectContaining({ code: 'COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED' }));
  expect(readFileSync(join(root, 'project.json'))).toEqual(beforeClose);
  const legacy = checkCommentClosures(root, { ...project, comment_closures: [{
    comment: 0, act_sha256: jobHash(bytes), by: 'agent', at: new Date(legacyMeshCutoff).toISOString(),
    after: [], no_change: true, reason: 'Keep the displayed rig.',
  }] }, legacyMeshCutoff);
  expect(legacy.findings).toEqual([]);
  expect(legacy.warnings).toEqual([expect.objectContaining({
    code: 'COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED', path: 'comment_closures[0]',
  })]);
  expect(legacy.closed.has(0)).toBe(true);
  expect(checkProject(root, project).refusals).toEqual([]);
  expect(reviewActFindings({ ...project, corrections: [] }).map(finding => finding.code)).toEqual(['REVIEW_ACT_LEDGER_INVALID']);
  const recorded = treeSnapshot(root);
  expect(ingest(legacyMeshCutoff)).toMatchObject({ exit: 0, stdout: JSON.stringify({ comment: 'comments[0]', replayed: true }, null, 2) });
  expect(() => ingest(legacyMeshCutoff, `${bytes}\n`)).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_REPLAY_CONFLICT' }));
  expect(treeSnapshot(root)).toEqual(recorded);
  const plain = { ...commentOnlyAct(view, 'comment-plain', []), at: historicalMeshAt };
  expect(commentCommand(['--from-review', 'comment-plain', root, '--json'], legacyMeshCutoff, {
    fetch: () => ({ bytes: JSON.stringify(plain) }),
  }).exit).toBe(0);
  expect(projectAt(root).corrections).toEqual(project.corrections);
  // The verdict writer refuses the comment act by name.
  expect(() => decodeReviewAct(bytes)).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_KIND_MISMATCH' }));
}, 90_000);

test('#982 an old verdict act still decodes unchanged, and the comment route refuses it by schema', async () => {
  const view = await published();
  const bytes = view.host.session.readActExport(view.act.actId, false).toString('utf8');
  const decoded = decodeReviewAct(bytes);
  expect(decoded.schema as string).toBe(view.act.schema as string);
  expect(decoded.value).toMatchObject({ verdict: 'approved' });
  expect(() => decodeReviewAct(bytes, 'comments')).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_SCHEMA_UNSUPPORTED' }));
  const result = await command(view.root, view.act.actId);
  expect(result.stderr).toBe('');
  expect(result.exit).toBe(0);
}, 90_000);

test('#1043 Review rejects a chest carrier bound to a different file before writing', async () => {
  const view = await publishedChest();
  const value = view.act.value as unknown as JsonObject;
  const source = view.act.source as unknown as JsonObject;
  const bytes = JSON.stringify(commentOnlyAct(view, 'wrong-model', [{
    kind: 'chest-landmarks', file: { ...source.model as JsonObject, sha256: 'a'.repeat(64) },
    chestLandmarks: value.chestLandmarks!,
  }]));
  const record = join(view.root, 'project.json');
  const original = readFileSync(record);
  expect(() => commentCommand(['--from-review', 'wrong-model', view.root, '--config', workingConfig],
    testClock.now(), { fetch: () => ({ bytes }) })).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_INVALID' }));
  expect(readFileSync(record)).toEqual(original);
}, 30_000);

test.each(['numbered', 'adopted'] as const)('#1043 applies a chest comment on the live %s rig and replays without writing', async mode => {
  const { root, host, act, publication, uiRequest, agent, sha256 } = await publishedChest();
  let live = publication;
  if (mode === 'adopted') {
    expect(recordCommand(['rig', root, '--adopt'], testClock.now()).exit).toBe(0);
    const path = prepareLiveManifest(root, projectAt(root), 1);
    live = await agent('publish', { result: { path, selector: { kind: 'rig', version: 1 } },
      freeze: { kind: 'producer-held', holdId: 'synthetic-adopted-rig', record: { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) } } });
  }
  const before = projectAt(root);
  expect(Object.hasOwn(before, 'current')).toBe(mode === 'adopted');
  const pageId = 'synthetic-chest-comment';
  const displayed = await host.ports.ackDisplayed(host.session.jobId, uiRequest('displayed', {
    publicationId: live.publicationId, pageId, sourceHash: (live.source as JsonObject).sourceHash,
  }));
  if (!displayed.ok) throw Error(displayed.error.code);
  if (!('chestLandmarks' in act.value)) throw Error('Missing synthetic chest edit');
  const submitted = await host.ports.commitUIAct(host.session.jobId, uiRequest('acts', {
    publicationId: live.publicationId, pageId, displayedNonce: displayed.value.displayedNonce,
    expectedGeneration: host.session.status().generation, submissionId: pageId, kind: 'comments',
    value: { comments: [{ text: 'Move the torso point out a little.' }],
      carriers: [{ kind: 'chest-landmarks', file: act.source.model, chestLandmarks: act.value.chestLandmarks }] },
  }));
  if (!submitted.ok) throw Error(submitted.error.code);
  const { actId, at } = submitted.value;
  testClock.set(Math.max(testClock.now(), Date.parse(at)));
  const entry = [process.execPath, ...jobRuntimeExecArgv(), ...clockedCli()];
  // Standing reads attach in a child; keep the parent event loop free to serve the live host.
  async function invoke(argv: string[]) {
    const child = Bun.spawn(argv, { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { stdout, stderr, exit };
  }
  const ingest = (flags: string[]) => invoke([...entry, 'comment', '--from-review', actId, root, '--json', ...flags]);
  const recordBefore = readFileSync(join(root, 'project.json'));
  const missing = await ingest([]);
  expect(missing.exit).toBe(2);
  expect(missing.stderr).toContain('REVIEW_OPTION_MISSING');
  expect(readFileSync(join(root, 'project.json'))).toEqual(recordBefore);

  const field = `review_comments[${actId}]`;
  let shown: string | undefined;
  if (mode === 'numbered') {
    const listed = await invoke([...entry, 'next', root, '--json']);
    expect(listed.exit, listed.stderr).toBe(0);
    const report: NextReport = JSON.parse(listed.stdout);
    expect(report.warnings?.some(finding => finding.code === 'JOB_ACTS_READ_REFUSED') ?? false).toBe(false);
    expect(report.awaits).toContain(field);
    const ingestMoves = report.moves.filter(move => move.field === field && move.command?.includes('--from-review'));
    expect(ingestMoves).toHaveLength(1);
    const base = ['rig-create', 'comment', '--from-review', actId, root].map(shellWord).join(' ');
    const placeholder = "<project-relative editable copy of numbered rig registration.config_source matching its SHA-256 before edits>";
    const runnable = `${base} --config ${shellWord(placeholder)}`;
    expect(ingestMoves[0]).toMatchObject({ role: 'agent', field, awaits: field,
      command: ['rig-create', 'comment', root, '--from-review', actId].map(shellWord).join(' '),
      runnable_command: runnable,
      act: `Record Review comment act ${actId}.`,
    });
    const plain = await invoke([...entry, 'next', root]);
    expect(plain.exit, plain.stderr).toBe(0);
    expect(plain.stdout).toContain(`  [agent] (${field} -> ${field}) ${runnable}`);
    expect(readFileSync(join(root, 'project.json'))).toEqual(recordBefore);
    shown = ingestMoves[0]!.runnable_command!.replace(shellWord(placeholder), shellWord(workingConfig));
  }
  const result = shown === undefined
    ? await ingest(['--config', workingConfig])
    : await invoke(['/bin/sh', '-c', `${shown.replace(/^rig-create(?= )/, () => entry.map(shellWord).join(' '))} --json`]);
  expect(result.exit, result.stderr).toBe(0);
  const out = JSON.parse(result.stdout);
  expect(out.warnings?.map((w: { code: string }) => w.code) ?? []).not.toContain('COMMENT_CARRIER_UNSUPPORTED');
  const after = projectAt(root);
  expect(after.versions).toEqual(before.versions);
  expect(after.corrections).toEqual(before.corrections);
  const receipt = (after.review_acts as JsonObject[]).at(-1)!;
  expect(receipt.bust_config).toEqual({ path: workingConfig, sha256 });
  expect(jobHash(readFileSync(join(root, frozenConfig)))).toBe(sha256);
  expect(jobHash(readFileSync(join(root, workingConfig)))).toBe(sha256);
  if (mode === 'numbered') {
    const listed = await invoke([...entry, 'next', root, '--json']);
    expect(listed.exit, listed.stderr).toBe(0);
    const report: NextReport = JSON.parse(listed.stdout);
    expect(report.warnings?.some(finding => finding.code === 'JOB_ACTS_READ_REFUSED') ?? false).toBe(false);
    expect(report.moves.some(move => move.field === field)).toBe(false);
  }
  const bytes = Buffer.from(String(receipt.bytes));
  expect((after.comments as JsonObject[]).at(-1)?.carriers).toMatchObject([{ kind: 'chest-landmarks', edits: 1 }]);
  const beforeClose = readFileSync(join(root, 'project.json'));
  expect(() => commentCommand(['--close', String(receipt.comment), root, '--act-sha256', jobHash(bytes), '--no-change',
    '--reason', 'Keep the output.'], testClock.now())).toThrow(expect.objectContaining({ code: 'COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED' }));
  expect(readFileSync(join(root, 'project.json'))).toEqual(beforeClose);
  const base = `evidence/v1/${jobHash(bytes)}`;
  const configArg = "'working/owner'\\''s config.json'";
  const commands = [
    `rig-parts bust-landmarks --from-act ${base}.act.json --parts outputs/v1/out --config ${configArg} --out ${base}.bust-landmarks.json --write-config`,
    `rig-parts propose --parts outputs/v1/out --source inputs/painting.png --out ${base}.bust-proposal --write-config ${configArg} --bust-landmarks ${base}.bust-landmarks.json`,
  ];
  expect(bytes).toEqual(readFileSync(join(root, `${base}.act.json`)));
  expect(bytes.equals(host.session.readActExport(actId, false))).toBe(true);
  expect(out.bust_landmark_commands).toEqual(commands);
  expect(nextProject(root, testClock.now()).bust_landmark_commands).toEqual(commands);
  const recorded = readFileSync(join(root, 'project.json'));
  const replay = await ingest([]);
  expect(replay.exit).toBe(0);
  expect(JSON.parse(replay.stdout)).toEqual({ comment: out.comment, replayed: true, bust_landmark_commands: commands });
  expect(readFileSync(join(root, 'project.json'))).toEqual(recorded);
}, 90_000);
