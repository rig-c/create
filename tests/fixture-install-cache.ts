import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runChildSync } from './child-deadline.ts';

/** Seed an isolated Bun cache with a real install in a disposable workdir. */
export function seedFixtureInstallCache<Env extends Record<string, string | undefined>>(
  root: string, label: string, manifest: string, env: Env, timeoutMs: number,
) {
  const cwd = join(root, 'seed');
  const config = join(root, 'config');
  const installEnv = { ...env, BUN_INSTALL_CACHE_DIR: join(root, 'cache'), XDG_CONFIG_HOME: config };
  mkdirSync(cwd);
  mkdirSync(config);
  try {
    writeFileSync(join(cwd, 'package.json'), manifest);
    const result = runChildSync([process.execPath, 'install', '--ignore-scripts'], { cwd, env: installEnv, timeoutMs });
    if (result.code !== 0) {
      throw new Error(`bun install exited ${result.code}\n${result.stderr.slice(-4096)}`);
    }
    // The CLI upgrade installs in a different scratch directory. Give just
    // this fixture's child commands an offline package-manager config.
    writeFileSync(join(config, '.bunfig.toml'), '[install]\noffline = true\n');
    return installEnv;
  } catch (error) {
    throw new Error(`${label} cache preflight failed: ${String(error)}`, { cause: error });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
