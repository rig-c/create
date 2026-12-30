import { expect, test } from 'bun:test';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { outputSetHash } from '../src/current.ts';
import { PINNED_PACKAGES } from '../src/pins.ts';
import { recordCommand } from '../src/record.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { treeDigest } from './helpers.ts';
import { NEXT, PAINTING, LAYERS_DIR, LAYERS_MANIFEST, CONFIG, FULL_PNGS, sha, binding, parts, codes, write, produceParts, usePartsTemplate, producerOut, project, args, record, refused } from './record-parts-fixture.ts';

usePartsTemplate();

test('record parts writes current.parts with the §1.3 shape and renames the producer output into outputs/parts', () => {
  const dir = project({ withLedger: false });
  const before = checkProject(dir);
  const producerBytes = treeDigest(join(dir, NEXT));
  const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as JsonObject;
  expect(run.wrapper_pngs).toEqual(FULL_PNGS.map(path =>
    ({ role: 'full', path, sha256: binding(dir, `${LAYERS_DIR}/${path}`).sha256 })));
  const result = record(dir);
  expect(result.exit).toBe(0);
  expect(existsSync(join(dir, NEXT))).toBe(false);
  expect(treeDigest(join(dir, 'outputs/parts'))).toEqual(producerBytes);
  const node = parts(dir);
  expect(Object.keys(node)).toEqual(['at', 'built_by', 'built_with', 'files', 'files_sha256', 'built_from', 'run', 'report']);
  expect(node.built_with).toEqual({ '@rig-c/parts': PINNED_PACKAGES['@rig-c/parts'] });
  expect(node.built_from).toEqual([
    ...FULL_PNGS.map(path => `${LAYERS_DIR}/${path}`), LAYERS_MANIFEST, PAINTING, CONFIG,
  ].sort().map(path => binding(dir, path)));
  expect(result.stdout).toMatch(/^record parts: outputs\/parts recorded \(\d+ files, \d+ bytes\); built from 9 inputs$/);
  expect(node.run).toEqual({ path: 'outputs/parts/run.json', sha256: sha(readFileSync(join(dir, 'outputs/parts/run.json'))) });
  expect(node.report).toEqual({ path: 'outputs/parts/check/parts-check.json', sha256: sha(readFileSync(join(dir, 'outputs/parts/check/parts-check.json'))) });
  const files = node.files as { path: string; sha256: string }[];
  expect(files.some(f => f.path === 'outputs/parts/rig/parts.json')).toBe(true);
  expect(files.some(f => f.path === 'outputs/parts/run.json')).toBe(true);
  expect(node.files_sha256).toBe(outputSetHash(files.filter(f => !f.path.endsWith('/run.json'))));
  const after = checkProject(dir);
  expect(after.refusals).toEqual(before.refusals);
  expect(codes(after.warnings, 'OUTPUT_STALE')).toBe(0);
  expect(codes(after.warnings, 'REBUILD_ARGS_UNRECORDED')).toBe(0);
});

test('#1374 record parts --json returns the complete record with input paths and hashes', () => {
  const dir = project({ withLedger: false });
  const result = recordCommand(args(dir, ['--json']), testClock.now());
  expect(result.exit).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(parts(dir));
  expect(parts(dir).built_from).toEqual([
    ...FULL_PNGS.map(path => `${LAYERS_DIR}/${path}`), LAYERS_MANIFEST, PAINTING, CONFIG,
  ].sort().map(path => binding(dir, path)));
});

test('record parts accepts a synthetic /2 unknown-route report and binds its exact bytes', () => {
  const dir = project({ withLedger: false });
  const path = 'check/parts-check.json';
  const { stage, inputs, parts: summary, refusals, reported, holes, exit_code } =
    JSON.parse(readFileSync(join(dir, NEXT, path), 'utf8'));
  const bytes = JSON.stringify({
    spec: 'rig-parts-parts-check/2', stage, inputs, parts: summary, route: { value: 'unknown', source: null },
    refusals, reported, holes, not_applicable: [], exit_code,
  });
  write(dir, `${NEXT}/${path}`, bytes);
  expect(record(dir).exit).toBe(0);
  expect(parts(dir).report).toEqual({ path: `outputs/parts/${path}`, sha256: sha(bytes) });
  expect(readFileSync(join(dir, 'outputs/parts', path), 'utf8')).toBe(bytes);
});

