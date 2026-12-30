import { afterEach, expect } from 'bun:test';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CREATE_PACKAGE, PINNED_PACKAGES, runningCreateVersion } from '../src/pins.ts';
import { readTemplate } from '../src/templates.ts';
import { Refusal } from '../src/refusal.ts';
import { tempDir } from './helpers.ts';
import { lazySuiteTempDir } from './lazy-suite-temp.ts';
import { runChildSync } from './child-deadline.ts';

export const FIXTURE_INSTALL_TIMEOUT_MS = 15_000;
// Hosted job 144470497106 exhausted 30.035 s with the older install pending.
export const LEGACY_INSTALL_TIMEOUT_MS = 65_000;
export const PUBLISH_READINESS_TIMEOUT_MS = 25_000;

/** The Review release pin, read from Create's own manifest so a pin bump needs no test edit. */
const releaseReviewPin = (JSON.parse(readFileSync(join(import.meta.dir, '..', 'package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies['@rig-c/review']!;
export const pins = {
  '@rig-c/core': PINNED_PACKAGES['@rig-c/core'],
  [CREATE_PACKAGE]: runningCreateVersion(),
  '@rig-c/parts': PINNED_PACKAGES['@rig-c/parts'],
  '@rig-c/review': releaseReviewPin,
};
export const legacyPins = { ...PINNED_PACKAGES, '@rig-c/review': '4.22.0' };
export const olderSyntheticPins = { ...pins, '@rig-c/parts': '2.23.4', '@rig-c/review': '4.7.0' };

// Each test file owns the packed tarball and its cleanup hooks.
export function upgradeSuite() {
  const roots: string[] = [];
  // The staged install resolves @rig-c/create at the running version. A release candidate's version is not on
  // the registry until it is published, so fixtures resolve it from a tarball packed from the tree under test.
  let packedCreate: string | undefined;
  const newPackedCreateDir = lazySuiteTempDir('rig-create-packed-');
  function createOverrides(): Record<string, string> {
    if (!packedCreate) {
      const packedCreateDir = newPackedCreateDir();
      const pack = runChildSync(['npm', 'pack', '--pack-destination', packedCreateDir], {
        cwd: join(import.meta.dir, '..'), timeoutMs: FIXTURE_INSTALL_TIMEOUT_MS,
      });
      // Read the tarball from the destination, not npm's stdout: its shape differs between npm versions.
      const packed = readdirSync(packedCreateDir).filter((name) => name.endsWith('.tgz'));
      if (pack.code !== 0 || packed.length !== 1) throw new Error(`npm pack failed (exit ${pack.code}, ${packed.length} tarballs): ${pack.stderr}`);
      packedCreate = join(packedCreateDir, packed[0]!);
    }
    return { [CREATE_PACKAGE]: `file:${packedCreate}` };
  }
  afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  function fixtureManifest(dependencies: Record<string, string>): string {
    return `${JSON.stringify({ name: 'synthetic-project', private: true, type: 'module', dependencies, overrides: createOverrides() }, null, 2)}\n`;
  }

  function fixture(dependencies: Record<string, string>) {
    const dir = tempDir(); roots.push(dir);
    const project = readTemplate('project.json');
    const bytes = `${JSON.stringify(project, null, 2)}\n`;
    writeFileSync(join(dir, 'project.json'), bytes);
    const manifest = fixtureManifest(dependencies);
    writeFileSync(join(dir, 'package.json'), manifest);
    mkdirSync(join(dir, 'node_modules'));
    writeFileSync(join(dir, 'node_modules/sentinel'), 'original-install');
    writeFileSync(join(dir, 'bun.lock'), 'original-lock\n');
    return { dir, bytes, manifest };
  }
  return { roots, fixture, createOverrides, fixtureManifest };
}

export function refusal(fn: () => unknown, code: string) {
  try { fn(); throw new Error('expected refusal'); } catch (error) { expect(error).toBeInstanceOf(Refusal); expect((error as Refusal).code).toBe(code); }
}
export function snapshot(dir: string) {
  return ['project.json', 'package.json', 'bun.lock', 'node_modules/sentinel'].map(path => readFileSync(join(dir, path)).toString('base64'));
}
