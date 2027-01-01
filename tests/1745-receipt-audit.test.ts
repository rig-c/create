import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ctx, Finding } from '../src/check.ts';
import { checkFeedback, feedbackReferenceFinding, feedbackSource } from '../src/feedback.ts';
import { checkDerivedReceipt, checkPlateReceipt, EXTERNAL_RECEIPT_SPEC, MATTE_RECEIPT_SPEC, readDerivedReceipt } from '../src/plate-receipt.ts';
import type { Json, JsonObject } from '../src/templates.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'receipt-audit-'));
  dirs.push(dir);
  return dir;
}

const plateSpec = 'rig-parts-plate-receipt/1';
const hash = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex');
const receiptPath = 'render/receipt.json';
const derivedPath = 'derived[0]';
const plateRemedy = 'restore the producer receipt and record its painting, mask and output with derived add --receipt';

function files() {
  const dir = scratch();
  mkdirSync(join(dir, 'render'));
  const put = (path: string, content: string) => {
    writeFileSync(join(dir, path), content);
    return { path, sha256: hash(content) };
  };
  const painting = put('painting.png', 'paint');
  const mask = put('render/mask.png', 'mask');
  const output = put('render/plate.png', 'plate');
  const raw = put('render/model-mask.png', 'raw');
  return { dir, painting, mask, output, raw };
}

function plate() {
  const { dir, painting, mask, output } = files();
  const report = {
    spec: plateSpec,
    mode: 'foreground',
    painting: { path: '../painting.png', sha256: painting.sha256 },
    mask: { source: 'uploaded', from: 'figure-mask', path: 'mask.png', sha256: mask.sha256 },
    model: null,
    params: {},
    graph: 'synthetic',
    gpu: null,
    output: { path: 'plate.png', sha256: output.sha256 },
  };
  const entry: JsonObject = { kind: 'prepared-input', ...output, sources: [painting, mask] };
  return { dir, report, entry };
}

function maskReceipt(spec: typeof MATTE_RECEIPT_SPEC | typeof EXTERNAL_RECEIPT_SPEC) {
  const { dir, painting, mask, raw } = files();
  const input = { path: '../painting.png', sha256: painting.sha256 };
  const result = { path: 'mask.png', sha256: mask.sha256 };
  const grid = { width: 2, height: 3 };
  const report = spec === MATTE_RECEIPT_SPEC ? {
    spec, painting: input, model: {}, params: {}, graph: {}, gpu: 'synthetic', input_transform: null,
    input_sha256: painting.sha256, raw_output: { path: 'model-mask.png', sha256: raw.sha256, ...grid },
    output: { ...result, ...grid },
  } : {
    spec, kind: 'mask', file: result, painting: input, grid, producer: { tool: 'synthetic', script_sha256: 'a'.repeat(64) },
  };
  const entry: JsonObject = { kind: 'prepared-input', ...mask, source: painting };
  return { dir, report, entry };
}

type ReceiptSpec = typeof plateSpec | typeof MATTE_RECEIPT_SPEC | typeof EXTERNAL_RECEIPT_SPEC;

function boundReceipt(dir: string, entry: JsonObject, spec: ReceiptSpec, bytes: string | Buffer) {
  writeFileSync(join(dir, receiptPath), bytes);
  return { ...entry, receipt: { path: receiptPath, sha256: hash(bytes), spec } };
}

function receiptFindings(dir: string, entry: JsonObject, plateOnly = false): Finding[] {
  const refusals: Finding[] = [];
  const check = plateOnly ? checkPlateReceipt : checkDerivedReceipt;
  check({ dir, refusals }, entry, derivedPath);
  return refusals;
}

function plateFinding(why: string): Finding {
  const path = 'derived[0].receipt';
  return { code: 'PLATE_RECEIPT_INVALID', path, message: path + ': ' + why + '; ' + plateRemedy };
}

