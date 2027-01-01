import * as fs from 'node:fs';
import type { Finding } from '../src/check.ts';
import * as projectStepCommit from '../src/project-step-commit.ts';
import { describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { commentCommand, ingestReviewComment } from '../src/comment-act.ts';
import { testClock } from './clock.ts';
import { buildCommentAct, ingestComment, makeCurrentCommentProject } from './comment-closures-fixture.ts';
import { fixture, obj } from './fixtures.ts';
import { JOB_COMMENT_ONLY_ACT_SCHEMA, type ActV3 } from '@rig-c/review/job-host';
import type { Json, JsonObject } from '../src/templates.ts';
import { tmpdir } from 'node:os';
import { partsStructureSnapshot, pendingJobActs, pendingJobAsksForTarget } from '../src/job-acts.ts';
import { jobHash } from '../src/job-outbox.ts';
import { STRUCTURE_SCHEMA } from '../src/structure.ts';
import { decodeReviewAct, reviewActFindings, reviewActVerdict } from '../src/review-act.ts';
import { checkReviews, handoff, handoffCommand, type ReviewCtx } from '../src/review.ts';
import { tempDir } from './helpers.ts';
import { createHash } from 'node:crypto';
import { signoffCommand } from '../src/signoff.ts';
import { checkSignoffTarget, selectSignoffTarget, signoffTargetFormat } from '../src/signoff-target.ts';

function interviewSignature(dir: string) {
  const words = join(dir, 'words.txt');
  fs.writeFileSync(words, 'Keep this take.');
  return () => signoffCommand(['interview', dir, '--by', 'owner', '--verbatim-file', words], testClock.now());
}

const invalidJson = 'restore UTF-8 JSON with unique keys before writing';
const invalidNumber = 'restore finite numbers and safe integers before writing';
for (const [name, field, remedy] of [
  ['duplicate key', Buffer.from('{"a":1,"a":2}'), invalidJson],
  ['escaped duplicate key', Buffer.from('[{"a":1,"\\u0061":2}]'), invalidJson],
  ['invalid UTF-8', Buffer.from([34, 255, 34]), invalidJson],
  ['unsafe integer', Buffer.from('9007199254740993'), invalidNumber],
  ['overflow', Buffer.from('1.25e999'), invalidNumber],
] as const) {
  test(`#1737 signing cannot silently rewrite a field containing ${name}`, () => {
    const dir = fixture();
    const file = join(dir, 'project.json');
    const input = Buffer.concat([Buffer.from('{"metadata":'), field, Buffer.from(','), fs.readFileSync(file).subarray(1)]);
    fs.writeFileSync(file, input);
    expect(interviewSignature(dir)).toThrow(expect.objectContaining({ code: 'PROJECT_JSON_INVALID', message: `${file}: ${remedy}` }));
    expect(fs.readFileSync(file)).toEqual(input);
  });
}

test('#1737 a valid signature preserves own keys and a supplementary character', () => {
  const dir = fixture();
  const file = join(dir, 'project.json');
  const metadata = JSON.parse('{"__proto__":"🚀","constructor":1.25}');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), metadata }));
  expect(interviewSignature(dir)().exit).toBe(0);
  expect(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')).metadata)).toEqual(Object.entries(metadata));
});

test('#1737 a signoff cannot replace a linked project record', () => {
  const dir = fixture();
  const file = join(dir, 'project.json');
  const target = join(dir, 'other.json');
  const input = fs.readFileSync(file);
  fs.renameSync(file, target);
  fs.symlinkSync(target, file);
  expect(interviewSignature(dir)).toThrow(expect.objectContaining({
    code: 'PROJECT_JSON_INVALID', message: `${file}: restore project.json as a regular file, not a symlink`,
  }));
  expect(fs.readlinkSync(file)).toBe(target);
  expect(fs.readFileSync(target)).toEqual(input);
});

