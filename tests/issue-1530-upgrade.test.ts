import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CREATE_PACKAGE, initDependencies } from '../src/pins.ts';
import { shellWord } from '../src/shell-word.ts';
import { runChildSync, testTimeoutWithChild } from './child-deadline.ts';
import { tempDir, treeDigest } from './helpers.ts';

const repository = join(import.meta.dir, '..');
const childTimeout = 30_000;

test('#1530 replays the printed rehearsal with packed local Create on the disposable copy, not the executable’s project', () => {
  const root = realpathSync(tempDir('rig-create-1530-'));
  const archiveDir = join(root, 'packed Create');
  mkdirSync(archiveDir);
  const packed = runChildSync(['npm', 'pack', repository, '--workspaces=false', '--ignore-scripts', '--pack-destination', archiveDir], {
    cwd: root, timeoutMs: childTimeout,
  });
  expect(packed.code, packed.stderr).toBe(0);
  const archives = readdirSync(archiveDir).filter(name => name.endsWith('.tgz'));
  expect(archives).toHaveLength(1);
  const tarball = join(archiveDir, archives[0]!);
  const sha256 = createHash('sha256').update(readFileSync(tarball)).digest('hex');

  const live = join(root, "operator's project");
  const rehearsal = join(root, "operator's disposable copy");
  const pins = initDependencies();
  const { dependencies } = JSON.parse(readFileSync(join(repository, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
  for (const dir of [live, rehearsal]) {
    mkdirSync(dir);
    copyFileSync(join(repository, 'templates/project.json'), join(dir, 'project.json'));
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify({
      name: 'synthetic-upgrade', private: true, type: 'module',
      // Review is absent only in the intended target, so the preview identifies the project checked.
      dependencies: { ...pins, [CREATE_PACKAGE]: `file:${tarball}`, ...(dir === live ? { '@rig-c/review': dependencies['@rig-c/review'] } : {}) },
    }, null, 2)}\n`);
  }
  const env = { ...process.env, PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(':') };
  const shell = (command: string, cwd: string) => runChildSync(['/bin/sh', '-c', command], { cwd, env, timeoutMs: childTimeout });
  expect(shell('command -v rig-create', rehearsal).code).not.toBe(0);
  const install = runChildSync([process.execPath, 'install', '--ignore-scripts', '--linker', 'hoisted'], {
    cwd: live, env, timeoutMs: childTimeout,
  });
  expect(install.code, install.stderr).toBe(0);
  const executable = join(live, 'node_modules/.bin/rig-create');
  expect(realpathSync(executable)).toBe(realpathSync(join(live, 'node_modules', CREATE_PACKAGE, 'src/cli.ts')));

  const liveBefore = treeDigest(live);
  const rehearsalBefore = treeDigest(rehearsal);
  const refused = runChildSync([executable, 'packages', 'upgrade', '--by', 'operator'], {
    cwd: live, env, timeoutMs: childTimeout,
  });
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain('PACKAGE_UPGRADE_INPUT');
  expect(refused.stderr).toContain('disposable project copy');
  expect(treeDigest(live)).toEqual(liveBefore);

  const command = /^ {4}(.+)$/mu.exec(refused.stderr)?.[1];
  expect(command).toBe(`(rehearsal_project="$PWD"; (cd ${shellWord(live)} && bun x --no-install rig-create packages upgrade --rehearsal "$rehearsal_project"))`);
  const preview = shell(command!, rehearsal);
  expect(preview.code, preview.stderr).toBe(0);
  expect(preview.stdout).toContain(`rehearsed local tarballs in scratch: ${CREATE_PACKAGE} (SHA-256 ${sha256})`);
  expect(preview.stdout).toContain('Live upgrade requires published Rig-C pins and a manifest without local dependencies.');
  expect(preview.stdout).not.toContain(`${CREATE_PACKAGE} (absent)`);
  expect(preview.stdout).toContain('@rig-c/review (absent)');
  expect(preview.stdout).toContain('project left unchanged');
  expect(treeDigest(live)).toEqual(liveBefore);
  expect(treeDigest(rehearsal)).toEqual(rehearsalBefore);

  const json = runChildSync([executable, 'packages', 'upgrade', '--rehearsal', '--json'], {
    cwd: rehearsal, env, timeoutMs: childTimeout,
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
  expect(treeDigest(live)).toEqual(liveBefore);
  expect(treeDigest(rehearsal)).toEqual(rehearsalBefore);
}, testTimeoutWithChild(4 * childTimeout, childTimeout));