test('#1745 preserves raw receipt bytes, valid escaped keys and opaque own properties', () => {
  const { dir, report, entry } = plate();
  const marker = String.fromCharCode(0xFFFD);
  const raw = JSON.stringify(report)
    .replace('"spec"', '"\\u0073pec"')
    .replace('"params":{}', '"params":{"__proto__":{"audit_only":true},"constructor":"' + marker + ' 🎨","strength":0.25}');
  const bytes = ' \n' + raw + '\n';
  const bound = boundReceipt(dir, entry, plateSpec, bytes);
  expect(receiptFindings(dir, bound, true)).toEqual([]);
  const read = readDerivedReceipt(dir, receiptPath);
  expect(read.binding).toEqual(bound.receipt);
  const params = read.report.params as JsonObject;
  expect(Object.hasOwn(params, '__proto__')).toBe(true);
  expect(Object.getOwnPropertyDescriptor(params, 'constructor')?.value).toBe(marker + ' 🎨');
  writeFileSync(join(dir, receiptPath), raw);
  expect(receiptFindings(dir, bound)).toEqual([plateFinding('receipt bytes differ from the recorded sha256')]);
});

const rawCases: { name: string; mutate: (raw: string) => string | Buffer; why: string }[] = [
  {
    name: 'duplicate root spec',
    mutate: raw => '{"spec":"superseded",' + raw.slice(1),
    why: 'receipt must have no duplicate JSON keys',
  },
  {
    name: 'escaped duplicate nested key',
    mutate: raw => raw.replace('"params":{}', '"params":[{"constructor":0,"\\u0063onstructor":1}]'),
    why: 'receipt must have no duplicate JSON keys',
  },
  {
    name: 'malformed UTF-8 in a JSON string',
    mutate: raw => {
      const start = raw.indexOf('synthetic');
      return Buffer.concat([Buffer.from(raw.slice(0, start)), Buffer.from([0xc3, 0x28]), Buffer.from(raw.slice(start + 'synthetic'.length))]);
    },
    why: 'receipt must be valid UTF-8',
  },
  {
    name: 'escaped lone surrogate in a value',
    mutate: raw => raw.replace('"graph":"synthetic"', '"graph":' + JSON.stringify(String.fromCharCode(0xD800))),
    why: 'receipt JSON strings cannot contain NUL or an unpaired surrogate',
  },
  {
    name: 'escaped NUL in an opaque key',
    mutate: raw => raw.replace('"params":{}', '"params":{' + JSON.stringify(String.fromCharCode(0)) + ':0}'),
    why: 'receipt JSON strings cannot contain NUL or an unpaired surrogate',
  },
  {
    name: 'floating point overflow',
    mutate: raw => raw.replace('"params":{}', '"params":{"strength":-1e400}'),
    why: 'receipt JSON numbers must be finite',
  },
];

for (const { name, mutate, why } of rawCases) {
  test('#1745 receipt refuses ' + name + ' despite a matching raw digest', () => {
    const { dir, report, entry } = plate();
    const bytes = mutate(JSON.stringify(report));
    const bound = boundReceipt(dir, entry, plateSpec, bytes);
    expect(() => readDerivedReceipt(dir, receiptPath)).toThrow(why);
    expect(receiptFindings(dir, bound)).toEqual([plateFinding(why)]);
    expect(readFileSync(join(dir, receiptPath)).equals(typeof bytes === 'string' ? Buffer.from(bytes) : bytes)).toBe(true);
  });
}

test('#1745 plate order check refuses a comma-joined mask key', () => {
  const { dir, report, entry } = plate();
  const bytes = JSON.stringify({ ...report, mask: { 'source,from': 'ambiguous', path: report.mask.path, sha256: report.mask.sha256 } });
  const bound = boundReceipt(dir, entry, plateSpec, bytes);
  expect(receiptFindings(dir, bound, true)).toEqual([plateFinding('mask needs the published path and sha256 fields')]);
});

test('#1745 plate path check refuses a linked artifact even with matching bytes', () => {
  const { dir, report, entry } = plate();
  const bound = boundReceipt(dir, entry, plateSpec, JSON.stringify(report));
  const external = scratch();
  writeFileSync(join(external, 'plate.png'), 'plate');
  rmSync(join(dir, 'render/plate.png'));
  symlinkSync(join(external, 'plate.png'), join(dir, 'render/plate.png'));
  expect(receiptFindings(dir, bound, true)).toEqual([plateFinding("output 'render/plate.png': receipt must have no symlink components")]);
});

