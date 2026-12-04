import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asArray, type Finding } from '../src/check.ts';
import { Refusal, USAGE_EXIT } from '../src/refusal.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import { checkSignoffTarget, selectSignoffTarget, SIGNOFF_TARGET_SINCE } from '../src/signoff-target.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { directionFixture } from './direction-fixture.ts';
import { plantLegacyReopen, arr, fixture, obj, withdrawSignature } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { selectHistoricalSignoffTarget } from './historical-review-fixture.ts';
import { checkProject, advanceCommand, signoffCommand, testClock } from './clock.ts';
import { seedRetainedDirectionPost } from './numbered-seed.ts';

const hash = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const load = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
const save = (dir: string, p: JsonObject): void => writeFileSync(join(dir, 'project.json'), `${JSON.stringify(p, null, 2)}\n`);
afterEach(() => testClock.reset());
function setup(stage = 'rig-review'): string {
  const dir = fixture();
  writeFileSync(join(dir, 'words.txt'), 'Approve this reviewed version.\n');
  testClock.set(new Date('2026-11-20T00:00:00Z'));
  if (stage === 'direction-review') plantLegacyReopen(dir, stage, { by: 'user', wordsFile: join(dir, 'words.txt') });
  // A withdrawn approval is signed again at its own instant, so the move it authorized stays linked.
  testClock.set(new Date(stage === 'direction-review' ? '2026-11-20T00:00:01Z' : withdrawSignature(dir, stage)));
  return dir;
}
function sign(dir: string, stage: string, version?: string): JsonObject {
  const project = load(dir);
  const target = selectHistoricalSignoffTarget(dir, project, stage as 'rig-review' | 'direction-review', version, testClock.now());
  if (!target) throw Error(`Missing signoff target for ${stage}`);
  const signature: JsonObject = {
    stage,
    checkpoint: null,
    by: 'user',
    at: testClock.iso(),
    verbatim: readFileSync(join(dir, 'words.txt'), 'utf8'),
    target,
  };
  const answerHashes = selectAnswerHashes(dir, project, signature);
  if (answerHashes !== undefined) signature.answer_hashes = answerHashes;
  project.signoffs = [...asArray(project.signoffs), signature];
  save(dir, project);
  if (stage === 'direction-review' && load(dir).stage === stage) {
    advanceCommand(['accepted', dir]);
  }
  return signature;
}
function refused(dir: string, stage: string, version?: string, code = 'SIGNOFF_TARGET_STALE'): void {
  const before = readFileSync(join(dir, 'project.json'));
  try { sign(dir, stage, version); throw Error('writer unexpectedly accepted'); }
  catch (error) { expect(error).toBeInstanceOf(Refusal); expect((error as Refusal).code).toBe(code); }
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
}

const currentStages = [['rig', 'rig-review'], ['direction', 'direction-review']] as const;

function currentFixture(kind: 'rig' | 'direction', dir = tempDir()) {
  const root = `outputs/${kind}`;
  mkdirSync(join(dir, root), { recursive: true });
  const product = 'synthetic reviewed output';
  const productPath = `${root}/product.txt`;
  const runPath = `${root}/run.json`;
  writeFileSync(join(dir, productPath), product);
  writeFileSync(join(dir, runPath), '{}');
  const report = { path: productPath, sha256: hash(product) };
  const run = { path: runPath, sha256: hash('{}') };
  const files = [{ ...report, bytes: product.length }, { ...run, bytes: 2 }];
  const filesHash = hash(JSON.stringify([[report.path, report.sha256]]));
  const node: JsonObject = { run, report, files, files_sha256: filesHash, built_from: [], built_with: { z: '2', a: '1' },
    built_by: 'synthetic-builder', at: '2026-11-26T00:00:00.000Z', audit: { z: 2, a: 1 },
    ...(kind === 'rig' ? { rebuild: { recorded: false, note: 'synthetic rig' } } : {}) };
  const project: JsonObject = { current: { [kind]: node } };
  const recordHash = hash(JSON.stringify({
    at: node.at, audit: { a: 1, z: 2 }, built_by: 'synthetic-builder', built_from: [], built_with: { a: '1', z: '2' },
    files: files.map(({ bytes, path, sha256 }) => ({ bytes, path, sha256 })), files_sha256: filesHash,
    ...(kind === 'rig' ? { rebuild: { note: 'synthetic rig', recorded: false } } : {}), report, run,
  }));
  return { dir, project, node, root, productPath, target: { subject: `current.${kind}`, record_sha256: recordHash, files_sha256: filesHash } };
}

