import { expect, test } from 'bun:test';
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { checkProject, type Finding } from '../src/check.ts';
import { checkCheckpointEvidence, checkpointEvidenceContext, parseCheckpointEvidence, parseCheckpointTable, readCheckpointEvidence } from '../src/checkpoint-evidence.ts';
import { checkpointEvidenceCommand, checkpointTableCommand } from '../src/checkpoint-evidence-writer.ts';
import { main } from '../src/cli.ts';
import { acquireJobLock, JOB_BINDING_FILE, jobHash, writePrivateJson } from '../src/job-outbox.ts';
import { currentJobIdentity, readRecordPublished } from '../src/job-publication.ts';
import { planCommand } from '../src/plan-writers.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { checkpointWorkspace } from './checkpoint-evidence-fixture.ts';
import { arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';

function project(root: string): JsonObject { return JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')); }
function unchanged(root: string, action: () => unknown, code: string) {
  const before = readFileSync(join(root, 'project.json'));
  expect(action).toThrow(expect.objectContaining({ code }));
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
}

/** Use the native temporary-root spelling on macOS, or an owned root alias elsewhere. */
function aliasedRoot(root: string): string {
  const native = resolve(tmpdir(), relative(realpathSync(tmpdir()), root));
  if (native !== root) return native;
  const alias = join(tempDir(), 'project-alias');
  symlinkSync(root, alias, 'dir');
  return alias;
}

test('checkpoint root aliases preserve retained checker evidence reads', () => {
  const f = checkpointWorkspace();
  const alias = aliasedRoot(f.root);
  expect(alias).not.toBe(realpathSync(alias));
  expect(checkProject(alias, undefined, { now: TEST_NOW }).refusals).toEqual([]);
  f.attach();
  unchanged(f.root, () => checkpointEvidenceCommand([alias, '--file', 'evidence/checkpoint/packets.json'], TEST_NOW),
    'CHECKPOINT_EVIDENCE_ATTACHMENT_REMOVED');
  const before = readFileSync(join(f.root, 'project.json'));
  expect(checkProject(alias, undefined, { now: TEST_NOW }).refusals).toEqual([]);
  const recorded = checkProject(alias, undefined, { now: TEST_NOW, recordReads: true });
  expect(recorded.refusals).toEqual([]);
  for (const { path, sha256 } of [...f.packet.tiles, f.packet.table]) expect(recorded.reads).toContainEqual({ path, sha256 });
  expect(readFileSync(join(f.root, 'project.json'))).toEqual(before);
});

test.each(['inside', 'outside'])('checkpoint nested %s directory symlinks refuse under a root alias', location => {
  const f = checkpointWorkspace();
  f.attach();
  const alias = aliasedRoot(f.root);
  const directory = join(f.root, 'evidence/checkpoint');
  const target = location === 'inside' ? join(f.root, 'evidence/checkpoint-real') : join(tempDir(), 'checkpoint-real');
  renameSync(directory, target);
  symlinkSync(target, directory, 'dir');
  const before = readFileSync(join(f.root, 'project.json'));
  expect(checkProject(alias, undefined, { now: TEST_NOW }).refusals.map(finding => finding.code)).toContain('CHECKPOINT_EVIDENCE_PATH_REFUSED');
  unchanged(f.root, () => f.attach(), 'CHECKPOINT_EVIDENCE_PATH_REFUSED');
  expect(readFileSync(join(f.root, 'project.json'))).toEqual(before);
});

test('checkpoint missing evidence files retain their named refusal under a root alias', () => {
  const f = checkpointWorkspace();
  f.attach();
  const alias = aliasedRoot(f.root);
  rmSync(join(f.root, f.packet.table.path));
  expect(checkProject(alias, undefined, { now: TEST_NOW }).refusals.map(finding => finding.code)).toContain('CHECKPOINT_EVIDENCE_PATH_REFUSED');
  unchanged(f.root, () => f.attach(), 'CHECKPOINT_EVIDENCE_PATH_REFUSED');
});

test('retired checkpoint writer refuses while retained evidence preserves all images, rows and exact text', () => {
  const f = checkpointWorkspace();
  expect(checkProject(f.root, undefined, { now: TEST_NOW }).refusals).toEqual([]);
  const before = readFileSync(join(f.root, 'project.json'));
  expect(readCheckpointEvidence(f.root, project(f.root))).toBeUndefined();
  expect(main(['checkpoint-evidence', f.root, '--file', 'evidence/checkpoint/packets.json'], TEST_NOW)).toBe(2);
  expect(readFileSync(join(f.root, 'project.json'))).toEqual(before);
  f.attach();
  const written = readFileSync(join(f.root, 'project.json'));
  f.attach();
  expect(readFileSync(join(f.root, 'project.json'))).toEqual(written);
  const record = project(f.root);
  expect(readCheckpointEvidence(f.root, record)).toEqual([f.packet]);
  expect(checkProject(f.root, undefined, { now: TEST_NOW }).refusals).toEqual([]);
  const context = readRecordPublished({ root: f.root, record: { path: 'project.json', sha256: jobHash(written) }, result: { kind: 'plan' }, phase: 'inventory' }, TEST_NOW);
  expect(context.checkpointEvidence).toEqual([f.packet]);
  for (const { path, sha256 } of [...f.packet.tiles, f.packet.table]) expect(context.files).toContainEqual({ path, sha256 });
  const table = parseCheckpointTable(readFileSync(join(f.root, String(obj(f.packet.table).path))));
  expect(table.columns).toEqual(Object.keys(f.rows[0]!));
  expect(table.rows).toEqual(f.rows.map(row => Object.values(row).map(value => value !== null && typeof value === 'object' ? JSON.stringify(value) : value)));
  expect(table.rows).toHaveLength(103);
  expect(table.rows.every(row => row[2] === 'FAIL')).toBe(true);
  const contextFiles: { path: string; sha256: string }[] = [];
  expect(checkpointEvidenceContext(f.root, record, contextFiles)).toEqual({ checkpointEvidence: [f.packet] });
  expect(contextFiles).toHaveLength(f.packet.tiles.length + 1);
});

test.each([1, 2])('clear removes all %s packet declarations and preserves raw assets and byte-identical replay', count => {
  const f = checkpointWorkspace();
  const second = { ...f.packet, checkpointId: 'seethrough', planStepId: 'seethrough' };
  f.attach([f.packet, second].slice(0, count));
  expect(arr(obj(project(f.root).plan).checkpoint_evidence)).toHaveLength(count);
  expect(checkpointEvidenceCommand([f.root, '--clear', '--json'], TEST_NOW)).toEqual({ stdout: 'null', exit: 0 });
  expect(Object.hasOwn(obj(project(f.root).plan), 'checkpoint_evidence')).toBe(false);
  expect(readCheckpointEvidence(f.root, project(f.root))).toBeUndefined();
  const file = join(f.root, 'project.json');
  const bytes = readFileSync(file);
  const stat = lstatSync(file);
  expect(main(['checkpoint-evidence', f.root, '--clear'], TEST_NOW)).toBe(0);
  expect(readFileSync(file)).toEqual(bytes);
  expect(lstatSync(file)).toMatchObject({ ino: stat.ino, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs });
  const context = readRecordPublished({ root: f.root, record: { path: 'project.json', sha256: jobHash(bytes) }, result: { kind: 'plan' }, phase: 'inventory' }, TEST_NOW);
  expect(Object.hasOwn(context, 'checkpointEvidence')).toBe(false);
  for (const seal of [...f.packet.tiles, f.packet.table]) expect(jobHash(readFileSync(join(f.root, seal.path)))).toBe(seal.sha256);
  expect(checkProject(f.root, undefined, { now: TEST_NOW }).refusals).toEqual([]);
});

test('clear on historical absence preserves project bytes and file identity', () => {
  const f = checkpointWorkspace();
  const file = join(f.root, 'project.json');
  const bytes = readFileSync(file);
  const stat = lstatSync(file);
  expect(checkpointEvidenceCommand([f.root, '--clear'], TEST_NOW)).toEqual({ stdout: 'checkpoint-evidence: cleared', exit: 0 });
  expect(readFileSync(file)).toEqual(bytes);
  expect(lstatSync(file)).toMatchObject({ ino: stat.ino, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs });
});

test('attach then clear permits ordinary plan revision and removal of the last attached step', () => {
  const f = checkpointWorkspace();
  f.attach([{ ...f.packet, checkpointId: 'camera', planStepId: 'camera' }]);
  unchanged(f.root, () => planCommand(['remove', 'camera', f.root, '--by', 'agent'], TEST_NOW), 'CHECKPOINT_EVIDENCE_INVALID');
  expect(checkpointEvidenceCommand([f.root, '--clear'], TEST_NOW).exit).toBe(0);
  expect(planCommand(['revise', 'camera', f.root, '--by', 'agent', '--does', 'Use the revised synthetic frame.'], TEST_NOW + 1000).exit).toBe(0);
  expect(planCommand(['remove', 'camera', f.root, '--by', 'agent'], TEST_NOW + 2000).exit).toBe(0);
  expect(arr(obj(project(f.root).plan).steps).some(step => obj(step).id === 'camera')).toBe(false);
  expect(Object.hasOwn(obj(project(f.root).plan), 'checkpoint_evidence')).toBe(false);
  expect(checkProject(f.root, undefined, { now: TEST_NOW + 2000 }).refusals).toEqual([]);
});

test('clear refuses conflicting options, held locks and an unchecked record without changing project bytes', () => {
  const f = checkpointWorkspace();
  f.attach();
  for (const flags of [['--clear', '--file', 'evidence/checkpoint/packets.json'], ['--file=missing.json', '--clear']]) {
    unchanged(f.root, () => checkpointEvidenceCommand([f.root, ...flags], TEST_NOW), 'CHECKPOINT_EVIDENCE_ATTACHMENT_REMOVED');
  }
  for (const flags of [['--clear', '--clear'], ['--clear=true'], ['--clear', '--rows', 'pairFrames'], []]) {
    unchanged(f.root, () => checkpointEvidenceCommand([f.root, ...flags], TEST_NOW), 'CHECKPOINT_EVIDENCE_USAGE');
  }
  unchanged(f.root, () => checkpointTableCommand([f.root, '--clear']), 'CHECKPOINT_EVIDENCE_USAGE');
  const attachmentLock = join(f.root, '.checkpoint-evidence.lock');
  writeFileSync(attachmentLock, 'synthetic held lock');
  try { unchanged(f.root, () => checkpointEvidenceCommand([f.root, '--clear'], TEST_NOW), 'CHECKPOINT_EVIDENCE_WRITE_CONFLICT'); }
  finally { rmSync(attachmentLock); }
  const identity = currentJobIdentity({ root: f.root, stateDir: tempDir(), fingerprint: 'synthetic-clear', reviewer: { id: 'synthetic-owner', role: 'owner' } }, f.root);
  writePrivateJson(join(f.root, JOB_BINDING_FILE), { schema: 'rig-create/job-binding@1', identity,
    jobId: 'synthetic-clear-job', origin: 'http://127.0.0.1:43124', fetchCapability: 'synthetic-clear-grant' }, true);
  const release = acquireJobLock(f.root)!;
  try { unchanged(f.root, () => checkpointEvidenceCommand([f.root, '--clear'], TEST_NOW), 'JOB_WRITE_BUSY'); }
  finally { release(); }
  const record = project(f.root);
  record.stage = 'unknown-stage';
  writeFileSync(join(f.root, 'project.json'), JSON.stringify(record, null, 2) + '\n');
  unchanged(f.root, () => checkpointEvidenceCommand([f.root, '--clear'], TEST_NOW), 'STAGE_UNKNOWN');
});

test('closed packet grammar rejects aliases, missing and unknown keys, empty and duplicate identities without writing', () => {
  const f = checkpointWorkspace();
  for (const raw of [null, [], [f.packet, f.packet], [{ ...f.packet, planStepId: 'missing' }], [{ ...f.packet, checkpointId: 'alias' }],
    [{ ...f.packet, routesText: '' }], [{ ...f.packet, recommendationText: 'x'.repeat(4097) }], [{ ...f.packet, extra: true }],
    [{ ...f.packet, tiles: [arr(f.packet.tiles)[0], arr(f.packet.tiles)[0]] }], [{ ...f.packet, table: { ...obj(f.packet.table), rows: [] } }]]) {
    unchanged(f.root, () => f.attach(raw), 'CHECKPOINT_EVIDENCE_INVALID');
  }
  for (const key of Object.keys(f.packet)) {
    const copy: JsonObject = { ...f.packet }; delete copy[key];
    unchanged(f.root, () => f.attach([copy]), 'CHECKPOINT_EVIDENCE_INVALID');
  }
  const reordered = Object.fromEntries(Object.entries(f.packet).reverse());
  expect(JSON.stringify(parseCheckpointEvidence([reordered], project(f.root)))).toBe(JSON.stringify([f.packet]));
});

test('#825 reordered legacy input retains the pre-change Create packet bytes', () => {
  const fixture = join(import.meta.dir, 'fixtures/checkpoint-evidence-825-legacy-reordered-');
  const { input, project: record } = JSON.parse(readFileSync(fixture + 'input.json', 'utf8')) as { input: unknown; project: JsonObject };
  // Raw JSON.stringify(packet) output captured from Create 2f8eae3d and 8681f2f7.
  const golden = readFileSync(fixture + 'output.json');
  const [packet] = parseCheckpointEvidence(input, record);
  expect(Buffer.from(JSON.stringify(packet))).toEqual(golden);
});

test('#825 the retained packet parser canonicalizes reordered pairs byte for byte', () => {
  const f = checkpointWorkspace();
  const record = project(f.root);
  const [beforeTile, afterTile] = f.packet.tiles;
  const before = { id: beforeTile!.id, sha256: beforeTile!.sha256 };
  const after = { id: afterTile!.id, sha256: afterTile!.sha256 };
  const canonical = { ...f.packet, pair: { before, after } };
  const reordered = {
    pair: {
      after: { sha256: after.sha256, id: after.id },
      before: { sha256: before.sha256, id: before.id },
    },
    ...Object.fromEntries(Object.entries(f.packet).reverse()),
  };
  const file = join(f.root, 'project.json');
  obj(record.plan).checkpoint_evidence = [canonical];
  f.attach([reordered]);
  const written = readFileSync(file);
  expect(written).toEqual(Buffer.from(JSON.stringify(record, null, 2) + '\n'));
  f.attach([canonical]);
  expect(readFileSync(file)).toEqual(written);
  expect(checkProject(f.root, undefined, { now: TEST_NOW }).refusals).toEqual([]);
});

function expectPacketRefusal(f: ReturnType<typeof checkpointWorkspace>, packets: Json[], code: string, path: string): void {
  const record = project(f.root);
  obj(record.plan).checkpoint_evidence = packets;
  const findings: Finding[] = [];
  checkCheckpointEvidence(f.root, record, findings);
  const prefix = `${path}: restore the original sealed checkpoint packet and its recorded assets; `;
  expect(findings).toEqual([{ code, path, message: expect.stringContaining(prefix) }]);
  expect(findings[0]!.message.length).toBeGreaterThan(prefix.length);
  const file = join(f.root, 'project.json');
  const before = readFileSync(file);
  expect(() => f.attach(packets)).toThrow(expect.objectContaining(findings[0]!));
  expect(readFileSync(file)).toEqual(before);
}

test('#825 invalid retained pairs refuse at the packet or side path', () => {
  const f = checkpointWorkspace();
  f.attach();
  const second = { ...f.packet, checkpointId: 'seethrough', planStepId: 'seethrough' };
  const [beforeTile, afterTile] = second.tiles;
  const pair = {
    before: { id: beforeTile!.id, sha256: beforeTile!.sha256 },
    after: { id: afterTile!.id, sha256: afterTile!.sha256 },
  };
  const code = 'CHECKPOINT_EVIDENCE_PAIR_INVALID';
  const path = 'plan.checkpoint_evidence[1].pair';
  const reject = (rawPair: Json, suffix = '') => expectPacketRefusal(f, [f.packet, { ...second, pair: rawPair }], code, path + suffix);

  for (const malformed of [null, [], 'before and after', { ...pair, extra: true }]) reject(malformed);
  reject({ after: pair.after }, '.before');
  reject({ before: pair.before }, '.after');
  const duplicate = { ...pair, after: pair.before };
  reject(duplicate, '.after');
  for (const side of ['before', 'after'] as const) {
    const seal = pair[side];
    const invalidSides: Json[] = [
      null, [], 'tile', { ...seal, extra: true },
      { id: seal.id }, { sha256: seal.sha256 },
      { ...seal, id: 'unknown-tile' }, { ...seal, sha256: '0'.repeat(64) },
      { ...seal, id: 'invalid tile id' }, { ...seal, sha256: 'A'.repeat(64) },
    ];
    for (const invalid of invalidSides) reject({ ...pair, [side]: invalid }, `.${side}`);
  }
  const candidate = project(f.root);
  obj(candidate.plan).checkpoint_evidence = [f.packet, { ...second, pair: duplicate }];
  expect(checkProject(f.root, candidate, { now: TEST_NOW, readOnly: true }).refusals)
    .toContainEqual(expect.objectContaining({ code, path: path + '.after' }));
});

test('#825 other Review parser refusals carry their member and tile index', () => {
  const f = checkpointWorkspace();
  const codesAndPaths: [Json, string][] = [
    [{ ...f.packet, extra: true }, 'keys'],
    [{ ...f.packet, tiles: [] }, 'tiles'],
    [{ ...f.packet, tiles: [{ ...f.packet.tiles[0]!, label: '' }] }, 'tiles[0]'],
    [{ ...f.packet, tiles: [f.packet.tiles[0]!, f.packet.tiles[0]!] }, 'tiles[1]'],
    [{ ...f.packet, table: { ...f.packet.table, path: '../table.json' } }, 'table'],
    [{ ...f.packet, recommendationText: '' }, 'text'],
  ];
  for (const [packet, member] of codesAndPaths) {
    expectPacketRefusal(f, [packet], 'CHECKPOINT_EVIDENCE_INVALID', `plan.checkpoint_evidence[0].${member}`);
  }
});

test('unsafe, drifted and symlinked retained evidence keeps its checker codes', () => {
  const f = checkpointWorkspace();
  for (const path of ['../escape', '/absolute', 'a//b', 'a/./b', 'a\\b', 'a%2fb', 'a?b']) {
    unchanged(f.root, () => f.attach([{ ...f.packet, table: { ...obj(f.packet.table), path } }]), 'CHECKPOINT_EVIDENCE_INVALID');
  }
  const table = obj(f.packet.table);
  const file = join(f.root, String(table.path));
  const raw = readFileSync(file);
  writeFileSync(file, Buffer.concat([raw, Buffer.from(' ')]));
  unchanged(f.root, () => f.attach(), 'CHECKPOINT_EVIDENCE_HASH_MISMATCH');
  writeFileSync(file, raw);
  f.attach();
  writeFileSync(file, Buffer.concat([raw, Buffer.from(' ')]));
  expect(checkProject(f.root, undefined, { now: TEST_NOW }).refusals.map(value => value.code)).toContain('CHECKPOINT_EVIDENCE_HASH_MISMATCH');
  rmSync(file); symlinkSync(join(f.root, 'evidence/checkpoint/producer.json'), file);
  unchanged(f.root, () => f.attach(), 'CHECKPOINT_EVIDENCE_PATH_REFUSED');
});

test('table presentation keeps source bytes, refuses dropping columns, invalid cells and overwriting output', () => {
  const f = checkpointWorkspace();
  const path = join(f.root, 'evidence/checkpoint/producer.json');
  const before = readFileSync(path);
  const args = [f.root, '--file', path, '--rows', 'pairFrames', '--out', 'evidence/checkpoint/table.json'];
  expect(checkpointTableCommand(args).exit).toBe(0);
  expect(readFileSync(path)).toEqual(before);
  writeFileSync(path, JSON.stringify({ pairFrames: [{ a: 1 }, { a: 2, extra: 3 }] }));
  unchanged(f.root, () => checkpointTableCommand(args), 'CHECKPOINT_EVIDENCE_TABLE_INVALID');
  writeFileSync(path, JSON.stringify({ pairFrames: [{ a: 1 }] }));
  unchanged(f.root, () => checkpointTableCommand(args), 'CHECKPOINT_EVIDENCE_WRITE_CONFLICT');
  const base = { schema: 'rig-review-checkpoint-table/1' as const, columns: ['one'], rows: [[null], [''], [true], [1.25]] };
  expect(parseCheckpointTable(Buffer.from(JSON.stringify(base)))).toEqual(base);
  for (const invalid of [{ ...base, extra: 1 }, { ...base, rows: [[{}]] }, { ...base, rows: [[1, 2]] },
    { ...base, columns: [] }, { ...base, rows: [['x'.repeat(2049)]] }, { ...base, rows: [['\r']] }]) {
    expect(() => parseCheckpointTable(Buffer.from(JSON.stringify(invalid)))).toThrow(expect.objectContaining({ code: 'CHECKPOINT_EVIDENCE_TABLE_INVALID' }));
  }
});