for (const swap of ['edit', 'replacement', 'symlink', 'missing'] as const) {
  test(`#1737 a staged signature refuses a destination change under the writer lock (${swap})`, () => {
    const dir = fixture();
    const sign = interviewSignature(dir);
    const file = join(dir, 'project.json');
    const lock = join(dir, '.rig-create-job-write.lock');
    const previous = join(dir, 'before.json');
    const input = fs.readFileSync(file);
    let staged = false;
    const write = fs.writeFileSync;
    const intercept = spyOn(fs, 'writeFileSync').mockImplementation((...args: Parameters<typeof write>) => {
      write(...args);
      if (typeof args[0] !== 'string' || !args[0].startsWith(join(dir, '.signoff-')) || !args[0].endsWith('.tmp')) return;
      staged = fs.existsSync(lock);
      if (swap === 'edit') write(file, '{}');
      else {
        fs.renameSync(file, previous);
        if (swap === 'replacement') write(file, input);
        if (swap === 'symlink') fs.symlinkSync(previous, file);
      }
    });
    try {
      expect(sign).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_SOURCE_STALE',
        message: 'project.json: record changed during signoff validation; retry against the current record' }));
    } finally { intercept.mockRestore(); }
    expect(staged).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
    expect(fs.readdirSync(dir).filter(name => name.startsWith('.signoff-'))).toEqual([]);
    if (swap === 'missing') expect(fs.existsSync(file)).toBe(false);
    else expect(fs.readFileSync(file)).toEqual(swap === 'edit' ? Buffer.from('{}') : input);
    if (swap === 'symlink') expect(fs.readlinkSync(file)).toBe(previous);
  });
}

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

