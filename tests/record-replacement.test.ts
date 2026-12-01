import { decodePng, encodePng } from '@rig-c/core/plate';
import { partsFileReferences, readPartsManifest, writeParts } from '@rig-c/parts/src/parts.ts';
import { expect, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject, isObject } from '../src/check.ts';
import { currentShapeFindings, PARTS_REPLACEMENT_SPEC, sha256, treeFiles } from '../src/current.ts';
import { recordCommand } from '../src/record.ts';
import { partsReplacementApi, type ReadReplacementRecord } from '../src/record-replacement.ts';
import { readTemplate, TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { tempDir, treeDigest } from './helpers.ts';

const load = createRequire(import.meta.url);
const PARTS = 'outputs/parts';
const NEXT = `${PARTS}.next`;
const CHECK = 'check/parts-check.json';
const ASSEMBLY_CONFIG = 'specs/rig/assemble.json';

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

function record(dir: string, receipt: string, now = EXAMPLE_NOW, readRecord?: ReadReplacementRecord) {
  return recordCommand(['parts', dir, '--from', NEXT, '--replacement-record', receipt, '--json'], now, readRecord);
}

function unchangedOnRefusal(dir: string, receipt: string, code: string, message?: string, readRecord?: ReadReplacementRecord): void {
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const outputs = treeDigest(join(dir, 'outputs'));
  expect(() => record(dir, receipt, EXAMPLE_NOW, readRecord)).toThrow(expect.objectContaining({ code,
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
    cwd: dir, stdout: 'pipe', stderr: 'pipe',
  });
  if (proc.exitCode !== 0) throw new Error(`rig-parts ${args[0]} exited ${proc.exitCode}\n${proc.stdout}\n${proc.stderr}`);
}

/** #1635's documented edit request, using the current example's synthetic lantern crop. */
function stageReplacement(dir: string, channel: number, source = `${PARTS}/rig`) {
  const api = load('@rig-c/parts/replace-parts') as {
    readReplacementRecord(bytes: Uint8Array): {
      source_sha256: string; result_sha256: string; copied: string[]; rederived: string[]; omitted: string[];
    };
    replacementTreeDigest(root: string, options?: { result: true }): string;
  };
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

// Model the signed decoder's output while keeping Parts' manifest and digest
// readers, the Parts check and Create's writer on their regular paths.
function stageSyntheticDepth(dir: string, options: { sourceSha?: string; rederiveColour?: boolean } = {}) {
  const { replacementTreeDigest } = partsReplacementApi();
  const source = `${PARTS}/rig`, staged = `${NEXT}/rig`;
  const sourceSha = options.sourceSha ?? replacementTreeDigest(join(dir, source));
  const pointer = `.parts-replacements/${sourceSha}.json`;
  const receipt = `${staged}/${pointer}`;
  const manifestPath = join(dir, staged, 'parts.json');
  const colourPath = 'parts/lantern.png';
  const image = 'lantern-field.png';
  const depthPath = `parts/${image}`;
  cpSync(join(dir, source), join(dir, staged), { recursive: true });
  const manifest = readPartsManifest(manifestPath);
  const part = manifest.parts.find(row => row.name === 'lantern')!;
  const { width, height, data } = decodePng(readFileSync(join(dir, staged, colourPath)));
  const gray = new Uint8Array(data.length).fill(128);
  for (let i = 3; i < gray.length; i += 4) gray[i] = 255;
  const sheet = Buffer.from(encodePng(width, height, gray));
  writeFileSync(join(dir, staged, depthPath), sheet);
  part.depth = { image, near: 'white', zScale: 30, sources: [{ from: part.from, image, sha256: sha256(sheet),
    crop: [0, 0, width, height], reading: { orderingMedian: null, sheetMedian: 128 / 255, relation: 'indeterminate' } }] };
  writeParts(manifestPath, { ...manifest, replacement_record: pointer });
  expect(partsFileReferences(join(dir, staged))).toContainEqual({ path: depthPath, role: 'depth' });

  const rederived = ['parts.json', depthPath];
  if (options.rederiveColour) {
    data[0] = (data[0]! + 1) % 256;
    writeFileSync(join(dir, staged, colourPath), encodePng(width, height, data));
    rederived.push(colourPath);
  }
  mkdirSync(dirname(join(dir, receipt)), { recursive: true });
  writeFileSync(join(dir, receipt), ''); // The real result digest requires an active receipt and excludes its bytes.
  const decoded = {
    spec: PARTS_REPLACEMENT_SPEC, change: 'depth', source_sha256: sourceSha,
    result_sha256: replacementTreeDigest(join(dir, staged), { result: true }),
    copied: treeFiles(dir, source).map(file => file.path.slice(source.length + 1)).filter(path => !rederived.includes(path)),
    rederived: rederived.sort(), omitted: [],
  };
  const bytes = Buffer.from(JSON.stringify(decoded));
  writeFileSync(join(dir, receipt), bytes);
  const readRecord: ReadReplacementRecord = (input) => {
    expect(input).toEqual(bytes);
    return decoded;
  };
  return { receipt, readRecord, decoded };
}

producerTest('synthetic depth receipt dispatches through the writer on top of a colour replacement', () => {
  const dir = project();
  const colour = stageReplacement(dir, 0);
  expect(record(dir, colour.receipt).exit).toBe(0);
  const previous = (json(join(dir, 'project.json')).current as JsonObject).parts;
  const { receipt, readRecord, decoded } = stageSyntheticDepth(dir);
  runParts(dir, ['check-parts', '--parts', `${NEXT}/rig`, '--out', `${NEXT}/check`]);
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_INVALID');
  expect(record(dir, receipt, EXAMPLE_NOW + 1_000, readRecord).exit).toBe(0);
  expect(json(join(dir, 'project.json')).current).toMatchObject({ parts: { replacement: {
    change: 'depth', previous, source_sha256: decoded.source_sha256, result_sha256: decoded.result_sha256,
  } } });
  expect(readFileSync(join(dir, `${PARTS}${colour.receipt.slice(NEXT.length)}`))).toEqual(colour.bytes);
});

producerTest('synthetic depth receipt refuses the wrong source digest before writing', () => {
  const dir = project();
  const { receipt, readRecord } = stageSyntheticDepth(dir, { sourceSha: sha256('a different Parts source') });
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_SOURCE_MISMATCH', 'source_sha256', readRecord);
});

producerTest('synthetic depth receipt refuses rederived colour with a matching result digest', () => {
  const dir = project();
  const { receipt, readRecord } = stageSyntheticDepth(dir, { rederiveColour: true });
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_RESULT_MISMATCH',
    'parts/lantern.png is not a depth sheet that can be rederived', readRecord);
});

// The shared spec also names the older colour decoder. Probe the signed Parts
// CLI option so the depth controls run when the source pin gains #1642.
const depthHelp = Bun.spawnSync([process.execPath, load.resolve('@rig-c/parts/cli.ts'),
  'depth-apply', '--help', '--source-sha256', '0'.repeat(64)], { stdout: 'pipe', stderr: 'pipe' });
const noDepthFlag = depthHelp.exitCode === 2 && depthHelp.stdout.toString().includes('depth-apply does not take "--source-sha256"');
if (depthHelp.exitCode !== 0 && !noDepthFlag) {
  throw new Error(`rig-parts depth-apply capability probe exited ${depthHelp.exitCode}\n${depthHelp.stdout}\n${depthHelp.stderr}`);
}
const depthTest = (name: string, body: () => void) => noDepthFlag
  ? test.skip(`${name} (requires Parts #1642 depth-apply --source-sha256)`, body)
  : test(name, body, 30_000);

function stageDepthReplacement(dir: string, source = `${PARTS}/rig`): string {
  const { replacementTreeDigest } = load('@rig-c/parts/replace-parts') as {
    replacementTreeDigest(root: string): string;
  };
  const part = 'lantern';
  const rigConfig = 'specs/rig/depth-replacement-test.json';
  const input = 'derived/depth-replacement';
  const bundle = `${input}/bundle`;
  const map = `${input}/${part}.json`;
  const recipe = `${input}/recipe.json`;
  const manifest = json(join(dir, source, 'parts.json'));
  const { w, h } = (manifest.parts as { name: string; w: number; h: number }[]).find(row => row.name === part)!;
  const put = (path: string, data: object) => writeFileSync(join(dir, path), JSON.stringify(data));
  mkdirSync(join(dir, input), { recursive: true });
  put(rigConfig, { ...json(join(dir, 'specs/rig/config.json')),
    turn: { body: { bone: 'body', pivot: 15, roles: { [part]: 'surface' } } } });
  put(recipe, { spec: 'rig-parts-depth/1', prepare: { longSide: 64, paddingFraction: 0, padding: 0 },
    groups: { body: { near: 'white', zScale: 30, pivot: 15 } },
    parts: { [part]: { map: `${part}.json`, source: 'depth', frame: 'part', group: 'body', median: 15, relief: 2 } }, clear: [] });
  put(map, { spec: 'rig-parts-map/1', width: w, height: h, channels: 1,
    data: Array.from({ length: w * h }, (_, i) => i / (w * h)) });
  runParts(dir, ['depth-prepare', '--parts', source, '--config', recipe, '--out', `${input}/prepared`]);
  runParts(dir, ['depth-bind', '--map', map, '--input', `${input}/prepared/${part}.png`, '--part', part]);
  runParts(dir, ['depth-apply', '--parts', source, '--manifest', `${input}/prepared/manifest.json`, '--config', recipe,
    '--rig-config', rigConfig, '--out', bundle, '--source-sha256', replacementTreeDigest(join(dir, source))]);
  cpSync(join(dir, bundle, 'set'), join(dir, NEXT, 'rig'), { recursive: true });
  runParts(dir, ['check-parts', '--parts', `${NEXT}/rig`, '--out', `${NEXT}/check`]);
  const pointer = json(join(dir, NEXT, 'rig/parts.json')).replacement_record;
  if (typeof pointer !== 'string') throw new Error('Parts did not write a depth replacement_record pointer');
  return `${NEXT}/rig/${pointer}`;
}

depthTest('depth replacement records a Parts-produced depth set on top of a colour replacement', () => {
  const dir = project();
  const { receipt: colourReceipt, bytes: colourBytes } = stageReplacement(dir, 0);
  expect(record(dir, colourReceipt).exit).toBe(0);
  const saved = json(join(dir, 'project.json'));
  const current = saved.current as JsonObject;
  const colour = treeFiles(dir, `${PARTS}/rig`).filter(file => file.path.endsWith('.png'));
  const colourPaths = new Set(colour.map(file => file.path));
  const receipt = stageDepthReplacement(dir);
  const now = EXAMPLE_NOW + 1_000;
  expect(record(dir, receipt, now).exit).toBe(0);
  const after = json(join(dir, 'project.json'));
  const parts = (after.current as JsonObject).parts as JsonObject;
  expect(parts.replacement).toMatchObject({ change: 'depth', previous: current.parts });
  expect(after).toEqual({ ...saved, current: { ...current, parts } });
  expect(treeFiles(dir, `${PARTS}/rig`).filter(file => colourPaths.has(file.path))).toEqual(colour);
  expect(readFileSync(join(dir, `${PARTS}${colourReceipt.slice(NEXT.length)}`))).toEqual(colourBytes);
  const checked = checkProject(dir, undefined, { now, readOnly: true });
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings.filter(finding => finding.code === 'OUTPUT_STALE').map(finding => finding.path).sort())
    .toEqual(['current.direction', 'current.motion', 'current.rig']);
});

depthTest('depth replacement refuses a receipt for a different source', () => {
  const dir = project();
  const earlier = 'derived/earlier-parts';
  cpSync(join(dir, PARTS, 'rig'), join(dir, earlier), { recursive: true });
  expect(record(dir, stageReplacement(dir, 0).receipt).exit).toBe(0);
  const receipt = stageDepthReplacement(dir, earlier);
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_SOURCE_MISMATCH', 'source_sha256');
});

depthTest('depth replacement refuses a non-depth mutation in the staged copy', () => {
  const dir = project();
  const receipt = stageDepthReplacement(dir);
  appendFileSync(join(dir, NEXT, 'rig/parts/lantern.png'), 'tampered staged copy');
  unchangedOnRefusal(dir, receipt, 'RECORD_REPLACEMENT_RESULT_MISMATCH');
});
