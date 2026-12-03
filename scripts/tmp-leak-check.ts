import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DEFAULT_PREFIX = 'rig-create-';

export function listMatchingTmpEntries(dir = tmpdir(), prefix = DEFAULT_PREFIX): string[] {
  return readdirSync(dir)
    .filter((name) => name.startsWith(prefix))
    .sort();
}

export function countMatchingTmpEntries(dir = tmpdir(), prefix = DEFAULT_PREFIX): number {
  return listMatchingTmpEntries(dir, prefix).length;
}

export function runTmpLeakCheck(
  command: string[] = [process.execPath, 'test', '--timeout', '30000'],
  options: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    tmpParent?: string;
    stdout?: Bun.Spawn.Readable;
    stderr?: Bun.Spawn.Readable;
  } = {},
): { before: number; after: number; leaked: string[]; exitCode: number } {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries({ ...process.env, ...options.env })) {
    if (value !== undefined) env[key] = value;
  }
  const keepTmp = env.RIG_CREATE_KEEP_TMP?.trim();
  const dir = mkdtempSync(join(realpathSync(options.tmpParent ?? tmpdir()), 'create-suite-tmp-'));
  try {
    // jobHostStateRoot() shares this fixed per-UID namespace across projects. Its
    // existence is infrastructure, so provision it before taking the baseline.
    mkdirSync(join(dir, `rig-create-review-${process.getuid?.() ?? 'user'}`), { mode: 0o700 });
    const beforeSet = new Set(listMatchingTmpEntries(dir));
    const before = beforeSet.size;

    const proc = Bun.spawnSync(command, {
      cwd: options.cwd ?? resolve(import.meta.dir, '..'),
      env: { ...env, TMPDIR: dir, TMP: dir, TEMP: dir },
      stdout: options.stdout ?? 'inherit',
      stderr: options.stderr ?? 'inherit',
    });

    const afterEntries = listMatchingTmpEntries(dir);
    const after = afterEntries.length;
    const leaked = afterEntries.filter((name) => !beforeSet.has(name));
    console.log(`tmp-leak-check: ${DEFAULT_PREFIX}* in ${dir}: before=${before}, after=${after}, delta=${after - before}, new=${leaked.length}`);
    if (leaked.length > 0) {
      console.error(
        `TMP_LEAK_CHECK: new entries in ${dir}: ${leaked.slice(0, 20).join(', ')}; use tempDir() from tests/helpers.ts or remove the entries during test cleanup`,
      );
    }
    const childExit = proc.exitCode ?? 1;
    return { before, after, leaked, exitCode: childExit || Number(leaked.length > 0) };
  } finally {
    if (keepTmp === '1' || keepTmp === 'true') {
      console.log(`tmp-leak-check: RIG_CREATE_KEEP_TMP is set, keeping ${dir}`);
    } else {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const result = runTmpLeakCheck(args.length > 0 ? args : undefined);
  process.exit(result.exitCode);
}