function targetFindings(dir: string, project: JsonObject, signature: JsonObject) {
  const refusals: Finding[] = [];
  const warnings: Finding[] = [];
  checkSignoffTarget(dir, project, signature, 'signoffs[0]', refusals, warnings);
  return { refusals, warnings };
}

test.each(currentStages)('%s target round trips with a canonical digest of the whole record', (kind, stage) => {
  const { dir, project, node, target } = currentFixture(kind);
  expect(selectSignoffTarget(dir, project, stage)).toEqual(target);
  const reordered = Object.fromEntries(Object.entries(node).reverse());
  obj(project.current)[kind] = { ...reordered, audit: { a: 1, z: 2 } };
  expect(targetFindings(dir, project, { stage, target, at: SIGNOFF_TARGET_SINCE })).toEqual({ refusals: [], warnings: [] });
});

test.each(currentStages)('%s target catches independent record, signed-files and disk drift', (kind, stage) => {
  const { dir, project, node, root, productPath, target } = currentFixture(kind);
  const signature = { stage, target, at: SIGNOFF_TARGET_SINCE };
  node.audit = { z: 3, a: 1 };
  const changed = selectSignoffTarget(dir, project, stage);
  expect(changed?.files_sha256).toBe(target.files_sha256);
  expect(changed?.record_sha256).not.toBe(target.record_sha256);
  expect(targetFindings(dir, project, signature).refusals.map(f => f.code)).toEqual(['SIGNOFF_TARGET_STALE']);
  node.audit = { z: 2, a: 1 };
  const wrongFiles = { ...target, files_sha256: '0'.repeat(64) };
  expect(targetFindings(dir, project, { ...signature, target: wrongFiles }).refusals.map(f => f.code)).toEqual(['SIGNOFF_TARGET_STALE']);
  writeFileSync(join(dir, productPath), 'different bytes on disk');
  const drift = `${root} output set drifted (changed recorded files ["${productPath}"])`;
  expect(() => selectSignoffTarget(dir, project, stage)).toThrow(expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE', message: expect.stringContaining(drift),
  }));
  const { refusals } = targetFindings(dir, project, signature);
  expect(refusals).toEqual([expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE', path: 'signoffs[0].target',
    message: expect.stringContaining(`signoffs[0].target: ${drift}. Copy the original outputs/`),
  })]);
});

test('signed output drift names missing and extra products in path order and ignores run records', () => {
  const { dir, project, root, productPath, target } = currentFixture('rig');
  const signature = { stage: 'rig-review', target, at: SIGNOFF_TARGET_SINCE };
  writeFileSync(join(dir, root, 'run.json'), 'changed run receipt');
  writeFileSync(join(dir, root, 'check-run.json'), 'new run receipt');
  expect(selectSignoffTarget(dir, project, signature.stage)).toEqual(target);
  expect(targetFindings(dir, project, signature)).toEqual({ refusals: [], warnings: [] });

  rmSync(join(dir, productPath));
  writeFileSync(join(dir, root, 'z.txt'), 'extra z');
  writeFileSync(join(dir, root, 'a.txt'), 'extra a');
  const drift = `${root} output set drifted (missing recorded files ["${productPath}"], extra files ["${root}/a.txt", "${root}/z.txt"])`;
  expect(targetFindings(dir, project, signature).refusals).toEqual([expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE', path: 'signoffs[0].target',
    message: expect.stringContaining(drift),
  })]);
});

