import { afterAll, beforeAll, expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { EXAMPLE_SEETHROUGH } from '../scripts/generate-example-parts.ts';
import { ledgerCommand, ledgerRows, liveRows } from '../src/fix-ledger.ts';
import { recordCommand } from '../src/record.ts';
import { Refusal } from '../src/refusal.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { syntheticLedgerReport } from './fix-ledger-report-fixture.ts';
import { fixture } from './fixtures.ts';
import { tempDir } from './helpers.ts';

const load = createRequire(import.meta.url);
const { encodePng } = load('@rig-c/core/plate') as {
  encodePng: (width: number, height: number, rgba: Uint8Array) => Uint8Array;
};

const PARTS_BIN = join(import.meta.dir, '../node_modules/@rig-c/parts/bin/rig-parts.cjs');
export const RIG_PRODUCER = join(TEMPLATES_DIR, 'example-draft');
export const NEXT = 'outputs/parts.next';
export const RIG_NEXT = 'outputs/rig.next';
export const PAINTING = 'inputs/painting.png';
export const LAYERS_DIR = 'derived/layers';
export const LAYERS_MANIFEST = `${LAYERS_DIR}/layers.json`;
export const CONFIG = 'specs/rig/config.json';
export const FULL_PNGS = ['background.png', 'eye_l.png', 'eye_r.png', 'face.png', 'lantern.png', 'torso.png'];

export const sha = (bytes: Buffer | string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export const binding = (dir: string, path: string) => ({ path, sha256: sha(readFileSync(join(dir, path))) });
export const read = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
export const parts = (dir: string): JsonObject => (read(dir).current as JsonObject).parts as JsonObject;
export const rig = (dir: string): JsonObject => (read(dir).current as JsonObject).rig as JsonObject;
export const codes = (findings: { code: string }[], code: string): number => findings.filter(f => f.code === code).length;

export function write(dir: string, path: string, bytes: string | Buffer | Uint8Array): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), bytes);
}

export function produceParts(dir: string, head?: string): void {
  const env = { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH };
  const assembled = Bun.spawnSync([process.execPath, PARTS_BIN,
    'assemble', '--source', PAINTING, '--full', LAYERS_DIR, ...(head ? ['--head', head] : []), '--config', CONFIG, '--out', NEXT],
    { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' });
  if (assembled.exitCode !== 0) throw new Error(`assemble failed: ${assembled.stderr}\n${assembled.stdout}`);
  const checked = Bun.spawnSync([process.execPath, PARTS_BIN,
    'check-parts', '--parts', `${NEXT}/rig`, '--out', `${NEXT}/check`],
    { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' });
  if (checked.exitCode !== 0) throw new Error(`check-parts failed: ${checked.stderr}\n${checked.stdout}`);
}

let cachedTemplate: string | undefined;
export function usePartsTemplate() {
  beforeAll(() => { builtTemplate(); }, 30_000);
  afterAll(() => {
    if (cachedTemplate) rmSync(cachedTemplate, { recursive: true, force: true });
    cachedTemplate = undefined;
  });
}

/** Build one real producer assemble + check-parts tree from project-root relative paths, then clone per test. */
function builtTemplate(): string {
  if (cachedTemplate) return cachedTemplate;
  const dir = mkdtempSync(join(tmpdir(), 'record-parts-template-'));
  const size = EXAMPLE_SEETHROUGH.resolution;
  const plate = new Uint8Array(size * size * 4);
  const blocks = [
    { name: 'background', tag: 'author:background', x: 0, y: 0, w: 128, h: 128, rgb: [32, 48, 64] },
    { name: 'torso', tag: 'topwear', x: 40, y: 56, w: 48, h: 64, rgb: [64, 144, 192] },
    { name: 'lantern', tag: 'author:lantern', x: 96, y: 72, w: 16, h: 24, rgb: [240, 176, 64] },
    { name: 'face', tag: 'face', x: 44, y: 16, w: 40, h: 32, rgb: [224, 176, 144] },
    { name: 'eye_r', tag: 'eyewhite-r', x: 50, y: 28, w: 8, h: 8, rgb: [240, 240, 240] },
    { name: 'eye_l', tag: 'eyewhite-l', x: 70, y: 28, w: 8, h: 8, rgb: [240, 240, 240] },
  ];
  const layers = blocks.map(block => {
    const rgba = new Uint8Array(block.w * block.h * 4);
    for (let y = 0; y < block.h; y++) for (let x = 0; x < block.w; x++) {
      const colour = [...block.rgb, 255];
      rgba.set(colour, (y * block.w + x) * 4);
      plate.set(colour, ((y + block.y) * size + x + block.x) * 4);
    }
    const filename = `${block.name}.png`;
    write(dir, `${LAYERS_DIR}/${filename}`, encodePng(block.w, block.h, rgba));
    return { name: block.tag, filename, left: block.x, top: block.y, right: block.x + block.w, bottom: block.y + block.h, depth_median: null };
  });
  write(dir, LAYERS_MANIFEST, JSON.stringify({ width: size, height: size, layers }));
  write(dir, PAINTING, encodePng(size, size, plate));
  const rigCfg = JSON.parse(readFileSync(join(RIG_PRODUCER, 'config.json'), 'utf8')) as JsonObject;
  write(dir, CONFIG, `${JSON.stringify({
    ...rigCfg,
    seethrough: EXAMPLE_SEETHROUGH,
    assemble: { rig_scale: 1, plan: blocks.map(block => [block.name, 'full', block.tag]) },
  }, null, 2)}\n`);
  produceParts(dir);
  cachedTemplate = dir;
  return dir;
}

export function producerOut(dir: string, at = NEXT): void {
  cpSync(join(builtTemplate(), NEXT), join(dir, at), { recursive: true });
}

export function project({ withLedger = true } = {}): string {
  const dir = fixture(() => {}, 'example-numbered/example-project.json');
  if (!withLedger) {
    const reasonFile = join(tempDir(), 'retire-t1.txt');
    writeFileSync(reasonFile, 'This fixture exercises recording after the fix has been retired.\n');
    ledgerCommand(['retire', 'T1', dir, '--by', 'user', '--reason-file', reasonFile], testClock.now());
  }
  const src = builtTemplate();
  for (const rel of [PAINTING, LAYERS_DIR, CONFIG]) cpSync(join(src, rel), join(dir, rel), { recursive: true });
  producerOut(dir);
  return dir;
}

export const args = (dir: string, extra: string[] = []): string[] => ['parts', dir, '--from', NEXT, '--config', CONFIG, ...extra];
export function record(dir: string) {
  const now = testClock.now();
  const rows = liveRows(ledgerRows(read(dir), [], now) ?? [], now);
  const manifest = join(dir, NEXT, 'rig/parts.json');
  const ledgerArgs = rows.length && existsSync(manifest)
    ? ['--ledger-report', syntheticLedgerReport(dir, sha(readFileSync(manifest)), Object.fromEntries(rows.map(row => [row.id, 'pass'])))] : [];
  return recordCommand(args(dir, ledgerArgs), now);
}

export function refused(fn: () => unknown, code: string): void {
  try { fn(); } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    expect(error.code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}
