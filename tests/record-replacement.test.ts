import { decodePng, encodePng } from '@rig-c/core/plate';
import { expect, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { generateExampleCurrent } from '../scripts/generate-example-current.ts';
import { checkProject, isObject } from '../src/check.ts';
import { currentShapeFindings, PARTS_REPLACEMENT_SPEC, sha256, treeFiles } from '../src/current.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { partsReplacementApi } from '../src/record-replacement.ts';
import { handoff } from '../src/review.ts';
import { signoffCommand } from '../src/signoff.ts';
import { structureSnapshotCommand } from '../src/structure-snapshot.ts';
import { readTemplate, TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { gitEnv, run, tempDir, treeDigest } from './helpers.ts';
import { lazySuiteTempDir } from './lazy-suite-temp.ts';

const load = createRequire(import.meta.url);
const PARTS = 'outputs/parts';
const NEXT = `${PARTS}.next`;
const CHECK = 'check/parts-check.json';
const ASSEMBLY_CONFIG = 'specs/rig/assemble.json';
const DEPTH_CONFIG = 'specs/rig/depth-replacement-test.json';
const DEPTH_PART = 'lantern';

function json(path: string): JsonObject {
  return JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
}

const partsPackage = json(load.resolve('@rig-c/parts/package.json'));
const hasReplacementExport = isObject(partsPackage.exports) && Object.hasOwn(partsPackage.exports, './replace-parts');
const registryWithoutReplacement = partsPackage.version === '2.68.0' && !hasReplacementExport;
const producerTest = (name: string, body: () => void) => registryWithoutReplacement
  ? test.skip(`${name} (requires Parts #1635 export and CLI, absent in registry 2.68.0)`, body)
  : test(name, body, 30_000);

function project(): string {
  const dir = join(tempDir('record-replacement-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  return dir;
}

function record(dir: string, receipt: string, now = EXAMPLE_NOW) {
  return recordCommand(['parts', dir, '--from', NEXT, '--replacement-record', receipt, '--json'], now);
}

function unchangedOnRefusal(dir: string, receipt: string, code: string, message?: string): void {
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const outputs = treeDigest(join(dir, 'outputs'));
  expect(() => record(dir, receipt, EXAMPLE_NOW)).toThrow(expect.objectContaining({ code,
    ...(message ? { message: expect.stringContaining(message) } : {}),
  }));
  expect(readFileSync(file)).toEqual(before);
  expect(treeDigest(join(dir, 'outputs'))).toEqual(outputs);
}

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

function runParts(dir: string, args: string[]): void {
  const proc = Bun.spawnSync([process.execPath, load.resolve('@rig-c/parts/cli.ts'), ...args], {
    cwd: dir, env: { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH }, stdout: 'pipe', stderr: 'pipe',
  });
  if (proc.exitCode !== 0) throw new Error(`rig-parts ${args[0]} exited ${proc.exitCode}\n${proc.stdout}\n${proc.stderr}`);
}

/** #1635's documented edit request, using the current example's synthetic lantern crop. */
function stageReplacement(dir: string, channel: number, source = `${PARTS}/rig`) {
  const api = partsReplacementApi();
  const manifest = json(join(dir, source, 'parts.json')) as {
    rig_size: [number, number]; parts: { name: string; x: number; y: number; w: number; h: number }[];
  };
  const part = manifest.parts.find(part => part.name === 'lantern')!;
  const original = readFileSync(join(dir, source, 'parts/lantern.png'));
  const { width, height, data } = decodePng(original);
  data[channel] = (data[channel]! + 1) % 256;
  const edited = Buffer.from(encodePng(width, height, data));
  const edits = 'derived/replacement-edit';
  mkdirSync(join(dir, edits), { recursive: true });
  writeFileSync(join(dir, edits, 'lantern.png'), edited);
  writeFileSync(join(dir, edits, 'edits.json'), JSON.stringify({
    rig_size: manifest.rig_size, dir: '.', edits: [{ box: [part.x, part.y, part.w, part.h], receipt: {
      part: part.name, file: 'lantern.png', sha256: sha256(edited), from_sha256: sha256(original), editor: 'synthetic-editor',
    } }],
  }));
  const sourceDigest = api.replacementTreeDigest(join(dir, source));
  runParts(dir, ['replace-parts', '--parts', source, '--edits', `${edits}/edits.json`, '--out', `${NEXT}/rig`, '--source-sha256', sourceDigest]);
  runParts(dir, ['check-parts', '--parts', `${NEXT}/rig`, '--out', `${NEXT}/check`]);
  const pointer = json(join(dir, NEXT, 'rig/parts.json')).replacement_record;
  if (typeof pointer !== 'string') throw new Error('Parts did not write a replacement_record pointer');
  const receipt = `${NEXT}/rig/${pointer}`;
  const bytes = readFileSync(join(dir, receipt));
  const parsed = api.readReplacementRecord(bytes);
  expect(parsed.source_sha256).toBe(sourceDigest);
  expect(parsed.result_sha256).toBe(api.replacementTreeDigest(join(dir, NEXT, 'rig'), { result: true }));
  return { receipt, bytes, parsed };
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

const ADOPTED_PARTS = 'outputs/v6/out';
const NUMBERED_SIBLINGS = ['rig/rig.json', 'check/build/skeleton.model.json'];

function adoptedProject(): string {
  const dir = tempDir('record-adopted-replacement-');
  const source = join(dir, ADOPTED_PARTS);
  cpSync(join(TEMPLATES_DIR, 'example-draft/input'), source, { recursive: true });
  for (const path of NUMBERED_SIBLINGS) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), '{"fixture":"numbered rig output"}\n');
  }
  const record = readTemplate('project.json');
  record.versions = [{ n: 6, kind: 'rig', at: new Date(EXAMPLE_NOW - 1_000).toISOString(),
    built_by: 'synthetic-builder', built_with: { '@rig-c/parts': '2.68.0' }, outputs: treeFiles(dir, ADOPTED_PARTS),
  }];
  writeFileSync(join(dir, 'project.json'), JSON.stringify(record));
  expect(recordCommand(['parts', dir, '--adopt'], EXAMPLE_NOW).exit).toBe(0);
  return dir;
}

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

function depthProject(dir = project(), additionalConfig: JsonObject = {}): string {
  // Parts binds the turn configuration at assembly. Use the same config
  // for assembly and depth-apply so the source stamp remains valid.
  writeFileSync(join(dir, DEPTH_CONFIG), JSON.stringify({ ...json(join(dir, 'specs/rig/config.json')),
    turn: { body: { bone: 'body', pivot: 15, roles: { [DEPTH_PART]: 'surface' } } },
    ...additionalConfig,
  }));
  runParts(dir, ['assemble', '--source', 'inputs/painting.png', '--full', 'derived/layers',
    '--config', DEPTH_CONFIG, '--out', NEXT]);
  runParts(dir, ['check-parts', '--parts', `${NEXT}/rig`, '--out', `${NEXT}/check`]);
  expect(recordCommand(['parts', dir, '--from', NEXT, '--config', DEPTH_CONFIG], EXAMPLE_NOW - 1_000).exit).toBe(0);
  return dir;
}

function stageDepthReplacement(dir: string, source = `${PARTS}/rig`, relief = 2) {
  const { readReplacementRecord, replacementTreeDigest } = partsReplacementApi();
  const part = DEPTH_PART;
  const input = `derived/depth-replacement-${relief}`;
  const bundle = `${input}/bundle`;
  const map = `${input}/${part}.json`;
  const recipe = `${input}/recipe.json`;
  const manifest = json(join(dir, source, 'parts.json'));
  const { w, h } = (manifest.parts as { name: string; w: number; h: number }[]).find(row => row.name === part)!;
  const put = (path: string, data: object) => writeFileSync(join(dir, path), JSON.stringify(data));
  mkdirSync(join(dir, input), { recursive: true });
  put(recipe, { spec: 'rig-parts-depth/1', prepare: { longSide: 64, paddingFraction: 0, padding: 0 },
    groups: { body: { near: 'white', zScale: 30, pivot: 15 } },
    parts: { [part]: { map: `${part}.json`, source: 'depth', frame: 'part', group: 'body', median: 15, relief } }, clear: [] });
  put(map, { spec: 'rig-parts-map/1', width: w, height: h, channels: 1,
    data: Array.from({ length: w * h }, (_, i) => i / (w * h)) });
  runParts(dir, ['depth-prepare', '--parts', source, '--config', recipe, '--out', `${input}/prepared`]);
  runParts(dir, ['depth-bind', '--map', map, '--input', `${input}/prepared/${part}.png`, '--part', part]);
  runParts(dir, ['depth-apply', '--parts', source, '--manifest', `${input}/prepared/manifest.json`, '--config', recipe,
    '--rig-config', DEPTH_CONFIG, '--out', bundle, '--source-sha256', replacementTreeDigest(join(dir, source))]);
  cpSync(join(dir, bundle, 'set'), join(dir, NEXT, 'rig'), { recursive: true });
  runParts(dir, ['check-parts', '--parts', `${NEXT}/rig`, '--out', `${NEXT}/check`]);
  const pointer = json(join(dir, NEXT, 'rig/parts.json')).replacement_record;
  if (typeof pointer !== 'string') throw new Error('Parts did not write a depth replacement_record pointer');
  const receipt = `${NEXT}/rig/${pointer}`;
  const parsed = readReplacementRecord(readFileSync(join(dir, receipt)));
  expect(parsed.change).toBe('depth');
  expect(parsed.rederived).toEqual(['parts.json', `parts/${part}_depth.png`]);
  expect(parsed.source_sha256).toBe(replacementTreeDigest(join(dir, source)));
  expect(parsed.result_sha256).toBe(replacementTreeDigest(join(dir, NEXT, 'rig'), { result: true }));
  return { receipt, parsed };
}

const PLATE_MASK_FILES = [`${PARTS}/run.json`, `${PARTS}/rig/parts.json`, `${PARTS}/rig/figure_rig.png`];
const MASK_ASSEMBLE_FALLBACK = 'run rig-parts assemble with config.scene in a separate output directory and use --mask-from figure-mask:<assemble-out>/rig';

function runSuccessfully(args: string[], dir: string): string {
  const result = run(args, dir, gitEnv());
  expect(result.code, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`).toBe(0);
  return result.stdout.trim();
}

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

function printedDirection(dir: string): string {
  const next = nextCommand([dir], EXAMPLE_NOW + 1_000);
  expect(next.exit, next.stderr).toBe(0);
  expect(next.stdout).toMatch(/^next: .+ — stage: direction$/m);
  expect(next.stdout).toContain("input add '<background-image>'");
  return next.stdout;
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
  const dir = join(tempDir('record-depth-plate-mask-'), 'project');
  cpSync(directionPlateProject(), dir, { recursive: true });
  const plainCommit = runSuccessfully(['git', 'rev-parse', 'HEAD'], dir);
  const plain = (json(join(dir, 'project.json')).current as JsonObject).parts as JsonObject;
  const bindings = (plain.files as { path: string; sha256: string }[]).filter(row => PLATE_MASK_FILES.includes(row.path));
  expect(bindings.map(row => row.path).sort()).toEqual([...PLATE_MASK_FILES].sort());
  const { receipt } = stageDepthReplacement(dir);
  expect(record(dir, receipt).exit).toBe(0);
  const replacement = runSuccessfully(['git', 'log', '-1', '--format=%B'], dir);
  expect(replacement).toContain('command: record parts');
  expect(replacement).toContain(`--replacement-record ${receipt}`);
  expect(existsSync(join(dir, PARTS, 'run.json'))).toBe(false);

  const printed = printedDirection(dir);
  const archive = printed.split('\n').map(line => line.trim()).find(line => line.startsWith('scratch=$(mktemp -d)'));
  expect(archive).toBeDefined();
  expect(archive).toContain(` ${plainCommit}:./outputs/parts `);
  expect(printed).toContain('--mask-from "figure-mask:$scratch/outputs/parts/rig"');
  const scratch = runSuccessfully(['/bin/sh', '-c', `${archive} && printf '%s\\n' "$scratch"`], dir);
  try {
    for (const binding of bindings) {
      expect(sha256(readFileSync(join(scratch, binding.path)))).toBe(binding.sha256);
    }
  } finally {
    // The scratch folder belongs to the printed command, outside the test project.
    rmSync(scratch, { recursive: true });
  }

  const shallow = join(tempDir('record-shallow-plate-mask-'), 'project');
  runSuccessfully(['git', 'clone', '--no-local', '--depth=1', dir, shallow], dir);
  expect(run(['git', 'cat-file', '-e', plainCommit], shallow, gitEnv()).code).not.toBe(0);
  const noHistory = printedDirection(shallow);
  expect(noHistory).toContain(MASK_ASSEMBLE_FALLBACK);
  expect(noHistory).not.toContain('git --no-replace-objects archive');
}, 90_000);

depthTest('depth replacement records a Parts-produced depth set on top of a colour replacement', () => {
  const dir = depthProject();
  const { receipt: colourReceipt, bytes: colourBytes } = stageReplacement(dir, 0);
  expect(record(dir, colourReceipt).exit).toBe(0);
  const saved = json(join(dir, 'project.json'));
  const current = saved.current as JsonObject;
  const colour = treeFiles(dir, `${PARTS}/rig`).filter(file => file.path.endsWith('.png'));
  const colourPaths = new Set(colour.map(file => file.path));
  const { receipt, parsed } = stageDepthReplacement(dir);
  const now = EXAMPLE_NOW + 1_000;
  expect(record(dir, receipt, now).exit).toBe(0);
  const after = json(join(dir, 'project.json'));
  const parts = (after.current as JsonObject).parts as JsonObject;
  expect(parts.replacement).toMatchObject({
    change: 'depth', previous: current.parts, source_sha256: parsed.source_sha256, result_sha256: parsed.result_sha256,
  });
  expect(after).toEqual({ ...saved, current: { ...current, parts } });
  expect(treeFiles(dir, `${PARTS}/rig`).filter(file => colourPaths.has(file.path))).toEqual(colour);
  expect(readFileSync(join(dir, `${PARTS}${colourReceipt.slice(NEXT.length)}`))).toEqual(colourBytes);
  const checked = checkProject(dir, undefined, { now, readOnly: true });
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings.filter(finding => finding.code === 'OUTPUT_STALE').map(finding => finding.path).sort())
    .toEqual(['current.direction', 'current.motion', 'current.rig']);
});

depthTest('depth replacement refuses a receipt for a different source', () => {
  const dir = depthProject();
  const earlier = 'derived/earlier-parts';
  cpSync(join(dir, PARTS, 'rig'), join(dir, earlier), { recursive: true });
  expect(record(dir, stageReplacement(dir, 0).receipt).exit).toBe(0);
  const { receipt } = stageDepthReplacement(dir, earlier);
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_SOURCE_MISMATCH', 'source_sha256');
});

depthTest('depth replacement refuses changed colour with a matching result digest and reclassified file', () => {
  const dir = depthProject();
  const { receipt, parsed } = stageDepthReplacement(dir);
  const { readReplacementRecord, replacementTreeDigest } = partsReplacementApi();
  const staged = join(dir, NEXT, 'rig');
  const colour = 'parts/lantern.png';
  const file = join(staged, colour);
  const { width, height, data } = decodePng(readFileSync(file));
  const opaque = data.findIndex((value, index) => index % 4 === 3 && value === 255);
  expect(opaque).toBeGreaterThanOrEqual(3);
  data[opaque - 3] = data[opaque - 3]! ^ 1;
  writeFileSync(file, encodePng(width, height, data));

  // Repair the generic hash and path claims so only the producer's depth delta can reject the edit.
  const resultSha = replacementTreeDigest(staged, { result: true });
  expect(resultSha).not.toBe(parsed.result_sha256);
  expect(parsed.copied).toContain(colour);
  const tampered = { ...parsed, result_sha256: resultSha,
    copied: parsed.copied.filter(path => path !== colour), rederived: [...parsed.rederived, colour].sort(),
  };
  const bytes = Buffer.from(JSON.stringify(tampered));
  expect(readReplacementRecord(bytes)).toEqual(tampered);
  writeFileSync(join(dir, receipt), bytes);
  expect(replacementTreeDigest(staged, { result: true })).toBe(resultSha);
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_RESULT_MISMATCH', `DEPTH_RECORD_DELTA: ${colour}`);
});

const LAYER = 'derived/layers/lantern.png';
const STALE_PARTS = { code: 'OUTPUT_STALE', path: 'current.parts' };

function expectPartsFresh(dir: string, now: number): void {
  const report = checkProject(dir, undefined, { now, readOnly: true });
  expect(report.refusals).toEqual([]);
  expect(report.warnings).not.toContainEqual(expect.objectContaining(STALE_PARTS));
}

function editSourceLayer(dir: string): void {
  const file = join(dir, LAYER);
  const before = readFileSync(file);
  const { width, height, data } = decodePng(before);
  const alpha = data.findIndex((value, index) => index % 4 === 3 && value === 255);
  expect(alpha).toBeGreaterThanOrEqual(3);
  data[alpha - 3] = data[alpha - 3]! ^ 1;
  const edited = Buffer.from(encodePng(width, height, data));
  expect(sha256(edited)).not.toBe(sha256(before));
  writeFileSync(file, edited);
}

function expectReplacementStaleAfterLayerEdit(dir: string, now: number, commands: string[]): void {
  expectPartsFresh(dir, now);
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const outputs = treeDigest(join(dir, PARTS));
  editSourceLayer(dir);
  expect(() => handoff(dir, null, now)).toThrow(expect.objectContaining({ code: 'OUTPUT_STALE' }));
  const stale = expect.objectContaining({ ...STALE_PARTS, message: expect.stringContaining(LAYER) });
  const report = checkProject(dir, undefined, { now, readOnly: true });
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toContainEqual(stale);

  const result = nextCommand([dir, '--json'], now);
  expect(result.exit).toBe(0);
  const next = JSON.parse(result.stdout) as NextReport;
  expect(next.refusals).toEqual([]);
  expect(next.warnings).toContainEqual(stale);
  expect(next.moves[0]).toMatchObject({ field: 'current.parts', awaits: 'current.parts', command: null });
  const act = next.moves[0]!.act;
  const replay = /\bre-assemble\b[\s\S]*\bre-apply\b([\s\S]*)/i.exec(act);
  expect(replay).not.toBeNull();
  const producers = Array.from((replay?.[1] ?? '').matchAll(/\brig-parts (?:replace-parts|depth-apply)\b/g), match => match[0]);
  expect(producers).toEqual(commands);
  expect(act).toContain(`use the replacement_record path in ${NEXT}/rig/parts.json, resolved from ${NEXT}/rig and passed relative to the project`);
  if (commands.includes('rig-parts depth-apply')) {
    expect(act).toContain('depth-apply --source-sha256 <current Parts tree digest>');
    expect(act).toContain('use replacementTreeDigest from @rig-c/parts/replace-parts on the newly recorded outputs/parts/rig, without result mode');
    expect(act).toContain('stage the produced bundle’s set directory');
  } else {
    expect(act).not.toContain('--source-sha256');
  }
  expect(next.moves.some(move => move.command?.startsWith('rig-create handoff '))).toBe(false);
  expect(readFileSync(file)).toEqual(before);
  expect(treeDigest(join(dir, PARTS))).toEqual(outputs);
}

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