test.each(currentStages)('%s target refuses malformed or missing bindings with the current remedy and legacy dates', (kind, stage) => {
  const { dir, project, target } = currentFixture(kind);
  const variants: [Json | undefined, string][] = [
    [undefined, 'MISSING'], [null, 'MISSING'], [{}, 'STALE'],
    [{ ...target, subject: kind === 'rig' ? 'current.direction' : 'current.rig' }, 'STALE'],
    [{ record_sha256: target.record_sha256, files_sha256: target.files_sha256 }, 'STALE'],
    [{ ...target, record_sha256: '0' }, 'STALE'], [{ ...target, version: 2 }, 'STALE'],
  ];
  for (const [value, code] of variants) {
    const signature = { stage, ...(value === undefined ? {} : { target: value }) };
    const finding = { path: 'signoffs[0].target', message: expect.stringContaining(`rig-create record ${kind}`) };
    expect(targetFindings(dir, project, { ...signature, at: SIGNOFF_TARGET_SINCE })).toEqual({
      refusals: [expect.objectContaining({ ...finding, code: `SIGNOFF_TARGET_${code}` })], warnings: [],
    });
    expect(targetFindings(dir, project, { ...signature, at: '2026-11-05T23:59:59.999Z' })).toEqual({
      refusals: [], warnings: [expect.objectContaining({ ...finding, code: `SIGNOFF_TARGET_${code}_LEGACY` })],
    });
  }
  expect(targetFindings(dir, {}, { stage, target, at: SIGNOFF_TARGET_SINCE }).refusals).toEqual([
    expect.objectContaining({ code: 'SIGNOFF_TARGET_STALE', message: expect.stringContaining(`rig-create record ${kind}`) }),
  ]);
});

test.each(currentStages)('%s selects current in a mixed record and retains numbered reads after adoption', (kind, stage) => {
  const dir = setup(stage);
  const project = load(dir);
  const historical = sign(dir, stage);
  expect(selectSignoffTarget(dir, project, stage)).toEqual(obj(historical.target));
  const { node, target } = currentFixture(kind, dir);
  const signature = { stage, target, at: SIGNOFF_TARGET_SINCE };
  const other = kind === 'rig' ? 'direction' : 'rig';
  for (const current of [null, [], { [other]: node }, { [kind]: null }, { [kind]: { ...node, files_sha256: '0'.repeat(64) } }]) {
    project.current = current;
    expect(() => selectSignoffTarget(dir, project, stage)).toThrow(expect.objectContaining({
      code: 'SIGNOFF_TARGET_STALE', message: expect.stringContaining(`rig-create record ${kind}`),
    }));
    expect(() => selectSignoffTarget(dir, project, stage, String(obj(historical.target).version)))
      .toThrow(expect.objectContaining({ code: 'SIGNOFF_OPTION_INVALID', exitCode: 2 }));
    expect(targetFindings(dir, project, signature).refusals).toEqual([
      expect.objectContaining({ code: 'SIGNOFF_TARGET_STALE', message: expect.stringContaining(`rig-create record ${kind}`) }),
    ]);
    expect(targetFindings(dir, project, historical)).toEqual({ refusals: [], warnings: [] });
  }
  project.current = { [kind]: node };
  expect(selectSignoffTarget(dir, project, stage)).toEqual(target);
  expect(() => selectSignoffTarget(dir, project, stage, String(obj(historical.target).version)))
    .toThrow(expect.objectContaining({ code: 'SIGNOFF_OPTION_INVALID', exitCode: 2 }));
  expect(targetFindings(dir, project, historical)).toEqual({ refusals: [], warnings: [] });
});

