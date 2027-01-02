import * as fs from 'node:fs';
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { commentCommand, ingestReviewComment } from '../src/comment-act.ts';
import { testClock } from './clock.ts';
import { buildCommentAct, ingestComment, makeCurrentCommentProject } from './comment-closures-fixture.ts';
import { obj } from './fixtures.ts';
import { JOB_COMMENT_ONLY_ACT_SCHEMA, type ActV3 } from '@rig-c/review/job-host';
import type { JsonObject } from '../src/templates.ts';
import { partsStructureSnapshot, pendingJobActs, pendingJobAsksForTarget } from '../src/job-acts.ts';
import { jobHash } from '../src/job-outbox.ts';
import { STRUCTURE_SCHEMA } from '../src/structure.ts';

const invalidJson = 'restore UTF-8 JSON with unique keys before writing';

test('#1737 a comment closure cannot rewrite ambiguous retained keys', () => {
  const project = makeCurrentCommentProject();
  const { dir } = project;
  const sha = ingestComment(dir, buildCommentAct(dir, project));
  const file = join(dir, 'project.json');
  const raw = fs.readFileSync(file, 'utf8');
  expect(raw.startsWith('{')).toBe(true);
  const input = `{"comm\\u0065nts":[],${raw.slice(1)}`;
  fs.writeFileSync(file, input);
  expect(() => commentCommand(['--close', '0', dir, '--act-sha256', sha, '--no-change', '--reason', 'Already fixed.'], testClock.now()))
    .toThrow(expect.objectContaining({ code: 'PROJECT_JSON_INVALID', message: `${file}: ${invalidJson}` }));
  expect(fs.readFileSync(file, 'utf8')).toBe(input);
});

test('#1737 a byte-identical symlink swapped during comment validation is not replaced', () => {
  const project = makeCurrentCommentProject();
  const { dir } = project;
  const act = buildCommentAct(dir, project);
  const file = join(dir, 'project.json');
  const target = join(dir, 'other.json');
  const input = fs.readFileSync(file);
  const bytes = JSON.stringify({ ...act, source: { ...obj(act.source), commit: 'a'.repeat(40) } });
  expect(() => commentCommand(['--from-review', String(act.actId), dir], testClock.now(), {
    fetch: () => ({ bytes }),
    gitShow: () => {
      expect(fs.existsSync(join(dir, '.rig-create-job-write.lock'))).toBe(true);
      fs.renameSync(file, target);
      fs.symlinkSync(target, file);
      return input;
    },
  })).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_SOURCE_STALE',
    message: 'project.json: record changed during comment validation; retry against the current record' }));
  expect(fs.readlinkSync(file)).toBe(target);
  expect(fs.readFileSync(target)).toEqual(input);
  expect(fs.existsSync(join(dir, '.rig-create-job-write.lock'))).toBe(false);
});

const commentAuditAt = '2026-12-30T12:00:00.000Z';
const commentAuditNow = Date.parse(commentAuditAt) + 1_000;
const commentAuditJob = 'comment-synthetic-job';
const commentAuditId = 'comment-synthetic-act';
const commentAuditSha = 'd'.repeat(64);
const commentAuditCommit = 'c'.repeat(40);

function withCommentAuditDir(run: (dir: string) => void): void {
  const dir = fs.mkdtempSync(join(tmpdir(), 'create-comment-audit-'));
  try { run(dir); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function commentAuditAct(record: Buffer, value: JsonObject, selector: JsonObject | null = null): JsonObject {
  const model = { path: 'outputs/rig/check/build/skeleton.model.json', sha256: commentAuditSha };
  return {
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA, jobId: commentAuditJob, actId: commentAuditId,
    publicationId: 'comment-synthetic-publication', kind: 'comments', at: commentAuditAt,
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'synthetic-owner', role: 'owner' } },
    source: {
      sourceHash: commentAuditSha, projectHash: jobHash(record), commit: commentAuditCommit,
      package: { id: 'synthetic-rig', revision: 'one' }, selector, model,
      direction: null, optionSet: null, appliedResult: null, plan: null, parts: null,
    },
    value,
  };
}

function ingestCommentAuditAct(dir: string, act: JsonObject, gitShow: () => Buffer | null) {
  return ingestReviewComment(dir, { actId: commentAuditId, json: true }, commentAuditNow,
    { fetch: () => ({ bytes: JSON.stringify(act) }), gitShow },
    { transport: () => ({
      origin: 'http://127.0.0.1:1', jobId: commentAuditJob, actId: commentAuditId, fetchCapability: 'synthetic-fetch-grant',
    }), verify: () => {} });
}

