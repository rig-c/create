import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { CREATE_PACKAGE, initDependencies } from '../src/pins.ts';
import { shellWord } from '../src/shell-word.ts';
import { runChildSync, testTimeoutWithChild } from './child-deadline.ts';
import { tempDir, treeDigest } from './helpers.ts';

const repository = join(import.meta.dir, '..');
const childTimeout = 30_000;

test('#1530 the printed tarball rehearsal command checks a packed Create without reporting it absent or touching the project', () => {
  const root = tempDir('rig-create-1530-');
  const archiveDir = join(root, 'packed Create');
  mkdirSync(archiveDir);
  const packed = runChildSync(['npm', 'pack', '--ignore-scripts', '--pack-destination', archiveDir], {
    cwd: repository, timeoutMs: childTimeout,
  });
  expect(packed.code, packed.stderr).toBe(0);
  const archives = readdirSync(archiveDir).filter(name => name.endsWith('.tgz'));
  expect(archives).toHaveLength(1);
  const tarball = join(archiveDir, archives[0]!);
  const sha256 = createHash('sha256').update(readFileSync(tarball)).digest('hex');

  const live = join(root, 'synthetic project');
  const rehearsal = join(root, 'disposable copy');
  mkdirSync(join(live, 'node_modules'), { recursive: true });
  writeFileSync(join(live, 'node_modules/sentinel'), 'original install\n');
  copyFileSync(join(repository, 'templates/project.json'), join(live, 'project.json'));
  const pins = initDependencies();
  writeFileSync(join(live, 'package.json'), `${JSON.stringify({
    name: 'synthetic-upgrade', private: true, type: 'module',
    dependencies: { ...pins, [CREATE_PACKAGE]: `file:${tarball}` },
  }, null, 2)}\n`);
  cpSync(live, rehearsal, { recursive: true });
  const liveBefore = treeDigest(live);
  const rehearsalBefore = treeDigest(rehearsal);
  const cli = [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(EXAMPLE_NOW).toISOString()];
  const refused = runChildSync([...cli, 'packages', 'upgrade', '--by', 'operator'], {
    cwd: live, timeoutMs: childTimeout,
  });
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain('PACKAGE_UPGRADE_INPUT');
  expect(refused.stderr).toContain('disposable project copy');
  expect(treeDigest(live)).toEqual(liveBefore);

  const command = /and run '([^']+)' there/u.exec(refused.stderr)?.[1];
  expect(command).toBe('rig-create packages upgrade --rehearsal');
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${cli.map(shellWord).join(' ')} "$@"\n`, { mode: 0o700 });
  const preview = runChildSync(['/bin/sh', '-c', command!], {
    cwd: rehearsal, timeoutMs: childTimeout, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` },
  });
  expect(preview.code, preview.stderr).toBe(0);
  expect(preview.stdout).toContain(`rehearsed local tarballs in scratch: ${CREATE_PACKAGE} (SHA-256 ${sha256})`);
  expect(preview.stdout).toContain('Live upgrade requires published Rig-C pins and a manifest without local dependencies.');
  expect(preview.stdout).not.toContain(`${CREATE_PACKAGE} (absent)`);
  expect(preview.stdout).toContain('@rig-c/review (absent)');
  expect(preview.stdout).toContain('project left unchanged');
  expect(treeDigest(rehearsal)).toEqual(rehearsalBefore);

  const json = runChildSync([...cli, 'packages', 'upgrade', '--rehearsal', '--json'], {
    cwd: rehearsal, timeoutMs: childTimeout,
  });
  expect(json.code, json.stderr).toBe(0);
  const report = JSON.parse(json.stdout) as {
    rehearsal: boolean;
    unchanged: boolean;
    packages: { name: string; from: string | null; to: string }[];
    local_dependencies: { name: string; sha256: string }[];
  };
  expect(report.rehearsal).toBe(true);
  expect(report.unchanged).toBe(true);
  expect(report.packages.find(pin => pin.name === CREATE_PACKAGE)).toEqual({ name: CREATE_PACKAGE, from: null, to: pins[CREATE_PACKAGE] });
  expect(report.local_dependencies).toEqual([{ name: CREATE_PACKAGE, sha256 }]);
  expect(treeDigest(rehearsal)).toEqual(rehearsalBefore);
}, testTimeoutWithChild(3 * childTimeout, childTimeout));
