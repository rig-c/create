import { expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_COMMENTS_ACT_SCHEMA } from '@rig-c/review/job-host';
import { jobHash } from '../src/job-outbox.ts';
import { decodeReviewAct, fetchReviewAct, reviewActFindings, reviewActTransport } from '../src/review-act.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { seedStoredSignoffAct } from './historical-review-fixture.ts';
import { registerCleanup, projectAt, reviewVerdictReceipts, published, command, fetchAdapter, commentsVerdict } from './helpers/review-act.ts';

registerCleanup();

for (const n of [1, 2] as const) {
  test(`@6 v${n} normal verdict ingest and replay retain raw comments and projected words`, async () => {
    const { root, act } = await published(n === 1 ? '3-rig-review' : '4-direction-post', n);
    const fresh = commentsVerdict(act, n);
    let raw = `${JSON.stringify(fresh, null, 3)}\n`;
    const png = n === 1 ? readFileSync(join(root, 'evidence/setup.png')) : undefined;
    const server = fetchAdapter(root, act, () => raw, png);
    try {
      const received = await fetchReviewAct(reviewActTransport(root, String(fresh.actId)));
      expect(received.bytes).toBe(raw);
      expect(jobHash(received.bytes)).toBe(jobHash(raw));
      expect(Object.keys(received.act)).toEqual(Object.keys(fresh));
      const first = await command(root, String(fresh.actId), n);
      expect(first.stderr).toBe(''); expect(first.exit).toBe(0);
      let bytes = readFileSync(join(root, 'project.json'));
      const project = projectAt(root);
      const receipt = reviewVerdictReceipts(project)[0]!;
      expect(receipt.bytes).toBe(raw);
      expect(receipt.sha256).toBe(jobHash(raw));
      expect(JSON.parse(String(receipt.bytes)).schema).toBe(JOB_COMMENTS_ACT_SCHEMA);
      const version = (project.versions as JsonObject[]).find(version => version.n === n)!;
      expect((version.verdicts as JsonObject[]).at(-1)!.verbatim).toBe('[general]\n  First\r\n\n\n[general]\nSecond');
      expect(reviewActFindings(project)).toEqual([]);
      expect(checkProject(root, project).refusals).toEqual([]);
      const replay = await command(root, String(fresh.actId), n);
      expect(replay.stderr).toBe(''); expect(replay.exit).toBe(0);
      expect(readFileSync(join(root, 'project.json'))).toEqual(bytes);
      expect(receipt).not.toHaveProperty('added_evidence');
      if (n === 1) {
        const still = fresh.still as JsonObject;
        expect(existsSync(join(root, `evidence/v1/${String(still.path)}`))).toBe(false);
      }
      const stage = n === 1 ? 'rig-review' : 'direction-review';
      const signoff: JsonObject = {
        schema: JOB_COMMENTS_ACT_SCHEMA, kind: 'signoff', jobId: fresh.jobId, actId: 'comments-signoff',
        askId: fresh.askId, publicationId: fresh.publicationId, authority: fresh.authority,
        at: fresh.at, source: fresh.source,
        value: { stage, decision: 'approved', comments: (fresh.value as JsonObject).comments },
      };
      raw = JSON.stringify(signoff);
      for (const replaySignoff of [false, true]) {
        const beforeSignoff = readFileSync(join(root, 'project.json'));
        const fetchedSignoff = await fetchReviewAct({ ...reviewActTransport(root, String(signoff.actId)), kind: 'signoff' });
        const row = seedStoredSignoffAct(root, stage, fetchedSignoff.bytes, { now: testClock.now() });
        expect(row.verbatim).toBe('[general]\n  First\r\n\n\n[general]\nSecond');
        if (replaySignoff) expect(readFileSync(join(root, 'project.json'))).toEqual(beforeSignoff);
      }
      bytes = readFileSync(join(root, 'project.json'));
      expect(reviewActFindings(projectAt(root))).toEqual([]);
      raw = JSON.stringify(Object.fromEntries(Object.entries(fresh).reverse()));
      const reordered = await fetchReviewAct(reviewActTransport(root, String(fresh.actId)));
      expect(reordered.bytes).toBe(raw);
      expect(jobHash(reordered.bytes)).not.toBe(receipt.sha256);
      expect(Object.keys(reordered.act)).toEqual(Object.keys(fresh).reverse());
      console.log(JSON.stringify({ boundary: 'comments-act-raw-replay', version: n,
        transport_sha256: jobHash(received.bytes), ledger_sha256: receipt.sha256,
        reordered_transport_sha256: jobHash(reordered.bytes),
        original_keys: Object.keys(received.act), reordered_keys: Object.keys(reordered.act) }));
      const representationConflict = await command(root, String(fresh.actId), n);
      expect(representationConflict.exit).toBe(1); expect(representationConflict.stderr).toContain('REVIEW_ACT_REPLAY_CONFLICT:');
      expect(readFileSync(join(root, 'project.json'))).toEqual(bytes);
      (fresh.value as JsonObject).comments = [...((fresh.value as JsonObject).comments as JsonObject[])].reverse();
      raw = JSON.stringify(fresh);
      const conflict = await command(root, String(fresh.actId), n);
      expect(conflict.exit).toBe(1); expect(conflict.stderr).toContain('REVIEW_ACT_REPLAY_CONFLICT:');
      expect(readFileSync(join(root, 'project.json'))).toEqual(bytes);
    } finally { server.stop(true); }
  });
}