describe('review handoff and retained act audit', () => {
  const at = '2025-01-01T00:00:00Z';
  const now = Date.parse(at);
  const sha = 'a'.repeat(64);
  const rig = {
    n: 1, kind: 'rig', at,
    verdicts: [{ review: 'rig-review', verdict: 'accepted', by: 'owner', at, verbatim: 'Accept the rig.' }],
  };
  const record = JSON.stringify({ versions: [rig] });
  const jobId = 'review-job';
  const actId = 'retained-act';
  const authority = { actor: 'human', channel: 'review-ui', reviewer: { id: 'owner', role: 'owner' } };
  const source = {
    sourceHash: sha, projectHash: sha, package: { id: 'review-package', revision: 'one' },
    selector: { kind: 'rig', version: 1 }, model: { path: 'model.json', sha256: sha }, direction: null,
    parts: { enumeratorVersion: '2.34.0', manifest: { path: 'parts.json', sha256: sha }, images: [] },
    optionSet: null, plan: null,
  };
  const act = {
    schema: 'rig-review/act@2', kind: 'review-verdict', jobId, actId, at, askId: 'review-ask',
    publicationId: 'review-publication', source, authority,
    value: { stage: 'rig-review', verdict: 'approved', words: 'Accept the rig.' },
  };
  const verdictBytes = JSON.stringify(act);

  function receiptFor(bytes: string): JsonObject {
    return { schema: 'rig-create/review-act@1', jobId, actId, bytes, sha256: jobHash(bytes), version_hash: sha };
  }

  function numberedReceipt(bytes = verdictBytes, actRecord: { source: { selector: { version: number; kind: string } } } = act): { version: JsonObject; receipt: JsonObject; project: JsonObject } {
    // Decode the unaltered synthetic act to get the writer's expected verdict.
    const verdict = reviewActVerdict(decodeReviewAct(JSON.stringify(actRecord)));
    const version = { n: actRecord.source.selector.version, kind: actRecord.source.selector.kind, verdicts: [verdict] };
    const receipt = { ...receiptFor(bytes), version: version.n, verdict: 0 };
    return { version, receipt, project: { versions: [version], review_acts: [receipt] } };
  }

  function receiptFinding(detail: string, code = 'REVIEW_ACT_LEDGER_INVALID', remedy = 'restore the stored act') {
    return { code, path: 'review_acts[0]',
      message: `review_acts[0]: project.json.review_acts: ${detail}; ${remedy}; restore the original act receipt and its recorded verdict` };
  }

  test('handoff refuses duplicate version inventory keys, including an escaped equivalent', () => {
    const root = tempDir();
    const path = join(root, 'project.json');
    for (const key of ['versions', 'vers\\u0069ons']) {
      fs.writeFileSync(path, `{"${key}":[],${record.slice(1)}`);
      expect(() => handoff(root, null, now)).toThrow(expect.objectContaining({
        code: 'PROJECT_JSON_INVALID', message: `${path}: restore a UTF-8 JSON object with unique keys`,
      }));
    }
  });

  test('handoff refuses invalid UTF-8 before an ignored field can hide the replacement', () => {
    const root = tempDir();
    const path = join(root, 'project.json');
    fs.writeFileSync(path, Buffer.concat([Buffer.from('{"memo":"'), Buffer.from([0xff]), Buffer.from(`",${record.slice(1)}`)]));
    expect(() => handoff(root, null, now)).toThrow(expect.objectContaining({
      code: 'PROJECT_JSON_INVALID', message: `${path}: restore a UTF-8 JSON object with unique keys`,
    }));
  });

  test('handoff refuses a project.json symlink to an otherwise acceptable rig', () => {
    const root = tempDir();
    const path = join(root, 'project.json');
    const outside = join(tempDir(), 'project.json');
    fs.writeFileSync(outside, record);
    fs.symlinkSync(outside, path);
    expect(() => handoff(root, null, now)).toThrow(expect.objectContaining({
      code: 'PROJECT_JSON_INVALID', message: `${path}: restore project.json as a regular file without a symlink`,
    }));
  });

  test('handoff CLI refuses a positive rig argument that exceeds safe integer precision', () => {
    const root = tempDir();
    fs.writeFileSync(join(root, 'project.json'), record);
    expect(() => handoffCommand([root, '--rig', '9007199254740993'], now)).toThrow(expect.objectContaining({
      code: 'HANDOFF_RIG_INVALID', message: '--rig takes a rig version number, got 9007199254740993', exitCode: 2,
    }));
  });

  test('handoff accepts valid Unicode, a singleton version inventory and unrelated own keys', () => {
    const root = tempDir();
    const path = join(root, 'project.json');
    fs.writeFileSync(path, `{"description":"Rig 🧩","constructor":{"value":1},"__proto__":{"stage":"accepted"},"vers\\u0069ons":${JSON.stringify([rig])}}`);
    expect(handoff(root, null, now)).toMatchObject({ ok: true, rig_version: 1, accepted: { verdict: 0, by: 'owner' } });
    expect(handoffCommand([root, '--rig', 'v1', '--json'], now).exit).toBe(0);
  });

  test('handoff keeps missing and corrupt file refusals distinct, including raw NUL', () => {
    const root = tempDir();
    const path = join(root, 'project.json');
    expect(() => handoff(root, null, now)).toThrow(expect.objectContaining({
      code: 'PROJECT_JSON_MISSING', message: `${path} does not exist; run in a project folder or name one`,
    }));
    for (const invalid of ['{', '[]', `{"memo":"\0",${record.slice(1)}`]) {
      fs.writeFileSync(path, invalid);
      expect(() => handoff(root, null, now)).toThrow(expect.objectContaining({ code: 'PROJECT_JSON_INVALID' }));
    }
    const directoryRoot = tempDir();
    fs.mkdirSync(join(directoryRoot, 'project.json'));
    expect(() => handoff(directoryRoot, null, now)).toThrow(expect.objectContaining({ code: 'PROJECT_JSON_INVALID' }));
  });

  test('review version checks accept a singleton finite still and refuse non-finite frames', () => {
    for (const frame of [0, NaN, Infinity]) {
      const refusals: ReviewCtx['refusals'] = [];
      const version = { ...rig, evidence: [{ kind: 'still', path: 'frame.png', sha256: sha, camera: 'fixed', frame }] };
      checkReviews({ project: { versions: [version] }, effectiveStage: 'rig-review', refusals });
      if (frame === 0) expect(refusals).toEqual([]);
      else expect(refusals).toMatchObject([{ code: 'STILL_MALFORMED', path: 'versions[v1].evidence[0]' }]);
    }
  });

  test('retained acts refuse a hash-matching escaped duplicate key in the owner payload', () => {
    const bytes = verdictBytes.replace('"words":"Accept', '"w\\u006frds":"Change the rig.","words":"Accept');
    expect(reviewActFindings(numberedReceipt(bytes).project)).toEqual([
      receiptFinding('act is not a JSON object', 'REVIEW_ACT_INVALID'),
    ]);
  });

  test('retained acts refuse a raw lone surrogate whose hash aliases the replacement character', () => {
    const surrogate = String.fromCharCode(0xD800);
    const replacement = String.fromCharCode(0xFFFD);
    const words = `Accept ${surrogate}`;
    const actRecord = { ...act, value: { ...act.value, words } };
    const bytes = JSON.stringify(actRecord).replace('\\ud800', surrogate);
    expect(jobHash(bytes)).toBe(jobHash(bytes.replace(surrogate, replacement)));
    expect(reviewActFindings(numberedReceipt(bytes, actRecord).project)).toEqual([
      receiptFinding('act is not a JSON object', 'REVIEW_ACT_INVALID'),
    ]);
  });

  test('retained acts preserve a valid supplementary character and escaped historical words', () => {
    const actRecord = { ...act, value: { ...act.value, words: 'Rig 🧩 \0 \uD800' } };
    const bytes = JSON.stringify(actRecord).replace(',"kind":"review-verdict"', ',"constructor":"own","__proto__":{},"kind":"review-verdict"');
    expect(reviewActFindings(numberedReceipt(bytes, actRecord).project)).toEqual([]);
  });

  test('retained acts refuse unknown or non-string receipt kinds while preserving an omitted legacy kind', () => {
    const { project, receipt } = numberedReceipt();
    expect(reviewActFindings(project)).toEqual([]);
    for (const kind of ['constructor', '__proto__', ['review-verdict']]) {
      receipt.kind = kind;
      expect(reviewActFindings(project)).toEqual([receiptFinding('receipt shape or bytes hash is invalid')]);
    }
    receipt.kind = 'review-verdict';
    expect(reviewActFindings(project)).toEqual([]);
  });

  test('a sparse replay ledger cannot validate as empty', () => {
    expect(reviewActFindings({ review_acts: new Array<Json>(1) })).toEqual([
      receiptFinding('receipt shape or bytes hash is invalid'),
    ]);
  });

  test('a retained rig verdict must bind one rig with the displayed number', () => {
    const { project, version } = numberedReceipt();
    expect(reviewActFindings(project)).toEqual([]);
    for (const versions of [[{ ...version, kind: 'post' }], [version, { ...version }]]) {
      expect(reviewActFindings({ ...project, versions })).toEqual([receiptFinding('verdict receipt target is invalid')]);
    }
  });

  test('a retained post verdict keeps the rig version that Review displayed', () => {
    const post = {
      ...act, source: { ...source, selector: { kind: 'post', version: 2, rigVersion: 1 }, direction: { path: 'direction.json', sha256: sha } },
      value: { ...act.value, stage: 'direction-review' },
    };
    const { version, project } = numberedReceipt(JSON.stringify(post), post);
    expect(reviewActFindings({ ...project, versions: [{ ...version, rig_version: 1 }] })).toEqual([]);
    expect(reviewActFindings({ ...project, versions: [{ ...version, rig_version: 3 }] })).toEqual([
      receiptFinding('verdict receipt target is invalid'),
    ]);
  });

  test('version receipts cannot claim added evidence absent from the immutable act', () => {
    const { project, receipt } = numberedReceipt();
    receipt.added_evidence = [];
    expect(reviewActFindings(project)).toEqual([]);
    receipt.added_evidence = [{ kind: 'still', path: 'foreign.png', sha256: sha }];
    expect(reviewActFindings(project)).toEqual([receiptFinding('recorded still differs from the immutable act')]);
  });

  test('retained acts keep the existing source-binding refusal for numeric overflow', () => {
    const bytes = verdictBytes.replace('"version":1', '"version":1e309');
    expect(reviewActFindings(numberedReceipt(bytes).project)).toEqual([
      receiptFinding('rig/post source binding is malformed or contradicts the review stage', 'REVIEW_ACT_INVALID'),
    ]);
  });

  test('an immutable checkpoint act cannot supply two source-linked signoffs', () => {
    const checkpoint = 'assemble';
    const checkpointAct = {
      ...act, kind: 'checkpoint', source: { ...source, plan: { steps: [{ id: checkpoint, hash: sha }] } },
      value: { checkpointId: checkpoint, planStepId: checkpoint, outcome: 'pass', words: 'Proceed.' },
    };
    const receipt = { ...receiptFor(JSON.stringify(checkpointAct)), kind: 'checkpoint', checkpoint, signoff: 0 };
    const signoff = { stage: 'parts', checkpoint, source: `review act ${jobId}/${actId}`, at, by: 'user', verbatim: 'Proceed.' };
    const project = { review_acts: [receipt], signoffs: [signoff] };
    expect(reviewActFindings(project)).toEqual([]);
    expect(reviewActFindings({ ...project, signoffs: [signoff, { ...signoff }] })).toEqual([
      receiptFinding('recorded checkpoint sign-off differs from the immutable passed act', 'REVIEW_ACT_LEDGER_INVALID',
        "restore the stored act, or relay the owner's words with rig-create signoff --owner-chat"),
    ]);
  });

  test('derived pick signoffs require every retained pick reference, while allowing one valid source', () => {
    const question = 'reference';
    const pickAct = {
      ...act, kind: 'interview-picks', source: { ...source, optionSet: { id: 'reference-set', sha256: sha } },
      value: { questionId: question, note: '', selections: [{ itemId: 'pose', optionId: 'keep', otherText: null }] },
    };
    const choice = { set: { sha256: sha }, picks: [{ ask: 'pose', option_id: 'keep' }], note: '' };
    const release = {
      ...receiptFor(JSON.stringify(pickAct)), kind: 'interview-picks', question, version_hash: jobHash(JSON.stringify(choice)),
    };
    const ref = { job_id: jobId, act_id: actId };
    const signoff = { checkpoint: null, stage: 'interview', by: 'owner', at, answer_hashes: { [question]: sha },
      evidence: { from: 'picks', ...ref, said_at: at, picks: [ref] } };
    const project = {
      review_acts: [release], signoffs: [signoff],
      interview: { framing: [{ id: question, answer: { by: 'user', at, choice } }] },
    };
    expect(reviewActFindings(project)).toEqual([]);
    const sparse = new Array<Json>(2);
    sparse[1] = ref;
    expect(reviewActFindings({ ...project, signoffs: [{ ...signoff, evidence: { ...signoff.evidence, picks: sparse } }] })).toEqual([{
      code: 'REVIEW_ACT_LEDGER_INVALID', path: 'signoffs[0].evidence',
      message: 'signoffs[0].evidence: derived pick signoff differs from its owner pick receipts; restore the original act receipt and its recorded verdict',
    }]);
  });
});

