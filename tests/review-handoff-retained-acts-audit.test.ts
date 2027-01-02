import * as fs from 'node:fs';
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { Json, JsonObject } from '../src/templates.ts';
import { decodeReviewAct, reviewActFindings, reviewActVerdict } from '../src/review-act.ts';
import { jobHash } from '../src/job-outbox.ts';
import { checkReviews, type ReviewCtx } from '../src/review.ts';
import { handoff, handoffCommand } from '../src/review-handoff.ts';
import { tempDir } from './helpers.ts';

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
