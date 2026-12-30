import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readNpmJson } from '../scripts/npm-json.ts';
import { readRecordPublished, type RecordPublicationRequest } from '../src/job-publication.ts';
import { OWN_NODE_MODULES, PARTS_PACKAGE } from '../src/parts-sections.ts';
import { jobHash } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { TEST_NOW } from './clock.ts';
import { tempDir } from './helpers.ts';
import { pending, request, rejectsUnchanged, retained } from './record-publication-fixture.ts';

/** The host's own parts identity, read independently from create's install and lockfile. */
function hostParts(): { name: string; version: string; integrity: string } {
  const version = JSON.parse(readFileSync(join(OWN_NODE_MODULES, PARTS_PACKAGE, 'package.json'), 'utf8')).version as string;
  const entry = (Bun.JSONC.parse(readFileSync(join(OWN_NODE_MODULES, '..', 'bun.lock'), 'utf8')) as { packages: Record<string, string[]> }).packages[PARTS_PACKAGE]!;
  return { name: PARTS_PACKAGE, version, integrity: entry.at(-1)! };
}

/** A pending project with its own parts install (linked to the host's) and the given lockfiles. */
function installed(lockfiles: Record<string, unknown>): string {
  const { root } = pending();
  mkdirSync(join(root, 'node_modules', '@rig-c'), { recursive: true });
  symlinkSync(join(OWN_NODE_MODULES, PARTS_PACKAGE), join(root, 'node_modules', PARTS_PACKAGE));
  for (const [file, value] of Object.entries(lockfiles)) writeFileSync(join(root, file), JSON.stringify(value, null, 2) + '\n');
  return root;
}

const bunLock = (version: string, integrity: string, key = PARTS_PACKAGE) => ({ lockfileVersion: 1, workspaces: {}, packages: {
  [key]: [`${PARTS_PACKAGE}@${version}`, '', {}, integrity], 'unrelated-dep': ['unrelated-dep@1.0.0', '', {}, 'sha512-unrelated'] } });
const npmLock = (version: string, integrity: string, key = `node_modules/${PARTS_PACKAGE}`) => ({ lockfileVersion: 3, packages: { [key]: { version, integrity } } });

const nestedPartsKey = `node_modules/@rig-c/create/node_modules/${PARTS_PACKAGE}`;
const bunNestedPartsKey = `@rig-c/create/${PARTS_PACKAGE}`;
const otherPartsIntegrity = 'sha512-YQ==';

function publishFromInstall(consumer: string, input: RecordPublicationRequest, execArgv = jobRuntimeExecArgv()) {
  const create = join(consumer, 'node_modules', '@rig-c', 'create');
  return Bun.spawnSync([process.execPath, ...execArgv, '--eval', `
    import { readRecordPublished } from ${JSON.stringify(join(create, 'src/job-publication.ts'))};
    import { Refusal } from ${JSON.stringify(join(create, 'src/refusal.ts'))};
    try {
      console.log(JSON.stringify(readRecordPublished(${JSON.stringify(input)}, ${TEST_NOW})));
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      console.log(JSON.stringify({ code: error.code, message: error.message }));
      process.exitCode = error.exitCode;
    }
  `], { cwd: consumer, stdout: 'pipe', stderr: 'pipe' });
}

/** Run the reader from a consumer's installed Create, with Parts nested under Create. */
function nestedReader() {
  const consumer = realpathSync(tempDir());
  const create = join(consumer, 'node_modules', '@rig-c', 'create');
  const parts = join(consumer, nestedPartsKey);
  mkdirSync(parts, { recursive: true });
  for (const entry of ['src', 'scripts', 'templates', 'package.json']) {
    cpSync(join(import.meta.dir, '..', entry), join(create, entry), { recursive: true });
  }
  const ownParts = join(OWN_NODE_MODULES, PARTS_PACKAGE);
  cpSync(join(ownParts, 'package.json'), join(parts, 'package.json'));
  symlinkSync(join(ownParts, 'src'), join(parts, 'src'));
  for (const entry of ['@rig-c/core', '@rig-c/review']) {
    symlinkSync(join(OWN_NODE_MODULES, entry), join(consumer, 'node_modules', entry));
  }
  return { consumer, create, publish: (input: RecordPublicationRequest) => publishFromInstall(consumer, input) };
}