const signoffAuditAt = '2026-11-26T00:00:03.000Z';
const signoffAuditRoot = 'outputs/rig';
const signoffAuditHash = (text: string): string => createHash('sha256').update(text).digest('hex');

function signoffAuditRig() {
  const dir = tempDir();
  fs.mkdirSync(join(dir, signoffAuditRoot), { recursive: true });
  const product = 'synthetic product';
  const report = { path: `${signoffAuditRoot}/product.txt`, sha256: signoffAuditHash(product) };
  const run = { path: `${signoffAuditRoot}/run.json`, sha256: signoffAuditHash('{}') };
  fs.writeFileSync(join(dir, report.path), product);
  fs.writeFileSync(join(dir, run.path), '{}');
  const node: JsonObject = {
    at: '2026-11-26T00:00:00.000Z', built_by: 'builder', built_with: {}, built_from: [],
    files: [{ ...report, bytes: product.length }, { ...run, bytes: 2 }],
    files_sha256: signoffAuditHash(JSON.stringify([[report.path, report.sha256]])),
    report, run, rebuild: { recorded: false, note: 'synthetic fixture' },
  };
  const project: JsonObject = { current: { rig: node }, signoffs: [] };
  return { dir, node, project };
}

const signoffAuditUnavailable =
  'signoffs[0].target: outputs/rig is missing or differs from current.rig.files_sha256; restore the reviewed current.rig record and its outputs or record them with rig-create record rig, then sign rig-review again';

