import { expect, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject, isObject } from '../src/check.ts';
import { sha256, treeFiles } from '../src/current.ts';
import { recordCommand } from '../src/record.ts';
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

function record(dir: string, receipt: string, now = EXAMPLE_NOW) {
  return recordCommand(['parts', dir, '--from', NEXT, '--replacement-record', receipt, '--json'], now);
}

function unchangedOnRefusal(dir: string, receipt: string, code: string, message?: string): void {
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const outputs = treeDigest(join(dir, 'outputs'));
  expect(() => record(dir, receipt)).toThrow(expect.objectContaining({ code,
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
  const { decodePng, encodePng } = load('@rig-c/core/plate') as {
    decodePng(bytes: Uint8Array): { width: number; height: number; data: Uint8Array };
    encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array;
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