test('@6 source asset change refuses through the normal verdict writer', async () => {
  const { root, act } = await published();
  const fresh = commentsVerdict(act);
  const model = (fresh.source as JsonObject).model as JsonObject;
  const modelPath = join(root, String(model.path));
  writeFileSync(modelPath, `${readFileSync(modelPath, 'utf8')}\n`);
  const server = fetchAdapter(root, act, JSON.stringify(fresh), readFileSync(join(root, 'evidence/setup.png')));
  try {
    const before = readFileSync(join(root, 'project.json'));
    const result = await command(root, String(fresh.actId));
    expect(result.exit).toBe(1); expect(result.stderr).toContain('REVIEW_ACT_SOURCE_STALE:');
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  } finally { server.stop(true); }
});

test('#838 an incomplete @6 interview act is refused by Review\'s parser before any survey projection', () => {
  expect(() => decodeReviewAct(JSON.stringify({ schema: JOB_COMMENTS_ACT_SCHEMA, kind: 'interview-picks' }), 'interview-picks'))
    .toThrow(expect.objectContaining({ code: 'REVIEW_ACT_INVALID' }));
});

for (const invalid of ['words', 'question-anchor', 'blank', 'too-long'] as const) {
  test(`@6 normal verdict writer refuses ${invalid} comments without writing`, async () => {
    const { root, act } = await published();
    const fresh = commentsVerdict(act);
    const value = fresh.value as JsonObject;
    if (invalid === 'words') value.words = 'legacy key';
    if (invalid === 'question-anchor') value.comments = [{ text: 'Answer', anchor: { questionId: 'framing', itemId: 'palette' } }];
    if (invalid === 'blank') value.comments = [{ text: '  ' }];
    if (invalid === 'too-long') value.comments = [{ text: 'x'.repeat(10_000) }];
    const server = fetchAdapter(root, act, JSON.stringify(fresh), readFileSync(join(root, 'evidence/setup.png')));
    try {
      const before = readFileSync(join(root, 'project.json'));
      const result = await command(root, String(fresh.actId));
      expect(result.exit).toBe(1); expect(result.stderr).toContain('REVIEW_ACT_INVALID:');
      expect(readFileSync(join(root, 'project.json'))).toEqual(before);
    } finally { server.stop(true); }
  });
}

test.each(['rig-review/act@3', JOB_COMMENTS_ACT_SCHEMA] as const)('API retains exact %s bytes with no PNG export', async schema => {
  const { root, act } = await published();
  if (act.schema !== JOB_COMMENTS_ACT_SCHEMA || !act.still) throw Error('expected comments rig still');
  const exported = schema === JOB_COMMENTS_ACT_SCHEMA ? act
    : { ...act, schema, value: { stage: 'rig-review', verdict: 'approved', words: '  Synthetic historical approval.\r\n' } };
  const raw = `${JSON.stringify(exported, null, 3)}\n`;
  const before = (projectAt(root).versions as JsonObject[])[0]!.evidence;
  const server = fetchAdapter(root, act, raw);
  try {
    const result = await command(root, act.actId);
    expect(result.exit).toBe(0);
    const project = projectAt(root);
    const receipt = reviewVerdictReceipts(project)[0]!;
    expect(receipt.bytes).toBe(raw);
    expect(receipt.sha256).toBe(jobHash(raw));
    expect(readFileSync(join(root, `evidence/v1/${jobHash(raw)}.act.json`), 'utf8')).toBe(raw);
    expect(existsSync(join(root, `evidence/v1/${act.still.path}`))).toBe(false);
    expect(receipt).not.toHaveProperty('added_evidence');
    const version = (project.versions as JsonObject[])[0]!;
    expect(version.evidence).toEqual(before);
    expect((version.verdicts as JsonObject[]).at(-1)).toMatchObject({ verdict: 'accepted', review: 'rig-review' });
    const diagnostics = checkProject(root, project);
    expect(diagnostics.refusals).toEqual([]);
    expect(diagnostics.warnings).toEqual([]);
  } finally { server.stop(true); }
});
