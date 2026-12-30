import { expect, spyOn, test } from 'bun:test';
import { existsSync, readFileSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { currentFileBinding, currentRigFileBinding, currentShapeFindings, outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { resolveAdoptSource } from '../src/record-adopt.ts';
import { type JsonObject } from '../src/templates.ts';
import { at, now, outputs, build, frame, config, fixture } from './record-adopt-fixture.ts';

test('adopts a sparse registered rig in place and omits its evidence-only report', () => {
  const f = fixture();
  const before = checkProject(f.dir, undefined, { now });
  const outputBytes = treeFiles(f.dir, outputs);
  const evidenceBytes = treeFiles(f.dir, 'evidence');
  const offer = resolveAdoptSource(f.project, 'rig');
  expect(offer).toMatchObject({ ok: true, version: 4 });
  const node = f.record('rig');
  expect(node).toMatchObject({
    at, built_by: f.version.built_by, built_with: f.version.built_with, adopted: { version: 4 },
    files: outputBytes.filter(file => file.path.startsWith(`${outputs}/out/rig/`) || file.path.startsWith(`${build}/`)),
    built_from: [{ path: config, sha256: f.version.registration.config_source.sha256 }],
    run: { path: `${outputs}/out/rig/run.json`, sha256: f.version.outputs[2]!.sha256 },
    rebuild: { recorded: false },
  });
  expect(node).not.toHaveProperty('report');
  expect(treeFiles(f.dir, outputs)).toEqual(outputBytes);
  expect(treeFiles(f.dir, 'evidence')).toEqual(evidenceBytes);
  expect(existsSync(join(f.dir, 'outputs/rig'))).toBe(false);
  const saved = JSON.parse(f.original().toString()) as JsonObject;
  expect(saved.versions).toEqual(f.project.versions);
  expect(checkProject(f.dir, undefined, { now }).refusals).toEqual(before.refusals);
  expect(currentFileBinding(saved, 'rig', `${build}/skeleton.model.json`))
    .toEqual({ path: `${build}/skeleton.model.json`, sha256: f.version.outputs[0]!.sha256 });
  expect(currentRigFileBinding(saved, 'check/build/skeleton.model.json'))
    .toEqual({ path: `${build}/skeleton.model.json`, sha256: f.version.outputs[0]!.sha256 });
  expect(currentRigFileBinding(saved, '../parts.json')).toBeUndefined();
  const recorded = f.original();
  expect(resolveAdoptSource(saved, 'rig')).toMatchObject({ ok: false, code: 'RECORD_ADOPT_CURRENT_EXISTS' });
  expect(() => f.record('rig')).toThrow(expect.objectContaining({ code: 'RECORD_ADOPT_CURRENT_EXISTS' }));
  expect(f.original()).toEqual(recorded);
});

test('first manual adoption emits a notice before writing and keeps JSON stdout parseable', () => {
  const f = fixture();
  const original = f.original();
  expect(f.project.current).toBeUndefined();
  const receipts: { notice: string; record: Buffer }[] = [];
  const stderr = spyOn(process.stderr, 'write').mockImplementation(chunk => {
    receipts.push({ notice: String(chunk), record: f.original() });
    return true;
  });
  try {
    const run = join(f.dir, outputs, 'out/rig/run.json');
    renameSync(run, `${run}.kept`);
    expect(() => f.record('rig')).toThrow(expect.objectContaining({ code: 'RECORD_ADOPT_SOURCE_INVALID' }));
    expect(receipts).toEqual([]);
    expect(f.original()).toEqual(original);
    renameSync(`${run}.kept`, run);

    const rig = f.record('rig');
    expect(receipts).toEqual([{ notice: expect.stringMatching(/numbered verdict moves.*sign off.*rebuild.*record <kind> --from/), record: original }]);
    expect(JSON.parse(f.original().toString()).current.rig).toEqual(rig);

    const motion = f.record('motion');
    expect(JSON.parse(f.original().toString()).current).toEqual({ rig, motion });
    expect(receipts).toHaveLength(1);
  } finally { stderr.mockRestore(); }
});

test('adopts each typed inventory and verifies post hashes before measuring absent byte counts', () => {
  const f = fixture();
  const { path, sha256: composeSha, bytes } = f.write('outputs/v5/compose/check/build/skeleton.model.json', '{"spec":"rigc-compiled/3"}');
  const direction = f.write('evidence/direction/v5.json', '{}');
  const scene = f.write('evidence/compose-src/v5/scene.json', '{}');
  const sourceOnly = [direction, scene].map(({ path, sha256 }) => ({ path, sha256 }));
  f.project.versions = [f.version, { n: 5, kind: 'post', rig_version: 4, at, built_by: 'synthetic-builder', built_with: { create: 'direction@3' },
    provenance: { direction: sourceOnly[0]! }, outputs: [{ path, sha256: composeSha }, ...sourceOnly] }];
  f.save();
  const parts = f.record('parts');
  expect(parts).toMatchObject({ adopted: { version: 4 }, files: f.version.outputs.slice(3, 5), built_from: [] });
  expect(parts).not.toHaveProperty('run');
  const motion = f.record('motion');
  expect(motion).toMatchObject({ adopted: { version: 4 }, files: [f.version.outputs[5]!], built_from: [] });
  const post = f.record('direction');
  expect(post).toMatchObject({ adopted: { version: 5 }, files: [{ path, sha256: composeSha, bytes }], built_from: [...sourceOnly].reverse() });
  expect(post.files_sha256).toBe(outputSetHash([{ path, sha256: composeSha }]));
  expect(existsSync(join(f.dir, 'outputs/direction'))).toBe(false);
  expect((JSON.parse(f.original().toString()) as JsonObject).versions).toEqual(f.project.versions);
});

test('offers only the latest live version of the applicable role and leaves failed writes byte-identical', () => {
  const f = fixture();
  const historical = { ...f.version, n: 21 };
  const newestLive = { ...f.version, n: 8, at: '2026-10-02T00:00:00.000Z', outputs: [] };
  f.project.reopens = [{ stage: 'rig-review', from_stage: 'rig-review', by: 'synthetic-owner',
    at: '2026-10-01T12:00:00.000Z', verbatim: 'Revisit the rig.', source: OWNER_CHAT_SOURCE,
    said_at: '2026-10-01T12:00:00.000Z', relayed_by: 'agent', steps_before: [] }];
  f.project.versions = [historical, newestLive];
  expect(resolveAdoptSource(f.project, 'rig')).toMatchObject({ ok: false, code: 'RECORD_ADOPT_SOURCE_MISSING', path: 'versions[v8].outputs' });
  f.project.versions = [historical];
  expect(resolveAdoptSource(f.project, 'rig')).toMatchObject({ ok: false, code: 'RECORD_ADOPT_SOURCE_MISSING', path: 'versions' });
  delete f.project.reopens;
  f.project.versions = [f.version, { ...newestLive, n: 5 }];
  f.save();
  const original = f.original();
  expect(() => f.record('rig')).toThrow(expect.objectContaining({ code: 'RECORD_ADOPT_SOURCE_MISSING' }));
  expect(() => f.record('rig', ['--adopt', '--from', 'outputs/rig.next'])).toThrow(expect.objectContaining({ code: 'RECORD_USAGE' }));
  expect(f.original()).toEqual(original);
});

test('refuses a changed file or symlink before writing and does not repair the legacy tree', () => {
  const f = fixture();
  const original = f.original();
  const receipt = `${outputs}/out/rig/run.json`;
  renameSync(join(f.dir, receipt), join(f.dir, `${receipt}.kept`));
  symlinkSync(join(f.dir, `${receipt}.kept`), join(f.dir, receipt));
  expect(() => f.record('rig')).toThrow(expect.objectContaining({ code: 'RECORD_ADOPT_SOURCE_INVALID' }));
  f.write(frame, 'different render bytes');
  expect(() => f.record('motion')).toThrow(expect.objectContaining({ code: 'RECORD_ADOPT_SOURCE_INVALID' }));
  expect(f.original()).toEqual(original);
  expect(readFileSync(join(f.dir, frame), 'utf8')).toBe('different render bytes');
});

test('check binds adopted paths and hashes to the cited version and keeps canonical shape strict', () => {
  const f = fixture();
  const rig = f.record('rig');
  const { adopted: _adopted, ...canonical } = rig;
  expect(currentShapeFindings('rig', canonical)).toContainEqual(expect.objectContaining({ code: 'CURRENT_MALFORMED', path: 'current.rig.report' }));
  const files = rig.files as { path: string; sha256: string; bytes: number }[];
  const changed = [{ ...files[0]!, sha256: sha256('another output') }, ...files.slice(1)];
  f.project.current = { rig: { ...rig, files: changed, files_sha256: outputSetHash(changed) } };
  expect(checkProject(f.dir, f.project, { now }).refusals).toContainEqual(expect.objectContaining({
    code: 'CURRENT_MALFORMED', path: 'current.rig.files[0]', message: expect.stringContaining('versions[v4].outputs'),
  }));
  const abbreviated = files.slice(0, -1);
  expect(currentShapeFindings('rig', { ...rig, files: abbreviated, files_sha256: outputSetHash(abbreviated) }, f.project))
    .toContainEqual(expect.objectContaining({ code: 'CURRENT_MALFORMED', path: 'current.rig.files', message: expect.stringContaining('versions[v4].outputs') }));
  expect(currentShapeFindings('rig', { ...rig, adopted: { version: 99 } }, f.project))
    .toContainEqual(expect.objectContaining({ code: 'CURRENT_MALFORMED', path: 'current.rig.adopted', message: expect.stringContaining('versions[v99].outputs') }));
});

test.each(['skeleton.model.json', 'run.json'])('#1699 refuses a stale registered rig digest for %s', name => {
  const f = fixture();
  const path = `${build}/${name}`;
  f.version.outputs.find(output => output.path === path)!.sha256 = '0'.repeat(64);
  f.save();
  const before = f.original();
  const source = readFileSync(join(f.dir, path));
  expect(() => f.record('rig')).toThrow(expect.objectContaining({ code: 'RECORD_ADOPT_SOURCE_INVALID' }));
  expect(f.original()).toEqual(before);
  expect(readFileSync(join(f.dir, path))).toEqual(source);
});
