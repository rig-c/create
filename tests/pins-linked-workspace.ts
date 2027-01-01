import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { SOURCE_CONDITION } from '../src/job-writer.ts';

export const REPO = join(import.meta.dir, '..');

export function resolveInstalledPackageDir(name: 'core' | 'parts' | 'play' | 'review'): string {
  const reviewDir = realpathSync(join(REPO, 'node_modules/@rig-c/review'));
  if (name === 'play') {
    const fromReview = join(reviewDir, 'node_modules/@rig-c/play');
    return realpathSync(existsSync(fromReview) ? fromReview : dirname(dirname(realpathSync(Bun.resolveSync('@rig-c/play', reviewDir)))));
  }
  return realpathSync(join(REPO, 'node_modules/@rig-c', name));
}

export function linkSourcePackages(baseDir: string): {
  createRoot: string;
  cliPath: string;
  jobWriterPath: string;
  playSourceEntry: string;
  playDistEntry: string;
  reviewHostSourceEntry: string;
  reviewCliEntry: string;
  fetchRuntimeEntry: string;
} {
  const wsRoot = join(baseDir, 'linked-ws');
  const createRoot = join(wsRoot, 'packages/create');
  mkdirSync(join(wsRoot, 'node_modules/@rig-c'), { recursive: true });
  mkdirSync(join(createRoot, 'node_modules/@rig-c'), { recursive: true });
  for (const entry of readdirSync(join(REPO, 'node_modules')).filter(name => name !== '@rig-c')) {
    const target = realpathSync(join(REPO, 'node_modules', entry));
    symlinkSync(target, join(wsRoot, 'node_modules', entry));
    symlinkSync(target, join(createRoot, 'node_modules', entry));
  }
  for (const name of ['core', 'parts', 'play', 'review'] as const) {
    const pkgSource = resolveInstalledPackageDir(name);
    const pkgTarget = join(wsRoot, 'packages', name);
    cpSync(pkgSource, pkgTarget, {
      recursive: true,
      filter: src => {
        const rel = src.slice(pkgSource.length);
        return rel !== '/.git' && !rel.startsWith('/.git/') && rel !== '/node_modules' && !rel.startsWith('/node_modules/');
      },
    });
    if (name === 'play') {
      if (!existsSync(join(pkgTarget, 'src/index.ts'))) {
        mkdirSync(join(pkgTarget, 'src'), { recursive: true });
        writeFileSync(join(pkgTarget, 'src/index.ts'), "export * from '../dist/index.js';\nexport const PLAY_SOURCE_LINKED = true;\n");
      }
      // Play 1.25.0 strips the checkout-only @rig-c/source condition from its published package.json; a linked checkout keeps it.
      const manifestPath = join(pkgTarget, 'package.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (manifest.exports['.'][SOURCE_CONDITION] === undefined) {
        manifest.exports['.'] = { [SOURCE_CONDITION]: './src/index.ts', ...manifest.exports['.'] };
        writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      }
      writeFileSync(
        join(pkgTarget, 'dist/index.js'),
        `${readFileSync(join(pkgTarget, 'dist/index.js'), 'utf8')}\n;(globalThis).__RIG_PLAY_LOADED_ENTRY ??= import.meta.path;\n`,
      );
      writeFileSync(
        join(pkgTarget, 'src/index.ts'),
        `${readFileSync(join(pkgTarget, 'src/index.ts'), 'utf8')}\n;(globalThis as Record<string, unknown>).__RIG_PLAY_LOADED_ENTRY = import.meta.path;\n`,
      );
    }
    if (existsSync(join(pkgSource, 'node_modules'))) {
      mkdirSync(join(pkgTarget, 'node_modules/@rig-c'), { recursive: true });
      for (const entry of readdirSync(join(pkgSource, 'node_modules')).filter(dep => dep !== '@rig-c')) {
        symlinkSync(realpathSync(join(pkgSource, 'node_modules', entry)), join(pkgTarget, 'node_modules', entry));
      }
      for (const dep of ['core', 'parts', 'play', 'review'] as const) {
        symlinkSync(join(wsRoot, 'packages', dep), join(pkgTarget, 'node_modules/@rig-c', dep), 'dir');
      }
    }
    symlinkSync(pkgTarget, join(wsRoot, 'node_modules/@rig-c', name), 'dir');
    symlinkSync(pkgTarget, join(createRoot, 'node_modules/@rig-c', name), 'dir');
  }
  cpSync(join(REPO, 'package.json'), join(createRoot, 'package.json'));
  cpSync(join(REPO, 'src'), join(createRoot, 'src'), { recursive: true });
  symlinkSync(join(REPO, 'templates'), join(createRoot, 'templates'), 'dir');
  const reviewPkg = JSON.parse(readFileSync(join(wsRoot, 'packages/review/package.json'), 'utf8')) as {
    bin?: Record<string, string>;
  };
  return {
    createRoot: realpathSync(createRoot),
    cliPath: join(createRoot, 'src/cli.ts'),
    jobWriterPath: join(createRoot, 'src/job-writer.ts'),
    playSourceEntry: realpathSync(join(wsRoot, 'packages/play/src/index.ts')),
    playDistEntry: realpathSync(join(wsRoot, 'packages/play/dist/index.js')),
    reviewHostSourceEntry: realpathSync(join(wsRoot, 'packages/review/src/job-host.ts')),
    reviewCliEntry: realpathSync(join(wsRoot, 'packages/review', reviewPkg.bin?.['rig-review'] ?? 'src/entry.ts')),
    fetchRuntimeEntry: realpathSync(join(createRoot, 'src/review-act-runtime.ts')),
  };
}
