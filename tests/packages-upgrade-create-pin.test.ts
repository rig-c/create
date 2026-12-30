import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { CREATE_PACKAGE, runningCreateVersion } from '../src/pins.ts';
import { readTemplate } from '../src/templates.ts';
import { checkProject, type CheckReport } from '../src/check.ts';
import type { NextReport } from '../src/next.ts';
import { HISTORICAL_STAGE_VALUES, LEGACY_STAGE_VALUES, STAGE_VALUES } from '../src/stages.ts';
import { tempDir } from './helpers.ts';
import { runChildSync } from './child-deadline.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { FIXTURE_INSTALL_TIMEOUT_MS, upgradeSuite } from './packages-upgrade-fixture.ts';

const { roots, createOverrides } = upgradeSuite();

const newerCreatePin = '999.0.0';

function declareCreatePin(dir: string, version = newerCreatePin): void {
  const path = join(dir, 'package.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as { dependencies: Record<string, string> };
  manifest.dependencies[CREATE_PACKAGE] = version;
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
}

test('Create pin CLI packages upgrade keeps its downgrade refusal on a newer pin', async () => {
  const { fixture: materialize } = await import('./fixtures.ts');
  const { cli, gitEnv, treeDigest } = await import('./helpers.ts');
  const dir = materialize(() => {}, 'example-current/project.json');
  declareCreatePin(dir);
  const before = treeDigest(dir);
  const refused = cli(['packages', 'upgrade', dir, '--by', 'operator'], dir, gitEnv());
  expect(refused.code, refused.stderr).toBe(1);
  expect(refused.stderr).toContain(`PACKAGE_UPGRADE_DOWNGRADE: package.json.dependencies[${CREATE_PACKAGE}]`);
  expect(treeDigest(dir)).toEqual(before);
});

test('Create pin CLI check exits 0 and names the newer declared release and local executable', async () => {
  const { fixture: materialize } = await import('./fixtures.ts');
  const { cli, gitEnv, treeDigest } = await import('./helpers.ts');
  const dir = materialize(() => {}, 'example-current/project.json');
  const env = gitEnv();
  declareCreatePin(dir);
  const before = treeDigest(dir);

  const checked = cli(['interview', '--check', dir, '--json'], dir, env);
  expect(checked.code, checked.stderr).toBe(0);
  const report = JSON.parse(checked.stdout) as CheckReport;
  expect(report.refusals).toEqual([]);
  const warning = report.warnings.find(finding => finding.code === 'CREATE_PIN_MISMATCH');
  expect(warning?.path).toBe(`package.json.dependencies[${CREATE_PACKAGE}]`);
  expect(warning?.message).toContain(`while the running ${CREATE_PACKAGE} is ${runningCreateVersion()}`);
  expect(warning?.message).toContain(`run the project's declared ${CREATE_PACKAGE}@${newerCreatePin}`);
  expect(warning?.message).toContain('node_modules/.bin/rig-create');
  expect(warning?.message).not.toContain('packages upgrade');

  const next = cli(['next', dir, '--json'], dir, env);
  expect(next.code, next.stderr).toBe(0);
  const nextReport = JSON.parse(next.stdout) as CheckReport;
  expect(nextReport.refusals).toEqual([]);
  expect(nextReport.warnings.find(finding => finding.code === 'CREATE_PIN_MISMATCH')).toEqual(warning);
  const text = cli(['next', dir], dir, env);
  expect(text.code, text.stderr).toBe(0);
  expect(text.stdout).toContain('CREATE_PIN_MISMATCH');
  expect(treeDigest(dir)).toEqual(before);
}, 15000);

test.each(['absolute', 'relative'] as const)('Create pin compares live bytes of the %s file tarball pin against a foreign install', async (pathKind) => {
  const root = tempDir();
  const installRoot = join(root, 'toolchain');
  const projectRoot = join(root, 'project');
  mkdirSync(installRoot);
  mkdirSync(projectRoot);
  const files: Record<string, string | Buffer> = {
    'package/package.json': JSON.stringify({ name: CREATE_PACKAGE, version: runningCreateVersion() }),
  };
  // Exercise the production reader in an actual Bun install with no registry dependencies.
  for (const file of ['create-tarball-identity.ts', 'toolchain-lock.ts', 'pins.ts', 'check-reads.ts']) {
    files[`package/src/${file}`] = readFileSync(join(import.meta.dir, '..', 'src', file));
  }
  const installedTarball = join(root, 'toolchain.tgz');
  const pinnedTarball = join(projectRoot, 'pin.tgz');
  await Bun.Archive.write(installedTarball, { ...files, 'package/README.md': 'A\n' }, { compress: 'gzip' });
  const original = readFileSync(installedTarball);
  writeFileSync(pinnedTarball, original);
  const installSpec = 'file:../toolchain.tgz';
  writeFileSync(join(installRoot, 'package.json'), JSON.stringify({ dependencies: { [CREATE_PACKAGE]: installSpec } }));
  const install = runChildSync([
    process.execPath, 'install', '--ignore-scripts', '--offline', '--linker', pathKind === 'absolute' ? 'hoisted' : 'isolated',
  ], {
    cwd: installRoot,
    env: { ...process.env, BUN_INSTALL_CACHE_DIR: join(root, 'cache') },
    timeoutMs: FIXTURE_INSTALL_TIMEOUT_MS,
  });
  expect(install.code, install.stderr).toBe(0);
  const installedSource = join(installRoot, 'node_modules', CREATE_PACKAGE, 'src');
  const { compareCreateTarballPin } = await import(join(installedSource, 'create-tarball-identity.ts')) as typeof import('../src/create-tarball-identity.ts');
  const { recordCheckReads } = await import(join(installedSource, 'check-reads.ts')) as typeof import('../src/check-reads.ts');
  const spec = `file:${pathKind === 'absolute' ? pinnedTarball : './pin.tgz'}`;
  const recorded = recordCheckReads(projectRoot, () => compareCreateTarballPin(projectRoot, spec));
  expect(recorded).toEqual({
    value: 'equal',
    reads: [{ path: 'pin.tgz', sha256: createHash('sha256').update(original).digest('hex') }],
  });

  const integrity = (bytes: Buffer) => `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  const npmLock = join(installRoot, 'package-lock.json');
  writeFileSync(npmLock, JSON.stringify({
    lockfileVersion: 3,
    packages: { [`node_modules/${CREATE_PACKAGE}`]: { version: runningCreateVersion(), integrity: integrity(Buffer.from('older archive')) } },
  }));
  const bunTag = join(installedSource, '..', '.bun-tag');
  const savedTag = join(root, '.bun-tag');
  renameSync(bunTag, savedTag);
  expect(compareCreateTarballPin(projectRoot, spec)).toBe('running-unreadable');
  renameSync(npmLock, join(root, 'package-lock.json'));
  expect(compareCreateTarballPin(projectRoot, spec)).toBe('equal');
  renameSync(savedTag, bunTag);

  // The replacement keeps the exact package.json, changes only README, and reuses the pin path.
  await Bun.Archive.write(pinnedTarball, { ...files, 'package/README.md': 'B\n' }, { compress: 'gzip' });
  expect(compareCreateTarballPin(projectRoot, spec)).toBe('different');
  const lock = join(installRoot, 'bun.lock');
  const originalLock = readFileSync(lock, 'utf8');
  expect(originalLock).toContain(integrity(original));
  writeFileSync(lock, originalLock.replace(integrity(original), integrity(readFileSync(pinnedTarball))));
  expect(compareCreateTarballPin(projectRoot, spec)).toBe('running-unreadable');
  writeFileSync(lock, originalLock);

  writeFileSync(pinnedTarball, 'broken archive');
  expect(compareCreateTarballPin(projectRoot, spec)).toBe('different');
  rmSync(pinnedTarball);
  expect(compareCreateTarballPin(projectRoot, spec)).toBe('tarball-unreadable');
});

test.each(['absolute', 'relative'] as const)('Create pin CLI check and next warn when a source checkout cannot identify its install for the %s file tarball pin', async (pathKind) => {
  const { materializeFixture } = await import('./fixtures.ts');
  const { cli, gitEnv, treeDigest } = await import('./helpers.ts');
  const dir = materializeFixture(join(realpathSync(tempDir()), "project's install"));
  const tarball = createOverrides()[CREATE_PACKAGE]!.slice('file:'.length);
  declareCreatePin(dir, `file:${pathKind === 'absolute' ? tarball : relative(dir, tarball)}`);
  const env = gitEnv();
  const before = treeDigest(dir);

  const checked = cli(['interview', '--check', dir, '--json'], dir, env);
  expect(checked.code, checked.stderr).toBe(0);
  const report = JSON.parse(checked.stdout) as CheckReport;
  expect(report.refusals).toEqual([]);
  const warning = report.warnings.find(finding => finding.code === 'CREATE_PIN_MISMATCH');
  expect(warning?.path).toBe(`package.json.dependencies[${CREATE_PACKAGE}]`);
  const quotedRoot = "'" + dir.replaceAll("'", "'\\''") + "'";
  const quotedBin = "'" + join(dir, 'node_modules', '.bin', 'rig-create').replaceAll("'", "'\\''") + "'";
  expect(warning?.message).toContain('If a stale package-lock.json is present alongside bun.lock in the manifest root, move package-lock.json out of that directory before reinstalling with Bun.');
  expect(warning?.message).toContain(`(cd ${quotedRoot} && bun install --force)`);
  expect(warning?.message).toContain(quotedBin);
  expect(warning?.message).toContain('archive identity of the running @rig-c/create install could not be verified');
  expect(warning?.message).not.toContain('packages upgrade');

  const next = cli(['next', dir, '--json'], dir, env);
  expect(next.code, next.stderr).toBe(0);
  const nextReport = JSON.parse(next.stdout) as NextReport;
  expect(nextReport.refusals).toEqual([]);
  expect(nextReport.accepted).toBe(true);
  expect(nextReport.warnings?.find(finding => finding.code === 'CREATE_PIN_MISMATCH')).toEqual(warning);
  expect(treeDigest(dir)).toEqual(before);

  declareCreatePin(dir, `file:${pathKind === 'absolute' ? join(dir, 'missing.tgz') : './missing.tgz'}`);
  const missing = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings.find(finding => finding.code === 'CREATE_PIN_MISMATCH');
  expect(missing?.message).toContain('Restore it at the declared path');
  expect(missing?.message).not.toContain('packages upgrade');
}, 15000);

test.each([
  ['canonical', STAGE_VALUES, []],
  ['historical split', HISTORICAL_STAGE_VALUES, []],
  ['legacy unsplit', LEGACY_STAGE_VALUES, []],
  ['stale', ['parts'], ['stage_values']],
] as const)('Create pin CLI check handles the %s stage list', async (_label, values, expectedWarningPaths) => {
  const { fixture: materialize } = await import('./fixtures.ts');
  const { cli, gitEnv } = await import('./helpers.ts');
  const dir = materialize(project => { project.stage_values = [...values]; }, 'example-current/project.json');
  const env = gitEnv();
  declareCreatePin(dir);
  const record = join(dir, 'project.json');
  const before = readFileSync(record);

  const checked = cli(['interview', '--check', dir, '--json'], dir, env);
  const report = JSON.parse(checked.stdout) as CheckReport;
  expect(report.refusals).toEqual([]);
  expect(checked.code, checked.stderr).toBe(0);
  expect(report.warnings.map(finding => finding.code)).toContain('CREATE_PIN_MISMATCH');
  const stageWarningPaths = report.warnings.filter(finding => finding.code === 'STAGE_VALUES_STALE').map(finding => finding.path);
  expect(stageWarningPaths).toEqual([...expectedWarningPaths]);
  expect(readFileSync(record)).toEqual(before);
});

test('Create pin CLI writers refuse a newer pin before changing project or staged bytes without Git', async () => {
  const { cpSync } = await import('node:fs');
  const { fixture: materialize } = await import('./fixtures.ts');
  const { cli, gitEnv, treeDigest } = await import('./helpers.ts');
  const dir = materialize(() => {}, 'example-current/project.json');
  const env = gitEnv();
  declareCreatePin(dir);
  cpSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'), { recursive: true });
  const before = treeDigest(dir);

  for (const args of [
    ['record', 'motion', dir, '--from', 'outputs/motion.next', '--by', 'synthetic-operator'],
    ['plan', 'revise', 'assemble', dir, '--by', 'synthetic-operator', '--does', 'Revise assembly.'],
    ['owner-language', 'set', 'fr', dir],
    ['scene', 'write', dir, '--compose-scene', 'specs/direction/compose-scene.json'],
    ['direction', 'write', dir, '--file', 'specs/direction/intent.json'],
  ]) {
    const refused = cli(args, dir, env);
    expect(refused.code, refused.stderr).toBe(1);
    expect(refused.stderr).toContain(`CREATE_WRITER_OLDER_THAN_PIN: package.json.dependencies[${CREATE_PACKAGE}]`);
    expect(refused.stderr).toContain(`${CREATE_PACKAGE}@${newerCreatePin}`);
    expect(refused.stderr).toContain('node_modules/.bin/rig-create');
    expect(treeDigest(dir)).toEqual(before);
  }
}, 15000);

test.each([
  runningCreateVersion(), '0.0.1', '^999.0.0', 'file:../create', 'link:../create',
  'file:../create-999.0.0.tgz', 'https://example.test/create-999.0.0.tgz',
])('Create pin CLI allows the owner-language writer with dependency %s', async (declared) => {
  const { fixture: materialize } = await import('./fixtures.ts');
  const { cli, gitEnv } = await import('./helpers.ts');
  const dir = materialize(() => {}, 'example-current/project.json');
  declareCreatePin(dir, declared);
  const written = cli(['owner-language', 'set', 'fr', dir], dir, gitEnv());
  expect(written.code, written.stderr).toBe(0);
  expect(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).owner.language).toBe('fr');
});

test('Create pin CLI record refuses dirty shared bytes and writes with a compatible pin on a clean tree', async () => {
  const { cpSync } = await import('node:fs');
  const { fixture: materialize } = await import('./fixtures.ts');
  const { cli, gitEnv, run, treeDigest } = await import('./helpers.ts');
  const dir = materialize(() => {}, 'example-current/project.json');
  const env = gitEnv({ name: 'Synthetic Operator', email: 'operator@example.test' });
  declareCreatePin(dir, runningCreateVersion());
  expect(run(['git', 'init', '-q'], dir, env).code).toBe(0);
  expect(run(['git', 'add', '--', '.'], dir, env).code).toBe(0);
  expect(run(['git', 'commit', '-qm', 'Seed synthetic project'], dir, env).code).toBe(0);
  const head = run(['git', 'rev-parse', 'HEAD'], dir, env).stdout;
  const manifest = readFileSync(join(dir, 'package.json'));
  const record = join(dir, 'project.json');
  const cleanBytes = readFileSync(record, 'utf8');
  const output = join(dir, 'outputs/motion');
  const staged = join(dir, 'outputs/motion.next');
  cpSync(output, staged, { recursive: true });
  const dirtyBytes = `${cleanBytes}\n`;
  writeFileSync(record, dirtyBytes);
  const before = [treeDigest(staged), treeDigest(output)];
  const args = ['record', 'motion', dir, '--from', 'outputs/motion.next', '--by', 'synthetic-operator', '--json'];

  const refused = cli(args, dir, env);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toMatch(/PROJECT_COMMIT_DIRTY:.*project\.json/);
  expect(readFileSync(record, 'utf8')).toBe(dirtyBytes);
  expect([treeDigest(staged), treeDigest(output)]).toEqual(before);
  expect(readFileSync(join(dir, 'package.json'))).toEqual(manifest);
  expect(run(['git', 'rev-parse', 'HEAD'], dir, env).stdout).toBe(head);

  writeFileSync(record, cleanBytes);
  const written = cli(args, dir, env);
  expect({ code: written.code, stderr: written.code === 0 ? '' : written.stderr }).toEqual({ code: 0, stderr: '' });
  expect(JSON.parse(readFileSync(record, 'utf8')).current.motion).toEqual(JSON.parse(written.stdout));
  expect(existsSync(staged)).toBe(false);
  expect(readFileSync(join(dir, 'package.json'))).toEqual(manifest);

  const writtenHead = run(['git', 'rev-parse', 'HEAD'], dir, env).stdout;
  expect(writtenHead).not.toBe(head);
  const trailer = `create: ${CREATE_PACKAGE} ${runningCreateVersion()}`;
  expect(run(['git', 'log', '-1', '--format=%B'], dir, env).stdout).toContain(trailer);
  declareCreatePin(dir);
  expect(run(['git', 'add', '--', 'package.json'], dir, env).code).toBe(0);
  expect(run(['git', 'commit', '-qm', 'Advance the synthetic Create pin'], dir, env).code).toBe(0);
  const pinnedTree = treeDigest(dir);
  const blocked = cli(['owner-language', 'set', 'fr', dir], dir, env);
  expect(blocked.code, blocked.stderr).toBe(1);
  expect(blocked.stderr).toContain('CREATE_WRITER_OLDER_THAN_PIN');
  expect(treeDigest(dir)).toEqual(pinnedTree);
  const history = cli(['history', dir, '--json'], dir, env);
  expect(history.code, history.stderr).toBe(0);
  expect(JSON.parse(history.stdout)).toContainEqual(expect.objectContaining({
    sha: writtenHead.trim(), command: 'record motion',
  }));
}, 15000);

test('a standalone project without package.json (or with a dangling symlink) warns CREATE_PIN_MISSING, while a collection member without its own manifest does not', async () => {
  const { initCollection, initMember } = await import('../src/collection.ts');
  const { freshProjectRecord } = await import('../src/init.ts');

  const standalone = tempDir();
  roots.push(standalone);
  const record = { ...freshProjectRecord('synthetic-standalone', EXAMPLE_NOW), owner: { language: 'en' } };
  writeFileSync(join(standalone, 'project.json'), `${JSON.stringify(record, null, 2)}\n`);
  expect(existsSync(join(standalone, 'package.json'))).toBe(false);
  const absentReport = checkProject(standalone, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(absentReport.warnings).toContainEqual({
    code: 'CREATE_PIN_MISSING',
    path: 'package.json',
    message: expect.stringContaining('rig-create packages upgrade --by <operator>'),
  });

  symlinkSync(join(standalone, 'missing-manifest-target.json'), join(standalone, 'package.json'));
  const danglingReport = checkProject(standalone, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(danglingReport.warnings).toContainEqual(expect.objectContaining({
    code: 'CREATE_PIN_MISSING',
    path: 'package.json',
    message: expect.stringContaining('rig-create packages upgrade --by <operator>'),
  }));

  // A folder named members/<name> with no parent collection.json is still standalone, not a member.
  const orphanContainer = tempDir();
  roots.push(orphanContainer);
  const orphanDir = join(orphanContainer, 'members', 'orphan');
  mkdirSync(orphanDir, { recursive: true });
  writeFileSync(join(orphanDir, 'project.json'), `${JSON.stringify(record, null, 2)}\n`);
  expect(checkProject(orphanDir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings).toContainEqual(expect.objectContaining({
    code: 'CREATE_PIN_MISSING',
    path: 'package.json',
  }));

  // A real collection member legitimately shares its parent collection's manifest and has no package.json of its own.
  const colParent = tempDir();
  roots.push(colParent);
  const colDir = join(colParent, 'harbour');
  initCollection(colDir, { install: false });
  const member = initMember(colDir, 'keeper', new Date(EXAMPLE_NOW), 'en');
  expect(existsSync(join(member.dir, 'package.json'))).toBe(false);
  const memberReport = checkProject(member.dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(memberReport.warnings).toEqual([]);
});

test('Create pin CLI reads and guards a member using the collection installation', async () => {
  const { freshProjectRecord } = await import('../src/init.ts');
  const { cli, gitEnv, treeDigest } = await import('./helpers.ts');
  const collection = tempDir('rig create collection ');
  const dir = join(collection, 'members', 'synthetic-member');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(collection, 'collection.json'), JSON.stringify(readTemplate('collection.json')));
  writeFileSync(join(collection, 'package.json'), JSON.stringify({ dependencies: { [CREATE_PACKAGE]: newerCreatePin } }));
  writeFileSync(join(dir, 'project.json'), JSON.stringify(freshProjectRecord('synthetic-member', EXAMPLE_NOW)));
  const before = treeDigest(collection);
  const localBin = join(realpathSync(collection), 'node_modules/.bin/rig-create');
  const env = gitEnv();
  const checked = cli(['interview', '--check', dir, '--json'], dir, env);
  expect((JSON.parse(checked.stdout) as CheckReport).warnings).toContainEqual(expect.objectContaining({
    code: 'CREATE_PIN_MISMATCH', message: expect.stringContaining(localBin),
  }));
  const refused = cli(['owner-language', 'set', 'fr', dir], dir, env);
  expect(refused.code, refused.stderr).toBe(1);
  expect(refused.stderr).toContain('CREATE_WRITER_OLDER_THAN_PIN');
  expect(refused.stderr).toContain(localBin);
  expect(treeDigest(collection)).toEqual(before);
}, 15000);
