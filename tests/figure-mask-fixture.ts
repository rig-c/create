import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { FIGURE_MASK_MATTE_RECEIPT_SINCE, FIGURE_MASK_SINCE } from '../src/figure-mask.ts';
import type { JsonObject } from '../src/templates.ts';
import { derivedCommand, testClock } from './clock.ts';
import { externalMaskEvidence } from './external-receipt-fixture.ts';
import { arr, fixture, obj, resignAfterChange, version, waypoint, type Mutate } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { repackageFixtureVersion } from './review-fixture.ts';

const load = createRequire(import.meta.url);
const { MATTE_GRAPH_ID, MATTE_NODE, MATTE_MODEL, matteGraph, matteGraphHash, matteParams, publishMatte } = load('@rig-c/parts/src/matte.ts') as typeof import('../node_modules/@rig-c/parts/src/matte.ts');
const { newRaster } = load('@rig-c/parts/src/raster/types.ts') as typeof import('../node_modules/@rig-c/parts/src/raster/types.ts');
const { encodePngBytes } = load('@rig-c/parts/src/raster/png.ts') as typeof import('../node_modules/@rig-c/parts/src/raster/png.ts');
export const sha = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const json = (value: unknown) => `${JSON.stringify(value)}\n`;
// Opaque synthetic bytes exercise binding only. PNG validity is parts' contract.
export const mask = 'synthetic figure support';
export function project(setup: JsonObject = { figure_mask: { path: 'figure.png', sha256: sha(mask) } }, mutate: Mutate = () => {}, ground = 'busy', files: Record<string, Uint8Array> = {}): string {
  const config = json({ assemble: { project: 'visible', ground }, requirements: 'requirements.json' });
  return repackageFixtureVersion(fixture((p) => {
    const guide = obj(waypoint(p, 'assemble').guide);
    obj(guide.value).project = 'visible';
    obj(guide.value).ground = ground;
    arr(guide.asks).push({ id: 'ground', state: 'user' });
    const v = version(p, 1);
    v.at = FIGURE_MASK_SINCE;
    obj(v.provenance).config = { path: 'evidence/mask/config.json', sha256: sha(config) };
    p.derived = [{ kind: 'prepared-input', path: 'evidence/mask/figure.png', sha256: sha(mask), source: { path: 'painting.txt', sha256: sha('original') }, operation: 'Synthetic matte alpha >= 128 minus no foreground plane' }];
    mutate(p);
  }, 'legacy-example-project.json', {
    'evidence/mask/config.json': config,
    'evidence/mask/requirements.json': json({ setup_painting: { required: true, ...setup } }),
    'evidence/mask/figure.png': mask,
    'painting.txt': 'original',
    'foreground.txt': 'foreground',
    ...files,
  }), 1);
}

export function matteProject(at = FIGURE_MASK_MATTE_RECEIPT_SINCE): string {
  const producer = tempDir();
  const painting = newRaster(2, 2);
  painting.data.fill(255);
  const bytes = encodePngBytes(painting);
  const paintingPath = join(producer, 'painting.png');
  const output = join(producer, 'matte');
  const graph = matteGraph('painting.png', 'synthetic');
  writeFileSync(paintingPath, bytes);
  const receipt = publishMatte(output, paintingPath, bytes, bytes, {
    model: { node: MATTE_NODE, name: MATTE_MODEL, checkpoint_sha256: 'a'.repeat(64), checkpoint_sha256_from: 'declared' },
    params: matteParams(64, 10),
    graph: { id: MATTE_GRAPH_ID, api: graph, sha256: matteGraphHash(graph) },
    gpu: 'synthetic', input_transform: null, input_sha256: sha(bytes),
  });
  const dir = project({ figure_mask: { path: 'matte/mask.png', sha256: receipt.output.sha256 } }, p => {
    p.derived = [];
    version(p, 1).at = at;
  }, 'busy', {
    'evidence/mask/painting.png': bytes,
    'evidence/mask/matte/model-mask.png': readFileSync(join(output, 'model-mask.png')),
    'evidence/mask/matte/mask.png': readFileSync(join(output, 'mask.png')),
    'evidence/mask/matte/receipt.json': readFileSync(join(output, 'receipt.json')),
  });
  derivedCommand(['add', dir, '--source', 'evidence/mask/painting.png', '--file', 'evidence/mask/matte/mask.png', '--receipt', 'evidence/mask/matte/receipt.json']);
  return dir;
}

export function externalMaskProject(at: string): string {
  const { paintingBytes, maskBytes, receipt } = externalMaskEvidence();
  const dir = project({ figure_mask: { path: 'external/mask.png', sha256: receipt.file.sha256 } }, p => {
    p.derived = [];
    version(p, 1).at = at;
  }, 'busy', {
    'evidence/mask/painting.png': paintingBytes,
    'evidence/mask/external/mask.png': maskBytes,
    'evidence/mask/external/receipt.json': Buffer.from(json(receipt)),
  });
  derivedCommand(['add', dir, '--source', 'evidence/mask/painting.png', '--file', 'evidence/mask/external/mask.png', '--receipt', 'evidence/mask/external/receipt.json']);
  return dir;
}

export const HISTORICAL_MASK_AT = '2026-11-19T00:00:00Z';
export const HISTORICAL_MASK_FIXTURES = join(import.meta.dir, 'fixtures/historical-review/figure-mask');
export const historicalMaskEvidence = {
  external: ['painting.png', 'external/receipt.json'],
  matte: ['matte/model-mask.png'],
} as const;
type HistoricalMaskKind = keyof typeof historicalMaskEvidence;

export interface HistoricalMaskFixture {
  writer: string;
  version: JsonObject;
  derived: JsonObject['derived'];
  corruptions: Record<string, { original_sha256: string; sha256: string; base64: string }>;
}

export function intactHistoricalMaskProject(kind: HistoricalMaskKind): string {
  // The retained derived-input writer ran at this instant. Keep the historical
  // snapshot independent of the moving clock for the current worked example.
  const previous = testClock.now();
  testClock.set('2026-11-28T12:00:00.000Z');
  try {
    return resignAfterChange(kind === 'external' ? externalMaskProject(HISTORICAL_MASK_AT) : matteProject(HISTORICAL_MASK_AT));
  } finally {
    testClock.set(previous);
  }
}

/** Restore the writer's complete v1 and derived records over the shared synthetic setup. */
export function historicalMaskProject<K extends HistoricalMaskKind>(kind: K, changed: (typeof historicalMaskEvidence)[K][number]): string {
  const snapshot = JSON.parse(readFileSync(join(HISTORICAL_MASK_FIXTURES, `${kind}.json`), 'utf8')) as HistoricalMaskFixture;
  const dir = intactHistoricalMaskProject(kind);
  const projectFile = join(dir, 'project.json');
  const record = JSON.parse(readFileSync(projectFile, 'utf8')) as JsonObject;
  record.versions = arr(record.versions).map(entry => obj(entry).n === 1 ? snapshot.version : entry);
  record.derived = snapshot.derived;
  const corruption = snapshot.corruptions[changed]!;
  const evidence = join(dir, 'evidence/mask', changed);
  const bytes = Buffer.from(corruption.base64, 'base64');
  if (sha(readFileSync(evidence)) !== corruption.original_sha256 || sha(bytes) !== corruption.sha256) {
    throw Error(`Historical ${kind} figure-mask evidence drifted at ${changed}`);
  }
  writeFileSync(projectFile, `${JSON.stringify(record, null, 2)}\n`);
  writeFileSync(evidence, bytes);
  return dir;
}
