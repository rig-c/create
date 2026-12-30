import { expect, test } from 'bun:test';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_COMMENTS_ACT_SCHEMA } from '@rig-c/review/job-host';
import { jobHash } from '../src/job-outbox.ts';
import { decodeReviewAct, reviewActFindings } from '../src/review-act.ts';
import { pendingMeshDeltaRevision } from '../src/corrections.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { staleRecordPlant, treeDigest } from './helpers.ts';
import { copyWithRunningCreatePin } from './copied-create-pin.ts';
import { meshEdits } from './mesh-edit-fixture.ts';
import { EXAMPLE_REOPEN_AT } from '../scripts/example-time.ts';
import { registerCleanup, legacyMeshCutoff, historicalMeshAt, temporary, projectAt, putProject, reviewVerdictReceipts, published, command } from './helpers/review-act.ts';

registerCleanup();

test('host-attested delegate and blank-note omission survive the public writer', async () => {
  for (const words of ['', '  \r\n']) {
    const { root, act } = await published('3-rig-review', 1, 'delegate', words);
    const result = await command(root, act.actId);
    expect(result.exit).toBe(0);
    expect(act).toMatchObject({ schema: JOB_COMMENTS_ACT_SCHEMA, value: { comments: [] } });
    const verdict = JSON.parse(result.stdout).verdict;
    expect(verdict.by).toBe('delegate'); expect(verdict.verbatim).toBe(words.trim() ? `[general]\n${words}` : '');
    const receipt = reviewVerdictReceipts(projectAt(root))[0]!;
    expect(JSON.parse(String(receipt.bytes)).authority.reviewer).toEqual({ id: 'synthetic-reviewer', role: 'delegate' });
  }
});

test('changes-requested records a bounced verdict with exact words and the normal open-feedback warning', async () => {
  const words = '  Synthetic changes requested.\r\nKeep the declared timing.\n';
  const { root, act } = await published('3-rig-review', 1, 'owner', words, 'changes-requested');
  const before = projectAt(root);
  const result = await command(root, act.actId);
  expect(result.stderr).toBe(''); expect(result.exit).toBe(0);
  const recorded = JSON.parse(result.stdout);
  expect(recorded.verdict.verdict).toBe('bounced');
  expect(recorded.verdict.verbatim).toBe(`[general]\n${words}`);
  expect(recorded.verdict.by).toBe('user');
  const project = projectAt(root);
  expect(project.stage).toBe(before.stage);
  expect(project.signoffs).toEqual(before.signoffs);
  const receipt = reviewVerdictReceipts(project)[0]!;
  expect(JSON.parse(String(receipt.bytes))).toEqual(act);
  expect(receipt.sha256).toBe(jobHash(String(receipt.bytes)));
  expect(reviewActFindings(project)).toEqual([]);
  const report = checkProject(root, project);
  expect(report.refusals).toEqual([]);
  expect(report.warnings.map(finding => finding.code)).toEqual(['FEEDBACK_OPEN']);
});

test('#664 keeps the context Review emits in act@7 while recording the signed scalar words', async () => {
  const text = '  Synthetic marked feedback.  ';
  const camera = { space: 'world' as const, center: { x: 0, y: 0 }, zoom: 1, viewport: { width: 100, height: 100 },
    visible: { x: -50, y: -50, width: 100, height: 100 } };
  const frame = { index: 3, basis: 'producer' as const };
  const region = { x: 0, y: 0, width: 0, height: 0 };
  const { root, host, act } = await published('3-rig-review', 1, 'owner', '', 'changes-requested', 1, false, undefined, (root, source) => {
    const png = readFileSync(join(root, 'evidence/setup.png'));
    const sha256 = jobHash(png);
    const sourceHash = source.sourceHash!;
    const modelHash = (source.model as JsonObject).sha256!;
    return { feedback: [{
      id: 'synthetic-mark', frameStart: 3, frameEnd: 3, category: 'defect', summary: text,
      target: { kind: 'rig', name: (source.package as JsonObject).id! },
      context: { time: 0.25, frame: 3, animation: null, interval: { frameStart: 3, frameEnd: 3, inclusive: true }, comment: {
        schema: 'rig-review-comment/1', mode: 'animate', viewport: 'rig', frame, time: 0.25, animation: null,
        sourceHash, modelHash, referenceId: null, referenceHash: null, camera, screen: { ...region, x: 50, y: 50 }, world: region, slots: [],
        crop: { path: `comment-crops/${sha256}.png`, sha256, png: `data:image/png;base64,${png.toString('base64')}`,
          width: png.readUInt32BE(16), height: png.readUInt32BE(20) },
        bookmark: { schema: 'rig-review-inspection/1', binding: { mode: 'single', sourceHash, rigs: [modelHash] },
          time: 0.25, animation: null, theme: 'dark', layers: { images: true, meshes: false, bones: false },
          view: { schema: 'rig-review-view/1', cameras: { rig: camera, a: null, b: null, reference: null } },
          selection: { inspector: 'playback' } },
      } },
    }] };
  });
  expect(act.schema).toBe('rig-review/act@7');
  const result = await command(root, act.actId);
  expect(result.stderr).toBe('');
  expect(result.exit).toBe(0);
  expect(JSON.parse(result.stdout).verdict.verbatim).toContain(text);
  const project = projectAt(root);
  const receipt = reviewVerdictReceipts(project)[0]!;
  expect(receipt.bytes).toBe(host.session.readActExport(act.actId, false).toString('utf8'));
  const recorded = decodeReviewAct(String(receipt.bytes));
  if (recorded.schema !== 'rig-review/act@7') throw Error(recorded.schema);
  expect(recorded.value.comments[0]?.context).toEqual({
    subject: { ask: { kind: 'review-verdict', stage: 'rig-review' }, sourceHash: act.source.sourceHash, selector: { kind: 'rig', version: 1 } },
    mode: 'animate', tab: 'playback', region, camera, frame,
  });
  const diagnostics = checkProject(root, project);
  expect(diagnostics.refusals).toEqual([]);
  expect(diagnostics.warnings.map(finding => finding.code)).toEqual(['FEEDBACK_OPEN']);
  const before = readFileSync(join(root, 'project.json'));
  expect((await command(root, act.actId)).exit).toBe(0);
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
});

