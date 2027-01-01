import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { checkProject, type Ctx } from '../src/check.ts';
import {
  acknowledgePublication, enqueuePublication, jobHash, jobPrivateRoot, pendingPublicationHoles, pendingPublications, publicationVersionHash, readAcknowledgedPublication,
  writePrivateJson, type PendingPublication, type WriterBinding,
} from '../src/job-outbox.ts';
import { currentBuildMove, currentPostOutputMove } from '../src/next-layers-parts.ts';
import { checkAdvances, composedPost } from '../src/stage-progress.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';

const now = EXAMPLE_ANCHOR + 60_000;
const template = readFileSync(join(import.meta.dir, '../templates/project.json'));
const check = (dir: string) => checkProject(dir, undefined, { now, readOnly: true, recordReads: true });
const badProject = expect.objectContaining({ code: 'PROJECT_JSON_INVALID' });
const badReceipt = expect.objectContaining({ code: 'JOB_OUTBOX_INVALID' });

for (const [name, prefix] of [
  ['duplicate stage', Buffer.from('"stage":"unknown",')],
  ['escaped duplicate', Buffer.from('"rows":[{"id":0,"\\u0069d":1}],')],
  ['invalid UTF-8 path', Buffer.concat([Buffer.from('"path":"'), Buffer.from([255]), Buffer.from('",')])],
] as const) {
  test('#1729 check rejects ' + name, () => {
    const dir = fixture(() => {}, 'example-current/project.json');
    const file = join(dir, 'project.json');
    const original = readFileSync(file);
    expect(check(dir).ok).toBe(true);
    const bytes = Buffer.concat([original.subarray(0, 1), prefix, original.subarray(1)]);
    writeFileSync(file, bytes);
    expect(check(dir).refusals).toContainEqual(badProject);
    expect(readFileSync(file)).toEqual(bytes);
  });
}

test('#1729 check refuses an external project link', () => {
  const file = join(tempDir(), 'source.json');
  writeFileSync(file, template);
  const dir = tempDir();
  const link = join(dir, 'project.json');
  symlinkSync(file, link);
  const report = check(dir);
  expect(report.refusals).toContainEqual(badProject);
  expect(report.reads).toEqual([]);
  expect(readlinkSync(link)).toBe(file);
  expect(readFileSync(file)).toEqual(template);
});

test('check distinguishes missing and malformed records and preserves own JSON keys', () => {
  const dir = tempDir();
  const file = join(dir, 'project.json');
  expect(check(dir).refusals.map(f => f.code)).toEqual(['PROJECT_JSON_MISSING']);
  writeFileSync(file, '{"stage":');
  expect(check(dir).refusals).toContainEqual(badProject);
  writeFileSync(file, template);
  const baseline = check(dir);
  const prefix = '{"__proto__":{"stage":"unknown"},"constructor":{},"toString":0,"\\u0069d":1,';
  const bytes = Buffer.concat([Buffer.from(prefix), template.subarray(1)]);
  writeFileSync(file, bytes);
  const report = check(dir);
  expect(report.stage).toBe('parts');
  expect(report.refusals).toEqual(baseline.refusals);
  expect(report.reads).toContainEqual({ path: 'project.json', sha256: jobHash(bytes) });
});

function advance(overrides: JsonObject) {
  const move = { stage: 'rigging', from_stage: 'parts-review', order: 'split', at: new Date(now).toISOString(),
    post_not_passed: false, signoff: null, signoffs_before: [], steps_before: [{ id: 'step', phase: 'post' }], ...overrides };
  const ctx: Ctx = { dir: '', project: { advances: [move] }, refusals: [], warnings: [], items: [], signoffs: [],
    steps: [], stage: move.stage, effectiveStage: move.stage, collection: null, predatesPartsReview: null };
  checkAdvances(ctx);
  return ctx.refusals;
}

for (const [name, bad] of [
  ['array order', { order: ['split'] }],
  ['array phase', { steps_before: [{ id: 'step', phase: ['post'] }] }],
  ['sparse steps', { steps_before: Array(1) }],
  ['sparse signoffs', { signoffs_before: Array(1) }],
] as const) {
  test('#1729 advance refuses ' + name, () => {
    expect(advance({})).toEqual([]);
    expect(advance(bad as JsonObject)).toContainEqual(expect.objectContaining({ code: 'ADVANCE_MALFORMED', path: 'advances[0]' }));
  });
}

const digest = 'a'.repeat(64);
const result = { path: 'review.json', selector: { kind: 'draft', id: 'draft' } } as const;
function receipt() {
  const root = realpathSync(tempDir());
  const entry = { schema: 'rig-create/job-pending@1', root, jobId: 'job', id: digest, identity: { root },
    recordHash: digest, versionHash: digest, result, failure: null, phase: 'pending' };
  const file = join(jobPrivateRoot(root), 'outbox', digest + '.json');
  const ack = join(jobPrivateRoot(root), 'acknowledged-publications', jobHash(JSON.stringify(['job', 'pub'])) + '.json');
  return { root, entry, file, ack };
}

