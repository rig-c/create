import { expect, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { generateExampleCurrent } from '../scripts/generate-example-current.ts';
import { checkProject, isObject } from '../src/check.ts';
import { currentShapeFindings, PARTS_REPLACEMENT_SPEC, sha256 } from '../src/current.ts';
import { recordCommand } from '../src/record.ts';
import { partsReplacementApi } from '../src/record-replacement.ts';
import { handoff } from '../src/review-handoff.ts';
import { signoffCommand } from '../src/signoff.ts';
import { structureSnapshotCommand } from '../src/structure-snapshot.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { treeDigest } from './helpers.ts';
import { lazySuiteTempDir } from './lazy-suite-temp.ts';
import { expectDepthColourMismatch, expectDepthOverColour, expectDepthSourceMismatch } from './record-replacement-depth.ts';
import {
  ADOPTED_PARTS, adoptedProject, ASSEMBLY_CONFIG, CHECK, json, NEXT, NUMBERED_SIBLINGS, PARTS, project, record,
  unchangedOnRefusal,
} from './record-replacement-fixtures.ts';
import { expectRestoredMask, printedDirection, runSuccessfully } from './record-replacement-mask.ts';
import { DEPTH_CONFIG, depthProject, runParts, stageDepthReplacement, stageReplacement } from './record-replacement-producers.ts';
import {
  editSourceLayer, expectPartsFresh, expectReplacementStaleAfterLayerEdit, LAYER, STALE_PARTS,
} from './record-replacement-staleness.ts';

const load = createRequire(import.meta.url);
const partsPackage = json(load.resolve('@rig-c/parts/package.json'));
const hasReplacementExport = isObject(partsPackage.exports) && Object.hasOwn(partsPackage.exports, './replace-parts');
const registryWithoutReplacement = partsPackage.version === '2.68.0' && !hasReplacementExport;
const producerTest = (name: string, body: () => void) => registryWithoutReplacement
  ? test.skip(`${name} (requires Parts #1635 export and CLI, absent in registry 2.68.0)`, body)
  : test(name, body, 30_000);

test('replacement refuses a receipt that the staged manifest does not name', () => {
  const dir = project();
  cpSync(join(dir, PARTS), join(dir, NEXT), { recursive: true });
  const receipt = `${NEXT}/rig/receipt.json`;
  writeFileSync(join(dir, receipt), '{}\n');
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_INVALID');
});

test('replacement refuses drift in the prior recorded output outside the Parts producer subtree', () => {
  const dir = project();
  cpSync(join(dir, PARTS), join(dir, NEXT), { recursive: true });
  const manifest = join(dir, NEXT, 'rig/parts.json');
  const receipt = `${NEXT}/rig/receipt.json`;
  writeFileSync(manifest, JSON.stringify({ ...json(manifest), replacement_record: 'receipt.json' }));
  // The prior canonical inventory is checked before the receipt is parsed.
  writeFileSync(join(dir, receipt), '{}\n');
  appendFileSync(join(dir, PARTS, CHECK), '\n');
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_SOURCE_MISMATCH');
});

test('stored replacement accepts absent or depth change and refuses unsupported values', () => {
  const saved = json(join(TEMPLATES_DIR, 'example-current/project.json'));
  const previous = (saved.current as JsonObject).parts as JsonObject;
  const source = `${PARTS}/rig`;
  const manifest = (previous.files as JsonObject[]).find(file => file.path === `${source}/parts.json`)!;
  const replacement = { spec: PARTS_REPLACEMENT_SPEC, source, source_sha256: '1'.repeat(64), result_sha256: '2'.repeat(64),
    previous, superseded: {}, legacy_metadata: 'retained' };
  const node = { ...previous, run: { path: manifest.path!, sha256: manifest.sha256! }, replacement };
  expect(currentShapeFindings('parts', node, saved)).toEqual([]);
  expect(currentShapeFindings('parts', { ...node, replacement: { ...replacement, change: 'depth' } }, saved)).toEqual([]);
  for (const change of ['colour', 'rebind', null]) {
    expect(currentShapeFindings('parts', { ...node, replacement: { ...replacement, change } }, saved))
      .toEqual([expect.objectContaining({ code: 'CURRENT_MALFORMED', path: 'current.parts.replacement.change' })]);
  }
});

if (registryWithoutReplacement) {
  test('replacement names the compatible Parts build when the reader is unavailable', () => {
    const dir = project();
    cpSync(join(dir, PARTS), join(dir, NEXT), { recursive: true });
    const manifest = join(dir, NEXT, 'rig/parts.json');
    const receipt = `${NEXT}/rig/receipt.json`;
    writeFileSync(manifest, JSON.stringify({ ...json(manifest), replacement_record: 'receipt.json' }));
    writeFileSync(join(dir, receipt), '{}\n');
    unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_INVALID', 'Parts 2.68.0 source build at 94c1e76');
  });
}

producerTest('Parts replacement signoff has no finish time in its bound receipt', () => {
  const dir = project();
  const { receipt, parsed } = stageReplacement(dir, 0);
  expect(parsed).not.toHaveProperty('finished_at');
  expect(record(dir, receipt).exit).toBe(0);
  expect(structureSnapshotCommand([dir]).exit).toBe(0);

  const words = join(dir, 'replacement-approval.txt');
  writeFileSync(words, 'I approve the synthetic replacement.');
  const saidAt = new Date(EXAMPLE_NOW - 1).toISOString();
  expect(signoffCommand(['parts-review', dir, '--by', 'owner', '--owner-chat', words,
    '--said-at', saidAt, '--relayed-by', 'operator'], EXAMPLE_NOW + 1000).exit).toBe(0);
  const { refusals, warnings } = checkProject(dir, undefined, { now: EXAMPLE_NOW + 1000 });
  expect([...refusals, ...warnings].map(finding => finding.code)).not.toContain('SIGNOFF_PREDATES_OUTPUT');
});

producerTest('replacement records adopted Parts sharing a numbered tree with omitted rig and check files', () => {
  const dir = adoptedProject();
  const prior = json(join(dir, 'project.json'));
  const numbered = treeDigest(join(dir, 'outputs/v6'));
  const { receipt, parsed } = stageReplacement(dir, 0, ADOPTED_PARTS);
  expect(parsed.omitted).toEqual(expect.arrayContaining(NUMBERED_SIBLINGS));
  const result = recordCommand(['parts', dir, '--from', NEXT, '--replacement-record', receipt], EXAMPLE_NOW);
  expect(result.exit).toBe(0);
  expect(result.stdout).toMatch(/^record parts: outputs\/parts recorded \(\d+ files, \d+ bytes\)$/);
  const saved = json(join(dir, 'project.json'));
  expect(saved.versions).toEqual(prior.versions);
  expect(saved.current).toMatchObject({ parts: { replacement: {
    source: ADOPTED_PARTS, source_sha256: parsed.source_sha256, previous: (prior.current as JsonObject).parts,
  } } });
  expect(treeDigest(join(dir, 'outputs/v6'))).toEqual(numbered);
  for (const path of NUMBERED_SIBLINGS) expect(existsSync(join(dir, PARTS, 'rig', path))).toBe(false);
});

producerTest('replacement refuses an adopted source extra file absent from the receipt omissions', () => {
  const dir = adoptedProject();
  const { receipt } = stageReplacement(dir, 0, ADOPTED_PARTS);
  const stray = `${ADOPTED_PARTS}/stray.txt`;
  writeFileSync(join(dir, stray), 'added after replacement\n');
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_SOURCE_MISMATCH', `${stray} is outside the adopted inventory`);
});

producerTest('replacement refuses a changed adopted source binding by path', () => {
  const dir = adoptedProject();
  const { receipt } = stageReplacement(dir, 0, ADOPTED_PARTS);
  const changed = `${ADOPTED_PARTS}/parts/lantern.png`;
  appendFileSync(join(dir, changed), 'changed after replacement');
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_SOURCE_MISMATCH', `${changed} differs from its adopted binding`);
});

producerTest('replacement refuses a malformed producer receipt', () => {
  const dir = project();
  const { receipt } = stageReplacement(dir, 0);
  writeFileSync(join(dir, receipt), '{}\n');
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_INVALID');
});

producerTest('replacement refuses a producer result made from a different source inventory', () => {
  const dir = project();
  const alternate = 'derived/alternate-parts';
  cpSync(join(dir, PARTS, 'rig'), join(dir, alternate), { recursive: true });
  writeFileSync(join(dir, alternate, 'extra.txt'), 'Different source inventory.\n');
  const { receipt } = stageReplacement(dir, 0, alternate);
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_SOURCE_MISMATCH');
});

producerTest('replacement refuses result drift after Parts checked the staged tree', () => {
  const dir = project();
  const { receipt } = stageReplacement(dir, 0);
  appendFileSync(join(dir, NEXT, 'rig/parts.json'), '\n');
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_RESULT_MISMATCH');
});

producerTest('replacement refuses a receipt that declares the edited PNG was copied unchanged', () => {
  const dir = project();
  const { receipt, parsed } = stageReplacement(dir, 0);
  const editedPart = 'parts/lantern.png';
  expect(parsed.rederived).toContain(editedPart);
  // The result digest excludes the active receipt, so the false declaration must be checked separately.
  writeFileSync(join(dir, receipt), JSON.stringify({ ...parsed,
    copied: [...parsed.copied, editedPart].sort(), rederived: parsed.rederived.filter(path => path !== editedPart),
  }));
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_RESULT_MISMATCH');
});

producerTest('sequential replacements retain prior records and leave only the downstream outputs stale', () => {
  const dir = project();
  const file = join(dir, 'project.json');
  const original = json(file);
  const originalCurrent = original.current as JsonObject;
  const evidence = treeDigest(join(dir, 'evidence'));
  const downstream = ['direction', 'motion', 'rig'];
  const downstreamTrees = downstream.map(kind => treeDigest(join(dir, 'outputs', kind)));
  const config = ((originalCurrent.parts as JsonObject).built_from as JsonObject[]).find(row => row.path === ASSEMBLY_CONFIG);
  expect(config).toBeDefined();
  const before = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(before.refusals).toEqual([]);
  expect(before.warnings.filter(finding => finding.code === 'OUTPUT_STALE')).toEqual([]);

  let previous = originalCurrent.parts;
  let previousReceipt: { path: string; bytes: Buffer<ArrayBuffer> } | undefined;
  for (const channel of [0, 1]) {
    const now = EXAMPLE_NOW + channel * 1_000;
    const { receipt, bytes, parsed } = stageReplacement(dir, channel);
    const staged = treeDigest(join(dir, NEXT));
    expect(record(dir, receipt, now).exit).toBe(0);
    expect(existsSync(join(dir, NEXT))).toBe(false);
    expect(readdirSync(join(dir, 'outputs')).filter(name => name.startsWith('parts'))).toEqual(['parts']);
    expect(treeDigest(join(dir, PARTS))).toEqual(staged);

    const saved = json(file);
    const current = saved.current as JsonObject;
    const node = current.parts as JsonObject;
    const installedReceipt = `${PARTS}${receipt.slice(NEXT.length)}`;
    expect(saved).toEqual({ ...original, current: { ...originalCurrent, parts: node } });
    expect(node.replacement).toMatchObject({
      previous, assembly_config: config,
      source: `${PARTS}/rig`, source_sha256: parsed.source_sha256, result_sha256: parsed.result_sha256,
    });
    expect(node.replacement).not.toHaveProperty('change');
    expect(node.run).toEqual({ path: installedReceipt, sha256: sha256(bytes) });
    expect(node.report).toEqual({ path: `${PARTS}/${CHECK}`, sha256: sha256(readFileSync(join(dir, PARTS, CHECK))) });
    if (previousReceipt) expect(readFileSync(join(dir, previousReceipt.path))).toEqual(previousReceipt.bytes);
    previousReceipt = { path: installedReceipt, bytes };
    previous = node;
    const after = checkProject(dir, undefined, { now, readOnly: true });
    expect(after.refusals).toEqual([]);
    expect(after.warnings.filter(finding => finding.code === 'OUTPUT_STALE').map(finding => finding.path).sort())
      .toEqual(downstream.map(kind => `current.${kind}`));
    expect(treeDigest(join(dir, 'evidence'))).toEqual(evidence);
    expect(downstream.map(kind => treeDigest(join(dir, 'outputs', kind)))).toEqual(downstreamTrees);
  }
});

const hasDepthVerifier = hasReplacementExport && typeof partsReplacementApi().verifyDepthReplacementDelta === 'function';
const depthTest = (name: string, body: () => void) => hasDepthVerifier
  ? test(name, body, 30_000)
  : test.skip(`${name} (requires the Parts #1643 depth replacement verifier and CLI)`, body);

let plateProject: string | undefined;
const newPlateProjectRoot = lazySuiteTempDir('record-plate-mask-');
function directionPlateProject(): string {
  if (plateProject !== undefined) return plateProject;
  const dir = generateExampleCurrent(join(newPlateProjectRoot(), 'out'), 'post_composition');
  const arrival = runSuccessfully(['git', 'log', '-1', '--format=%H', '--grep=^advance: motion -> direction$'], dir);
  expect(arrival).toMatch(/^[0-9a-f]{40}$/);
  runSuccessfully(['git', 'switch', '--detach', arrival], dir);
  plateProject = depthProject(dir, { scene: {} });
  return plateProject;
}

test('#1640 direction next points directly at the plain recorded assemble mask', () => {
  const dir = directionPlateProject();
  const commit = runSuccessfully(['git', 'log', '-1', '--format=%B'], dir);
  expect(commit).toContain('command: record parts');
  expect(commit).toContain(`--config ${DEPTH_CONFIG}`);
  expect(printedDirection(dir)).toContain('--mask-from figure-mask:outputs/parts/rig.');
}, 90_000);

const maskDepthTest = hasDepthVerifier ? test : test.skip;
maskDepthTest('#1640 direction next restores the plain mask after a committed depth replacement', () => {
  expectRestoredMask(directionPlateProject);
}, 90_000);

depthTest('depth replacement records a Parts-produced depth set on top of a colour replacement', () => {
  expectDepthOverColour();
});

depthTest('depth replacement refuses a receipt for a different source', () => {
  expectDepthSourceMismatch();
});

depthTest('depth replacement refuses changed colour with a matching result digest and reclassified file', () => {
  expectDepthColourMismatch();
});

test('#1298 unchanged ordinary assemble remains fresh and can hand off', () => {
  const dir = project();
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true })).toMatchObject({ refusals: [], warnings: [] });
  expect(handoff(dir, null, EXAMPLE_NOW)).toMatchObject({ ok: true, record: 'current.rig' });
});

