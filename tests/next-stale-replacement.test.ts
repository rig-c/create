import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { asArray } from '../src/check.ts';
import { currentRecordHash, outputSetHash, PARTS_REPLACEMENT_SPEC, treeFiles } from '../src/current.ts';
import { resolveAdoptSource } from '../src/record-adopt.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { CONFIG, put, binding, currentNode, partsPackage, readProject, readObject, next, stamp } from './next-stale-fixture.ts';

const NUMBERED_RIG = 'outputs/v1/out';
const NUMBERED_CHECK_RUN = `${NUMBERED_RIG}/check/check-run.json`;
const REPLACEMENT_PARTS = 'outputs/parts/rig';
const RETAINED_CONFIG = 'evidence/v1/config.json';
const CHECK_REQUIREMENTS = "evidence/check scope/owner's requirements.json";
const NUMBERED_CHECK_ARGS = ['check', '--rig', '../rig', '--out', '.', '--parts', '..',
  '--page-edges', 'free', '--pack-shape', 'polygon', '--requirements', `../../../../${CHECK_REQUIREMENTS}`, '--keep-stills'];

function adoptedPartsReplacementFixture(argv: string[], bound = true): string {
  const dir = join(tempDir('next-adopted-parts-replacement-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-chain/checkpoints/3-rig-review'), dir, { recursive: true });
  cpSync(join(TEMPLATES_DIR, 'example-current/outputs/parts'), join(dir, 'outputs/parts'), { recursive: true });
  const project = readProject(dir);
  const model = binding(dir, `${NUMBERED_RIG}/check/build/skeleton.model.json`);
  cpSync(join(dir, 'evidence/v1/interview-requirements.json'), join(dir, CHECK_REQUIREMENTS));
  put(dir, NUMBERED_CHECK_RUN, { spec: 'rig-run/2', package: partsPackage, command: 'check', ...stamp,
    outputs: [{ path: 'build/skeleton.model.json', sha256: model.sha256 }], argv });
  if (bound) {
    const version = obj(asArray(project.versions)[0]);
    version.outputs = [...asArray(version.outputs), { ...binding(dir, NUMBERED_CHECK_RUN), bytes: readFileSync(join(dir, NUMBERED_CHECK_RUN)).length }];
  }
  const source = resolveAdoptSource(project, 'rig');
  if (!source.ok) throw new Error(source.why);
  const files = source.files.map(file => ({ ...file, bytes: file.bytes ?? readFileSync(join(dir, file.path)).length }));
  const rig: JsonObject = { at: source.at, built_by: source.builtBy, built_with: source.builtWith,
    files, files_sha256: outputSetHash(files), built_from: source.builtFrom, adopted: { version: source.version },
    ...(source.run ? { run: source.run } : {}), ...(source.report ? { report: source.report } : {}),
    rebuild: { recorded: false, note: 'Preserve the numbered rig.' } };
  const receipt = `${REPLACEMENT_PARTS}/replacement.json`;
  put(dir, receipt, { synthetic: 'bound Parts replacement' });
  const parts = currentNode(dir, 'parts', receipt, 'outputs/parts/check/parts-check.json', []);
  parts.replacement = { spec: PARTS_REPLACEMENT_SPEC, source: NUMBERED_RIG,
    source_sha256: 'a'.repeat(64), result_sha256: 'b'.repeat(64), previous: {},
    superseded: { rig: currentRecordHash(rig) } };
  project.current = { parts, rig };
  put(dir, 'project.json', project);
  return dir;
}