test('#945 a nested npm v3 Parts install publishes a plan', () => {
  const { consumer, publish } = nestedReader();
  const { root } = pending('plan-approved');
  const { version, integrity } = hostParts();
  writeFileSync(join(consumer, 'package-lock.json'), JSON.stringify(npmLock(version, integrity, nestedPartsKey)));
  const before = readFileSync(join(root, 'project.json'));
  const result = publish({ ...request(root), result: { kind: 'plan' } });
  if (result.exitCode !== 0) throw Error(result.stderr.toString() + result.stdout.toString());
  const context = JSON.parse(result.stdout.toString());
  expect(context.parts).toEqual({ name: PARTS_PACKAGE, version, integrity });
  expect(context.subjects).toEqual([]);
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
});

test.skipIf(process.env.RIG_CREATE_NETWORK !== '1')('#945 npm registry install with conflicting Parts pins publishes a plan', () => {
  const scratch = tempDir('rig-create-npm-');
  const consumer = join(scratch, 'consumer');
  mkdirSync(consumer);
  expect(readdirSync(consumer)).toEqual([]);
  const npmEnv = { ...process.env, npm_config_cache: join(scratch, 'npm-cache') };
  const npm = (args: string[], cwd: string): string => {
    const result = spawnSync('npm', args, { cwd, env: npmEnv, encoding: 'utf8', timeout: 40_000 });
    if (result.status !== 0) {
      throw Error(`npm ${args.join(' ')} in ${cwd}: exit ${result.status}, signal ${result.signal}\n${result.error ?? ''}\n${result.stderr}\n${result.stdout}`);
    }
    return result.stdout;
  };
  const createName = '@rig-c/create';
  const rootPartsVersion = '2.54.0';
  const packArgs = ['pack', '--json', '--ignore-scripts', '--pack-destination', scratch];
  const pack = readNpmJson(npm(packArgs, join(import.meta.dir, '..')), `npm ${packArgs.join(' ')}`, 'pack', createName);
  const tarball = join(scratch, pack.filename);
  npm(['install', '--install-strategy=hoisted', '--package-lock', '--save-exact', '--ignore-scripts', '--no-audit', '--no-fund',
    tarball, `${PARTS_PACKAGE}@${rootPartsVersion}`], consumer);

  const rootPartsKey = `node_modules/${PARTS_PACKAGE}`;
  const create = join(consumer, 'node_modules', createName);
  const rootParts = JSON.parse(readFileSync(join(consumer, rootPartsKey, 'package.json'), 'utf8'));
  const nestedParts = JSON.parse(readFileSync(join(consumer, nestedPartsKey, 'package.json'), 'utf8'));
  const createManifest = JSON.parse(readFileSync(join(create, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(consumer, 'package-lock.json'), 'utf8'));
  const nestedRow = lock.packages[nestedPartsKey];
  console.log('NPM_NESTED_PARTS', JSON.stringify({ tarballSha256: jobHash(readFileSync(tarball)), lockfileVersion: lock.lockfileVersion,
    rootPartsVersion: rootParts.version, createPartsPin: createManifest.dependencies[PARTS_PACKAGE], nestedPartsVersion: nestedParts.version,
    nestedPartsKey, nestedIntegrity: nestedRow?.integrity }));
  expect(rootParts).toMatchObject({ name: PARTS_PACKAGE, version: rootPartsVersion });
  expect(nestedParts).toMatchObject({ name: PARTS_PACKAGE, version: createManifest.dependencies[PARTS_PACKAGE] });
  expect(nestedParts.version).not.toBe(rootParts.version);
  expect(lock.lockfileVersion).toBe(3);
  expect(lock.packages[''].dependencies[PARTS_PACKAGE]).toBe(rootPartsVersion);
  expect(lock.packages[rootPartsKey]).toMatchObject({ version: rootPartsVersion });
  expect(nestedRow).toMatchObject({ version: nestedParts.version, integrity: expect.stringMatching(/^sha512-\S+$/) });
  for (const base of [consumer, create]) expect(existsSync(join(base, 'bun.lock'))).toBe(false);
  expect(existsSync(join(create, 'package-lock.json'))).toBe(false);

  const { root } = pending('plan-approved');
  expect(existsSync(join(root, 'node_modules'))).toBe(false);
  const before = readFileSync(join(root, 'project.json'));
  const result = publishFromInstall(consumer, { ...request(root), result: { kind: 'plan' } }, []);
  if (result.exitCode !== 0) throw Error(`installed publication reader exit ${result.exitCode}\n${result.stderr}${result.stdout}`);
  const context = JSON.parse(result.stdout.toString());
  expect(context.parts).toEqual({ name: PARTS_PACKAGE, version: nestedRow.version, integrity: nestedRow.integrity });
  expect(context.subjects).toEqual([]);
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
}, 90_000);

test.each(['bun.lock', 'both'])('#945 nested %s uses the installed Parts entry in both phases', which => {
  const { consumer, publish } = nestedReader();
  const { root } = pending('plan-approved');
  const host = hostParts();
  const bun = bunLock(host.version, host.integrity, bunNestedPartsKey);
  writeFileSync(join(consumer, 'bun.lock'), JSON.stringify({ ...bun,
    packages: { ...bunLock(host.version, otherPartsIntegrity).packages, ...bun.packages },
  }));
  if (which === 'both') {
    const npm = npmLock(host.version, host.integrity, nestedPartsKey);
    writeFileSync(join(consumer, 'package-lock.json'), JSON.stringify({ ...npm,
      packages: { ...npmLock(host.version, otherPartsIntegrity).packages, ...npm.packages },
    }));
  }
  const input = { ...request(root), result: { kind: 'plan' as const } };
  const inventory = publish(input);
  if (inventory.exitCode !== 0) throw Error(inventory.stderr.toString() + inventory.stdout.toString());
  const context = JSON.parse(inventory.stdout.toString());
  expect(context.parts).toEqual(host);
  const replay = publish(retained(input));
  if (replay.exitCode !== 0) throw Error(replay.stderr.toString() + replay.stdout.toString());
  expect(JSON.parse(replay.stdout.toString())).toEqual(context);
});

test.each([
  ['hoisted row only', 'has no matching package-lock.json entry'],
  ['different version', 'has no matching package-lock.json entry'],
  ['empty digest', 'has no matching package-lock.json entry'],
  ['multiple digests', 'has no matching package-lock.json entry'],
  ['disagreeing lockfiles', 'has different integrities in bun.lock and package-lock.json'],
  ['unreadable nearer lockfile', 'has no matching bun.lock entry'],
])('#945 %s refuses JOB_RECORD_PARTS_LOCK_MISSING for nested Parts', (control, reason) => {
  const { consumer, create, publish } = nestedReader();
  const { root } = pending('plan-approved');
  const { version, integrity } = hostParts();
  let digest = integrity;
  if (control === 'empty digest') digest = 'sha512-';
  if (control === 'multiple digests') digest = `${integrity} ${otherPartsIntegrity}`;
  const npm = npmLock(control === 'different version' ? '0.0.1' : version, digest,
    control === 'hoisted row only' ? undefined : nestedPartsKey);
  writeFileSync(join(consumer, 'package-lock.json'), JSON.stringify(npm));
  if (control === 'disagreeing lockfiles') writeFileSync(join(consumer, 'bun.lock'), JSON.stringify(bunLock(version, otherPartsIntegrity, bunNestedPartsKey)));
  if (control === 'unreadable nearer lockfile') writeFileSync(join(create, 'bun.lock'), '{');
  const before = readFileSync(join(root, 'project.json'));
  const result = publish({ ...request(root), result: { kind: 'plan' } });
  expect(result.exitCode).toBe(1);
  const refusal = JSON.parse(result.stdout.toString());
  expect(refusal.code).toBe('JOB_RECORD_PARTS_LOCK_MISSING');
  expect(refusal.message).toContain(reason);
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
});

test('#945 a different valid nested host integrity refuses JOB_RECORD_PARTS_MISMATCH', () => {
  const { consumer, publish } = nestedReader();
  const { root } = pending('plan-approved');
  const { version, integrity } = hostParts();
  writeFileSync(join(consumer, 'package-lock.json'), JSON.stringify(npmLock(version, otherPartsIntegrity, nestedPartsKey)));
  const copy = retained({ ...request(root), result: { kind: 'plan' } });
  const before = readFileSync(join(copy.root, 'project.json'));
  const result = publish(copy);
  expect(result.exitCode).toBe(1);
  const refusal = JSON.parse(result.stdout.toString());
  expect(refusal.code).toBe('JOB_RECORD_PARTS_MISMATCH');
  expect(refusal.message).toContain(integrity);
  expect(refusal.message).toContain(otherPartsIntegrity);
  expect(readFileSync(join(copy.root, 'project.json'))).toEqual(before);
});

test.each([['bun.lock'], ['package-lock.json'], ['both']])('matching parts identity from %s passes both phases', which => {
  const host = hostParts();
  const root = installed({
    ...(which !== 'package-lock.json' ? { 'bun.lock': bunLock(host.version, host.integrity) } : {}),
    ...(which !== 'bun.lock' ? { 'package-lock.json': npmLock(host.version, host.integrity) } : {}),
  });
  const inventory = readRecordPublished(request(root), TEST_NOW);
  expect(inventory.parts).toEqual(host);
  // The lockfile is not a closure file: an unrelated dependency bump cannot stale the closure.
  expect(inventory.files.map(file => file.path).filter(path => path.endsWith('.lock') || path.endsWith('lock.json'))).toEqual([]);
  const copy = retained(request(root));
  expect(readRecordPublished(copy, TEST_NOW)).toEqual(inventory);
});

test.each([['version'], ['integrity']])('a sealed parts %s different from the host refuses JOB_RECORD_PARTS_MISMATCH naming both versions', field => {
  const { root } = pending();
  const copy = retained(request(root));
  const host = hostParts();
  const sealed = field === 'version' ? { ...host, version: '2.0.0' } : { ...host, integrity: 'sha512-planted' };
  rejectsUnchanged({ ...copy, parts: sealed }, 'JOB_RECORD_PARTS_MISMATCH');
  try { readRecordPublished({ ...copy, parts: sealed }, TEST_NOW); } catch (error) {
    expect((error as Error).message).toContain(`${PARTS_PACKAGE} ${sealed.version}`);
    expect((error as Error).message).toContain(`${PARTS_PACKAGE} ${host.version}`);
    expect((error as Error).message).toContain(`rebuild the project on the host's ${PARTS_PACKAGE} ${host.version}, or run the check where ${sealed.version} is installed`);
  }
});

test.each([['no lockfile', {}], ['no parts entry', { 'bun.lock': { lockfileVersion: 1, workspaces: {}, packages: {} } }],
  ['another version only', { 'bun.lock': bunLock('2.0.0', 'sha512-other') }], ['no integrity', { 'package-lock.json': { packages: { [`node_modules/${PARTS_PACKAGE}`]: { version: hostParts().version } } } }]] as const)(
  '%s for the installed parts refuses JOB_RECORD_PARTS_LOCK_MISSING', (_name, lockfiles) => {
    rejectsUnchanged(request(installed(lockfiles)), 'JOB_RECORD_PARTS_LOCK_MISSING');
  });
