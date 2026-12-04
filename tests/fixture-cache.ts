import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';

type FixtureStage = (paths: readonly string[], produce: () => void | Promise<void>) => Promise<void>;

function copyOutputs(from: string, to: string, paths: readonly string[]): void {
  for (const path of paths) {
    const rel = normalize(path);
    if (isAbsolute(rel) || rel === '.' || rel === '..' || rel.startsWith(`..${sep}`)) {
      throw new Error(`Expected a fixture output path relative to its root: ${path}`);
    }
    const destination = join(to, rel);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(join(from, rel), destination, { recursive: true, dereference: true, force: false, errorOnExist: true });
  }
}

/** A test-owned store. Call cleanup after all users of the store have finished. */
export function createFixtureStore() {
  let storeRoot: string | undefined;

  function entryPath(root: string, digest: string): string {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('Expected a lowercase SHA-256 fixture digest');
    return join(root, digest);
  }

  return {
    has(digest: string): boolean {
      return storeRoot !== undefined && existsSync(entryPath(storeRoot, digest));
    },

    // Await each stage before any writer consumes its outputs. On a hit the
    // stage restores copies instead of running the producer. The caller still
    // runs its writers; only a successful callback can publish a new entry.
    async withFixture<T>(digest: string, root: string, run: (stage: FixtureStage) => T | Promise<T>): Promise<T> {
      const cache = storeRoot ??= mkdtempSync(join(tmpdir(), 'create-fixtures-'));
      const entry = entryPath(cache, digest);
      if (existsSync(entry)) return run(async paths => copyOutputs(entry, root, paths));

      const staging = mkdtempSync(join(cache, 'building-'));
      try {
        const result = await run(async (paths, produce) => {
          await produce();
          copyOutputs(root, staging, paths);
        });
        // Another caller of this store may have published this digest first.
        if (!existsSync(entry)) renameSync(staging, entry);
        return result;
      } finally {
        rmSync(staging, { recursive: true, force: true });
      }
    },

    cleanup(): void {
      if (storeRoot !== undefined) rmSync(storeRoot, { recursive: true, force: true });
      storeRoot = undefined;
    },
  };
}