function chestCommentAuditAct(reviewed: Buffer): JsonObject {
  // Keys are in the canonical order used by Review's chest edit digest.
  const edit = {
    attachment: 'torso', basis: 'setup', bust: { apex_l: [3, 4], apex_r: [1, 4] },
    skin: 'default', slot: 'torso', source: { frame: { height: 8, width: 8 }, hash: commentAuditSha },
  };
  return commentAuditAct(reviewed, { comments: [{ text: 'Adjust the landmarks.' }],
    carriers: [{ kind: 'chest-landmarks', file: { path: 'outputs/rig/check/build/skeleton.model.json', sha256: commentAuditSha },
      chestLandmarks: [{ edit, sha256: jobHash(JSON.stringify(edit)) }] }] },
  { kind: 'current', output: 'rig', record: jobHash(reviewed) });
}

test.each(['null', '{'])('#1737 comment names a corrupt hash-matched reviewed record as stale (%s)', malformed => {
  withCommentAuditDir(dir => {
    const file = join(dir, 'project.json');
    const original = Buffer.from('{"current":{"rig":{}}}\n');
    fs.writeFileSync(file, original);
    const reviewed = Buffer.from(malformed);
    expect(() => ingestCommentAuditAct(dir, chestCommentAuditAct(reviewed), () => reviewed)).toThrow(expect.objectContaining({
      code: 'REVIEW_ACT_SOURCE_STALE',
      message: 'project.json.current.rig: chest carrier belongs to a different current rig record or model; publish the current rig and request a new edit',
    }));
    expect(fs.readFileSync(file)).toEqual(original);
  });
});

test('#1737 file reason refusal retains its diagnostic when its UTF-8 is malformed', () => {
  withCommentAuditDir(dir => {
    const project = join(dir, 'project.json');
    const reason = join(dir, 'reason.txt');
    const original = Buffer.from('{}\n');
    fs.writeFileSync(project, original);
    fs.writeFileSync(reason, Buffer.from([0x61, 0xff, 0x62]));
    expect(() => commentCommand(['--close', '0', dir, '--act-sha256', commentAuditSha, '--no-change', '--reason-file', reason],
      commentAuditNow)).toThrow(expect.objectContaining({
      code: 'COMMENT_CLOSURE_INVALID',
      message: `project.json.comment_closures: --reason-file ${reason} must be readable UTF-8`,
    }));
    expect(fs.readFileSync(project)).toEqual(original);
  });
});

test('#1737 an overflowing closure index is refused before looking up an act', () => {
  withCommentAuditDir(dir => {
    const project = join(dir, 'project.json');
    const original = Buffer.from('{}\n');
    fs.writeFileSync(project, original);
    expect(() => commentCommand(['--close', '9007199254740993', dir, '--act-sha256', commentAuditSha, '--no-change', '--reason', 'Keep it.'],
      commentAuditNow)).toThrow(expect.objectContaining({
      code: 'COMMENT_CLOSURE_INVALID',
      message: 'project.json.comment_closures: supply a non-negative comment index and a 64-hex --act-sha256; use rig-create comment --close <index> --act-sha256 <sha256> --after <path>=<sha256> with the comment receipt hash and the changed file hashes',
    }));
    expect(fs.readFileSync(project)).toEqual(original);
  });
});

test('#1737 a sparse comment encoded as a null element refuses with the act diagnostic', () => {
  withCommentAuditDir(dir => {
    const file = join(dir, 'project.json');
    const original = Buffer.from('{}\n');
    fs.writeFileSync(file, original);
    const sparse = Array<null>(1);
    const act = commentAuditAct(original, { comments: sparse });
    expect(() => ingestCommentAuditAct(dir, act, () => original)).toThrow(expect.objectContaining({
      code: 'REVIEW_ACT_INVALID',
      message: 'project.json.review_acts: comment-only act or its declared source binding is malformed, or it carries no comment and no carrier; restore the original act evidence, or submit a new comment in the live Review job',
    }));
    expect(fs.readFileSync(file)).toEqual(original);
  });
});

function jobAuditSignoff(jobId: string, stage: string, selector: JsonObject): ActV3 {
  return { schema: 'rig-review/act@2', jobId, actId: 'constructor', publicationId: 'synthetic-publication',
    askId: 'synthetic-ask', at: commentAuditAt, kind: 'signoff', source: { selector }, value: { stage },
  } as unknown as ActV3;
}