test('#664 ingests Review mesh-only Request changes with a sized provenance config and replays without a second revision', async () => {
  testClock.set(EXAMPLE_REOPEN_AT);
  const root = temporary('create-mesh-act-project-');
  copyWithRunningCreatePin(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review'), root);
  const initial = projectAt(root);
  const provenance = (initial.versions as JsonObject[])[0]!.provenance as JsonObject;
  const { path, sha256 } = provenance.config as JsonObject;
  const config = { path, sha256, bytes: readFileSync(join(root, String(path))).length };
  provenance.config = config;
  putProject(root, initial);
  let sent: JsonObject[] = [];
  const { host, act } = await published('3-rig-review', 1, 'delegate', '', 'changes-requested', 1, false, { root, rigVersion: 1 }, (root, source) => {
    sent = meshEdits(root, source);
    return { meshEdits: sent };
  });
  expect(act.schema).toBe('rig-review/act@8');
  const exported = host.session.readActExport(act.actId, false).toString('utf8');
  const bytes = JSON.stringify({ ...JSON.parse(exported), at: historicalMeshAt });
  const decoded = decodeReviewAct(bytes);
  expect(decoded.value).toMatchObject({ verdict: 'changes-requested', meshEdits: sent, comments: [] });
  testClock.set(legacyMeshCutoff - 1);
  const result = await command(root, act.actId, 1, false, ['--json'], undefined, historicalMeshAt);
  expect(result.stderr).toBe('');
  expect(result.exit).toBe(0);
  expect(JSON.parse(result.stdout).bust_landmark_commands).toBeUndefined();
  expect(JSON.parse(result.stdout).verdict).toMatchObject({ verdict: 'bounced', by: 'delegate', verbatim: '' });
  const project = projectAt(root);
  expect(reviewVerdictReceipts(project)[0]?.bytes).toBe(bytes);
  const corrections = project.corrections as JsonObject[];
  expect(corrections).toHaveLength(1);
  expect(((project.versions as JsonObject[])[0]!.provenance as JsonObject).config).toEqual(config);
  expect((corrections[0]!.on as JsonObject).config).toEqual({ path, sha256 });
  const revision = pendingMeshDeltaRevision(project)!;
  expect(revision.sourceVersion).toBe(1);
  expect(revision.revision).toMatch(/^derived\/mesh-delta-.*\/1$/);
  expect(corrections[0]).toMatchObject({
    source: `review act ${act.jobId}/${act.actId}`, by: 'delegate', verbatim: null,
    artifact: { kind: 'mesh-delta', payloadSha256: sent[0]!.sha256 },
    outcome: { revision: revision.revision, provenance: { request: { edit: sent[0]!.edit } } },
  });
  expect(readFileSync(join(root, revision.revision, 'rig.json'))).not.toEqual(readFileSync(join(root, 'derived/review/v1/out/rig/rig.json')));
  expect(checkProject(root, project).refusals).toEqual([]);
  expect(reviewActFindings({ ...project, corrections: [] }).map(finding => finding.code)).toEqual(['REVIEW_ACT_LEDGER_INVALID']);
  const before = readFileSync(join(root, 'project.json'));
  const dirs = readdirSync(join(root, 'derived'));
  testClock.set(legacyMeshCutoff);
  expect((await command(root, act.actId, 1, false, ['--json'], undefined, historicalMeshAt)).exit).toBe(0);
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  expect(readdirSync(join(root, 'derived'))).toEqual(dirs);
}, 90_000);

test('#773 a version ingest refused after its evidence write leaves the project tree as it was', async () => {
  const { root, act } = await published('3-rig-review', 1, 'owner', 'Request a synthetic change.', 'changes-requested');
  const record = join(root, 'project.json');
  const original = readFileSync(record);
  const before = treeDigest(root);
  const refused = await command(root, act.actId, 1, false, ['--json'], staleRecordPlant(temporary('create-version-plant-'), record, '.act.json'));
  expect(refused.exit).toBe(1);
  expect(refused.stderr).toMatch(/\bREVIEW_ACT_SOURCE_STALE:/);
  writeFileSync(record, original);
  expect(treeDigest(root)).toEqual(before);
  const ingested = await command(root, act.actId);
  expect({ exit: ingested.exit, stderr: ingested.stderr }).toEqual({ exit: 0, stderr: '' });
  // The immutable sidecar is new and its directory was made by registration.
  const receipt = reviewVerdictReceipts(projectAt(root))[0]!;
  const sidecar = `evidence/v1/${String(receipt.sha256)}.act.json`;
  expect([before.has(sidecar), before.has('evidence/v1/')]).toEqual([false, true]);
  expect(readFileSync(join(root, sidecar), 'utf8')).toBe(String(receipt.bytes));
});
