import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { outputSetHash, sha256 } from '../src/current-inventory.ts';
import { deriveContext } from '../src/next-derive-context.ts';
import { deriveLapses } from '../src/next-derive-lapses.ts';
import { NEXT_SCHEMA } from '../src/next-report.ts';
import { partsMoves } from '../src/next-derive-production.ts';
import { canonicalAssembleMove, stagedAdoptedPartsMove } from '../src/next-stale-parts.ts';
import type { JsonObject } from '../src/templates.ts';

const AT = '2026-12-01T00:00:00.000Z';
const NOW = Date.parse(AT);
const STAGE = 'outputs/parts.next';
const REPORT = `${STAGE}/check/parts-check.json`;
const RECEIPT = 'outputs/parts/run.json';
const CONFIG = 'specs/assemble.json';
const stale = { code: 'OUTPUT_STALE', path: 'current.parts', message: 'current.parts: stale, inputs changed' };
const quote = (word: string) => "'" + word.replaceAll("'", "'\\''") + "'";
const folders: string[] = [];

afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'create-parts-audit-'));
  folders.push(dir);
  const put = (path: string, data: string | Buffer) => {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), data);
    return { path, sha256: sha256(data), bytes: Buffer.byteLength(data) };
  };
  return { dir, put };
}

function assembleReceipt(config: string, source: string, full: string, manifest: string, sourcePath = '../../inputs/source.png') {
  return {
    spec: 'rig-run/1', package: { name: '@rig-c/parts', version: '2.0.0' }, command: 'assemble',
    started_at: AT, finished_at: AT,
    config: { path: '../../specs/assemble.json', sha256: config },
    inputs: [
      { role: 'source', path: sourcePath, sha256: source },
      { role: 'full', path: '../../inputs/full.psd', sha256: full },
    ],
    outputs: [{ path: 'rig/parts.json', sha256: manifest }],
  };
}

function stagedFixture() {
  const { dir, put } = fixture();
  const manifest = put(`${STAGE}/rig/parts.json`, '{}');
  const retained = put('outputs/v3/out/parts.json', '{}');
  const config = put(CONFIG, '{"assemble":{}}');
  const source = put('inputs/source.png', 'source bytes');
  const full = put('inputs/full.psd', 'full bytes');
  const run = assembleReceipt(config.sha256, source.sha256, full.sha256, manifest.sha256);
  put(`${STAGE}/run.json`, JSON.stringify(run));
  const node = {
    at: AT, built_by: 'operator', built_with: {}, adopted: { version: 3 },
    files: [retained], files_sha256: outputSetHash([retained]), built_from: [],
  };
  // The adopted record names v3 even when another numbered rig appears later.
  const project: { versions: JsonObject[] } = { versions: [{ n: 3, kind: 'rig', outputs: [retained] }, { n: 5, kind: 'rig' }] };
  const report = {
    spec: 'rig-parts-parts-check/1', stage: 'parts',
    inputs: [{ path: 'parts.json', status: 'read', sha256: manifest.sha256 }],
    parts: {}, refusals: [], reported: [], holes: [], exit_code: 0,
  };
  const move = () => stagedAdoptedPartsMove(dir, project, node, quote, NOW);
  return { dir, put, report, move, node, project };
}

test('staged recovery uses the exact adopted version and accepts a single real check input', () => {
  const { put, report, move } = stagedFixture();
  put(REPORT, JSON.stringify(report).replace('"parts":{}', '"parts":{"constructor":1,"__proto__":{"label":"own"}}'));
  expect(move()).toMatchObject({ role: 'agent', field: 'current.parts', command: expect.stringContaining('record parts') });
});

const reportMutations: [string, (report: string) => string | Buffer][] = [
  ['escaped duplicate exit code', report => report.replace('"exit_code":0', '"exit_code":1,"exit_\\u0063ode":0')],
  ['invalid UTF-8', report => {
    const [before, after] = report.split('"parts":{}');
    return Buffer.concat([Buffer.from(before! + '"parts":{"label":"'), Buffer.from([0xff]), Buffer.from('"}' + after!)]);
  }],
  ['float overflow', report => report.replace('"parts":{}', '"parts":{"width":1e400}')],
];

test.each(reportMutations)('#1739 RED rejects a green-looking staged check with %s', (_label, mutate) => {
  const { put, report, move } = stagedFixture();
  put(REPORT, mutate(JSON.stringify(report)));
  expect(move()).toMatchObject({ command: null,
    act: `PARTS_CHECK_UNREAD: ${REPORT}.path: ${REPORT} is not a JSON object; run rig-parts check-parts --parts <assembled dir> --out <project>/evidence and advance with --parts-check evidence/parts-check.json --parts <assembled dir>; a clone does not carry derived/, outputs/ or scratch/, and every later check rereads the bound report` });
});

test.each(['missing\0file', 'missing\ud800file'])('#1739 RED rejects a staged check claiming an unrepresentable path is absent (%j)', path => {
  const { put, report, move } = stagedFixture();
  put(REPORT, JSON.stringify({ ...report, inputs: [...report.inputs, { path, status: 'absent', sha256: null }] }));
  expect(move()).toMatchObject({ command: null,
    act: `PARTS_CHECK_INVALID: ${REPORT}: ${REPORT}: inputs[1].path must be a unique relative POSIX path; record the report through advance; run rig-parts check-parts --parts <assembled dir> --out <project>/evidence and advance with --parts-check evidence/parts-check.json --parts <assembled dir>; a clone does not carry derived/, outputs/ or scratch/, and every later check rereads the bound report` });
});