test.each([undefined, '2'])('selected rig target matches the stored signature and independently hashed inventory, version %s', version => {
  const dir = setup(); const project = load(dir);
  const signature = JSON.parse(readFileSync(join(import.meta.dir,
    'fixtures/historical-review/main/rig-review-v2-raw-verbatim.json'), 'utf8')) as JsonObject;
  const target = selectHistoricalSignoffTarget(dir, project, 'rig-review', version, testClock.now());
  const pkg = obj(obj(arr(project.versions)[1]).review_package);
  const config = obj(pkg.config);
  const independent = JSON.stringify({ config: { path: config.path, sha256: config.sha256 }, files: arr(pkg.files).map(raw => { const f = obj(raw); return { path: f.path, sha256: f.sha256 }; }) });
  expect(target).toEqual({ version: 2, verdict: 'versions[1].verdicts[0]', review_package: { path: 'versions[1].review_package', sha256: hash(independent) } });
  expect<Json | undefined>(target).toEqual(signature.target);
  expect(targetFindings(dir, project, signature)).toEqual({ refusals: [], warnings: [] });
});

test.each([undefined, '4'])('unadopted post writer binds recorded take config, version %s', version => {
  const dir = setup('direction-review'); const result = sign(dir, 'direction-review', version);
  expect(result.target).toEqual({ version: 4, verdict: 'versions[3].verdicts[0]', post_config: obj(obj(arr(load(dir).versions)[3]).provenance).config });
});

test.each([undefined, '2'])('adopted post writer binds document bytes, version %s', version => {
  const dir = join(tempDir(), 'authored'); const f = directionFixture(dir);
  seedRetainedDirectionPost(['write', '2', dir, '--file', 'evidence/input.json', '--rig', '1'], testClock.now());
  const p = f.load(); obj(arr(p.versions)[1]).verdicts = [{ review: 'direction-review', verdict: 'accepted', by: 'user', at: SIGNOFF_TARGET_SINCE, verbatim: 'Accept' }]; f.save(p);
  testClock.set(new Date(SIGNOFF_TARGET_SINCE));
  const result = sign(dir, 'direction-review', version);
  expect(obj(obj(result.target).direction)).toEqual({ path: 'evidence/direction/v2.json', sha256: hash(readFileSync(join(dir, 'evidence/direction/v2.json'))) });
});

test('ambiguous candidates, nonexistent version and unaccepted verdict refuse atomically', () => {
  const dir = setup(); const p = load(dir); const v = obj(arr(p.versions)[0]);
  v.verdicts = [...arr(v.verdicts), { review: 'rig-review', verdict: 'accepted', by: 'user' }]; save(dir, p);
  refused(dir, 'rig-review'); refused(dir, 'rig-review', '999');
  v.verdicts = []; save(dir, p); refused(dir, 'rig-review', '1');
});

test.each(['missing', 'changed'])('writer refuses %s package bytes atomically', state => {
  const dir = setup(); const path = join(dir, 'derived/review/v2/config.json');
  if (state === 'missing') rmSync(path); else writeFileSync(path, '{"distinct":"planted config drift"}\n');
  refused(dir, 'rig-review', '2');
});

test.each(['missing', 'changed'])('writer refuses %s authored document atomically', state => {
  const dir = join(tempDir(), 'authored'); const f = directionFixture(dir);
  seedRetainedDirectionPost(['write', '2', dir, '--file', 'evidence/input.json', '--rig', '1'], testClock.now());
  const p = f.load(); obj(arr(p.versions)[1]).verdicts = [{ review: 'direction-review', verdict: 'accepted' }]; f.save(p);
  const path = join(dir, 'evidence/direction/v2.json');
  if (state === 'missing') rmSync(path); else writeFileSync(path, '{"distinct":"planted direction drift"}\n');
  refused(dir, 'direction-review', '2', state === 'missing' ? 'DIRECTION_FILE' : 'DIRECTION_HASH');
});