for (const key of ['recordHash', 'versionHash', 'previousVersionHash', 'commit']) {
  test('#1729 pending refuses array ' + key, () => {
    const { root, entry, file } = receipt();
    const token = key === 'commit' ? digest.slice(0, 40) : digest;
    writePrivateJson(file, { ...entry, [key]: token });
    expect(pendingPublications(root)).toHaveLength(1);
    writePrivateJson(file, { ...entry, [key]: [token] });
    expect(() => pendingPublications(root)).toThrow(badReceipt);
  });
}

const hashes = { sourceHash: digest, projectHash: digest };
const model = { path: 'model.json', sha256: digest };
const draftReview = { ...hashes, model, painting: { path: 'painting.png', sha256: digest } };
for (const [name, override] of [
  ['version', { versionHash: [digest] }],
  ['source', { draftSource: { ...hashes, sourceHash: [digest] } }],
  ['project', { draftReview: { ...draftReview, projectHash: [digest] } }],
  ['model', { draftReview: { ...draftReview, model: { ...model, sha256: [digest] } } }],
] as const) {
  test('#1729 acknowledged refuses array ' + name, () => {
    const { root, ack } = receipt();
    const good = { schema: 'rig-create/job-acknowledged@1', jobId: 'job', publicationId: 'pub',
      generation: 1, requestId: digest, versionHash: digest, result, draftSource: hashes, draftReview } as const;
    writePrivateJson(ack, good);
    expect(readAcknowledgedPublication(root, 'job', 'pub')).toEqual(good);
    writePrivateJson(ack, { ...good, ...override });
    expect(() => readAcknowledgedPublication(root, 'job', 'pub')).toThrow(badReceipt);
  });
}

test('#1729 acknowledgment refuses sparse images before writing', () => {
  const { ack, entry } = receipt();
  const pending = { ...entry, result: { path: 'review.json', selector: { kind: 'current', output: 'parts', record: digest } } };
  const partsDisplay = { sourceHash: digest, observedAt: new Date(now).toISOString(),
    parts: { enumeratorVersion: '1', manifest: model, images: Array(1) } };
  expect(() => acknowledgePublication(pending as PendingPublication, 'pub', 1, digest, undefined, undefined, undefined,
    { partsDisplay })).toThrow(badReceipt);
  expect(existsSync(ack)).toBe(false);
});

test('acknowledgment requires a finite safe generation', () => {
  const { ack, entry } = receipt();
  for (const generation of [NaN, Infinity, -Infinity, -1, 1.5, [1], '1', { toString: null }]) {
    expect(() => acknowledgePublication(entry as PendingPublication, 'pub', generation as number, digest)).toThrow(badReceipt);
    expect(existsSync(ack)).toBe(false);
  }
});

for (const kind of ['parts', 'rig'] as const) {
  test('#1729 ' + kind + ' withholds writes through a linked output root', () => {
    const dir = tempDir();
    symlinkSync(tempDir(), join(dir, 'outputs'));
    const move = currentBuildMove(dir, {}, kind, now);
    expect(move.command).toBeNull();
    expect(move.act).toContain('RECORD_FROM_INVALID');
  });
}

function post() {
  const dir = fixture(project => {
    project.stage = 'post';
    project.advances = arr(project.advances).filter(move => !['direction-review', 'accepted'].includes(String(obj(move).stage)));
    project.signoffs = arr(project.signoffs).filter(signoff => obj(signoff).stage !== 'direction-review');
    delete obj(project.current).direction;
  }, 'example-current/project.json');
  const bytes = readFileSync(join(dir, 'project.json'));
  const move = (kind: 'motion' | 'direction') => currentPostOutputMove(dir, JSON.parse(bytes.toString()), kind, now);
  return { dir, bytes, move };
}

for (const path of ['motion.next', 'motion.next/frames.json', 'direction.next']) {
  test('#1729 post refuses linked ' + path, () => {
    const { dir, move } = post();
    rmSync(join(dir, 'specs/motion/loop-seam.json'), { force: true });
    if (path.endsWith('frames.json')) mkdirSync(join(dir, 'outputs/motion.next'));
    symlinkSync(path.endsWith('frames.json') ? join(dir, 'outputs/motion/frames.json') : tempDir(), join(dir, 'outputs', path));
    const next = move(path.startsWith('motion') ? 'motion' : 'direction');
    expect(next?.command).toBeNull();
    expect(next?.act).toContain('RECORD_FROM_INVALID');
  });
}