test('staged recovery retains the Parts check failure diagnostic', () => {
  const { put, report, move } = stagedFixture();
  put(REPORT, JSON.stringify({ ...report, exit_code: 1 }));
  expect(move()).toMatchObject({ command: null, act: expect.stringContaining(`PARTS_CHECK_FAILED: ${REPORT}: the report records exit_code 1`) });
});

test('staged recovery rejects ambiguous, nonintegral, and overflowing adopted version selectors', () => {
  const { dir, put, report, node, project } = stagedFixture();
  put(REPORT, JSON.stringify(report));
  const refused = { command: null, act: 'RECORD_ADOPT_SOURCE_INVALID: restore the exact numbered current.parts inventory before recording a producer set.' };
  expect(stagedAdoptedPartsMove(dir, { versions: [project.versions[0]!, project.versions[0]!] }, node, quote, NOW)).toMatchObject(refused);
  for (const version of [3.5, Number.MAX_SAFE_INTEGER + 1, Infinity]) {
    expect(stagedAdoptedPartsMove(dir, project, { ...node, adopted: { version } }, quote, NOW)).toMatchObject(refused);
  }
});

test('staged recovery rejects missing, corrupt and symlinked evidence', () => {
  const { dir, put, move } = stagedFixture();
  expect(move()).toMatchObject({ command: null, act: expect.stringContaining('RECORD_RUN_INVALID:') });
  put(REPORT, '[');
  expect(move()).toMatchObject({ command: null, act: expect.stringContaining('PARTS_CHECK_UNREAD:') });
  rmSync(join(dir, REPORT));
  symlinkSync(join(dir, 'inputs/source.png'), join(dir, REPORT));
  expect(move()).toMatchObject({ command: null, act: expect.stringContaining(`RECORD_RUN_INVALID: ${REPORT} is not a regular file or directory`) });
});

function canonicalFixture(configText: string, sameDigest = false) {
  const { dir, put } = fixture();
  const config = put(CONFIG, configText);
  const source = put('inputs/source.png', sameDigest ? configText : 'source bytes');
  const full = put('inputs/full.psd', 'full bytes');
  const manifest = put('outputs/parts/rig/parts.json', '{}');
  const report = put('outputs/parts/check/parts-check.json', '{}');
  const receipt = put(RECEIPT, JSON.stringify(assembleReceipt(config.sha256, source.sha256, full.sha256, manifest.sha256)));
  const files = [report, manifest, receipt];
  const node = {
    at: AT, built_by: 'operator', built_with: {}, files, files_sha256: outputSetHash(files),
    run: { path: receipt.path, sha256: receipt.sha256 }, report: { path: report.path, sha256: report.sha256 },
    built_from: [config, source, full].map(({ path, sha256 }) => ({ path, sha256 })),
  };
  const move = () => canonicalAssembleMove(dir, {}, node, stale, quote, NOW);
  return { move, node };
}

test('#1739 RED does not infer replay options from a duplicate-key assemble config', () => {
  const { move } = canonicalFixture('{"assemble":{"alternates":[{}]},"\\u0061ssemble":{}}');
  expect(move()).toMatchObject({ command: null,
    act: `current.parts: stale, inputs changed. ${RECEIPT} binds the assemble config at ${CONFIG}; restore a readable literal config there before rebuilding Parts.` });
});

test('#1739 RED disambiguates a config digest shared with a verified output-relative input', () => {
  const { move } = canonicalFixture('{"assemble":{}}', true);
  expect(move()).toMatchObject({ command: null,
    act: `current.parts: stale, inputs changed. ${RECEIPT} does not establish the effective assemble options; restore the inventory-bound Parts assembly reading and config before rebuilding.` });
});

test('canonical assembly still requires the recorded assembly reading after finding a unique config', () => {
  const { move } = canonicalFixture('{"assemble":{}}');
  expect(move()).toMatchObject({ command: null, act: expect.stringContaining('does not establish the effective assemble options') });
});

function currentPartsWork(escaped: boolean) {
  const { dir, put } = fixture();
  const file = put('outputs/parts/rig/parts.json', '{}');
  if (escaped) {
    renameSync(join(dir, 'outputs'), join(dir, 'elsewhere'));
    symlinkSync(join(dir, 'elsewhere'), join(dir, 'outputs'), 'dir');
  }
  const project: JsonObject = { stage: 'parts', current: { parts: { files_sha256: outputSetHash([file]) } } };
  const context = deriveContext(dir, project, {
    ok: true, project_dir: dir, stage: 'parts', effective_stage: 'parts',
    parts: null, derived: null, invariants: null, provenance: [], feedback: [], refusals: [], warnings: [],
  }, NOW, [], true, [], false, NEXT_SCHEMA, () => '');
  const moves: Parameters<typeof partsMoves>[1]['moves'] = [];
  const work = { moves, awaitsList: [], addAwait: () => {}, allowPostOptions: false, hasStaleApprovalStep: () => false };
  const lapses = deriveLapses(context, work);
  partsMoves(context, work, lapses);
  return moves;
}

test('#1739 RED Parts derivation does not offer a fresh check from behind an outputs ancestor symlink', () => {
  expect(currentPartsWork(true).find(move => move.field === 'advances[].parts_check')).toBeUndefined();
});

test('Parts derivation still offers a fresh check for the matching literal output tree', () => {
  expect(currentPartsWork(false)).toContainEqual(expect.objectContaining({
    field: 'advances[].parts_check', command: expect.stringContaining('rig-parts check-parts'),
  }));
});
