import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from '../src/check.ts';
import { currentPartsRun, plannedRigPhysicsFinding, rigBuildWrapperPngCoverage } from '../src/current-coverage.ts';
import { outputSetHash, sha256 } from '../src/current.ts';
import { checkFixLedger, FIX_LEDGER_REPORT_SPEC, ledgerCommand, recordCurrentPartsLedger } from '../src/fix-ledger.ts';
import {
  CURRENT_LIVE_MANIFEST, draftPublishedContext, inspectCurrentPublication, loadedPartsIdentity, prepareDraftManifest,
  prepareLiveManifest, publicationFile, readPublished, readRecordPublished, recordOptionSets, writeCurrentManifest,
} from '../src/job-publication.ts';
import type { JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { example } from './fix-ledger-fixture.ts';
import { tempDir } from './helpers.ts';
import { registerCleanup, setup } from './helpers/job-publication.ts';
import { bindReport, read, reportWithCount, unavailable } from './planned-rig-physics-fixture.ts';
import { pending, rejectsUnchanged, request } from './record-publication-fixture.ts';

registerCleanup();

const shadow = '"__proto__":{"result":"fail"},"constructor":false,"toString":null,';
const badPath = (text: string) => Buffer.concat([Buffer.from('{"path":"'), Buffer.from([0xff]), Buffer.from('",' + text.slice(1))]);
const invalidPublication = expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' });

function numbered() {
  const { root, project } = setup();
  const result = { path: prepareLiveManifest(root, project, 1), selector: { kind: 'rig', version: 1 } as const };
  const publish = (bytes: string) => {
    writeFileSync(join(root, 'project.json'), bytes);
    return readPublished({ root, record: { path: 'project.json', sha256: sha256(bytes) }, result });
  };
  return { project, publish };
}

test('numbered publication rejects a shadowed versions list in the exact sealed bytes', async () => {
  const { project, publish } = numbered();
  const text = JSON.stringify(project);
  expect((await publish(text)).files.length).toBeGreaterThan(0);
  await expect(publish('{"versi\\u006fns":[],' + text.slice(1))).rejects.toMatchObject({ code: 'JOB_PUBLICATION_INVALID' });
});

test('numbered publication cannot silently select the first of two matching versions', async () => {
  const { project, publish } = numbered();
  const versions = arr(project.versions);
  versions.push({ ...obj(versions[0]), review_package: null });
  await expect(publish(JSON.stringify(project))).rejects.toMatchObject({ code: 'JOB_PUBLICATION_INVALID' });
});

test('numbered publication cannot fall back to a default path for a non-string source', async () => {
  const { project, publish } = numbered();
  obj(obj(arr(project.versions)[0]).review_package).from = ['wrong'];
  await expect(publish(JSON.stringify(project))).rejects.toMatchObject({ code: 'JOB_PUBLICATION_INVALID' });
});

test('record inventory rejects an escaped duplicate stage before sealing', () => {
  const { root } = pending();
  const file = join(root, 'project.json');
  const text = readFileSync(file, 'utf8');
  expect(readRecordPublished(request(root), TEST_NOW).files.length).toBeGreaterThan(0);
  writeFileSync(file, '{"st\\u0061ge":"accepted",' + text.slice(1));
  rejectsUnchanged(request(root));
});

test('an option batch must be dense and lead with the primary selection', () => {
  const first = { questionId: 'reference', setId: 'one' };
  const second = { questionId: 'rig_type', setId: 'two' };
  const select = (sets: typeof first[]) => recordOptionSets({ kind: 'option-set', ...first, sets });
  expect(select([first, second])).toEqual([first, second]);
  const sparse = [first];
  sparse.length = 2;
  for (const sets of [sparse, [], [first], [second, first], Array(65).fill(first)]) {
    expect(() => select(sets)).toThrow(expect.objectContaining({ code: 'JOB_RECORD_SUBJECT_INVALID' }));
  }
});

function install() {
  const root = tempDir();
  const dir = join(root, 'node_modules/@rig-c/parts');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src/config.ts'), '');
  writeFileSync(join(dir, 'package.json'), '{"version":"1.0.0"}');
  const identity = () => loadedPartsIdentity(root, 'project');
  return { root, identity };
}

const badLock = expect.objectContaining({ code: 'JOB_RECORD_PARTS_LOCK_MISSING' });

test('an npm install cannot attest two different integrities under the same key', () => {
  const { root, identity } = install();
  const path = join(root, 'package-lock.json');
  const lock = '{"lockfileVersion":3,"packages":{"node_modules/@rig-c/parts":{"version":"1.0.0","integrity":"sha512-YQ=="}}}';
  writeFileSync(path, lock);
  expect(identity().integrity).toBe('sha512-YQ==');
  writeFileSync(path, lock.replace('"integrity":', '"integrity":"sha512-Yg==","integrity":'));
  expect(identity).toThrow(badLock);
});

test('a Bun lock accepts comments but rejects a repeated package key', () => {
  const { root, identity } = install();
  const path = join(root, 'bun.lock');
  const lock = '{// installed\n"packages":{"@rig-c/parts":["@rig-c/parts@1.0.0","https://example.org",{},"sha512-YQ=="],},}';
  writeFileSync(path, lock);
  expect(identity().integrity).toBe('sha512-YQ==');
  writeFileSync(path, lock.replace('"packages":{', '"packages":{"@rig-c/parts":[],'));
  expect(identity).toThrow(badLock);
});

function retainedDraft() {
  const root = join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict');
  const project = read(root);
  const draft = obj(arr(project.drafts)[0]);
  const publish = () => draftPublishedContext(root, project, 'chain');
  expect(publish().partIds.length).toBeGreaterThan(0);
  return { draft, publish, project, root };
}

test('draft publication rejects a singleton array in a sealed path', () => {
  const { draft, publish } = retainedDraft();
  const config = obj(draft.config);
  config.path = [config.path];
  expect(publish).toThrow(invalidPublication);
});

test('draft publication rejects a sparse file inventory by code', () => {
  const { draft, publish } = retainedDraft();
  delete arr(draft.files)[0];
  expect(publish).toThrow(invalidPublication);
});

test('draft publication cannot read an unbound parts manifest', () => {
  const { draft, publish } = retainedDraft();
  const parts = obj(draft.parts);
  parts.files = arr(parts.files).filter(file => obj(file).path !== String(parts.path) + '/parts.json');
  expect(publish).toThrow(invalidPublication);
});

test('draft publication rejects a coerced plan step id', () => {
  const { project, publish } = retainedDraft();
  const step = obj(arr(obj(project.plan).steps)[0]);
  step.id = [step.id];
  expect(publish).toThrow(invalidPublication);
});

test('a dangling draft manifest link is refused before writing', () => {
  const { root, project } = retainedDraft();
  const dir = tempDir();
  cpSync(root, dir, { recursive: true, filter: path => !path.endsWith('/review-draft-chain.json') });
  const path = join(dir, 'review-draft-chain.json');
  symlinkSync('missing', path);
  expect(() => prepareDraftManifest(dir, project, 'chain')).toThrow(invalidPublication);
  expect(readlinkSync(path)).toBe('missing');
});

function direction() {
  const root = fixture(undefined, 'example-current/project.json');
  const project = read(root);
  const path = 'specs/direction/direction.json';
  const binding = arr(obj(obj(project.current).direction).built_from).map(obj).find(row => row.path === path)!;
  const publish = (bytes: string | Buffer) => {
    writeFileSync(join(root, path), bytes);
    binding.sha256 = sha256(bytes);
    return inspectCurrentPublication(root, project, 'direction', sha256(JSON.stringify(project)));
  };
  const text = JSON.stringify(read(root, path));
  expect(publish(text).closureFiles).toContainEqual({ path, sha256: sha256(text) });
  return { text, publish, project, root, path };
}

test('current publication cannot replace a dangling live manifest link', () => {
  const { root, publish, text } = direction();
  const context = publish(text);
  const target = join(root, CURRENT_LIVE_MANIFEST);
  symlinkSync('missing', target);
  expect(() => writeCurrentManifest(root, context)).toThrow(invalidPublication);
  expect(readlinkSync(target)).toBe('missing');
});

test('current publication rejects a model page missing from the sealed inventory', () => {
  const { project, publish, text } = direction();
  const node = obj(obj(project.current).direction);
  const files = arr(node.files).map(obj).filter(row => row.path !== 'outputs/direction/check/build/skeleton.png');
  node.files = files;
  node.files_sha256 = outputSetHash(files.map(row => ({ path: String(row.path), sha256: String(row.sha256) })));
  expect(() => publish(text)).toThrow(invalidPublication);
});

test('current publication cannot select the first of conflicting direction bindings', () => {
  const { project, path, publish, text } = direction();
  arr(obj(obj(project.current).direction).built_from).push({ path, sha256: '0'.repeat(64) });
  expect(() => publish(text)).toThrow(invalidPublication);
});

test('current publication cannot bypass its byte limit with an invalid size', () => {
  const { root, project } = direction();
  const inspect = (bytes: number) => inspectCurrentPublication(root, project, 'direction', sha256(JSON.stringify(project)), [], bytes);
  expect(inspect(100).closureFiles.length).toBeGreaterThan(0);
  for (const bytes of [NaN, -1, Infinity, 0.5]) expect(() => inspect(bytes)).toThrow(invalidPublication);
});

test('current publication rejects a duplicate take duration', () => {
  const { text, publish } = direction();
  expect(() => publish(text.replace('"duration":', '"duration":0,"duration":'))).toThrow(invalidPublication);
});

test('current publication rejects invalid UTF-8 in a bound path', () => {
  const { text, publish } = direction();
  expect(() => publish(badPath(text))).toThrow(invalidPublication);
});

test('current publication requires a finite numeric duration', () => {
  const { text, publish } = direction();
  for (const token of ['NaN', 'Infinity', '1e400', '[4]', '"4"']) {
    expect(() => publish(text.replace(/"duration":[0-9.]+/, '"duration":' + token))).toThrow(invalidPublication);
  }
});

test('publication and ledger reject an escaping directory link even with matching bytes', () => {
  const root = tempDir();
  const outside = tempDir();
  writeFileSync(join(outside, 'report.json'), report);
  symlinkSync(outside, join(root, 'link'), 'dir');
  expect(() => publicationFile(root, 'link/report.json')).toThrow(invalidPublication);
  expect(() => recordCurrentPartsLedger(root, {}, parts(), 'link/report.json', TEST_NOW)).toThrow(invalidLedger);
});

test('coverage cannot use an ambiguous or lossy assemble receipt', () => {
  const root = fixture(undefined, 'example-current/project.json');
  const path = 'outputs/parts/run.json';
  const file = join(root, path);
  const text = readFileSync(file, 'utf8');
  const run = (bytes: string | Buffer) => {
    writeFileSync(file, bytes);
    return currentPartsRun(root, { run: { path, sha256: sha256(bytes) } });
  };
  expect(run(text)?.record.command).toBe('assemble');
  expect(run('{"comm\\u0061nd":"rig",' + text.slice(1))).toBeUndefined();
  const source = '../../inputs/painting.png';
  const [before, after] = text.split(source);
  expect(after).toBeDefined();
  expect(run(Buffer.concat([Buffer.from(before), Buffer.from([0xff]), Buffer.from(after)]))).toBeUndefined();
});

test('packed physics cannot attest an unsafe integer count', () => {
  const dir = fixture(undefined, 'example-current/project.json');
  const finding = (count: number) => {
    bindReport(dir, reportWithCount(dir, count));
    return plannedRigPhysicsFinding(dir, read(dir), { record: { physics_required: true } }, true);
  };
  expect(finding(1)).toBeUndefined();
  expect(finding(Number.MAX_SAFE_INTEGER + 1)?.code).toBe(unavailable);
});

function wrapper(input: JsonObject) {
  return rigBuildWrapperPngCoverage({ spec: 'rig-run/3', command: 'build', inputs: [input] },
    'outputs/rig/build-run.json', new Date(TEST_NOW).toISOString());
}

test('wrapper evidence requires literal roles and paths', () => {
  expect(wrapper({ role: 'full', path: 'layers.json' })?.finding.code).toBe('RIG_BUILD_WRAPPER_PNGS_UNBOUND');
  expect(wrapper({ role: ['full'], path: 'layers.json' })).toBeUndefined();
  expect(wrapper({ role: 'full', path: ['layers.json'] })).toBeUndefined();
});

test('a shadowed wrapper path cannot throw during classification', () => {
  expect(wrapper({ role: 'full', path: { toString: null } })).toBeUndefined();
});

const manifest = 'a'.repeat(64);
const report = JSON.stringify({ schema: FIX_LEDGER_REPORT_SPEC, build: { manifest_sha256: manifest },
  script_sha256: 'b'.repeat(64), rows: [{ id: 'constructor', result: 'pass' }, { id: 'toString', result: 'pass' }] });
const parts = (): JsonObject => ({ files: [{ path: 'outputs/parts/rig/parts.json', sha256: manifest }] });
const invalidLedger = expect.objectContaining({ code: 'CURRENT_PARTS_LEDGER_REPORT_INVALID' });

function checkLedger(bytes: string | Buffer, ids: string[] = []) {
  const root = tempDir();
  const path = 'report.json';
  writeFileSync(join(root, path), bytes);
  const binding = { path, sha256: sha256(bytes), spec: FIX_LEDGER_REPORT_SPEC };
  const node = { ...parts(), ledger: { report: binding, replaced_passed_rows: ids } };
  const refusals: Finding[] = [];
  checkFixLedger(root, { current: { parts: node } }, refusals, [], TEST_NOW);
  return { root, binding, refusals };
}

test('current ledger rejects a duplicate result disguised by an escape', () => {
  const { root, refusals } = checkLedger(report.replace('"result":', '"res\\u0075lt":"fail","result":'));
  expect(refusals).toEqual([invalidLedger]);
  expect(() => recordCurrentPartsLedger(root, {}, parts(), 'report.json', TEST_NOW)).toThrow(invalidLedger);
});

test('current ledger rejects a malformed UTF-8 path even when the digest matches', () => {
  expect(checkLedger(badPath(report)).refusals).toEqual([invalidLedger]);
});

test('current ledger rejects a hole in the replaced row inventory', () => {
  expect(checkLedger(report, new Array<string>(1)).refusals).toEqual([invalidLedger]);
});

test('ledger treats shadowing keys as data and refuses a singleton array result', () => {
  const text = '{' + shadow + report.slice(1);
  const { root, refusals } = checkLedger(text, ['constructor', 'toString']);
  expect(refusals).toEqual([]);
  expect(typeof recordCurrentPartsLedger(root, {}, parts(), 'report.json', TEST_NOW)).toBe('function');
  expect(checkLedger(text.replace('"pass"', '["pass"]')).refusals).toEqual([invalidLedger]);
});

function findings(root: string, project: JsonObject) {
  const refusals: Finding[] = [];
  checkFixLedger(root, project, refusals, [], TEST_NOW);
  return refusals.map(({ code, path }) => [code, path]);
}

function draft(binding: JsonObject) {
  return { id: 'one', parts: { path: 'parts', files: [{ path: 'parts/parts.json', sha256: manifest }] },
    ledger_report: binding, fixes: [], fixes_against: null };
}

test('draft ledger rejects a link into ignored storage', () => {
  const root = tempDir();
  mkdirSync(join(root, 'node_modules'));
  writeFileSync(join(root, 'node_modules/report.json'), report);
  symlinkSync('node_modules/report.json', join(root, 'report.json'));
  const binding = { path: 'report.json', sha256: sha256(report), spec: FIX_LEDGER_REPORT_SPEC };
  expect(findings(root, { drafts: [draft(binding)] })).toEqual([['DRAFT_LEDGER_REPORT_INVALID', 'drafts[0].ledger_report']]);
});

test('a draft manifest path cannot be a singleton array', () => {
  const { root, binding } = checkLedger(report);
  const row = draft(binding);
  expect(findings(root, { drafts: [row] })).toEqual([]);
  expect(findings(root, { drafts: [{ ...row, parts: { ...row.parts, path: ['parts'] } }] }))
    .toEqual([['DRAFT_LEDGER_BUILD_MISMATCH', 'drafts[0].ledger_report']]);
});

test('draft ledger rejects an escaped duplicate build identity', () => {
  const { root, binding } = checkLedger(report.replace('"build":', '"bu\\u0069ld":null,"build":'));
  expect(findings(root, { drafts: [draft(binding)] })).toEqual([['DRAFT_LEDGER_REPORT_INVALID', 'drafts[0].ledger_report']]);
});

test('a rejected ledger candidate preserves the prior binding', () => {
  const { root } = checkLedger(report);
  const node = { files: [], ledger: { prior: true } };
  expect(() => recordCurrentPartsLedger(root, {}, node, 'report.json', TEST_NOW)).toThrow(invalidLedger);
  expect(node.ledger).toEqual({ prior: true });
});

test('ledger checks report sparse row and restart positions', () => {
  const root = tempDir();
  const restart = { at: '2025-01-01T00:00:00Z', by: 'owner', reason: 'start again',
    previous_record_sha256: manifest, dropped_additions: new Array(1) };
  const restarts = new Array<JsonObject>(2);
  restarts[1] = restart;
  expect(findings(root, { fix_ledger: new Array(1), restarts })).toEqual([
    ['RESTART_MALFORMED', 'restarts[0]'],
    ['RESTART_MALFORMED', 'restarts[1].dropped_additions[0]'],
    ['FIX_LEDGER_MALFORMED', 'fix_ledger[0]'],
  ]);
});

test('a sparse regression list cannot discharge draft debt', () => {
  const { root, binding } = checkLedger(report);
  expect(findings(root, { drafts: [{ ...draft(binding), known_regressions: new Array(1) }] }))
    .toEqual([['DRAFT_LEDGER_MALFORMED', 'drafts[0]']]);
});

test('ledger usage rejects a sparse argument vector', () => {
  const args = ['retire'];
  args.length = 2;
  expect(() => ledgerCommand(args, TEST_NOW)).toThrow(expect.objectContaining({ code: 'LEDGER_USAGE' }));
});

function retireWith(mutate: (text: string) => string | Buffer) {
  const root = example();
  const file = join(root, 'project.json');
  const reason = join(root, 'reason.txt');
  writeFileSync(reason, 'Superseded by a later build.');
  const bytes = Buffer.from(mutate(readFileSync(file, 'utf8')));
  writeFileSync(file, bytes);
  expect(() => ledgerCommand(['retire', 'T1', root, '--by', 'owner', '--reason-file', reason], TEST_NOW))
    .toThrow(expect.objectContaining({ code: 'PROJECT_JSON_INVALID' }));
  expect(readFileSync(file)).toEqual(bytes);
}

test('ledger retire cannot discard an earlier duplicate field', () => {
  retireWith(text => '{"fix_ledger":[],' + text.slice(1));
});

test('ledger retire cannot replace malformed UTF-8', () => {
  retireWith(badPath);
});

test('ledger retire cannot rewrite overflow as null', () => {
  retireWith(text => '{"measurement":[1e400],' + text.slice(1));
});