test('#1737 signoff refuses byte-identical current output reached through a symlinked parent', () => {
  const { dir, project } = signoffAuditRig();
  const target = selectSignoffTarget(dir, project, 'rig-review')!;
  const outsideOutputs = join(tempDir(), 'outputs');
  fs.renameSync(join(dir, 'outputs'), outsideOutputs);
  fs.symlinkSync(outsideOutputs, join(dir, 'outputs'), 'dir');

  expect(() => selectSignoffTarget(dir, project, 'rig-review')).toThrow(expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE', message: signoffAuditUnavailable, exitCode: 1,
  }));
  const refusals: Finding[] = [];
  const warnings: Finding[] = [];
  checkSignoffTarget(dir, project, { stage: 'rig-review', at: signoffAuditAt, target }, 'signoffs[0]', refusals, warnings);
  expect(refusals).toEqual([expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE', path: 'signoffs[0].target',
    message: expect.stringContaining('outputs/rig is missing or differs from current.rig.files_sha256'),
  })]);
  expect(warnings).toEqual([]);
});

test('#1737 signoff refuses a flat file whose digest equals the recorded output-set hash', () => {
  const { dir, node, project } = signoffAuditRig();
  const run = { path: `${signoffAuditRoot}/run.json`, sha256: signoffAuditHash('{}') };
  node.files = [{ ...run, bytes: 2 }];
  node.report = run;
  node.files_sha256 = signoffAuditHash('[]');
  fs.rmSync(join(dir, signoffAuditRoot), { recursive: true });
  fs.writeFileSync(join(dir, signoffAuditRoot), '[]');

  expect(() => selectSignoffTarget(dir, project, 'rig-review')).toThrow(expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE', message: signoffAuditUnavailable, exitCode: 1,
  }));
});