test('the signed example with live row T1 refuses a missing ledger report without changing either parts tree or the record', () => {
  const dir = project();
  const file = join(dir, 'project.json');
  cpSync(join(TEMPLATES_DIR, 'example-numbered/example-project.json'), file);
  producerOut(dir, 'outputs/parts');
  write(dir, 'outputs/parts/previous.txt', 'previous output');
  const original = readFileSync(file);
  const installed = treeDigest(join(dir, 'outputs/parts'));
  const staged = treeDigest(join(dir, NEXT));
  refused(() => recordCommand(args(dir), testClock.now()), 'CURRENT_PARTS_LEDGER_REPORT_MISSING');
  expect(readFileSync(file)).toEqual(original);
  expect(treeDigest(join(dir, 'outputs/parts'))).toEqual(installed);
  expect(treeDigest(join(dir, NEXT))).toEqual(staged);
});

test('a second record replaces outputs/parts and deletes the old tree, leaving no copy beside it', () => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  producerOut(dir);
  const support = 'rig/part_support_domains.json';
  const updated = `${readFileSync(join(dir, NEXT, support), 'utf8').trimEnd()}\n\n`;
  write(dir, `${NEXT}/${support}`, updated);
  const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as { outputs: { path: string; sha256: string }[] };
  run.outputs.find(o => o.path === support)!.sha256 = sha(updated);
  write(dir, `${NEXT}/run.json`, JSON.stringify(run));
  const report = JSON.parse(readFileSync(join(dir, NEXT, 'check/parts-check.json'), 'utf8')) as { inputs: { path: string; sha256: string | null }[] };
  report.inputs.find(i => i.path === 'part_support_domains.json')!.sha256 = sha(updated);
  write(dir, `${NEXT}/check/parts-check.json`, JSON.stringify(report));
  expect(record(dir).exit).toBe(0);
  expect(readFileSync(join(dir, `outputs/parts/${support}`), 'utf8')).toBe(updated);
  expect(readdirSync(join(dir, 'outputs')).filter(name => name.startsWith('parts')).sort()).toEqual(['parts']);
});