test('#1745 matte path check refuses a symlink hidden before dot-dot', () => {
  const { dir, report, entry } = maskReceipt(MATTE_RECEIPT_SPEC);
  const outside = scratch();
  mkdirSync(join(outside, 'nested'));
  symlinkSync(join(outside, 'nested'), join(dir, 'render/alias'), 'dir');
  const bytes = JSON.stringify({ ...report, painting: { ...report.painting, path: 'alias/../../painting.png' } });
  const bound = boundReceipt(dir, entry, MATTE_RECEIPT_SPEC, bytes);
  expect(receiptFindings(dir, bound)).toEqual([{
    code: 'MATTE_RECEIPT_INVALID', path: 'derived[0].receipt',
    message: "derived[0].receipt: painting 'painting.png': receipt must have no symlink components; restore the producer receipt and its painting, raw mask and output, then record with derived add --receipt",
  }]);
});

test('#1745 external mask checks the original spelling of the recorded source', () => {
  const { dir, report, entry } = maskReceipt(EXTERNAL_RECEIPT_SPEC);
  symlinkSync(scratch(), join(dir, 'alias'), 'dir');
  const source = { ...(entry.source as JsonObject), path: 'alias/../painting.png' };
  const bound = boundReceipt(dir, { ...entry, source }, EXTERNAL_RECEIPT_SPEC, JSON.stringify(report));
  expect(receiptFindings(dir, bound)).toEqual([{
    code: 'EXTERNAL_RECEIPT_INVALID', path: 'derived[0].receipt',
    message: "derived[0].receipt: painting 'painting.png': receipt must have no symlink components; restore the producer receipt, painting and mask, then record with derived add --receipt",
  }]);
});

test('#1745 existing receipt and mask controls keep relative sources and reject missing or out-of-range data', () => {
  const { dir, report, entry } = maskReceipt(EXTERNAL_RECEIPT_SPEC);
  const bytes = JSON.stringify(report);
  const { source, ...output } = entry;
  const bound = boundReceipt(dir, { ...output, sources: [source] }, EXTERNAL_RECEIPT_SPEC, bytes);
  expect(receiptFindings(dir, bound)).toEqual([]);
  const overflow = bytes.replace('"width":2', '"width":9007199254740993');
  expect(receiptFindings(dir, boundReceipt(dir, entry, EXTERNAL_RECEIPT_SPEC, overflow))).toMatchObject([
    { code: 'EXTERNAL_RECEIPT_INVALID', path: 'derived[0].receipt', message: expect.stringContaining('positive integer grid') },
  ]);
  writeFileSync(join(dir, receiptPath), bytes);
  rmSync(join(dir, 'render/mask.png'));
  expect(receiptFindings(dir, bound)).toMatchObject([
    { code: 'EXTERNAL_RECEIPT_INVALID', path: 'derived[0].receipt', message: expect.stringContaining("file 'render/mask.png'") },
  ]);
  symlinkSync('render', join(dir, 'alias'), 'dir');
  expect(() => readDerivedReceipt(dir, 'alias/receipt.json')).toThrow('receipt must have no symlink components');
});

const at = '2026-12-01T00:00:00Z';
const verdictPath = 'versions[v1].verdicts[0]';
const bounce = {
  by: 'owner', at, review: 'rig-review', verdict: 'bounced', verbatim: 'Keep the pause.',
  source: 'review act job/original', on_items: [],
};

function feedback(project: JsonObject, items: Ctx['items'] = []) {
  const ctx: Ctx = {
    dir: '', project, refusals: [], warnings: [], items, signoffs: [], steps: [],
    collection: null, predatesPartsReview: null, stage: 'rigging', effectiveStage: 'rigging',
  };
  return { rows: checkFeedback(ctx), refusals: ctx.refusals, warnings: ctx.warnings };
}

