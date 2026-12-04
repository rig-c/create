import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export type CiMode = 'source' | 'registry';

export const SHARD_COUNT = 6;
export const CONTROL_SHARD = 1;
export const CONTROL_FILES = ['tests/motion-seam-source.test.ts', 'tests/tmp-leak-check.test.ts'] as const;

const TEST_FILE = /[._](?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/;
const NEW_FILE_MS = 1000;

export interface ShardPlan {
  id: number;
  files: string[];
  estimatedMs: number;
}

export function discoverTestFiles(root: string): string[] {
  const files: string[] = [];
  function scan(dir: string) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) scan(path);
      } else if (entry.isFile() && TEST_FILE.test(entry.name)) {
        files.push(path);
      }
    }
  }
  scan('');
  return files.sort();
}

export function planShards(files: readonly string[], weights: Readonly<Record<string, number>>, firstShardSetupMs = 0): ShardPlan[] {
  const inventory = new Set(files);
  if (inventory.size !== files.length) throw new Error('CI shard plan has duplicate files');
  for (const file of CONTROL_FILES) {
    if (!inventory.has(file)) throw new Error(`CI control file missing: ${file}`);
  }

  const shards: ShardPlan[] = Array.from({ length: SHARD_COUNT }, (_, index) => ({
    id: index + 1, files: [], estimatedMs: index === 0 ? firstShardSetupMs : 0,
  }));
  const controls = shards[CONTROL_SHARD - 1]!;
  const weight = (file: string) => weights[file] ?? NEW_FILE_MS;
  for (const file of CONTROL_FILES) {
    controls.files.push(file);
    controls.estimatedMs += weight(file);
    inventory.delete(file);
  }

  // Longest processing time first, with lexical file and numeric shard tie-breaks.
  const ordered = [...inventory].sort().sort((left, right) => weight(right) - weight(left));
  for (const file of ordered) {
    const lightest = shards.reduce((best, shard) => shard.estimatedMs < best.estimatedMs ? shard : best);
    lightest.files.push(file);
    lightest.estimatedMs += weight(file);
  }

  for (const shard of shards) {
    if (!shard.files.length) throw new Error(`CI shard ${shard.id} is empty`);
    shard.files.sort();
  }
  return shards;
}

export function readShardPlan(root: string, mode: CiMode): ShardPlan[] {
  const timings = JSON.parse(readFileSync(join(root, 'scripts/ci-shard-timings.json'), 'utf8')) as Record<string, Record<CiMode, number>>;
  const weights = Object.fromEntries(Object.entries(timings).map(([file, times]) => [file, times[mode]]));
  // Source shard 1 spent 37 s on typecheck and 14 s on lint in run 47289601254.
  return planShards(discoverTestFiles(root), weights, mode === 'source' ? 51_000 : 0);
}

export function requireExactFiles(expected: readonly string[], actual: readonly string[], context: string): void {
  const sorted = [...actual].sort();
  if (sorted.length !== expected.length || expected.some((file, index) => file !== sorted[index])) {
    throw new Error(`${context}: expected ${expected.join(', ')}; ran ${sorted.join(', ')}`);
  }
}

// Read only Bun's JUnit file census. Child Bun invocations do not receive the
// reporter flags, so their console output cannot supply a missing suite file.
export function junitSuiteFiles(report: string): string[] {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  const files = Array.from(report.matchAll(/^\s*<testsuite\s[^>]*\bfile="([^"]+)"/gm), ([, path]) =>
    path!.replace(/&(amp|lt|gt|quot|apos);/g, (_, entity: string) => entities[entity]!)
      .replace(/^\.\//, ''));
  // Bun emits a testsuite for each file and for each describe block within it.
  return [...new Set(files)];
}