test('#1737 a receipt for one Review job does not reintroduce its act when another job reuses the ID', () => {
  const settled = jobAuditSignoff('first-job', 'rig-review', { kind: 'rig', version: 1 });
  const open = jobAuditSignoff('second-job', 'rig-review', { kind: 'rig', version: 2 });
  const project: JsonObject = { review_acts: [{ jobId: settled.jobId, actId: settled.actId }] };
  expect(pendingJobActs(project, [settled, open], '.')).toHaveLength(1);
  expect(pendingJobAsksForTarget(project, [], [settled, open], '.', { kind: 'record-only' })).toEqual([
    { label: 'signoff (constructor) on rig v2', version: 2, interview: false },
  ]);
});

test('#1737 repeated delivery of one unresolved act holds the write once', () => {
  const act = jobAuditSignoff('first-job', 'rig-review', { kind: 'rig', version: 1 });
  expect(pendingJobAsksForTarget({}, [], [act, { ...act }], '.', { kind: 'record-only' })).toEqual([
    { label: 'signoff (constructor) on rig v1', version: 1, interview: false },
  ]);
});

test.each(['__proto__', 'constructor'])('#1737 a prototype name cannot create a numbered signoff target (%s)', stage => {
  const selector = { kind: 'rig', version: 1 };
  const project: JsonObject = {
    versions: [{ kind: 'rig', n: 1, at: '2026-12-28T00:00:00.000Z' }],
    amendments: [{
      at: '2026-12-29T00:00:00.000Z', by: 'owner', verbatim: 'Revise the motion.',
      target: { kind: 'motion-track', id: 'synthetic-motion', stage: 'rigging' },
      changes: [{ path: 'motion.json', sha256: commentAuditSha }],
    }],
  };
  expect(pendingJobAsksForTarget(project, [], [jobAuditSignoff('first-job', 'rig-review', selector)], '.', { kind: 'record-only' })).toEqual([]);
  expect(pendingJobAsksForTarget(project, [], [jobAuditSignoff('first-job', stage, selector)], '.', { kind: 'record-only' })).toEqual([
    { label: 'signoff (constructor) on rig v1', version: 1, interview: false },
  ]);
});

test('#1737 snapshot selection stops at a linked evidence directory', () => {
  withCommentAuditDir(dir => {
    const project = join(dir, 'project');
    const outside = join(dir, 'outside');
    fs.mkdirSync(project);
    fs.mkdirSync(outside);
    fs.writeFileSync(join(outside, 'structure-draft.json'), '{}');
    fs.symlinkSync(outside, join(project, 'evidence'));
    expect(partsStructureSnapshot(project, {}, 'draft')).toEqual({ path: 'evidence/structure-draft.json', valid: false });
  });
});

test('#1737 snapshot selection keeps a corrupt occupied file and reuses a verified local snapshot', () => {
  withCommentAuditDir(dir => {
    fs.mkdirSync(join(dir, 'evidence'));
    const configBytes = Buffer.from('{"meshes":{}}');
    const config = { path: 'derived/drafts/draft/config.json', sha256: jobHash(configBytes) };
    fs.mkdirSync(join(dir, 'derived/drafts/draft'), { recursive: true });
    fs.writeFileSync(join(dir, config.path), configBytes);
    const occupied = join(dir, 'evidence/structure-draft.json');
    fs.writeFileSync(occupied, '{');
    fs.writeFileSync(join(dir, 'evidence/structure-draft-1.json'), JSON.stringify({
      schema: STRUCTURE_SCHEMA, draft_id: 'draft', config, entries: [],
    }));
    expect(partsStructureSnapshot(dir, { drafts: [{ id: 'draft', config }] }, 'draft'))
      .toEqual({ path: 'evidence/structure-draft-1.json', valid: true });
    expect(fs.readFileSync(occupied, 'utf8')).toBe('{');
  });
});

test('#1737 an escaped duplicate snapshot key cannot make malformed evidence reusable', () => {
  withCommentAuditDir(dir => {
    fs.mkdirSync(join(dir, 'evidence'));
    const path = 'evidence/structure-draft.json';
    const config = { path: 'derived/drafts/draft/config.json', sha256: commentAuditSha };
    const canonical = JSON.stringify({ schema: STRUCTURE_SCHEMA, draft_id: 'draft', config, entries: [] });
    const ambiguous = canonical.replace('"draft_id":', '"draft_id":"other","dra\\u0066t_id":');
    fs.writeFileSync(join(dir, path), ambiguous);
    expect(partsStructureSnapshot(dir, { drafts: [{ id: 'draft', config }] }, 'draft'))
      .toEqual({ path: 'evidence/structure-draft-1.json', valid: false });
    expect(fs.readFileSync(join(dir, path), 'utf8')).toBe(ambiguous);
  });
});