function waypoint(id: string, history: JsonObject[] = []): Ctx['items'][number] {
  return {
    id, kind: 'waypoint', path: 'interview.waypoints[' + id + '].guide',
    record: { id, history }, raw: null, state: { state: 'silent' },
  };
}

test('#1745 delegated feedback refuses prototype property names as canonical guides', () => {
  for (const id of ['constructor', '__proto__']) {
    const d = { ...bounce, on_items: [{ id, answer_was: 'delegated', ask: 'foreign' }] };
    const result = feedback({ versions: [{ n: 1, kind: 'rig', verdicts: [d] }] }, [waypoint(id)]);
    const path = verdictPath + '.on_items[0]';
    expect(result.refusals).toEqual([{
      code: 'FEEDBACK_ASK_UNKNOWN', path,
      message: path + ': guide \'' + id + '\' has no ask "foreign"; name a canonical ask recorded by this guide',
    }]);
    expect(result.rows[0]?.items).toEqual({ user: 0, delegated: 0, not_asked: 0 });
  }
});

test('#1745 historical receipts without kind still require an exact feedback addition', () => {
  const route = { by: 'agent', item: 'motion', at, comment_index: 0, verbatim: bounce.verbatim };
  const receipt = { jobId: 'job', actId: 'original', version: 1, verdict: 0, feedback_route: route };
  const project = { versions: [{ n: 1, kind: 'rig', verdicts: [bounce] }], review_acts: [receipt] };
  expect(feedback(project, [waypoint('motion')]).refusals).toMatchObject([
    { code: 'FEEDBACK_NOT_ADDED', path: 'review_acts[0].feedback_route' },
  ]);
  const addition = { source: feedbackSource(1), review_act: bounce.source, by: bounce.by, at, verbatim: bounce.verbatim };
  const valid = feedback(project, [waypoint('motion', [{ additions: [addition] }])]);
  expect(valid.refusals).toEqual([]);
  expect(valid.rows[0]?.items.not_asked).toBe(1);
});

test('#1745 another act cannot mask the numbered verdict route with an unrelated guide addition', () => {
  const feedback_route = { by: 'agent', item: 'motion', at, comment_index: 0, verbatim: bounce.verbatim };
  const original = { kind: 'review-verdict', jobId: 'job', actId: 'original', version: 1, verdict: 0, feedback_route };
  const unrelated = { ...original, actId: 'other', feedback_route: { ...feedback_route, verbatim: 'Unrelated words.' } };
  const addition = (verbatim: string) => ({ source: feedbackSource(1), review_act: bounce.source, by: bounce.by, at, verbatim });
  const project = { versions: [{ n: 1, kind: 'rig', verdicts: [bounce] }], review_acts: [original, unrelated] };
  const untouched = JSON.stringify(project);
  const result = feedback(project, [waypoint('motion', [{ additions: [addition(unrelated.feedback_route.verbatim)] }])]);
  const path = 'review_acts[0].feedback_route';
  expect(result.refusals).toEqual([{
    code: 'FEEDBACK_NOT_ADDED', path,
    message: path + ': restore the exact routed owner comment in interview.waypoints[motion].guide.additions[] or its answer history',
  }]);
  expect(result.rows[0]?.items.not_asked).toBe(0);
  const valid = feedback(project, [waypoint('motion', [{ additions: [addition(bounce.verbatim)] }])]);
  expect(valid.refusals).toEqual([]);
  expect(valid.rows[0]?.items.not_asked).toBe(1);
  expect(JSON.stringify(project)).toBe(untouched);
});

test('#1745 counters exclude unknown items and unquoted guide gaps', () => {
  const d = { ...bounce, on_items: [
    { id: 'missing', answer_was: 'user' },
    { id: 'motion', answer_was: 'not-asked' },
    { id: 'motion', answer_was: 'user' },
  ] };
  const result = feedback({ versions: [{ n: 1, verdicts: [d] }] }, [waypoint('motion')]);
  expect(result.refusals.map(({ code, path }) => [code, path])).toEqual([
    ['FEEDBACK_ITEM_UNKNOWN', verdictPath + '.on_items[0]'],
    ['FEEDBACK_NOT_ADDED', verdictPath + '.on_items[1]'],
  ]);
  expect(result.rows[0]?.items).toEqual({ user: 1, delegated: 0, not_asked: 0 });
});