test('#1729 compose withholds redirection through a linked seams request', () => {
  const { dir, bytes, move } = post();
  const request = join(dir, 'outputs/direction.next.motion-seams-request.json');
  const outside = join(tempDir(), 'outside');
  writeFileSync(outside, 'preserve');
  writeFileSync(request, '{}');
  expect(move('direction')?.command).toContain('rig-parts compose');
  rmSync(request);
  symlinkSync(outside, request);
  const next = move('direction');
  expect(next?.command).toBeNull();
  expect(next?.act).toContain('DIRECTION_MOTION_SEAMS_BINDING');
  expect(readFileSync(outside, 'utf8')).toBe('preserve');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

for (const [name, value] of [['NaN', NaN], ['infinity', Infinity], ['sparse', Array(1)]] as const) {
  test('#1729 check refuses lossy candidate ' + name, () => {
    const dir = fixture(() => {}, 'example-current/project.json');
    const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
    expect(checkProject(dir, project, { now, readOnly: true }).ok).toBe(true);
    if (Array.isArray(value)) project.plan.steps.length++;
    else project.name = value;
    const report = checkProject(dir, project, { now, readOnly: true });
    expect(report.refusals).toContainEqual(badProject);
  });
}

test('#1729 check refuses JSON number overflow', () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'project.json'), '{"extra":1e999,' + template.toString().slice(1));
  expect(check(dir).refusals).toContainEqual(badProject);
});

const invalidPath = Buffer.concat([Buffer.from('"path":"'), Buffer.from([255]), Buffer.from('",')]);
for (const [name, prefix] of [
  ['escaped path', Buffer.from('"p\\u0061th":"wrong",')],
  ['invalid UTF-8', Buffer.from([255])],
] as const) {
  test('#1729 compose rejects staged ' + name, () => {
    const { dir, move } = post();
    const staged = join(dir, 'outputs/direction.next');
    cpSync(join(dir, 'outputs/direction'), staged, { recursive: true });
    expect(move('direction')?.command).toContain('rig-create record direction');
    const file = join(staged, 'compose-run.json');
    const bytes = readFileSync(file);
    const index = bytes.indexOf('"path":');
    expect(index).toBeGreaterThan(0);
    const offset = name === 'escaped path' ? index : bytes.indexOf('specs/direction/');
    expect(offset).toBeGreaterThan(0);
    const bad = Buffer.concat([bytes.subarray(0, offset), prefix, bytes.subarray(offset)]);
    writeFileSync(file, bad);
    const next = move('direction');
    expect(next?.command).toBeNull();
    expect(next?.act).toContain('DIRECTION_COMPOSE_RUN');
  });
}

for (const [name, prefix] of [
  ['escaped duplicate', Buffer.from('"version\\u0048ash":"wrong",')],
  ['invalid UTF-8', invalidPath],
  ['malformed JSON', Buffer.from('"bad":,')],
] as const) {
  for (const kind of ['pending', 'acknowledged']) {
    test('#1729 ' + kind + ' refuses ' + name, () => {
      const { root, file, entry, ack } = receipt();
      const path = kind === 'pending' ? file : ack;
      const read = () => kind === 'pending' ? pendingPublications(root) : readAcknowledgedPublication(root, 'job', 'pub');
      writePrivateJson(path, kind === 'pending' ? entry : { schema: 'rig-create/job-acknowledged@1',
        jobId: 'job', publicationId: 'pub', generation: 1, requestId: digest, versionHash: digest, result });
      expect(read()).toBeTruthy();
      const bad = Buffer.concat([Buffer.from('{'), prefix, readFileSync(path).subarray(1)]);
      writeFileSync(path, bad);
      expect(read).toThrow(badReceipt);
      expect(readFileSync(path)).toEqual(bad);
    });
  }
}

test('#1729 pending rejects a nonnumeric generation', () => {
  const { root, file, entry } = receipt();
  writePrivateJson(file, { ...entry, generation: [1] });
  expect(() => pendingPublications(root)).toThrow(badReceipt);
});

test('#1729 outbox exposes a dangling directory instead of hiding pending work', () => {
  const { root } = receipt();
  expect(pendingPublications(root)).toEqual([]);
  mkdirSync(jobPrivateRoot(root), { mode: 0o700 });
  symlinkSync('missing', join(jobPrivateRoot(root), 'outbox'));
  expect(pendingPublicationHoles(root, true).map(h => h.code)).toEqual(['JOB_OUTBOX_INVALID']);
  expect(() => pendingPublications(root)).toThrow(expect.objectContaining({ code: 'JOB_PRIVATE_STORAGE_INVALID' }));
});

