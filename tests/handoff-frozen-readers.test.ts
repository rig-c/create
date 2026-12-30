import { expect, test } from 'bun:test';
import { cpSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../src/current.ts';
import { tempDir } from './helpers.ts';
import { cliAt } from './handoff-refusal-parity-fixture.ts';

type Reader = 'check' | 'handoff' | 'next';

type FrozenFindingKey = { code: string; path?: string };

type Baseline = { exit: number; refusals: FrozenFindingKey[]; warnings: FrozenFindingKey[] };

type Snapshot = { files: Record<string, string>; released: Record<Reader, Baseline> };

type Manifest = {
  clock: string;
  readerClock: string;
  producerLockSha256: string;
  snapshots: Record<'accepted' | 'motion-open', Snapshot>;
};
const frozen = join(import.meta.dir, 'fixtures/create-3.0.0');
const manifest = JSON.parse(readFileSync(join(frozen, 'manifest.json'), 'utf8')) as Manifest;
const readers = { check: ['interview', '--check'], handoff: ['handoff'], next: ['next'] };
const fileSha256 = (file: string) => sha256(readFileSync(file));

function frozenFiles(root: string, folder = ''): string[] {
  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap(entry => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return frozenFiles(root, path);
    if (!entry.isFile()) throw new Error(`unexpected frozen entry: ${path}`);
    return [path];
  });
}

test('#1516 frozen registry snapshots match their SHA-256 seals', () => {
  expect(fileSha256(join(frozen, 'producer-lock.json'))).toBe(manifest.producerLockSha256);
  expect(Object.keys(manifest.snapshots).sort()).toEqual(['accepted', 'motion-open']);
  for (const [name, snapshot] of Object.entries(manifest.snapshots)) {
    const root = join(frozen, name);
    const inventory = frozenFiles(root).sort();
    expect(inventory).toEqual(Object.keys(snapshot.files).sort());
    expect(Object.fromEntries(inventory.map(path => [path, fileSha256(join(root, path))]))).toEqual(snapshot.files);
  }
});

test('#1516 the writer clock follows every *_SINCE in src', () => {
  const src = join(import.meta.dir, '../src');
  const anchor = Date.parse(manifest.clock);
  const declarations = frozenFiles(src).filter(path => path.endsWith('.ts')).flatMap(path =>
    [...readFileSync(join(src, path), 'utf8').matchAll(/^\s*(?:export\s+)?const\s+(\w+_SINCE)\b[^=\n]*=\s*([^;\n]+)/gm)]
      .map(([, name, initializer]) => ({ name, path, initializer })));
  expect(declarations.length).toBeGreaterThan(0);
  const uncovered = declarations.filter(({ initializer }) => {
    const date = /^['"]([^'"]+)['"]/.exec(initializer!)?.[1];
    return date === undefined || !(Date.parse(date) < anchor);
  });
  expect(uncovered).toEqual([]);
});

for (const reader of Object.keys(readers) as Reader[]) {
  for (const [name, fixture] of Object.entries(manifest.snapshots)) {
    test(`#1516 ${name} ${reader} keeps the published 3.0.0 result and adds only warnings`, () => {
      const dir = join(tempDir('rig-create-frozen-3-'), name);
      cpSync(join(frozen, name), dir, { recursive: true });
      const { code: exit, stdout, stderr } = cliAt(dir, manifest.readerClock, {}, ...readers[reader], '--json');
      expect(stdout, stderr).not.toBe('');
      const report = JSON.parse(stdout) as { refusals?: FrozenFindingKey[]; warnings?: FrozenFindingKey[] };
      const keys = (rows: FrozenFindingKey[] = []) => rows.map(({ code, path }) => ({ code, ...(path === undefined ? {} : { path }) }));
      const activated = reader === 'check' ? [
        'PLANNED_SEETHROUGH_LAYERS_MISSING', 'PLANNED_RIG_PHYSICS_UNDECLARED', 'COMMENT_CLOSURE_RESPONSE_UNATTESTED',
        'RIG_PARTS_MEMBERSHIP_CHANGED', ...(name === 'motion-open' ? ['OUTPUT_COMMENT_OPEN'] : []),
      ] : [];
      expect({ exit, refusals: keys(report.refusals) }).toEqual({ exit: fixture.released[reader].exit, refusals: fixture.released[reader].refusals });
      for (const warning of fixture.released[reader].warnings) expect(keys(report.warnings)).toContainEqual(warning);
      for (const code of activated) expect(keys(report.warnings).map(row => row.code)).toContain(code);
    });
  }
}
