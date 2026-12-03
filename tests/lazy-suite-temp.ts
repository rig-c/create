import { afterAll } from 'bun:test';
import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gitEnv, keepTempDirs, KEEP_TMP_ENV, removeTrackedTempDirs } from './helpers.ts';

/** Register cleanup while the suite is declared, and allocate only when its setup runs. */
export function lazySuiteTempDir(prefix = 'rig-create-test-'): () => string {
  const roots = new Set<string>();
  afterAll(() => removeTrackedTempDirs(roots));
  return () => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.add(root);
    if (keepTempDirs()) console.log(`${KEEP_TMP_ENV}: keeping ${root}`);
    return root;
  };
}

/** Keep the isolated config alongside the suite's fixture so both share a lifetime. */
export function suiteGitEnv(root: string): Record<string, string> {
  const env = gitEnv();
  const source = env.GIT_CONFIG_GLOBAL!;
  try {
    const config = join(root, 'gitconfig');
    copyFileSync(source, config);
    return { ...env, GIT_CONFIG_GLOBAL: config };
  } finally {
    removeTrackedTempDirs(new Set([dirname(source)]));
  }
}
