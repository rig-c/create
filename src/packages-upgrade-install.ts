import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { compareCreateTarballPin } from './create-tarball-identity.ts';
import { spawnCommandSync } from './git-spawn.ts';
import { PACKAGE_NAMES, compareVersions, exactVersion } from './package-upgrades.ts';
import { CREATE_PACKAGE, PINNED_PACKAGES } from './pins.ts';
import { projectCommandRenderer } from './project-command.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

function rehearsalTarballPath(spec: string): string | null {
  if (!spec.startsWith('file:')) return null;
  const tarball = spec.slice('file:'.length);
  if (!tarball.startsWith('/') || tarball.startsWith('//') || resolve(tarball) !== tarball || !tarball.endsWith('.tgz') || basename(tarball) === '.tgz') return null;
  return tarball;
}

const DEFAULT_INSTALL_REFUSAL = 'package.json/bun.lock: staged bun install failed; check registry access and package versions before retrying packages upgrade';
const REHEARSAL_COMMAND = 'rig-create packages upgrade --rehearsal';

function rehearsalRemedy(dir: string, createSpec?: unknown): string {
  const command = `${REHEARSAL_COMMAND} "$rehearsal_project"`;
  try {
    // Use the existing install only if it is the running build and, when
    // rehearsing a Create tarball, is bound to those same archive bytes.
    const matchesArchive = typeof createSpec !== 'string' || exactVersion(createSpec) ||
      (rehearsalTarballPath(createSpec) !== null && compareCreateTarballPin(dir, createSpec) === 'equal');
    if (matchesArchive && realpathSync(join(dir, 'node_modules/.bin/rig-create')) === realpathSync(join(import.meta.dir, 'cli.ts'))) {
      const rendered = projectCommandRenderer(dir)(command);
      if (rendered !== command) {
        return `from that copy, run (the cd selects the installed build, not the project being checked):\n    (rehearsal_project="$PWD"; ${rendered})`;
      }
    }
  } catch { /* No matching project executable; require an explicit local install in the copy. */ }
  return `install the intended Create build in that copy and run from that copy:\n    ./node_modules/.bin/${REHEARSAL_COMMAND}`;
}

function unpublishedRunningCreate(stderr: string, runningVersion: string): { name: string; version: string } | null {
  const text = stripVTControlCharacters(stderr).replace(/\r\n/g, '\n');
  const resolution = text.split(/^warn:\s+Ignoring lockfile\s*$/m).pop()!;
  const errors = [...resolution.matchAll(/^error:\s+(.+)$/gm)].map(match => match[1]!.trim());
  if (errors.length === 0) return null;
  let unresolved: { name: string; version: string } | null = null;
  let missingOnRegistry = false;
  for (const line of errors) {
    const failed = /^(.+)@([^\s@]+)\s+failed to resolve$/.exec(line);
    if (failed) {
      if (unresolved !== null || failed[1] !== CREATE_PACKAGE || failed[2] !== runningVersion) return null;
      unresolved = { name: failed[1], version: failed[2] };
      continue;
    }
    const noMatch = /^No version matching "([^"]+)" found for specifier "([^"]+)"(?:\s+\(but package exists\))?$/.exec(line);
    if (noMatch) {
      if (noMatch[2] !== CREATE_PACKAGE || noMatch[1] !== runningVersion) return null;
      missingOnRegistry = true;
      continue;
    }
    if (/^GET\s+\S+@rig-c(?:\/|%2[fF])create\s+-\s+404\b/.test(line)) {
      missingOnRegistry = true;
      continue;
    }
    return null;
  }
  return unresolved !== null && missingOnRegistry ? unresolved : null;
}

interface LocalDependency {
  name: string;
  path: string;
  sha256: string;
}

