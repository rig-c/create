import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = join(import.meta.dir, '..');

export function writeSyntheticPackages(dir: string): void {
  const pkgDir = join(dir, 'node_modules', '@rig-c', 'synth-play');
  mkdirSync(join(pkgDir, 'src'), { recursive: true });
  mkdirSync(join(pkgDir, 'dist'), { recursive: true });
  writeFileSync(
    join(pkgDir, 'package.json'),
    JSON.stringify(
      {
        name: '@rig-c/synth-play',
        version: '0.0.0-synthetic',
        type: 'module',
        exports: {
          '.': {
            '@rig-c/source': './src/index.ts',
            types: './dist/index.d.ts',
            import: './dist/index.js',
            default: './dist/index.js',
          },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(join(pkgDir, 'src/index.ts'), "export const PLAY_MODE = 'source';\nexport type SourceOnlyMarker = { readonly linked: true };\n");
  writeFileSync(join(pkgDir, 'dist/index.js'), "export const PLAY_MODE = 'dist';\n");
  writeFileSync(join(pkgDir, 'dist/index.d.ts'), "export declare const PLAY_MODE: 'dist';\n");

  const fallbackPkgDir = join(dir, 'node_modules', '@rig-c', 'synth-registry');
  mkdirSync(join(fallbackPkgDir, 'dist'), { recursive: true });
  writeFileSync(
    join(fallbackPkgDir, 'package.json'),
    JSON.stringify(
      {
        name: '@rig-c/synth-registry',
        version: '1.23.0-synthetic',
        type: 'module',
        exports: {
          '.': {
            types: './dist/index.d.ts',
            import: './dist/index.js',
            default: './dist/index.js',
          },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(join(fallbackPkgDir, 'dist/index.js'), "export const REGISTRY_MODE = 'dist-fallback';\n");
  writeFileSync(join(fallbackPkgDir, 'dist/index.d.ts'), "export declare const REGISTRY_MODE: 'dist-fallback';\n");

  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      extends: join(REPO, 'tsconfig.json'),
      compilerOptions: { types: [] },
      include: ['typecheck-probe.ts'],
    }),
  );
  writeFileSync(
    join(dir, 'typecheck-probe.ts'),
    [
      "import { PLAY_MODE, type SourceOnlyMarker } from '@rig-c/synth-play';",
      "import { REGISTRY_MODE } from '@rig-c/synth-registry';",
      'const marker: SourceOnlyMarker = { linked: true };',
      "const modes: ['source', 'dist-fallback'] = [PLAY_MODE, REGISTRY_MODE];",
      'void marker; void modes;',
    ].join('\n'),
  );
}

export function writeParentScripts(dir: string, jobWriterPath: string) {
  const childScript = join(dir, 'child-runtime.ts');
  writeFileSync(
    childScript,
    [
      "import { PLAY_MODE } from '@rig-c/synth-play';",
      'console.log(JSON.stringify({ mode: PLAY_MODE, execArgv: process.execArgv, action: process.argv[2] }));',
    ].join('\n'),
  );

  const sourceParentScript = join(dir, 'parent-source.ts');
  writeFileSync(
    sourceParentScript,
    [
      "import { realpathSync } from 'node:fs';",
      "import { PLAY_MODE } from '@rig-c/synth-play';",
      `import { jobRuntimeCommand } from ${JSON.stringify(jobWriterPath)};`,
      `const resolvedPlay = realpathSync(Bun.resolveSync('@rig-c/play', ${JSON.stringify(join(dir, 'linked-ws/packages/create/node_modules/@rig-c/review/src'))}));`,
      `const child = Bun.spawnSync(jobRuntimeCommand('publish', ${JSON.stringify(childScript)}), { cwd: ${JSON.stringify(dir)}, stdout: 'pipe', stderr: 'pipe' });`,
      'if (child.exitCode !== 0) { process.stderr.write(child.stderr); process.exit(child.exitCode); }',
      "console.log(JSON.stringify({ parentMode: PLAY_MODE, resolvedPlay, parentExecArgv: process.execArgv, child: JSON.parse(child.stdout.toString('utf8')) }));",
    ].join('\n'),
  );

  const distParentScript = join(dir, 'parent-dist.ts');
  writeFileSync(
    distParentScript,
    [
      "import { realpathSync } from 'node:fs';",
      "import { PLAY_MODE } from '@rig-c/synth-play';",
      `import { jobRuntimeCommand } from ${JSON.stringify(join(REPO, 'src/job-writer.ts'))};`,
      `const resolvedPlay = realpathSync(Bun.resolveSync('@rig-c/play', ${JSON.stringify(join(REPO, 'node_modules/@rig-c/review/src'))}));`,
      `const child = Bun.spawnSync(jobRuntimeCommand('publish', ${JSON.stringify(childScript)}), { cwd: ${JSON.stringify(dir)}, stdout: 'pipe', stderr: 'pipe' });`,
      'if (child.exitCode !== 0) { process.stderr.write(child.stderr); process.exit(child.exitCode); }',
      "console.log(JSON.stringify({ parentMode: PLAY_MODE, resolvedPlay, parentExecArgv: process.execArgv, child: JSON.parse(child.stdout.toString('utf8')) }));",
    ].join('\n'),
  );
  return { sourceParentScript, distParentScript };
}