test('#1745 numbered feedback refuses a singleton reference object', () => {
  const result = feedback({ versions: [{ n: 1, verdicts: [bounce] }, { n: 2, answers_feedback: { version: 1, verdict: 0 } }] });
  expect(result.refusals.map(finding => [finding.code, finding.path])).toEqual([
    ['FEEDBACK_REF_UNKNOWN', 'versions[v2].answers_feedback'], ['FEEDBACK_UNANSWERED', verdictPath],
  ]);
});

test('#1745 numbered feedback reports a sparse reference slot and retains its valid neighbor', () => {
  const refs = new Array<Json>(2);
  refs[1] = { version: 1, verdict: 0 };
  const result = feedback({ versions: [{ n: 1, verdicts: [bounce] }, { n: 2, answers_feedback: refs }] });
  expect(result.refusals.map(finding => [finding.code, finding.path])).toEqual([['FEEDBACK_REF_UNKNOWN', 'versions[v2].answers_feedback[0]']]);
  expect(result.rows[0]?.answered_by).toEqual([2]);
});

test('#1745 sparse verdict and item slots are reported at their original indexes', () => {
  const on_items = new Array<Json>(2);
  on_items[1] = { id: 'motion', answer_was: 'user' };
  const verdicts = new Array<Json>(2);
  verdicts[1] = { ...bounce, on_items };
  const result = feedback({ versions: [{ n: 1, verdicts }] }, [waypoint('motion')]);
  expect(result.refusals.map(finding => [finding.code, finding.path])).toEqual([
    ['VERDICT_MALFORMED', 'versions[v1].verdicts[0]'],
    ['VERDICT_MALFORMED', 'versions[v1].verdicts[1].on_items[0]'],
  ]);
  expect(result.rows[0]?.items.user).toBe(1);
});

test('#1745 current direction refuses out-of-range IDs and keeps a valid reference beside them', () => {
  const direction = { at, answers_feedback: [{ version: 2 ** 53, verdict: 0 }, { version: 1, verdict: 0 }] };
  const project = {
    current: { direction },
    versions: [{ n: 1, kind: 'post', verdicts: [{ ...bounce, review: 'direction-review' }] }],
  };
  const result = feedback(project);
  expect(result.refusals.map(finding => [finding.code, finding.path])).toEqual([
    ['DIRECTION_FEEDBACK_REF_INVALID', 'current.direction.answers_feedback[0]'],
  ]);
  expect(result.rows[0]?.answered_by_current_direction).toBe(true);
});

test('#1745 duplicate version identities cannot both claim a numbered feedback answer', () => {
  const target = { n: 1, verdicts: [bounce] };
  const ref = { version: 1, verdict: 0 };
  const project = { versions: [target, { ...target }, { n: 2, answers_feedback: [ref] }] };
  const result = feedback(project);
  const path = 'versions[v2].answers_feedback[0]';
  const finding = {
    code: 'FEEDBACK_REF_UNKNOWN', path,
    message: path + ': answers v1 verdict 0, but version 1 is ambiguous; restore a unique version before naming its verdict',
  };
  expect(feedbackReferenceFinding(project, 2, ref, path)).toEqual(finding);
  expect(result.refusals[0]).toEqual(finding);
  expect(result.rows.map(row => row.answered_by)).toEqual([[], []]);
});

test('#1745 historical integer and repeated numbered references keep their accepted behavior', () => {
  const n = 2 ** 53;
  const ref = { version: n, verdict: 0 };
  const result = feedback({ versions: [{ n, verdicts: [bounce] }, { n: n + 2, answers_feedback: [ref, ref] }] });
  expect(result.refusals).toEqual([]);
  expect(result.rows[0]?.answered_by).toEqual([n + 2, n + 2]);
});