test('#1737 current signoff permits an alias above the output path and binds own shadow keys', () => {
  const { dir, node, project } = signoffAuditRig();
  const alias = join(tempDir(), 'project-link');
  fs.symlinkSync(dir, alias, 'dir');
  node.audit = JSON.parse('{"constructor":{"note":"\\u0000"},"\\u005f_proto__":"\\ud800"}') as JsonObject;
  const target = selectSignoffTarget(dir, project, 'rig-review');
  expect(target).toEqual(expect.objectContaining({ subject: 'current.rig' }));
  expect(selectSignoffTarget(alias, project, 'rig-review')).toEqual(target);
  node.audit = JSON.parse('{"__proto__":"\\ufffd","constructor":{"note":"\\u0000"}}') as JsonObject;
  const changed = selectSignoffTarget(dir, project, 'rig-review');
  expect(changed?.record_sha256).not.toBe(target?.record_sha256);
  expect(changed?.files_sha256).toBe(target?.files_sha256);
});

test('#1737 a sparse current inventory and an overflowing byte count keep their shape refusal', () => {
  const { dir, node, project } = signoffAuditRig();
  const files = node.files as Json[];
  for (const malformed of [new Array<Json>(1), [{ ...(files[0] as JsonObject), bytes: Infinity }, files[1]!]]) {
    node.files = malformed;
    expect(() => selectSignoffTarget(dir, project, 'rig-review')).toThrow(expect.objectContaining({
      code: 'SIGNOFF_TARGET_STALE',
      message: 'signoffs[0].target: current.rig.files[0] is malformed; restore the reviewed current.rig record and its outputs or record them with rig-create record rig, then sign rig-review again',
    }));
  }
});

test.each(['__proto__', 'constructor'])('#1737 the inherited name %s is outside the review stage set', stage => {
  const { dir, project } = signoffAuditRig();
  expect(selectSignoffTarget(dir, project, stage)).toBeUndefined();
  const refusals: Finding[] = [];
  const warnings: Finding[] = [];
  checkSignoffTarget(dir, project, { stage, at: signoffAuditAt }, 'signoffs[0]', refusals, warnings);
  expect(refusals).toEqual([]);
  expect(warnings).toEqual([]);
});

function signoffAuditPost(n: number, accepted = true): JsonObject {
  return {
    n, kind: 'post', provenance: { config: { path: 'evidence/post.json', sha256: 'a'.repeat(64) } },
    verdicts: accepted ? [{ review: 'direction-review', verdict: 'accepted', by: 'owner' }] : [],
  };
}

test('#1737 the sole accepted numbered candidate must still identify a unique version', () => {
  const dir = tempDir();
  const project: JsonObject = { versions: [signoffAuditPost(1), signoffAuditPost(1, false)], signoffs: [] };
  expect(() => selectSignoffTarget(dir, project, 'direction-review')).toThrow(expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE',
    message: 'signoffs[0].target: target version does not exist uniquely; candidates [1]; numbered direction-review targets are read-only and current.direction is absent, so no signable direction-review target resolves',
  }));
});