for (const name of ['link', 'duplicate', 'invalid UTF-8']) {
  test('#1729 enqueue refuses project ' + name, () => {
    const { root } = receipt();
    const binding = { jobId: 'job', identity: { root } } as WriterBinding;
    const file = join(root, 'project.json');
    const bytes = Buffer.from('{"owner":{"language":"en"}}');
    if (name === 'link') {
      const outside = join(tempDir(), 'project.json');
      writeFileSync(outside, bytes);
      symlinkSync(outside, file);
    } else {
      const prefix = name === 'duplicate' ? Buffer.from('"owner":null,') : invalidPath;
      writeFileSync(file, Buffer.concat([Buffer.from('{'), prefix, bytes.subarray(1)]));
    }
    expect(() => enqueuePublication(root, binding, { kind: 'plan' }, undefined, undefined,
      { privateIgnoresChecked: true })).toThrow(badProject);
    expect(existsSync(jobPrivateRoot(root))).toBe(false);
  });
}

for (const name of ['link', 'escape', 'duplicate', 'invalid UTF-8']) {
  test('#1729 post does not trust direction ' + name, () => {
    const root = tempDir();
    const dir = join(root, 'project');
    mkdirSync(dir);
    const file = join(dir, 'direction.json');
    const bytes = Buffer.from('{"schema":"rig-create/direction@3"}');
    const composed = (path: string) => composedPost(dir, { versions: [{ kind: 'post', n: 1,
      at: new Date(now).toISOString(), provenance: { direction: { path } } }] });
    writeFileSync(file, bytes);
    expect(composed('direction.json')).toBe(true);
    rmSync(file);
    writeFileSync(join(root, 'outside'), bytes);
    if (name === 'link') symlinkSync('../outside', file);
    if (name === 'duplicate' || name === 'invalid UTF-8') {
      const prefix = name === 'duplicate' ? Buffer.from('"sch\\u0065ma":"wrong",') : invalidPath;
      writeFileSync(file, Buffer.concat([Buffer.from('{'), prefix, bytes.subarray(1)]));
    }
    expect(composed(name === 'escape' ? '../outside' : 'direction.json')).toBe(false);
  });
}

test('#1729 check reports own-key stage values without string coercion', () => {
  const project = JSON.parse(template.toString());
  project.stage_values = [JSON.parse('{"__proto__":null,"constructor":"parts","toString":null}')];
  const read = () => checkProject(tempDir(), project, { now, readOnly: true });
  expect(read).not.toThrow();
  expect(read().warnings.map(w => w.code)).toContain('STAGE_VALUES_STALE');
});

for (const [name, output] of [['singleton', ['parts']], ['shadow', 'constructor']] as const) {
  test('#1729 publication refuses ' + name + ' current output', () => {
    const bytes = Buffer.from('{"current":{"parts":{"files":[{}]},"constructor":{"files":[{}]}}}');
    const selector = { kind: 'current', record: digest, output: 'parts' } as const;
    expect(publicationVersionHash(bytes, { path: 'review.json', selector })).toBe(jobHash('["parts",[{}]]'));
    const invalid = { ...selector, output } as unknown as typeof selector;
    expect(() => publicationVersionHash(bytes, { path: 'review.json', selector: invalid }))
      .toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  });
}

test('#1729 enqueue validates a reused receipt before returning it', () => {
  const { root } = receipt();
  const binding = { jobId: 'job', identity: { root } } as WriterBinding;
  writeFileSync(join(root, 'project.json'), '{"owner":{"language":"en"}}');
  const enqueue = () => enqueuePublication(root, binding, { kind: 'plan' }, undefined, undefined, { privateIgnoresChecked: true });
  const pending = enqueue();
  const path = join(jobPrivateRoot(root), 'outbox', pending.id + '.json');
  writePrivateJson(path, { ...pending, recordHash: [pending.recordHash] });
  const before = readFileSync(path);
  expect(enqueue).toThrow(badReceipt);
  expect(readFileSync(path)).toEqual(before);
});

for (const name of ['subjects', 'sets', 'draft digest']) {
  test('#1729 acknowledgment refuses invalid ' + name + ' before writing', () => {
    const { ack, entry } = receipt();
    const pending = entry as PendingPublication;
    if (name === 'sets') pending.result = { kind: 'option-set', questionId: 'bones', setId: 'one' };
    const subjects = name === 'subjects' ? Array(1) : undefined;
    const source = name === 'draft digest' ? { ...hashes, sourceHash: [digest] as unknown as string } : undefined;
    const evidence = name === 'sets' ? { interview: { sets: Array(1) } } : {};
    expect(() => acknowledgePublication(pending, 'pub', 1, digest, subjects, source, undefined, evidence)).toThrow(badReceipt);
    expect(existsSync(ack)).toBe(false);
  });
}