producerTest('#1298 a colour replacement becomes stale after an upstream layer edit', () => {
  const dir = project();
  expect(record(dir, stageReplacement(dir, 0).receipt).exit).toBe(0);
  const rig = 'outputs/rig.next';
  const config = 'specs/rig/config.json';
  runParts(dir, ['rig', '--config', config, '--parts', `${PARTS}/rig`, '--out', rig]);
  runParts(dir, ['check', '--rig', rig, '--parts', `${PARTS}/rig`, '--source', 'inputs/painting.png',
    '--requirements', 'specs/rig/interview-requirements.json', '--out', `${rig}/check`, '--page-edges', 'free', '--pack-shape',
    'polygon', '--no-extremes']);
  const now = EXAMPLE_NOW + 1_000;
  expect(recordCommand(['rig', dir, '--from', rig, '--config', config], now).exit).toBe(0);
  expect(handoff(dir, null, now)).toMatchObject({ ok: true, record: 'current.rig' });
  expectReplacementStaleAfterLayerEdit(dir, now, ['rig-parts replace-parts']);
});

depthTest('#1298 a depth replacement becomes stale after an upstream layer edit', () => {
  const dir = depthProject();
  expect(record(dir, stageDepthReplacement(dir).receipt).exit).toBe(0);
  expectReplacementStaleAfterLayerEdit(dir, EXAMPLE_NOW, ['rig-parts depth-apply']);
});