test.each([undefined, '9007199254740992'])('#1737 numbered signoff cannot select an unsafe version with option %s', requested => {
  const dir = tempDir();
  const project: JsonObject = { versions: [signoffAuditPost(9007199254740992)], signoffs: [] };
  const reason = requested === undefined ? 'target version missing or malformed' : 'requested version does not exist uniquely with this stage kind';
  expect(() => selectSignoffTarget(dir, project, 'direction-review', requested)).toThrow(expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE',
    message: `signoffs[0].target: ${reason}; candidates [9007199254740992]; numbered direction-review targets are read-only and current.direction is absent, so no signable direction-review target resolves`,
  }));
});

test('#1737 a valid singleton numbered target retains its verdict index', () => {
  const dir = tempDir();
  const project: JsonObject = { versions: [signoffAuditPost(1)], signoffs: [] };
  const target = selectSignoffTarget(dir, project, 'direction-review')!;
  expect(signoffTargetFormat(target)).toBe('numbered');
  expect(target).toEqual({
    version: 1, verdict: 'versions[0].verdicts[0]', post_config: { path: 'evidence/post.json', sha256: 'a'.repeat(64) },
  });
  const refusals: Finding[] = [];
  const warnings: Finding[] = [];
  checkSignoffTarget(dir, project, { stage: 'direction-review', at: signoffAuditAt, target }, 'signoffs[0]', refusals, warnings);
  expect(refusals).toEqual([]);
  expect(warnings).toEqual([]);
});

function signoffAuditRelay(dir: string, wordsFile: string): string[] {
  return ['interview', dir, '--by', 'owner', '--owner-chat', wordsFile,
    '--said-at', '2026-11-26T00:00:02Z', '--relayed-by', 'operator', '--json'];
}

test('#1737 signoff refuses changed owner words after the commit scope was checked', () => {
  const dir = fixture();
  const wordsFile = join(dir, 'signoff-audit-words.txt');
  const record = join(dir, 'project.json');
  const before = fs.readFileSync(record);
  fs.writeFileSync(wordsFile, 'Original words.');
  const realAssert = projectStepCommit.assertCleanProjectStep;
  const swap = spyOn(projectStepCommit, 'assertCleanProjectStep').mockImplementation((...args) => {
    realAssert(...args);
    if (args[1].includes('signoff-audit-words.txt')) fs.writeFileSync(wordsFile, 'Different words.');
  });
  try {
    expect(() => signoffCommand(signoffAuditRelay(dir, wordsFile), Date.parse(signoffAuditAt))).toThrow(expect.objectContaining({
      code: 'PROJECT_COMMIT_FAILED',
      message: 'signoff-audit-words.txt: owner chat file changed after reading; restore the relayed words or review the file and retry',
    }));
    expect(fs.readFileSync(record)).toEqual(before);
    expect(fs.readFileSync(wordsFile, 'utf8')).toBe('Different words.');
  } finally {
    swap.mockRestore();
  }
});

test('#1737 signoff rejects a UTF-8 encoded surrogate and relays literal Unicode and NUL unchanged', () => {
  const dir = fixture();
  const wordsFile = join(dir, 'signoff-audit-words.txt');
  const record = join(dir, 'project.json');
  const before = fs.readFileSync(record);
  const args = signoffAuditRelay(dir, wordsFile);
  fs.writeFileSync(wordsFile, Buffer.from([0xed, 0xa0, 0x80]));
  expect(() => signoffCommand(args, Date.parse(signoffAuditAt))).toThrow(expect.objectContaining({
    code: 'VERBATIM_INVALID_UTF8', message: 'verbatim input must be valid UTF-8 to round-trip through project.json', exitCode: 2,
  }));
  expect(fs.readFileSync(record)).toEqual(before);
  const words = '\uFEFF  Approve. \u0000 \u{1F680}\r\n';
  fs.writeFileSync(wordsFile, words);
  const result = signoffCommand(args, Date.parse(signoffAuditAt));
  expect(result.exit).toBe(0);
  expect((JSON.parse(result.stdout) as JsonObject).verbatim).toBe(words);
});