test('reader catches distinct disk drift, record drift, bounced path and wrong version kind', () => {
  const dir = fixture(); const p = load(dir);
  const signed = arr(p.signoffs).map(obj).find(s => s.stage === 'rig-review')!;
  writeFileSync(join(dir, 'derived/review/v2/config.json'), '{"distinct":"reader disk drift"}\n');
  expect(checkProject(dir, p).refusals.map(f => f.code)).toContain('REVIEW_PACKAGE_CHANGED');
  const pkg = obj(obj(arr(p.versions)[1]).review_package);
  const changed = hash(readFileSync(join(dir, 'derived/review/v2/config.json')));
  obj(pkg.config).sha256 = changed;
  obj(arr(pkg.files).find(f => obj(f).path === 'config.json')).sha256 = changed;
  expect(checkProject(dir, p).refusals.map(f => f.code)).toContain('SIGNOFF_TARGET_STALE');
  const original = structuredClone(signed.target);
  for (const plant of ['hash', 'bounced', 'kind']) {
    signed.target = structuredClone(original); const target = obj(signed.target);
    if (plant === 'hash') obj(target.review_package).sha256 = 'f'.repeat(64);
    if (plant === 'bounced') { target.version = 1; target.verdict = 'versions[0].verdicts[0]'; }
    if (plant === 'kind') { target.version = 4; target.verdict = 'versions[3].verdicts[0]'; }
    const findings: import('../src/check.ts').Finding[] = [];
    checkSignoffTarget(dir, p, signed, 'signoffs[0]', findings, []);
    expect(findings.map(f => f.code)).toEqual(['SIGNOFF_TARGET_STALE']);
  }
});

test('missing target is refused at boundary, with exactly one warning for a legacy signature', () => {
  const signed: JsonObject = { stage: 'rig-review', at: SIGNOFF_TARGET_SINCE };
  const errors: import('../src/check.ts').Finding[] = [];
  const warnings: import('../src/check.ts').Finding[] = [];
  checkSignoffTarget('.', {}, signed, 'signoffs[0]', errors, warnings);
  expect(errors.map(f => f.code)).toEqual(['SIGNOFF_TARGET_MISSING']);
  expect(warnings).toEqual([]);
  signed.at = '2026-11-05T23:59:59.999Z';
  const legacyErrors: import('../src/check.ts').Finding[] = [];
  checkSignoffTarget('.', {}, signed, 'signoffs[0]', legacyErrors, warnings);
  expect(legacyErrors).toEqual([]);
  expect(warnings.map(f => f.code)).toEqual(['SIGNOFF_TARGET_MISSING_LEGACY']);
});

test('live target removes default candidate; after a reopen only a rig accepted since is selectable', () => {
  const dir = setup(); sign(dir, 'rig-review'); refused(dir, 'rig-review');
  testClock.set(new Date('2026-11-21T00:00:00Z'));
  plantLegacyReopen(dir, 'rig-review', { by: 'user', wordsFile: join(dir, 'words.txt') });
  testClock.set(new Date('2026-11-22T00:00:00Z'));
  // #243: the reopen made v2's acceptance history, so no live rig is accepted.
  refused(dir, 'rig-review', undefined, 'RIG_VERSION_UNACCEPTED');
  refused(dir, 'rig-review', '2', 'RIG_VERSION_UNACCEPTED');
  // A rig built and accepted after the reopen (synthetic copy of v2's retained package).
  const p = load(dir); const v2 = structuredClone(obj(arr(p.versions)[1]));
  cpSync(join(dir, 'derived/review/v2'), join(dir, 'derived/review/v5'), { recursive: true });
  arr(p.versions).push({ ...v2, n: 5, at: '2026-11-21T12:00:00.000Z', review_package: { ...obj(v2.review_package), open: "rig-review open 'derived/review/v5/out'" },
    verdicts: [{ review: 'rig-review', verdict: 'accepted', by: 'user', at: '2026-11-21T13:00:00.000Z', verbatim: 'Accept the new rig.', on_items: [] }] });
  save(dir, p);
  // The history rig is no candidate even with --version, and the live accepted one is the default.
  refused(dir, 'rig-review', '2');
  expect(obj(sign(dir, 'rig-review').target).version).toBe(5);
});