export function planPackagePins(dir: string, pkg: JsonObject, dependencies: JsonObject, rehearsal: boolean, createVersion: string) {
  const reviewPin = (JSON.parse(readFileSync(join(import.meta.dir, '../package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies['@rig-c/review']!;
  const pins: Record<(typeof PACKAGE_NAMES)[number], string> = {
    '@rig-c/core': PINNED_PACKAGES['@rig-c/core'],
    [CREATE_PACKAGE]: createVersion,
    '@rig-c/parts': PINNED_PACKAGES['@rig-c/parts'],
    '@rig-c/review': reviewPin,
  };
  // A staging install must not resolve local dependencies against a different directory.
  const localDeps: LocalDependency[] = [];
  const rehearsedDeps = new Set<string>();
  const seenLocalNames = new Set<string>();
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const entries = pkg[section];
    if (entries && typeof entries === 'object') {
      if (rehearsal && Array.isArray(entries)) refuse('PACKAGE_UPGRADE_INPUT', `package.json.${section}: expected a dependency object before packages upgrade`);
      for (const [name, value] of Object.entries(entries)) {
        if (typeof value !== 'string' || !/^(?:file:|link:|workspace:|\.\.?\/|\/)/.test(value)) continue;
        if (!rehearsal) refuse('PACKAGE_UPGRADE_INPUT', `package.json.${section}[${name}]: live packages upgrade requires a manifest without local dependencies; publish or resolve this dependency. To check a packed build, set its dependency to file:<absolute .tgz> in a disposable project copy, then ${rehearsalRemedy(dir, dependencies[CREATE_PACKAGE])}`);
        const tarball = rehearsalTarballPath(value);
        if (tarball === null) refuse('PACKAGE_UPGRADE_INPUT', `package.json.${section}[${name}]: --rehearsal accepts only file:<absolute path to an existing .tgz>; pack local dependencies before packages upgrade`);
        let tarballBytes: Buffer;
        try {
          if (!statSync(tarball).isFile()) throw new Error('not a regular file');
          tarballBytes = readFileSync(tarball);
        } catch {
          return refuse('PACKAGE_UPGRADE_INPUT', `package.json.${section}[${name}]: rehearsal tarball does not exist or is not a regular file; supply file:<absolute path to an existing .tgz>`);
        }
        if (seenLocalNames.has(name)) refuse('PACKAGE_UPGRADE_INPUT', `package.json.${section}[${name}]: duplicate local dependency across manifest sections; keep each rehearsal tarball in one section`);
        seenLocalNames.add(name);
        if (section === 'dependencies') rehearsedDeps.add(name);
        localDeps.push({ name, path: tarball, sha256: createHash('sha256').update(tarballBytes).digest('hex') });
      }
    }
  }
  const packages = PACKAGE_NAMES.map(name => {
    const rawFrom = dependencies[name] ?? null;
    const from = rehearsedDeps.has(name) ? null : rawFrom;
    const to = pins[name];
    if (!exactVersion(to) || from !== null && !exactVersion(from)) refuse('PACKAGE_UPGRADE_INPUT', `package.json.dependencies[${name}]: expected an exact release version; resolve ranges before packages upgrade`);
    if (from !== null && compareVersions(from as string, to) > 0) refuse('PACKAGE_UPGRADE_DOWNGRADE', `package.json.dependencies[${name}]: ${from} is newer than ${to}; use a newer Create release`);
    for (const section of ['devDependencies', 'optionalDependencies', 'peerDependencies']) {
      if (pkg[section] && typeof pkg[section] === 'object' && name in pkg[section]) refuse('PACKAGE_UPGRADE_INPUT', `package.json.${section}[${name}]: duplicate pin location; keep the release pin in dependencies before packages upgrade`);
    }
    return { name, from, to };
  });
  return { pins, localDeps, rehearsedDeps, packages };
}

export function stagePackageInstall(dir: string, scratch: string, rehearsedDeps: ReadonlySet<string>, createVersion: string): Buffer {
  const install = spawnCommandSync([process.execPath, 'install', '--ignore-scripts'], { cwd: scratch });
  if (install.exitCode !== 0 || !existsSync(join(scratch, 'bun.lock'))) {
    const unpublished = rehearsedDeps.has(CREATE_PACKAGE) ? null : unpublishedRunningCreate(install.stderr.toString(), createVersion);
    if (unpublished) {
      refuse(
        'PACKAGE_UPGRADE_INSTALL',
        `package.json/bun.lock: staged bun install failed because running ${unpublished.name}@${unpublished.version} is not published on the registry; run a published Create release for the live upgrade. To check this build, pack it, set ${unpublished.name} to file:<absolute .tgz> in a disposable project copy, then ${rehearsalRemedy(dir)}`,
      );
    }
    refuse('PACKAGE_UPGRADE_INSTALL', DEFAULT_INSTALL_REFUSAL);
  }
  return readFileSync(join(scratch, 'bun.lock'));
}

export function assertRehearsalTarballsUnchanged(localDeps: readonly LocalDependency[]): void {
  for (const dep of localDeps) {
    let unchanged = false;
    try {
      unchanged = statSync(dep.path).isFile() && createHash('sha256').update(readFileSync(dep.path)).digest('hex') === dep.sha256;
    } catch { unchanged = false; }
    if (!unchanged) refuse('PACKAGE_UPGRADE_CONFLICT', `project.json: rehearsal tarball for ${dep.name} changed during installation; retry packages upgrade --rehearsal against the current tarball`);
  }
}