test('#1270 next builds and checks a rig replacement with inventory-bound check arguments', () => {
  const dir = adoptedPartsReplacementFixture(NUMBERED_CHECK_ARGS);
  const report = next(dir);
  expect(report.refusals).toEqual([]);
  const move = report.moves.find(move => move.field === 'current.rig');
  const command = move?.command;
  expect(command, move?.act).toBeString();
  expect(move?.role).toBe('producer');
  expect(move?.awaits).toBe('current.rig');
  expect(move?.act).toContain(NUMBERED_CHECK_RUN);
  expect(existsSync(join(dir, 'outputs/rig.next'))).toBe(false);

  const bin = join(dir, 'bin');
  mkdirSync(bin);
  for (const tool of ['rig-parts', 'rig-create']) {
    writeFileSync(join(bin, tool), '#!/bin/sh\nprintf "%s\\n" "${0##*/}" "$@"\n', { mode: 0o755 });
  }
  const env = { ...process.env, PATH: [bin, process.env.PATH].join(delimiter) };
  const run = () => Bun.spawnSync(['/bin/sh', '-c', command!], { cwd: dir, env, stderr: 'pipe' });
  const fresh = run();
  expect(fresh.exitCode, fresh.stderr.toString()).toBe(0);
  expect(fresh.stdout.toString().trimEnd().split('\n')).toEqual([
    'rig-parts', 'rig', '--config', RETAINED_CONFIG, '--parts', REPLACEMENT_PARTS, '--out', 'outputs/rig.next',
    'rig-parts', 'check', '--rig', 'outputs/rig.next', '--out', 'outputs/rig.next/check', '--parts', REPLACEMENT_PARTS,
    '--page-edges', 'free', '--pack-shape', 'polygon', '--requirements', CHECK_REQUIREMENTS, '--keep-stills',
    'rig-create', 'record', 'rig', dir, '--from', 'outputs/rig.next', '--config', RETAINED_CONFIG,
  ]);

  // Also stop execution when the destination becomes occupied after next emitted the command.
  put(dir, 'outputs/rig.next/retained.json', { retained: true });
  const stageBefore = treeFiles(dir, 'outputs/rig.next');
  const result = run();
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain('File exists');
  expect(result.stdout.toString()).toBe('');
  expect(treeFiles(dir, 'outputs/rig.next')).toEqual(stageBefore);
  expect(next(dir).moves.find(move => move.field === 'current.rig')).toMatchObject({
    role: 'agent', command: null, act: expect.stringContaining('Preserve the occupied outputs/rig.next'),
  });
});

test.each([
  ['unbound', 'the adopted inventory has no binding'],
  ['missing', 'the receipt is missing or is not a literal file'],
  ['changed', 'the receipt no longer matches its recorded SHA-256'],
  ['symlinked', 'the receipt is missing or is not a literal file'],
  ['unsafe argv', 'unsafe receipt-relative path'],
] as const)(
  '#1270 next names the numbered receipt when it is %s', (mode, reason) => {
    const argv = mode === 'unsafe argv' ? [...NUMBERED_CHECK_ARGS, '--source', '../../../../../outside.png'] : NUMBERED_CHECK_ARGS;
    const dir = adoptedPartsReplacementFixture(argv, mode !== 'unbound');
    const receipt = join(dir, NUMBERED_CHECK_RUN);
    if (mode === 'missing') rmSync(receipt);
    if (mode === 'changed') writeFileSync(receipt, '{}\n');
    if (mode === 'symlinked') {
      renameSync(receipt, `${receipt}.retained`);
      symlinkSync(`${receipt}.retained`, receipt);
    }
    const move = next(dir).moves.find(move => move.field === 'current.rig');
    expect(move).toMatchObject({ role: 'agent', command: null, awaits: 'current.rig' });
    expect(move?.act).toContain(`Retain the previous rig at ${NUMBERED_RIG}`);
    expect(move?.act).toContain(`REBUILD_ARGS_UNRECORDED: ${NUMBERED_CHECK_RUN}`);
    expect(move?.act).toContain(reason);
    expect(move?.act).toContain('original inventory-bound rig-run/2 check receipt with the recorded argv');
  },
);

test('#1270 next verifies the amended config and the replacement Parts inventory', () => {
  const dir = adoptedPartsReplacementFixture(NUMBERED_CHECK_ARGS);
  const project = readProject(dir);
  const config = readObject(dir, RETAINED_CONFIG);
  obj(asArray(obj(config.motion).tracks)[0]).amp = 1.2;
  put(dir, CONFIG, config);
  project.amendments = [{ target: { stage: 'rigging', kind: 'config-field', id: 'motion' },
    by: 'owner', at: testClock.iso(), verbatim: 'Use the revised motion config.', source: 'owner chat, relayed',
    said_at: testClock.iso(), relayed_by: 'operator', changes: [binding(dir, CONFIG)] }];
  put(dir, 'project.json', project);
  const rigMove = () => next(dir).moves.find(move => move.field === 'current.rig');
  expect(rigMove()?.command).toContain(`rig-parts rig --config ${CONFIG} --parts ${REPLACEMENT_PARTS}`);

  put(dir, `${REPLACEMENT_PARTS}/unexpected.json`, { changed: true });
  expect(rigMove()?.command).toBeNull();
  expect(rigMove()?.act).toContain('restore the recorded Parts inventory at outputs/parts');
  rmSync(join(dir, REPLACEMENT_PARTS, 'unexpected.json'));

  obj(asArray(obj(config.motion).tracks)[0]).amp = 1.4;
  put(dir, CONFIG, config);
  expect(rigMove()?.command).toBeNull();
  expect(rigMove()?.act).toContain(`RECORD_CONFIG_MISMATCH: current.rig needs a readable, matching Parts rig config at ${CONFIG}`);
});