depthTest('#1298 colour then two depth replacements still become stale after an upstream layer edit', () => {
  const dir = depthProject();
  expect(record(dir, stageReplacement(dir, 0).receipt).exit).toBe(0);
  expect(record(dir, stageDepthReplacement(dir).receipt, EXAMPLE_NOW + 1_000).exit).toBe(0);
  expect(record(dir, stageDepthReplacement(dir, `${PARTS}/rig`, 3).receipt, EXAMPLE_NOW + 2_000).exit).toBe(0);
  expectReplacementStaleAfterLayerEdit(dir, EXAMPLE_NOW + 2_000,
    ['rig-parts replace-parts', 'rig-parts depth-apply', 'rig-parts depth-apply']);
});

producerTest('#1298 a legacy replacement with empty built_from still detects layer drift', () => {
  const dir = project();
  expect(record(dir, stageReplacement(dir, 0).receipt).exit).toBe(0);
  const saved = json(join(dir, 'project.json'));
  expect(saved.current).toMatchObject({ parts: { built_from: [] } });
  expectPartsFresh(dir, EXAMPLE_NOW);
  editSourceLayer(dir);
  const report = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toContainEqual(expect.objectContaining({ ...STALE_PARTS, message: expect.stringContaining(LAYER) }));
});

producerTest('#1298 an old assemble without wrapper_pngs still warns through a replacement', () => {
  const dir = project();
  cpSync(join(dir, PARTS), join(dir, NEXT), { recursive: true });
  const file = join(dir, NEXT, 'run.json');
  const run = json(file);
  expect(run).toHaveProperty('wrapper_pngs');
  run.package = { ...run.package as JsonObject, version: '2.70.0' };
  delete run.wrapper_pngs;
  writeFileSync(file, JSON.stringify(run));
  const code = 'PARTS_WRAPPER_PNGS_UNBOUND';
  expect(recordCommand(['parts', dir, '--from', NEXT, '--config', ASSEMBLY_CONFIG], EXAMPLE_NOW - 1_000))
    .toMatchObject({ exit: 0, stderr: expect.stringContaining(`WARN ${code}`) });
  expect(record(dir, stageReplacement(dir, 0).receipt).exit).toBe(0);
  const report = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toContainEqual(expect.objectContaining({ code }));
  expect(report.warnings).not.toContainEqual(expect.objectContaining(STALE_PARTS));
});