test('a new-convention assemble record (--out-relative paths and <dir>/layers.json) records and rebinds in place with built_from unchanged', () => {
  const dir = project({ withLedger: false });
  const head = 'derived/head';
  const headManifest = `${head}/layers.json`;
  const fullPng = 'detail/lantern.png';
  const headPng = 'portraits/face crop.png';
  const full = JSON.parse(readFileSync(join(dir, LAYERS_MANIFEST), 'utf8')) as {
    width: number; height: number; layers: { filename: string }[];
  };
  const lantern = full.layers.find(layer => layer.filename === 'lantern.png')!;
  write(dir, `${LAYERS_DIR}/${fullPng}`, readFileSync(join(dir, LAYERS_DIR, lantern.filename)));
  lantern.filename = fullPng;
  write(dir, LAYERS_MANIFEST, JSON.stringify(full));
  const face = full.layers.find(layer => layer.filename === 'face.png')!;
  const faceBytes = readFileSync(join(dir, LAYERS_DIR, face.filename));
  write(dir, `${head}/${headPng}`, faceBytes);
  write(dir, `${head}/portraits/unused.png`, faceBytes);
  write(dir, headManifest, JSON.stringify({ ...full, layers: [{ ...face, filename: headPng }] }));
  const config = JSON.parse(readFileSync(join(dir, CONFIG), 'utf8')) as JsonObject;
  (config.seethrough as JsonObject).head_box = [0, 0, full.width, full.height];
  write(dir, CONFIG, JSON.stringify(config));
  rmSync(join(dir, NEXT), { recursive: true });
  produceParts(dir, head);

  const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as JsonObject;
  expect(run.inputs).toEqual([
    { role: 'source', path: '../../inputs/painting.png', sha256: binding(dir, PAINTING).sha256 },
    { role: 'full', path: '../../derived/layers/layers.json', sha256: binding(dir, LAYERS_MANIFEST).sha256 },
    { role: 'head', path: '../../derived/head/layers.json', sha256: binding(dir, headManifest).sha256 },
  ]);
  const fullPngs = FULL_PNGS.map(path => path === 'lantern.png' ? fullPng : path).sort();
  expect(run.wrapper_pngs).toEqual([
    ...fullPngs.map(path => ({ role: 'full', path, sha256: binding(dir, `${LAYERS_DIR}/${path}`).sha256 })),
    { role: 'head', path: headPng, sha256: binding(dir, `${head}/${headPng}`).sha256 },
  ]);

  expect(record(dir).exit).toBe(0);
  expect(existsSync(join(dir, NEXT))).toBe(false);
  const initialBuiltFrom = parts(dir).built_from;
  expect(initialBuiltFrom).toEqual([
    ...fullPngs.map(path => `${LAYERS_DIR}/${path}`), `${head}/${headPng}`, headManifest, LAYERS_MANIFEST, PAINTING, CONFIG,
  ].sort().map(path => binding(dir, path)));

  // §4.4 in-place rebind (--from outputs/parts --config specs/rig/config.json): same depth as outputs/parts.next, so built_from is unchanged.
  expect(recordCommand(['parts', dir, '--from', 'outputs/parts', '--config', CONFIG], testClock.now()).exit).toBe(0);
  expect(parts(dir).built_from).toEqual(initialBuiltFrom);
  expect(checkProject(dir).refusals.filter(f => f.code === 'CURRENT_MALFORMED')).toEqual([]);
  const { warnings } = checkProject(dir);
  expect(codes(warnings, 'OUTPUT_STALE')).toBe(0);
  expect(codes(warnings, 'PARTS_WRAPPER_PNGS_UNBOUND')).toBe(0);
});

test('an old-convention assemble record (cwd-relative paths and See-through directory path) still records and rebinds in place', () => {
  const dir = project({ withLedger: false });
  const headDir = 'derived/head';
  const headManifest = `${headDir}/layers.json`;
  write(dir, headManifest, '{"width":128,"height":128,"layers":[]}\n');
  const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as {
    inputs: { role: string; path: string; sha256: string }[];
    wrapper_pngs?: unknown;
  };
  delete run.wrapper_pngs;
  run.inputs = [
    { role: 'source', path: PAINTING, sha256: sha(readFileSync(join(dir, PAINTING))) },
    { role: 'full', path: LAYERS_DIR, sha256: sha(readFileSync(join(dir, LAYERS_MANIFEST))) },
    { role: 'head', path: headDir, sha256: sha(readFileSync(join(dir, headManifest))) },
  ];
  write(dir, `${NEXT}/run.json`, JSON.stringify(run));

  expect(record(dir)).toMatchObject({ exit: 0, stderr: expect.stringContaining('WARN PARTS_WRAPPER_PNGS_UNBOUND') });
  const expectedBuiltFrom = [
    { path: headManifest, sha256: sha(readFileSync(join(dir, headManifest))) },
    { path: LAYERS_MANIFEST, sha256: sha(readFileSync(join(dir, LAYERS_MANIFEST))) },
    { path: PAINTING, sha256: sha(readFileSync(join(dir, PAINTING))) },
    { path: CONFIG, sha256: sha(readFileSync(join(dir, CONFIG))) },
  ];
  expect(parts(dir).built_from).toEqual(expectedBuiltFrom);

  expect(recordCommand(['parts', dir, '--from', 'outputs/parts', '--config', CONFIG], testClock.now()).exit).toBe(0);
  expect(parts(dir).built_from).toEqual(expectedBuiltFrom);
  expect(checkProject(dir).warnings).toContainEqual(expect.objectContaining({
    code: 'PARTS_WRAPPER_PNGS_UNBOUND', path: 'outputs/parts/run.json.wrapper_pngs',
  }));
});