test('post config drift is stale and source locations are excluded from package content', () => {
  const dir = fixture(); const p = load(dir);
  const signatures = arr(p.signoffs).map(obj);
  const post = signatures.find(s => s.stage === 'direction-review')!;
  obj(obj(arr(p.versions)[3]).provenance).config = { path: 'evidence/changed-take.json', sha256: 'b'.repeat(64) };
  const errors: import('../src/check.ts').Finding[] = [];
  checkSignoffTarget(dir, p, post, 'signoffs[9]', errors, []);
  expect(errors.map(f => f.code)).toEqual(['SIGNOFF_TARGET_STALE']);
  expect(errors[0]!.message).toContain('post config changed since signing');
  const pkg = obj(obj(arr(p.versions)[1]).review_package);
  pkg.from = 'outputs/relocated'; pkg.open = 'relocated command';
  const rigErrors: import('../src/check.ts').Finding[] = [];
  checkSignoffTarget(dir, p, signatures.find(s => s.stage === 'rig-review')!, 'signoffs[8]', rigErrors, []);
  expect(rigErrors).toEqual([]);
});

test('candidate refusal names every version without a recency preference', () => {
  const dir = setup(); const p = load(dir);
  obj(arr(p.versions)[0]).verdicts = [{ review: 'rig-review', verdict: 'accepted', by: 'user' }]; save(dir, p);
  expect(() => sign(dir, 'rig-review')).toThrow('candidates [1, 2]');
});

test.each(['parts-review','rig-review','direction-review'])('owner chat signs only after the current accepted live verdict: %s', stage => {
  const dir=stage==='parts-review'?fixture(p=>{p.drafts=arr(p.drafts).filter(d=>obj(d).id==='example');},'example-numbered/example-project.json'):setup(stage);
  if(stage==='parts-review'){writeFileSync(join(dir,'words.txt'),'Approve this reviewed version.\n');testClock.set(new Date(withdrawSignature(dir,stage)));}
  const draft='example';
  const args=[stage,dir,'--by','user','--owner-chat',join(dir,'words.txt'),
    '--said-at',new Date(testClock.now()-1000).toISOString(),'--relayed-by','operator','--json',
    ...(stage==='parts-review'?['--draft',draft,'--structure-file','evidence/structure-example.json']:[])];
  const before=readFileSync(join(dir,'project.json'));
  expect(()=>signoffCommand(args)).toThrow(expect.objectContaining({code:'NUMBERED_WRITER_REMOVED',exitCode:USAGE_EXIT}));
  expect(readFileSync(join(dir,'project.json'))).toEqual(before);
});

test.each(['rig-review','direction-review'])('owner chat rejects changes-requested: %s', stage=>{
  const dir=setup(stage);const p=load(dir);const v=arr(p.versions).map(obj).filter(v=>v.kind===(stage==='rig-review'?'rig':'post')).at(-1)!;
  obj(arr(v.verdicts).at(-1)).verdict='changes-requested';save(dir,p);
  const before=readFileSync(join(dir,'project.json'));
  expect(()=>signoffCommand([stage,dir,'--by','user','--owner-chat',join(dir,'words.txt'),'--said-at',new Date(testClock.now()-1000).toISOString(),'--relayed-by','operator']))
    .toThrow(expect.objectContaining({code:'NUMBERED_WRITER_REMOVED',exitCode:USAGE_EXIT}));
  expect(readFileSync(join(dir,'project.json'))).toEqual(before);
});


test.each(['rig-review','direction-review'])('owner chat refuses an accepted verdict voided by a reopen: %s',stage=>{
  const dir=setup(stage);testClock.set('2026-11-20T00:01:00Z');
  plantLegacyReopen(dir, stage, { by: 'user', wordsFile: join(dir,'words.txt') });
  const before=readFileSync(join(dir,'project.json'));
  expect(()=>signoffCommand([stage,dir,'--by','user','--owner-chat',join(dir,'words.txt'),'--said-at','2026-11-20T00:00:59Z','--relayed-by','operator']))
    .toThrow(expect.objectContaining({code:'NUMBERED_WRITER_REMOVED',exitCode:USAGE_EXIT}));
  expect(readFileSync(join(dir,'project.json'))).toEqual(before);
});
