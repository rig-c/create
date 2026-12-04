import { afterEach, beforeAll, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { packagesCommand } from '../src/packages-upgrade.ts';
import { packageUpgradeFindings, packageUpgradeWarnings } from '../src/package-upgrades.ts';
import { CREATE_PACKAGE, PINNED_PACKAGES, runningCreateVersion } from '../src/pins.ts';
import { readTemplate } from '../src/templates.ts';
import { checkProject, formatReport, type CheckReport } from '../src/check.ts';
import type { NextReport } from '../src/next.ts';
import { Refusal } from '../src/refusal.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { HISTORICAL_STAGE_VALUES, LEGACY_STAGE_VALUES, STAGE_VALUES } from '../src/stages.ts';
import { tempDir } from './helpers.ts';
import { lazySuiteTempDir } from './lazy-suite-temp.ts';
import { stageDraftRigOut } from './rig-producer-fixture.ts';
import { runChildSync, testTimeoutWithChild } from './child-deadline.ts';
import { seedFixtureInstallCache } from './fixture-install-cache.ts';
import { EXAMPLE_ANCHOR, EXAMPLE_NOW } from '../scripts/example-time.ts';

const roots: string[] = [];
// The staged install resolves @rig-c/create at the running version. A release candidate's version is not on
// the registry until it is published, so fixtures resolve it from a tarball packed from the tree under test.
let packedCreate: string | undefined;
const newPackedCreateDir = lazySuiteTempDir('rig-create-packed-');
const FIXTURE_INSTALL_TIMEOUT_MS = 15_000;
// Hosted job 144470497106 exhausted 30.035 s with the older install pending.
const LEGACY_INSTALL_TIMEOUT_MS = 65_000;
const PUBLISH_READINESS_TIMEOUT_MS = 25_000;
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
/** The Review release pin, read from Create's own manifest so a pin bump needs no test edit. */
const releaseReviewPin = (JSON.parse(readFileSync(join(import.meta.dir, '..', 'package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies['@rig-c/review']!;
const pins = {
  '@rig-c/core': PINNED_PACKAGES['@rig-c/core'],
  [CREATE_PACKAGE]: runningCreateVersion(),
  '@rig-c/parts': PINNED_PACKAGES['@rig-c/parts'],
  '@rig-c/review': releaseReviewPin,
};
const legacyPins = { ...PINNED_PACKAGES, '@rig-c/review': '4.22.0' };
const olderSyntheticPins = { ...pins, '@rig-c/parts': '2.23.4', '@rig-c/review': '4.7.0' };

function fixtureManifest(dependencies: Record<string, string>): string {
  return `${JSON.stringify({ name: 'synthetic-project', private: true, type: 'module', dependencies, overrides: createOverrides() }, null, 2)}\n`;
}

// Register suite cleanup at file scope so the cache survives beforeAll.
const legacyCacheRoot = tempDir('rig-create-install-cache-', { scope: 'suite' });
let legacyInstallEnv: Record<string, string | undefined>;
beforeAll(() => {
  const manifest = fixtureManifest(olderSyntheticPins);
  legacyInstallEnv = seedFixtureInstallCache(legacyCacheRoot, '#1394 legacy package upgrade', manifest, process.env, LEGACY_INSTALL_TIMEOUT_MS);
}, testTimeoutWithChild(FIXTURE_INSTALL_TIMEOUT_MS, LEGACY_INSTALL_TIMEOUT_MS));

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
function refusal(fn: () => unknown, code: string) {
  try { fn(); throw new Error('expected refusal'); } catch (error) { expect(error).toBeInstanceOf(Refusal); expect((error as Refusal).code).toBe(code); }
}
function snapshot(dir: string) {
  return ['project.json', 'package.json', 'bun.lock', 'node_modules/sentinel'].map(path => readFileSync(join(dir, path)).toString('base64'));
}

test('duplicate JSON keys in package.json or project.json refuse without touching bytes', () => {
  const { dir } = fixture({ ...pins, '@rig-c/parts': '2.23.4' });
  writeFileSync(join(dir, 'package.json'), '{\n  "name": "a",\n  "name": "b",\n  "dependencies": { "@rig-c/parts": "2.23.4" }\n}\n');
  const before = snapshot(dir);
  refusal(() => packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW), 'PACKAGE_UPGRADE_INPUT');
  expect(snapshot(dir)).toEqual(before);
});

test('already-current and newer pins refuse without touching bytes or install', () => {
  for (const [dependencies, code] of [[pins, 'PACKAGE_UPGRADE_CURRENT'], [{ ...pins, '@rig-c/parts': '999.0.0' }, 'PACKAGE_UPGRADE_DOWNGRADE']] as const) {
    const { dir } = fixture(dependencies); const before = snapshot(dir);
    refusal(() => packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW), code);
    expect(snapshot(dir)).toEqual(before);
  }
});

test('malformed present history has the same named refusal in writer and project check', () => {
  const { dir } = fixture({ ...pins, '@rig-c/parts': '2.23.4' });
  const project = readTemplate('project.json'); project.package_upgrades = [{ by: 'operator' }];
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  expect(packageUpgradeFindings(project).map(f => f.code)).toEqual(['PACKAGE_UPGRADE_MALFORMED']);
  expect(checkProject(dir, project, { now: EXAMPLE_NOW, readOnly: true }).refusals.map(f => f.code)).toContain('PACKAGE_UPGRADE_MALFORMED');
  const before = snapshot(dir);
  refusal(() => packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW), 'PACKAGE_UPGRADE_MALFORMED');
  expect(snapshot(dir)).toEqual(before);
});

test('an older synthetic project upgrades all release pins and changes only the pin lines and package_upgrades on a formatted record', () => {
  const { dir, bytes, manifest } = fixture(olderSyntheticPins);
  rmSync(join(dir, 'bun.lock'));
  const install = runChildSync([process.execPath, 'install', '--ignore-scripts', '--offline'], {
    cwd: dir, env: legacyInstallEnv, timeoutMs: LEGACY_INSTALL_TIMEOUT_MS,
  });
  expect(install.code, install.stderr).toBe(0);
  expect(JSON.parse(readFileSync(join(dir, 'node_modules/@rig-c/parts/package.json'), 'utf8')).version).toBe('2.23.4');
  const upgrade = runChildSync([
    process.execPath, ...jobRuntimeExecArgv(), join(import.meta.dir, 'cli-at.ts'), new Date(EXAMPLE_NOW).toISOString(),
    'packages', 'upgrade', dir, '--by', 'operator',
  ], { cwd: dir, env: legacyInstallEnv, timeoutMs: FIXTURE_INSTALL_TIMEOUT_MS });
  expect(upgrade.code, upgrade.stderr).toBe(0);
  expect(upgrade.stdout).toContain('package_upgrades[0]');
  const nextManifest = readFileSync(join(dir, 'package.json'), 'utf8');
  expect(nextManifest).toBe(manifest.replace('2.23.4', pins['@rig-c/parts']).replace('4.7.0', pins['@rig-c/review']));
  const beforeLines = manifest.split('\n');
  const afterLines = nextManifest.split('\n');
  expect(afterLines.length).toBe(beforeLines.length);
  expect(afterLines.filter((line, i) => line !== beforeLines[i])).toEqual([
    `    "@rig-c/parts": "${pins['@rig-c/parts']}",`,
    `    "@rig-c/review": "${pins['@rig-c/review']}"`,
  ]);
  const record = readFileSync(join(dir, 'project.json'), 'utf8');
  const project = JSON.parse(record);
  const expected = `${JSON.stringify({ ...readTemplate('project.json'), package_upgrades: project.package_upgrades }, null, 2)}\n`;
  expect(record).toBe(expected);
  expect(record.slice(0, bytes.lastIndexOf('\n}'))).toBe(bytes.slice(0, bytes.lastIndexOf('\n}')));
  expect(project.package_upgrades[0]).toMatchObject({ by: 'operator', at: new Date(EXAMPLE_NOW).toISOString(), packages: [{ name: '@rig-c/core', from: pins['@rig-c/core'], to: pins['@rig-c/core'] }, { name: CREATE_PACKAGE, from: pins[CREATE_PACKAGE], to: pins[CREATE_PACKAGE] }, { name: '@rig-c/parts', from: '2.23.4', to: pins['@rig-c/parts'] }, { name: '@rig-c/review', from: '4.7.0', to: pins['@rig-c/review'] }] });
  expect(packageUpgradeFindings(project)).toEqual([]);
  expect(existsSync(join(dir, 'node_modules/sentinel'))).toBe(false);
}, testTimeoutWithChild(30_000, LEGACY_INSTALL_TIMEOUT_MS));


test('a newly derived waypoint refusal restores record, lock, manifest and the original install', () => {
  const { dir } = fixture({ ...pins, '@rig-c/parts': '2.23.4' });
  const parts = join(dir, 'node_modules/@rig-c/parts');
  mkdirSync(join(parts, 'src'), { recursive: true });
  writeFileSync(join(parts, 'package.json'), JSON.stringify({ name: '@rig-c/parts', version: '2.23.4', type: 'module' }));
  writeFileSync(join(parts, 'src/config.ts'), "export const CONFIG_SECTIONS = ['key'];\n");
  const project = readTemplate('project.json');
  const interview = project.interview as import('../src/templates.ts').JsonObject;
  interview.waypoints = [];
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  const before = snapshot(dir);
  try {
    packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW);
    throw new Error('expected refusal');
  } catch (error) {
    expect(error).toBeInstanceOf(Refusal);
    expect((error as Refusal).code).toBe('PACKAGE_UPGRADE_REFUSAL');
    expect((error as Error).message).toContain('WAYPOINT_MISSING');
    expect((error as Error).message).toContain('@rig-c/parts');
  }
  expect(snapshot(dir)).toEqual(before);
  expect(readFileSync(join(parts, 'src/config.ts'), 'utf8')).toBe("export const CONFIG_SECTIONS = ['key'];\n");
}, 30000);

test('job open --question publishes after upgrading an actual older synthetic install', async () => {
  const { fixture: example, retainSignoffs, arr, obj } = await import('./fixtures.ts');
  const { stageIndex } = await import('../src/stages.ts');
  const { collectItems } = await import('../src/check.ts');
  const { optionContext } = await import('../src/choices.ts');
  const { interviewOptionsCommand } = await import('../src/choice-writers.ts');
  const { jobRuntimeExecArgv } = await import('../src/job-writer.ts');
  const { jobPrivateRoot, jobHostStateRoot } = await import('../src/job-outbox.ts');
  const { closeCreateJob } = await import('../src/job-host.ts');
  const dir = realpathSync(example(project => {
    project.stage = 'rigging-interview'; project.versions = []; project.scenes = []; delete project.direction_contract;
    retainSignoffs(project, signature => stageIndex(String(obj(signature).stage)) < stageIndex('rigging-interview'));
    project.advances = arr(project.advances).filter(value => stageIndex(String(obj(value).stage)) <= stageIndex('rigging-interview'));
    for (const item of arr(obj(obj(project.interview).post).items).map(obj)) item.guide = null;
    for (const step of arr(obj(project.plan).steps).map(obj)) if (!['seethrough', 'assemble'].includes(String(step.id))) step.status = 'pending';
  }, 'example-numbered/example-project.json'));
  roots.push(dir);
  let opening: Bun.Subprocess | undefined;
  let startupStopped = false;
  try {
    const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
    const item = collectItems(project, { collection: null }).find(item => item.id === 'motion')!;
    const retained = obj(obj(item.raw).choice).set as import('../src/templates.ts').JsonObject;
    const set = JSON.parse(readFileSync(join(dir, String(retained.path)), 'utf8'));
    // Give the draft, registration, upgrade and publication one synthetic timeline.
    const draftedAt = EXAMPLE_ANCHOR + 180_000;
    const registeredAt = draftedAt + 1;
    const upgradedAt = registeredAt + 1;
    const publishedAt = upgradedAt + 1;
    set.id = 'upgrade-motion'; set.drafted_at = new Date(draftedAt).toISOString();
    set.context = optionContext(project, 'rigging-interview', draftedAt, dir);
    const path = 'evidence/interview/upgrade-motion.json';
    writeFileSync(join(dir, path), JSON.stringify(set, null, 2) + '\n');
    interviewOptionsCommand(['motion', dir, '--file', path], registeredAt);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'synthetic-record-project', private: true, dependencies: { ...pins, '@rig-c/parts': '2.23.4' }, overrides: createOverrides() }));
    const install = runChildSync([process.execPath, 'install', '--ignore-scripts'], { cwd: dir, timeoutMs: FIXTURE_INSTALL_TIMEOUT_MS });
    expect(install.code).toBe(0);
    packagesCommand(['upgrade', dir, '--by', 'operator'], upgradedAt);
    const cmd = [
      process.execPath, ...jobRuntimeExecArgv(), join(import.meta.dir, 'cli-at.ts'), new Date(publishedAt).toISOString(),
      'job', 'open', dir, '--reviewer', 'synthetic-owner', '--role', 'owner', '--question', 'motion',
    ];
    const started = performance.now();
    const proc = opening = Bun.spawn(cmd, { cwd: dir, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    const stderrAbort = new AbortController();
    let stderrTail = '';
    const stderrDone = proc.stderr.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream<string>({
      write(chunk) { stderrTail = (stderrTail + chunk).slice(-4_096); },
    }), { signal: stderrAbort.signal });
    void stderrDone.catch(() => {});
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let output = '';
    const published = /\njob: option-set motion\/upgrade-motion published \(publication [A-Za-z0-9][A-Za-z0-9._-]{0,127}\)\n/;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          while (!published.test(output)) {
            const chunk = await reader.read();
            if (chunk.done) {
              await Promise.all([proc.exited, stderrDone]);
              return;
            }
            output += decoder.decode(chunk.value, { stream: true });
          }
        })(),
        new Promise<void>(resolve => { timer = setTimeout(resolve, PUBLISH_READINESS_TIMEOUT_MS); }),
      ]);
    } finally {
      clearTimeout(timer);
      if (published.test(output)) reader.releaseLock();
      else {
        const exit = proc.exitCode ?? proc.signalCode;
        proc.kill('SIGKILL');
        // Descendants can hold the pipes open after the direct child exits.
        void reader.cancel().catch(() => {}).finally(() => reader.releaseLock());
        stderrAbort.abort();
        const grace = Promise.withResolvers<boolean>();
        const reapTimer = setTimeout(() => grace.resolve(false), 1_000);
        const reaped = await Promise.race([proc.exited.then(() => true, () => false), grace.promise]);
        clearTimeout(reapTimer);
        if (!reaped) proc.unref();
        startupStopped = true;
        const reap = reaped ? 'reaped' : 'reap grace expired after SIGKILL';
        console.error(`job open publish readiness missing after ${Math.round(performance.now() - started)}ms (exit=${exit ?? proc.exitCode ?? proc.signalCode ?? 'pending'}, direct child=${reap}, stdin=ignore)\n`
          + `argv=${JSON.stringify(cmd)}\ncwd=${dir}\nstdout tail:\n${output.slice(-4_096)}\nstderr tail:\n${stderrTail}`);
      }
    }
    expect(output).toMatch(published);
    await closeCreateJob(dir);
    expect(await opening.exited).toBe(0);
  } finally {
    await closeCreateJob(dir).catch(() => {});
    if (!startupStopped && opening && opening.exitCode === null) { opening.kill(); await opening.exited; }
    rmSync(jobPrivateRoot(dir), { recursive: true, force: true });
    rmSync(jobHostStateRoot(dir), { recursive: true, force: true });
  }
}, testTimeoutWithChild(30_000, PUBLISH_READINESS_TIMEOUT_MS));

test('install failure preserves every original byte and install, and names an unpublished running Create version', () => {
  const { dir } = fixture({ ...pins, '@rig-c/parts': '2.23.4', 'invalid package name': '1.0.0' });
  const before = snapshot(dir);
  const beforeModules = readdirSync(join(dir, 'node_modules'));
  try {
    packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW);
    throw new Error('expected refusal');
  } catch (error) {
    expect(error).toBeInstanceOf(Refusal);
    expect((error as Refusal).code).toBe('PACKAGE_UPGRADE_INSTALL');
    expect((error as Error).message).not.toContain(CREATE_PACKAGE);
  }
  expect(snapshot(dir)).toEqual(before);
  expect(readdirSync(join(dir, 'node_modules'))).toEqual(beforeModules);

  const unpublishedVersion = '999.999.999';
  const unpublished = fixture({ ...pins, [CREATE_PACKAGE]: '1.24.0' });
  // Write a manifest without overrides so the staged install queries the registry for the forced Create version.
  writeFileSync(
    join(unpublished.dir, 'package.json'),
    `${JSON.stringify({ name: 'synthetic-project', private: true, type: 'module', dependencies: { ...pins, [CREATE_PACKAGE]: '1.24.0' } }, null, 2)}\n`,
  );
  const unpublishedBefore = snapshot(unpublished.dir);
  const unpublishedModules = readdirSync(join(unpublished.dir, 'node_modules'));
  try {
    packagesCommand(['upgrade', unpublished.dir, '--by', 'operator'], EXAMPLE_NOW, { runningCreateVersion: unpublishedVersion });
    throw new Error('expected refusal');
  } catch (error) {
    expect(error).toBeInstanceOf(Refusal);
    expect((error as Refusal).code).toBe('PACKAGE_UPGRADE_INSTALL');
    expect((error as Error).message).toContain(CREATE_PACKAGE);
    expect((error as Error).message).toContain(unpublishedVersion);
  }
  expect(snapshot(unpublished.dir)).toEqual(unpublishedBefore);
  expect(readdirSync(join(unpublished.dir, 'node_modules'))).toEqual(unpublishedModules);
}, 30000);

test('a changed existing refusal message is refused even when its code and path match', async () => {
  const { readPartsSections } = await import('../src/parts-sections.ts');
  const { dir } = fixture({ ...pins, '@rig-c/parts': '2.23.4' });
  const parts = join(dir, 'node_modules/@rig-c/parts');
  mkdirSync(join(parts, 'src'), { recursive: true });
  writeFileSync(join(parts, 'package.json'), JSON.stringify({ name: '@rig-c/parts', version: '2.23.4', type: 'module' }));
  const sections = readPartsSections(join(import.meta.dir, '..')).sections.filter(section => section !== 'regions');
  writeFileSync(join(parts, 'src/config.ts'), `export const CONFIG_SECTIONS = ${JSON.stringify(sections)};\n`);
  const project = readTemplate('project.json');
  const interview = project.interview as import('../src/templates.ts').JsonObject;
  interview.waypoints = (interview.waypoints as import('../src/templates.ts').JsonObject[]).filter(row => row.id !== 'meshes');
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  const before = snapshot(dir);
  refusal(() => packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW), 'PACKAGE_UPGRADE_REFUSAL');
  expect(snapshot(dir)).toEqual(before);
}, 30000);

test('adds absent create and review pins while preserving earlier 3-pin history rows, detected manifest indentation and trailing newline', () => {
  const { dir } = fixture(PINNED_PACKAGES);
  const row = { by: 'earlier-operator', at: new Date(EXAMPLE_NOW - 1000).toISOString(), packages: Object.entries(legacyPins).map(([name, to]) => ({ name, from: null, to })), lock_sha256: '0'.repeat(64) };
  const initialProject = { ...readTemplate('project.json'), package_upgrades: [row] };
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(initialProject, null, 2)}\n`);
  const pkg = { name: 'synthetic-project', private: true, dependencies: { ...PINNED_PACKAGES }, overrides: createOverrides() };
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, '\t'));
  packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW);
  const written = readFileSync(join(dir, 'project.json'), 'utf8');
  const parsed = JSON.parse(written);
  const rows = parsed.package_upgrades;
  expect(rows[0]).toEqual(row);
  expect(rows[1].packages).toEqual([
    { name: '@rig-c/core', from: PINNED_PACKAGES['@rig-c/core'], to: pins['@rig-c/core'] },
    { name: CREATE_PACKAGE, from: null, to: pins[CREATE_PACKAGE] },
    { name: '@rig-c/parts', from: PINNED_PACKAGES['@rig-c/parts'], to: pins['@rig-c/parts'] },
    { name: '@rig-c/review', from: null, to: pins['@rig-c/review'] },
  ]);
  expect(packageUpgradeFindings(parsed)).toEqual([]);
  expect(written).toBe(`${JSON.stringify({ ...initialProject, package_upgrades: rows }, null, 2)}\n`);
  expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(
    JSON.stringify({ ...pkg, dependencies: { ...PINNED_PACKAGES, [CREATE_PACKAGE]: pins[CREATE_PACKAGE], '@rig-c/review': pins['@rig-c/review'] } }, null, '\t'),
  );
  const afterWarnings = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings.map(f => f.code);
  expect(afterWarnings).not.toContain('CREATE_PIN_MISSING');
  expect(afterWarnings).not.toContain('CREATE_PIN_MISMATCH');
}, 30000);

test('moves an older @rig-c/create pin', () => {
  const { dir } = fixture({ ...pins, [CREATE_PACKAGE]: '1.24.0' });
  const result = packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW);
  expect(result).toContain(`${CREATE_PACKAGE} 1.24.0 → ${pins[CREATE_PACKAGE]}`);
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  expect(project.package_upgrades[0].packages[1]).toEqual({ name: CREATE_PACKAGE, from: '1.24.0', to: pins[CREATE_PACKAGE] });
  expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dependencies[CREATE_PACKAGE]).toBe(pins[CREATE_PACKAGE]);
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings.map(f => f.code)).not.toContain('CREATE_PIN_MISMATCH');
}, 30000);

test('an upgrade that moves parts also moves interview.question_set and records the move', () => {
  const { dir } = fixture({ ...pins, '@rig-c/parts': '2.23.4' });
  const original = readFileSync(join(dir, 'project.json'), 'utf8');
  const stale = original.replace(`@rig-c/parts ${pins['@rig-c/parts']}`, '@rig-c/parts 2.23.4');
  writeFileSync(join(dir, 'project.json'), stale);
  const result = packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW);
  expect(result).toContain('interview.question_set');
  const written = readFileSync(join(dir, 'project.json'), 'utf8');
  const project = JSON.parse(written);
  expect(project.package_upgrades[0].question_set).toEqual({ from: JSON.parse(stale).interview.question_set, to: JSON.parse(original).interview.question_set });
  // On the formatted record, only the question_set line changes before the appended package_upgrades.
  const beforeLines = stale.slice(0, stale.lastIndexOf('\n}')).split('\n');
  const afterLines = written.slice(0, stale.lastIndexOf('\n}')).split('\n');
  expect(afterLines.filter((line, i) => line !== beforeLines[i])).toEqual([`    "question_set": ${JSON.stringify(JSON.parse(original).interview.question_set)},`]);
  expect(written).toBe(`${JSON.stringify({ ...JSON.parse(original), package_upgrades: project.package_upgrades }, null, 2)}\n`);
  expect(packageUpgradeFindings(project)).toEqual([]);
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings.map(f => f.code)).not.toContain('QUESTION_SET_STALE');
}, 30000);

test('current pins with a stale question set or waypoint config record only those moves', () => {
  const { dir } = fixture(pins);
  const project = readTemplate('project.json');
  const interview = project.interview as import('../src/templates.ts').JsonObject;
  interview.question_set = String(interview.question_set).replace(`@rig-c/parts ${pins['@rig-c/parts']}`, '@rig-c/parts 2.23.4');
  const assemble = (interview.waypoints as import('../src/templates.ts').JsonObject[]).find(w => w.id === 'assemble')!;
  const placed = assemble.config;
  assemble.config = ['assemble'];
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project, null, '\t') + '\n');
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings.map(f => f.code)).toEqual(expect.arrayContaining(['QUESTION_SET_STALE', 'WAYPOINT_CONFIG_STALE']));
  packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW);
  const written = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  const row = written.package_upgrades[0];
  expect(row.packages.every((pin: { from: string; to: string }) => pin.from === pin.to)).toBe(true);
  expect(row.question_set.to).toContain(`@rig-c/parts ${pins['@rig-c/parts']}`);
  expect(row.waypoint_config).toEqual([{ id: 'assemble', from: ['assemble'], to: placed }]);
  expect(written.interview.waypoints.find((w: { id: string }) => w.id === 'assemble').config).toEqual(placed);
  const codes = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings.map(f => f.code);
  expect(codes).not.toContain('QUESTION_SET_STALE'); expect(codes).not.toContain('WAYPOINT_CONFIG_STALE');
  // Nothing left to move: the next run is already current.
  const bytes = () => ['project.json', 'package.json', 'bun.lock'].map(path => readFileSync(join(dir, path)).toString('base64'));
  const before = bytes();
  refusal(() => packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW), 'PACKAGE_UPGRADE_CURRENT');
  expect(bytes()).toEqual(before);
}, 60000);

test('a malformed recorded question_set or waypoint_config move is the same named refusal', () => {
  const project = readTemplate('project.json');
  const row = { by: 'operator', at: new Date(EXAMPLE_NOW).toISOString(), packages: Object.entries(pins).map(([name, to]) => ({ name, from: to, to })), lock_sha256: '0'.repeat(64) };
  project.package_upgrades = [{ ...row, question_set: { from: 'x' } }, { ...row, waypoint_config: [{ id: 'assemble', from: 'assemble', to: [] }] }, { ...row, question_set: { from: 'a @rig-c/parts 1.0.0', to: 'a @rig-c/parts 2.0.0' }, waypoint_config: [{ id: 'assemble', from: [], to: ['assemble'] }] }];
  expect(packageUpgradeFindings(project).map(f => `${f.code} ${f.path}`)).toEqual(['PACKAGE_UPGRADE_MALFORMED package_upgrades[0].question_set', 'PACKAGE_UPGRADE_MALFORMED package_upgrades[1].waypoint_config']);
});

test('a refused upgrade with a pending question_set move leaves the record byte-identical', () => {
  const { dir } = fixture({ ...pins, '@rig-c/parts': '2.23.4' });
  const parts = join(dir, 'node_modules/@rig-c/parts');
  mkdirSync(join(parts, 'src'), { recursive: true });
  writeFileSync(join(parts, 'package.json'), JSON.stringify({ name: '@rig-c/parts', version: '2.23.4', type: 'module' }));
  writeFileSync(join(parts, 'src/config.ts'), "export const CONFIG_SECTIONS = ['key'];\n");
  const project = readTemplate('project.json');
  const interview = project.interview as import('../src/templates.ts').JsonObject;
  interview.waypoints = [];
  interview.question_set = String(interview.question_set).replace(`@rig-c/parts ${pins['@rig-c/parts']}`, '@rig-c/parts 2.23.4');
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  const before = snapshot(dir);
  refusal(() => packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW), 'PACKAGE_UPGRADE_REFUSAL');
  expect(snapshot(dir)).toEqual(before);
}, 30000);

function packTinyPackage(): { pkgDir: string; tgz: string; sha256: string } {
  const root = tempDir(); roots.push(root);
  const pkgDir = join(root, 'tiny-rehearsal-pkg');
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, 'package.json'), `${JSON.stringify({ name: 'tiny-rehearsal-pkg', version: '0.0.1', type: 'module', main: 'index.js' }, null, 2)}\n`);
  writeFileSync(join(pkgDir, 'index.js'), 'export const rehearsed = true;\n');
  const packed = Bun.spawnSync([process.execPath, 'pm', 'pack'], { cwd: pkgDir, stdout: 'pipe', stderr: 'pipe' });
  expect(packed.exitCode).toBe(0);
  const tgz = join(pkgDir, 'tiny-rehearsal-pkg-0.0.1.tgz');
  const sha256 = createHash('sha256').update(readFileSync(tgz)).digest('hex');
  return { pkgDir, tgz, sha256 };
}

test('packages upgrade --rehearsal checks against scratch, reports pin, record and guide moves in text and --json, and leaves the project tree and git HEAD untouched', async () => {
  const { AGENT_REFERENCE, writeAgentGuide } = await import('../src/agent-guide.ts');
  const { GITIGNORE } = await import('../src/init.ts');
  const { gitEnv, run, treeDigest } = await import('./helpers.ts');
  const env = gitEnv({ name: 'Synthetic Operator', email: 'operator@example.test' });

  const { tgz, sha256 } = packTinyPackage();
  const { dir } = fixture({ ...pins, '@rig-c/parts': '2.23.4', 'tiny-rehearsal-pkg': `file:${tgz}` });
  const original = readFileSync(join(dir, 'project.json'), 'utf8');
  const stale = original.replace(`@rig-c/parts ${pins['@rig-c/parts']}`, '@rig-c/parts 2.23.4');
  writeFileSync(join(dir, 'project.json'), stale);
  writeFileSync(join(dir, '.gitignore'), GITIGNORE);
  writeAgentGuide(dir);
  writeFileSync(join(dir, 'AGENTS.md'), '# Agent guide\n\nStale pre-rehearsal guide with local note.\n');
  writeFileSync(join(dir, AGENT_REFERENCE), '# Agent reference\n\nStale pre-rehearsal reference.\n');
  rmSync(join(dir, 'bun.lock'));

  expect(run(['git', 'init', '-q'], dir, env).code).toBe(0);
  expect(run(['git', 'add', '--', '.gitignore', 'project.json', 'package.json', 'AGENTS.md', AGENT_REFERENCE, 'CLAUDE.md'], dir, env).code).toBe(0);
  expect(run(['git', 'commit', '-qm', 'seed project before rehearsal'], dir, env).code).toBe(0);

  const beforeStatus = run(['git', 'status', '--porcelain'], dir, env).stdout;
  const beforeHead = run(['git', 'rev-parse', 'HEAD'], dir, env).stdout.trim();
  const beforeDigest = treeDigest(dir);
  const beforeSentinel = readFileSync(join(dir, 'node_modules/sentinel'), 'utf8');
  expect(beforeStatus).toBe('');

  // A live upgrade still requires --by, while --rehearsal accepts omitting --by (and still accepts --by when passed).
  refusal(() => packagesCommand(['upgrade', dir], EXAMPLE_NOW), 'PACKAGE_UPGRADE_USAGE');
  refusal(() => packagesCommand(['upgrade', dir, '--rehearsal', '--by', '   '], EXAMPLE_NOW), 'PACKAGE_UPGRADE_USAGE');

  const textOut = packagesCommand(['upgrade', dir, '--rehearsal'], EXAMPLE_NOW);
  expect(textOut).toContain(`packages: rehearsal would upgrade`);
  expect(textOut).toContain(`@rig-c/parts 2.23.4 → ${pins['@rig-c/parts']}`);
  expect(textOut).toContain('interview.question_set →');
  expect(textOut).toContain('project left unchanged');
  expect(textOut).toContain(`packages: would rewrite AGENTS.md (prior bytes in ${beforeHead})`);
  expect(textOut).toContain(`packages: would rewrite ${AGENT_REFERENCE} (prior bytes in ${beforeHead})`);

  const jsonOut = JSON.parse(packagesCommand(['upgrade', dir, '--by', 'operator', '--rehearsal', '--json'], EXAMPLE_NOW)) as {
    rehearsal: boolean;
    unchanged: boolean;
    local_dependencies: { name: string; sha256: string }[];
    question_set: { from: string; to: string };
    guide_rewrites: { path: string; prior_commit: string | null }[];
  };
  expect(jsonOut).toMatchObject({
    rehearsal: true,
    unchanged: true,
    local_dependencies: [{ name: 'tiny-rehearsal-pkg', sha256 }],
    question_set: {
      from: JSON.parse(stale).interview.question_set,
      to: JSON.parse(original).interview.question_set,
    },
    guide_rewrites: [
      { path: 'AGENTS.md', prior_commit: beforeHead },
      { path: AGENT_REFERENCE, prior_commit: beforeHead },
    ],
  });

  // Project tree, node_modules, git status and git HEAD remain byte-identical, with no stored rehearsal warning.
  const afterStatus = run(['git', 'status', '--porcelain'], dir, env).stdout;
  const afterHead = run(['git', 'rev-parse', 'HEAD'], dir, env).stdout.trim();
  expect(afterStatus).toBe('');
  expect(afterHead).toBe(beforeHead);
  expect(treeDigest(dir)).toEqual(beforeDigest);
  expect(readFileSync(join(dir, 'node_modules/sentinel'), 'utf8')).toBe(beforeSentinel);
  expect(existsSync(join(dir, 'node_modules/tiny-rehearsal-pkg'))).toBe(false);
  expect(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).package_upgrades).toBeUndefined();
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings.map(f => f.code)).not.toContain('PACKAGE_UPGRADE_REHEARSAL');
}, 60000);

test('stored rehearsal rows from earlier releases still validate, warn with the clear remedy, and clear on a live packages upgrade even when pins are already current', () => {
  const lock = 'a'.repeat(64);
  const threePins = ['@rig-c/core', '@rig-c/parts', '@rig-c/review'].map(name => ({ name, from: '1.0.0', to: '1.0.1' }));
  const rehearsal = { by: 'agent', at: '2026-01-02T00:00:00.000Z', packages: threePins, lock_sha256: lock, rehearsal: true, local_dependencies: [{ name: '@rig-c/create', sha256: 'b'.repeat(64) }] };
  const published = { by: 'agent', at: '2026-01-03T00:00:00.000Z', packages: threePins, lock_sha256: lock };
  const [warn] = packageUpgradeWarnings({ package_upgrades: [rehearsal] });
  expect(warn).toEqual({
    code: 'PACKAGE_UPGRADE_REHEARSAL',
    path: 'package_upgrades[0]',
    message: expect.stringContaining('run rig-create packages upgrade --by <operator> against the published release to record a live upgrade and clear this warning'),
  });
  expect(packageUpgradeWarnings({ package_upgrades: [rehearsal, published] })).toEqual([]);
  expect(packageUpgradeWarnings({ package_upgrades: [published, rehearsal] }).map(f => f.path)).toEqual(['package_upgrades[1]']);
  expect(packageUpgradeFindings({ package_upgrades: [rehearsal, published] })).toEqual([]);

  // Running the named remedy on a project whose pins are already current records a live row and clears the warning.
  const { dir } = fixture(pins);
  const seeded = {
    ...readTemplate('project.json'),
    package_upgrades: [{
      by: 'earlier-operator',
      at: new Date(EXAMPLE_NOW - 1000).toISOString(),
      packages: Object.entries(pins).map(([name, to]) => ({ name, from: to, to })),
      lock_sha256: lock,
      rehearsal: true,
      local_dependencies: [{ name: 'tiny-rehearsal-pkg', sha256: 'c'.repeat(64) }],
    }],
  };
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(seeded, null, 2)}\n`);
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings.map(f => f.code)).toContain('PACKAGE_UPGRADE_REHEARSAL');

  packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW);
  const after = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  expect(after.package_upgrades).toHaveLength(2);
  expect(after.package_upgrades[1].rehearsal).toBeUndefined();
  expect(packageUpgradeFindings(after)).toEqual([]);
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings.map(f => f.code)).not.toContain('PACKAGE_UPGRADE_REHEARSAL');

  refusal(() => packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW + 1000), 'PACKAGE_UPGRADE_CURRENT');
}, 30000);

test('local dependencies without --rehearsal, and non-absolute-tarball local specs with --rehearsal, refuse with PACKAGE_UPGRADE_INPUT and leave bytes untouched', () => {
  const { pkgDir, tgz } = packTinyPackage();
  const withoutFlag = fixture({ ...pins, 'tiny-rehearsal-pkg': `file:${tgz}` });
  writeFileSync(join(withoutFlag.dir, 'project.json'), readFileSync(join(withoutFlag.dir, 'project.json'), 'utf8').replace(`@rig-c/parts ${pins['@rig-c/parts']}`, '@rig-c/parts 2.23.4'));
  const beforeWithoutFlag = snapshot(withoutFlag.dir);
  refusal(() => packagesCommand(['upgrade', withoutFlag.dir, '--by', 'operator'], EXAMPLE_NOW), 'PACKAGE_UPGRADE_INPUT');
  expect(snapshot(withoutFlag.dir)).toEqual(beforeWithoutFlag);

  const cases: ((projectDir: string) => string)[] = [
    projectDir => `file:${relative(projectDir, tgz)}`,
    () => 'file:./local.tgz',
    () => `link:${pkgDir}`,
    () => `link:${tgz}`,
    () => 'workspace:*',
    () => tgz,
    () => `file:${pkgDir}`,
    () => `file:${join(pkgDir, 'missing.tgz')}`,
  ];
  for (const makeSpec of cases) {
    const { dir } = fixture(pins);
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    pkg.dependencies['tiny-rehearsal-pkg'] = makeSpec(dir);
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
    writeFileSync(join(dir, 'project.json'), readFileSync(join(dir, 'project.json'), 'utf8').replace(`@rig-c/parts ${pins['@rig-c/parts']}`, '@rig-c/parts 2.23.4'));
    const before = snapshot(dir);
    refusal(() => packagesCommand(['upgrade', dir, '--by', 'operator', '--rehearsal'], EXAMPLE_NOW), 'PACKAGE_UPGRADE_INPUT');
    expect(snapshot(dir)).toEqual(before);
  }
});

test('malformed rehearsal history rows refuse identically in check and writer', () => {
  const baseRow = { by: 'operator', at: new Date(EXAMPLE_NOW).toISOString(), packages: Object.entries(pins).map(([name, to]) => ({ name, from: to, to })), lock_sha256: '0'.repeat(64) };
  const malformedRows = [
    { ...baseRow, rehearsal: false },
    { ...baseRow, rehearsal: true },
    { ...baseRow, local_dependencies: [] },
    { ...baseRow, rehearsal: true, local_dependencies: [{ name: 'tiny-pkg', sha256: 'short' }] },
    { ...baseRow, rehearsal: true, local_dependencies: [{ name: 'tiny-pkg', sha256: 'a'.repeat(64), extra: true }] },
    { ...baseRow, rehearsal: true, local_dependencies: [{ name: 'tiny-pkg', sha256: 'a'.repeat(64) }, { name: 'tiny-pkg', sha256: 'b'.repeat(64) }] },
  ];
  for (const badRow of malformedRows) {
    const { dir } = fixture({ ...pins, '@rig-c/parts': '2.23.4' });
    const project = readTemplate('project.json');
    project.package_upgrades = [badRow];
    writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
    expect(packageUpgradeFindings(project).map(f => f.code)).toContain('PACKAGE_UPGRADE_MALFORMED');
    expect(checkProject(dir, project, { now: EXAMPLE_NOW, readOnly: true }).refusals.map(f => f.code)).toContain('PACKAGE_UPGRADE_MALFORMED');
    const before = snapshot(dir);
    refusal(() => packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW), 'PACKAGE_UPGRADE_MALFORMED');
    expect(snapshot(dir)).toEqual(before);
  }
});

test('check warns by name when @rig-c/create is undeclared or differs from the running version, and stays silent when equal', () => {
  const running = runningCreateVersion();
  const undeclared = fixture(legacyPins);
  const missingReport = checkProject(undeclared.dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(missingReport.warnings).toContainEqual(expect.objectContaining({
    code: 'CREATE_PIN_MISSING',
    path: `package.json.dependencies[${CREATE_PACKAGE}]`,
    message: expect.stringContaining('rig-create packages upgrade --by <operator>'),
  }));

  for (const [declared, remedy] of [
    ['0.0.1', 'rig-create packages upgrade --by <operator>'],
    ['999.0.0', "run the project's declared @rig-c/create@999.0.0"],
    [`^${running}`, 'rig-create packages upgrade --by <operator>'],
    ['file:../create', 'rig-create packages upgrade --by <operator>'],
    ['https://example.test/create.tgz', 'rig-create packages upgrade --by <operator>'],
  ] as const) {
    const mismatched = fixture({ ...pins, [CREATE_PACKAGE]: declared });
    const mismatchReport = checkProject(mismatched.dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
    expect(mismatchReport.warnings).toContainEqual(expect.objectContaining({
      code: 'CREATE_PIN_MISMATCH',
      path: `package.json.dependencies[${CREATE_PACKAGE}]`,
      message: expect.stringContaining(remedy),
    }));
    expect(mismatchReport.warnings.map(f => f.code)).not.toContain('CREATE_PIN_MISSING');
  }

  const aligned = fixture({ ...pins, [CREATE_PACKAGE]: running });
  const alignedCodes = checkProject(aligned.dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings.map(f => f.code);
  expect(alignedCodes).not.toContain('CREATE_PIN_MISSING');
  expect(alignedCodes).not.toContain('CREATE_PIN_MISMATCH');
});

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

test('#1158 numbered projects pinned at or below LAST_NUMBERED_CREATE_RELEASE warn the two retired-writer routes on 2.x, while current, adopted and 1.x runs keep packages upgrade', async () => {
  const { cpSync } = await import('node:fs');
  const { LAST_NUMBERED_CREATE_RELEASE } = await import('../src/numbered-retirement.ts');
  const { cli, gitEnv } = await import('./helpers.ts');
  const { fixture: materialize } = await import('./fixtures.ts');
  const env = gitEnv();

  const { repinNumberedCopy } = await import('../scripts/check-example-numbered.ts');
  const copyForCreatePinCheck = (source: string): string => {
    const copy = tempDir();
    roots.push(copy);
    cpSync(source, copy, { recursive: true });
    const manifest = join(copy, 'package.json');
    const frozenManifest = readFileSync(manifest);
    repinNumberedCopy(copy);
    writeFileSync(manifest, frozenManifest);
    return copy;
  };
  const repo = join(import.meta.dir, '..');
  const chainDir = copyForCreatePinCheck(join(repo, 'templates/example-chain'));
  const remeshDir = copyForCreatePinCheck(join(repo, 'templates/example-remesh'));
  const currentTemplateDir = join(repo, 'templates/example-current');
  const numberedFrozenPkg = JSON.parse(readFileSync(join(repo, 'templates/example-numbered/package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
  };
  const numberedDeclared = numberedFrozenPkg.dependencies[CREATE_PACKAGE]!;
  expect(numberedDeclared).toBe('1.26.0');

  const numberedDir = materialize(() => {}, 'example-numbered/example-project.json');
  roots.push(numberedDir);
  const numberedPkgPath = join(numberedDir, 'package.json');
  const numberedPkg = JSON.parse(readFileSync(numberedPkgPath, 'utf8')) as { dependencies: Record<string, string> };
  numberedPkg.dependencies[CREATE_PACKAGE] = numberedDeclared;
  writeFileSync(numberedPkgPath, `${JSON.stringify(numberedPkg, null, 2)}\n`);

  // Bar 1: all three frozen numbered fixtures check with 0 refusals and exactly one CREATE_PIN_MISMATCH warning on 2.0.0.
  for (const [dir, expectedDeclared] of [
    [chainDir, LAST_NUMBERED_CREATE_RELEASE],
    [remeshDir, LAST_NUMBERED_CREATE_RELEASE],
    [numberedDir, numberedDeclared],
  ] as const) {
    const report = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true, runningCreateVersion: '2.0.0' });
    expect(report.refusals).toEqual([]);
    expect(report.warnings.map(f => f.code)).toEqual(['CREATE_PIN_MISMATCH']);
    const [warning] = report.warnings;
    expect(warning!.path).toBe(`package.json.dependencies[${CREATE_PACKAGE}]`);
    expect(warning!.message).toContain(`declares ${JSON.stringify(expectedDeclared)}, while the running ${CREATE_PACKAGE} is 2.0.0`);
    expect(warning!.message).toContain(`use Create 1.27.x (${CREATE_PACKAGE}@${LAST_NUMBERED_CREATE_RELEASE}) to keep writing on the numbered path`);
    expect(warning!.message).toContain('docs/PROJECT.md#adopting-existing-numbered-outputs');
    expect(warning!.message).not.toContain('packages upgrade');
    expect(warning!.message).not.toContain('Create 1.26');
  }

  // Matching numbered pins stay silent. An older pin keeps the generic remedy and a newer pin names its release.
  const chainAt127 = checkProject(chainDir, undefined, {
    now: EXAMPLE_NOW,
    readOnly: true,
    runningCreateVersion: LAST_NUMBERED_CREATE_RELEASE,
  });
  expect(chainAt127.refusals).toEqual([]);
  expect(chainAt127.warnings).toEqual([]);

  const numberedAt127 = checkProject(numberedDir, undefined, {
    now: EXAMPLE_NOW,
    readOnly: true,
    runningCreateVersion: LAST_NUMBERED_CREATE_RELEASE,
  });
  expect(numberedAt127.refusals).toEqual([]);
  expect(numberedAt127.warnings.map(f => f.code)).toEqual(['CREATE_PIN_MISMATCH']);
  expect(numberedAt127.warnings[0]!.message).toContain('rig-create packages upgrade --by <operator>');

  const numberedAboveLast = tempDir();
  roots.push(numberedAboveLast);
  cpSync(chainDir, numberedAboveLast, { recursive: true });
  const abovePkg = JSON.parse(readFileSync(join(numberedAboveLast, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
  abovePkg.dependencies[CREATE_PACKAGE] = '2.1.0';
  writeFileSync(join(numberedAboveLast, 'package.json'), `${JSON.stringify(abovePkg, null, 2)}\n`);
  const aboveReport = checkProject(numberedAboveLast, undefined, { now: EXAMPLE_NOW, readOnly: true, runningCreateVersion: '2.0.0' });
  expect(aboveReport.warnings.map(f => f.code)).toEqual(['CREATE_PIN_MISMATCH']);
  expect(aboveReport.warnings[0]!.message).toContain("run the project's declared @rig-c/create@2.1.0");
  expect(aboveReport.warnings[0]!.message).not.toContain('packages upgrade');

  // Bar 2 (adopt route) + Bar 3 (adopted projects at 1.26.0 and 1.27.0 drop numbered-route text on 2.0.0).
  // example-numbered predates rig-version output bindings (RECORD_ADOPT_SOURCE_MISSING in example-numbered-baseline.json),
  // so docs/PROJECT.md#adopting-existing-numbered-outputs transitions it via canonical `record rig --from`.
  const missingAdopt = cli(['record', 'rig', numberedDir, '--adopt', '--json'], numberedDir, env);
  expect(missingAdopt.code).toBe(1);
  expect(missingAdopt.stderr).toContain('RECORD_ADOPT_SOURCE_MISSING');

  stageDraftRigOut(join(numberedDir, 'outputs/rig.next'), join(numberedDir, 'specs/rig/config.json'));
  mkdirSync(join(numberedDir, 'specs/rig'), { recursive: true });
  cpSync(join(repo, 'templates/example-draft/config.json'), join(numberedDir, 'specs/rig/config.json'));
  cpSync(join(repo, 'templates/example-draft/interview-requirements.json'), join(numberedDir, 'specs/rig/interview-requirements.json'));
  const draftModelSha = createHash('sha256')
    .update(readFileSync(join(numberedDir, 'outputs/rig.next/check/build/skeleton.model.json')))
    .digest('hex');
  mkdirSync(join(numberedDir, 'outputs/rig.next/check'), { recursive: true });
  writeFileSync(
    join(numberedDir, 'outputs/rig.next/check/check.json'),
    JSON.stringify({ spec: 'rig-parts-check/1', bar_outcomes: {}, build: { model_sha256: draftModelSha }, PASS: true }),
  );
  const numberedCanonical = cli(
    ['record', 'rig', numberedDir, '--from', 'outputs/rig.next', '--config', 'specs/rig/config.json', '--json'],
    numberedDir,
    env,
  );
  expect(numberedCanonical.code).toBe(0);
  const numberedAfterReport = checkProject(numberedDir, undefined, { now: EXAMPLE_NOW, readOnly: true, runningCreateVersion: '2.0.0' });
  expect(numberedAfterReport.refusals).toEqual([]);
  expect(numberedAfterReport.warnings.map(f => f.code)).toEqual([
    'CREATE_PIN_MISMATCH', 'RIG_PARTS_INPUT_UNSTAMPED', 'REBUILD_ARGS_UNRECORDED',
  ]);
  const numberedFormatted = formatReport(numberedAfterReport);
  expect(numberedFormatted).toContain('warning CREATE_PIN_MISMATCH:');
  expect(numberedFormatted).toContain('rig-create packages upgrade --by <operator>');
  expect(numberedFormatted).not.toContain('numbered writers are retired');

  for (const declared of [numberedDeclared, LAST_NUMBERED_CREATE_RELEASE]) {
    const adoptedClone = tempDir();
    roots.push(adoptedClone);
    cpSync(chainDir, adoptedClone, { recursive: true });
    const clonePkgPath = join(adoptedClone, 'package.json');
    const clonePkg = JSON.parse(readFileSync(clonePkgPath, 'utf8')) as { dependencies: Record<string, string> };
    clonePkg.dependencies[CREATE_PACKAGE] = declared;
    writeFileSync(clonePkgPath, `${JSON.stringify(clonePkg, null, 2)}\n`);

    const adopted = cli(['record', 'rig', adoptedClone, '--adopt', '--json'], adoptedClone, env);
    expect(adopted.code).toBe(0);
    expect(JSON.parse(adopted.stdout)).toMatchObject({ adopted: { version: 1 } });

    const adoptedReport = checkProject(adoptedClone, undefined, { now: EXAMPLE_NOW, readOnly: true, runningCreateVersion: '2.0.0' });
    expect(adoptedReport.refusals).toEqual([]);
    expect(adoptedReport.warnings.map(f => f.code)).toEqual([
      'CREATE_PIN_MISMATCH', 'AGENT_GUIDE_STALE', 'AGENT_GUIDE_STALE', 'ADOPTED_OUTPUT_INPUTS_UNBOUND', 'REBUILD_ARGS_UNRECORDED',
    ]);
    const formatted = formatReport(adoptedReport);
    expect(formatted).toContain('warning CREATE_PIN_MISMATCH:');
    expect(formatted).toContain('rig-create packages upgrade --by <operator>');
    expect(formatted).not.toContain('numbered writers are retired');
  }

  // Bar 3 & Bar 4: current-path project gets generic text when mismatched at 2.0.0, and 0 warnings when matching.
  const currentClone = tempDir();
  roots.push(currentClone);
  cpSync(currentTemplateDir, currentClone, { recursive: true });
  const currentPkgPath = join(currentClone, 'package.json');
  const currentPkg = JSON.parse(readFileSync(currentPkgPath, 'utf8')) as { dependencies: Record<string, string> };
  currentPkg.dependencies[CREATE_PACKAGE] = LAST_NUMBERED_CREATE_RELEASE;
  writeFileSync(currentPkgPath, `${JSON.stringify(currentPkg, null, 2)}\n`);

  const currentMismatch = checkProject(currentClone, undefined, { now: EXAMPLE_NOW, readOnly: true, runningCreateVersion: '2.0.0' });
  expect(currentMismatch.refusals).toEqual([]);
  expect(currentMismatch.warnings.map(f => f.code)).toEqual(['CREATE_PIN_MISMATCH']);
  expect(currentMismatch.warnings[0]!.message).toContain('rig-create packages upgrade --by <operator>');
  expect(currentMismatch.warnings[0]!.message).not.toContain('numbered writers are retired');

  const currentMatching = checkProject(currentClone, undefined, {
    now: EXAMPLE_NOW,
    readOnly: true,
    runningCreateVersion: LAST_NUMBERED_CREATE_RELEASE,
  });
  expect(currentMatching.refusals).toEqual([]);
  expect(currentMatching.warnings).toEqual([]);
});

test('#1192 packages upgrade refuses a dirty pre-2.1 project with PROJECT_COMMIT_DIRTY, names the versioned npx baseline, and leaves the project byte-identical', async () => {
  const { gitEnv, run, treeDigest } = await import('./helpers.ts');
  const { assertCleanProjectStep } = await import('../src/project-step-commit.ts');
  const env = gitEnv({ name: 'Synthetic Operator', email: 'operator@example.test' });
  const { dir } = fixture({ ...pins, [CREATE_PACKAGE]: '2.0.1' });

  expect(run(['git', 'init', '-q'], dir, env).code).toBe(0);
  expect(run(['git', 'add', '--', '.'], dir, env).code).toBe(0);
  expect(run(['git', 'commit', '-qm', 'init pre-2.1 project'], dir, env).code).toBe(0);

  // Pre-2.1 writers mutated project.json without creating a step commit.
  const recordPath = join(dir, 'project.json');
  const dirtyRecord = { ...JSON.parse(readFileSync(recordPath, 'utf8')), owner: { language: 'en' } };
  writeFileSync(recordPath, `${JSON.stringify(dirtyRecord, null, 2)}\n`);

  const before = treeDigest(dir);
  let caught: unknown;
  try {
    packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Refusal);
  const refusalError = caught as Refusal;
  expect(refusalError.code).toBe('PROJECT_COMMIT_DIRTY');
  expect(refusalError.message).toContain(`${CREATE_PACKAGE}@${runningCreateVersion()}`);
  expect(refusalError.message).toContain('history baseline');
  expect(treeDigest(dir)).toEqual(before);

  // Other writers keep the unversioned rig-create baseline remedy.
  let otherCaught: unknown;
  try {
    assertCleanProjectStep(dir, ['project.json']);
  } catch (error) {
    otherCaught = error;
  }
  expect(otherCaught).toBeInstanceOf(Refusal);
  expect((otherCaught as Refusal).code).toBe('PROJECT_COMMIT_DIRTY');
  expect((otherCaught as Refusal).message).toContain('rig-create history baseline');
  expect((otherCaught as Refusal).message).not.toContain(`${CREATE_PACKAGE}@${runningCreateVersion()}`);
  expect(treeDigest(dir)).toEqual(before);
});

test('#1325 check warns AGENT_GUIDE_STALE on current-path projects (including collection members) regardless of runningCreateVersion, and stays silent when absent', async () => {
  const { AGENT_REFERENCE, expectedAgentGuideFiles, writeAgentGuide } = await import('../src/agent-guide.ts');
  const { initCollection, initMember } = await import('../src/collection.ts');
  const { freshProjectRecord } = await import('../src/init.ts');

  const writeFreshRecord = (dir: string) => {
    const record = { ...freshProjectRecord('synthetic-project', EXAMPLE_NOW), owner: { language: 'en' } };
    writeFileSync(join(dir, 'project.json'), `${JSON.stringify(record, null, 2)}\n`);
  };

  const withoutGuide = fixture(pins);
  writeFreshRecord(withoutGuide.dir);
  expect(existsSync(join(withoutGuide.dir, 'AGENTS.md'))).toBe(false);
  expect(checkProject(withoutGuide.dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings).toEqual([]);

  const withGuide = fixture(pins);
  writeFreshRecord(withGuide.dir);
  writeAgentGuide(withGuide.dir);
  expect(checkProject(withGuide.dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings).toEqual([]);
  // Always compares against the installed render, even when runningCreateVersion is overridden.
  expect(
    checkProject(withGuide.dir, undefined, { now: EXAMPLE_NOW, readOnly: true, runningCreateVersion: '1.27.0' })
      .warnings.map(f => f.code),
  ).toEqual(['CREATE_PIN_MISMATCH']);

  writeFileSync(join(withGuide.dir, 'AGENTS.md'), '# Agent guide\n\nOld eleven-stage guide.\n');
  const staleAgents = checkProject(withGuide.dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(staleAgents.warnings).toEqual([
    expect.objectContaining({
      code: 'AGENT_GUIDE_STALE',
      path: 'AGENTS.md',
      message: expect.stringContaining('rig-create packages upgrade --by <operator>'),
    }),
  ]);

  writeFileSync(join(withGuide.dir, AGENT_REFERENCE), '# Agent reference\n\nOld reference.\n');
  const staleBoth = checkProject(withGuide.dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(staleBoth.warnings.map(f => `${f.code}:${f.path}`)).toEqual([
    'AGENT_GUIDE_STALE:AGENTS.md',
    `AGENT_GUIDE_STALE:${AGENT_REFERENCE}`,
  ]);

  // Missing AGENT-REFERENCE.md while AGENTS.md is present also warns AGENT_GUIDE_STALE.
  writeFileSync(join(withGuide.dir, 'AGENTS.md'), expectedAgentGuideFiles().get('AGENTS.md')!);
  rmSync(join(withGuide.dir, AGENT_REFERENCE));
  expect(checkProject(withGuide.dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings.map(f => `${f.code}:${f.path}`)).toEqual([
    `AGENT_GUIDE_STALE:${AGENT_REFERENCE}`,
  ]);

  // Collection member compares against the ../../node_modules/ variant, names <member-dir> in the remedy,
  // supports --rehearsal without touching the member, and refreshes + commits only the member's guide files on upgrade.
  const { historyCommand } = await import('../src/history.ts');
  const { gitEnv, run, treeDigest } = await import('./helpers.ts');
  const env = gitEnv({ name: 'Synthetic Operator', email: 'operator@example.test' });
  const colParent = tempDir();
  roots.push(colParent);
  const colDir = join(colParent, 'harbour');
  initCollection(colDir, { install: false });
  const member = initMember(colDir, 'keeper', new Date(EXAMPLE_NOW), 'en');
  expect(checkProject(member.dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings).toEqual([]);
  refusal(() => packagesCommand(['upgrade', member.dir, '--by', 'operator'], EXAMPLE_NOW), 'PACKAGE_UPGRADE_CURRENT');

  const staleMemberGuide = '# Agent guide\n\nStale member guide with hand-added note.\n';
  writeFileSync(join(member.dir, 'AGENTS.md'), staleMemberGuide);
  expect(run(['git', 'add', '--', 'members/keeper/AGENTS.md'], colDir, env).code).toBe(0);
  expect(run(['git', 'commit', '-qm', 'seed stale member guide'], colDir, env).code).toBe(0);

  const memberWarnings = checkProject(member.dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings;
  expect(memberWarnings).toEqual([
    expect.objectContaining({
      code: 'AGENT_GUIDE_STALE',
      path: 'AGENTS.md',
      message: expect.stringContaining('rig-create packages upgrade <member-dir> --by <operator>'),
    }),
  ]);

  const beforeHead = run(['git', 'rev-parse', 'HEAD'], colDir, env).stdout.trim();
  const beforeMemberDigest = treeDigest(member.dir);
  const rehearsalOut = packagesCommand(['upgrade', member.dir, '--rehearsal'], EXAMPLE_NOW);
  expect(rehearsalOut).toContain('packages: rehearsal would refresh member agent guide; project left unchanged');
  expect(rehearsalOut).toContain(`packages: would rewrite AGENTS.md (prior bytes in ${beforeHead})`);
  expect(run(['git', 'status', '--porcelain'], colDir, env).stdout).toBe('');
  expect(run(['git', 'rev-parse', 'HEAD'], colDir, env).stdout.trim()).toBe(beforeHead);
  expect(treeDigest(member.dir)).toEqual(beforeMemberDigest);

  const upgradeOut = packagesCommand(['upgrade', member.dir, '--by', 'operator'], EXAMPLE_NOW + 1000);
  expect(upgradeOut).toContain('packages: refreshed member agent guide');
  expect(upgradeOut).toContain(`packages: rewrote AGENTS.md (prior bytes in ${beforeHead})`);
  expect(existsSync(join(member.dir, 'package.json'))).toBe(false);
  expect(JSON.parse(readFileSync(join(member.dir, 'project.json'), 'utf8')).package_upgrades).toBeUndefined();
  expect(readFileSync(join(member.dir, 'AGENTS.md'))).toEqual(expectedAgentGuideFiles({ member: true }).get('AGENTS.md')!);
  expect(run(['git', 'show', `${beforeHead}:members/keeper/AGENTS.md`], colDir, env).stdout).toBe(staleMemberGuide);
  expect(run(['git', 'status', '--porcelain'], colDir, env).stdout).toBe('');
  expect(checkProject(member.dir, undefined, { now: EXAMPLE_NOW + 1000, readOnly: true }).warnings).toEqual([]);

  const memberHistory = JSON.parse(historyCommand([member.dir, '--json']).stdout) as { command?: string }[];
  expect(memberHistory[0]).toMatchObject({ command: 'packages upgrade' });

  refusal(() => packagesCommand(['upgrade', member.dir, '--by', 'operator'], EXAMPLE_NOW + 2000), 'PACKAGE_UPGRADE_CURRENT');
});

test('#1325 packages upgrade and guide-only refresh rewrite AGENTS.md and AGENT-REFERENCE.md, leave CLAUDE.md alone, report prior commit and local edits, and keep prior bytes in Git', async () => {
  const { AGENT_REFERENCE, CLAUDE_MD, expectedAgentGuideFiles, writeAgentGuide } = await import('../src/agent-guide.ts');
  const { historyCommand } = await import('../src/history.ts');
  const { freshProjectRecord, GITIGNORE } = await import('../src/init.ts');
  const { gitEnv, run } = await import('./helpers.ts');
  const env = gitEnv({ name: 'Synthetic Operator', email: 'operator@example.test' });

  // 1. Upgrade from an older Create pin with a hand-added line in AGENTS.md and an unmodified older AGENT-REFERENCE.md.
  const { dir } = fixture({ ...pins, [CREATE_PACKAGE]: '2.8.0' });
  const freshRecord = { ...freshProjectRecord('synthetic-project', EXAMPLE_NOW), owner: { language: 'en' } };
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(freshRecord, null, 2)}\n`);
  writeFileSync(join(dir, '.gitignore'), GITIGNORE);
  rmSync(join(dir, 'bun.lock'));
  const install = Bun.spawnSync([process.execPath, 'install', '--ignore-scripts'], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  expect(install.exitCode).toBe(0);

  // Seed an older installed Create in node_modules so local-edit detection compares against what was installed before the swap.
  const installedCreateDir = join(dir, 'node_modules', ...CREATE_PACKAGE.split('/'));
  const oldTemplatePath = join(installedCreateDir, 'templates/agent-guide.md');
  const oldRefPath = join(installedCreateDir, 'docs', AGENT_REFERENCE);
  writeFileSync(oldTemplatePath, readFileSync(oldTemplatePath, 'utf8').replace('`parts` → `rigging`', '`interview` → `parts` → `parts-review`'));
  writeFileSync(oldRefPath, '# Agent reference\n\nOlder shipped reference without local edits.\n');

  writeAgentGuide(dir);
  const handAddedLine = 'Custom operator note that was hand-added to AGENTS.md.';
  const priorAgents = `# Agent guide\n\n${handAddedLine}\n`;
  writeFileSync(join(dir, 'AGENTS.md'), priorAgents);
  writeFileSync(join(dir, AGENT_REFERENCE), '# Agent reference\n\nOlder shipped reference without local edits.\n');
  const customClaude = `${CLAUDE_MD}\nProject-specific pointer note.\n`;
  writeFileSync(join(dir, 'CLAUDE.md'), customClaude);

  expect(run(['git', 'init', '-q'], dir, env).code).toBe(0);
  expect(run(['git', 'add', '--', '.gitignore', 'project.json', 'package.json', 'bun.lock', 'AGENTS.md', AGENT_REFERENCE, 'CLAUDE.md'], dir, env).code).toBe(0);
  expect(run(['git', 'commit', '-qm', 'seed pre-upgrade project'], dir, env).code).toBe(0);
  const priorCommit = run(['git', 'rev-parse', 'HEAD'], dir, env).stdout.trim();

  const textOut = packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW);
  expect(textOut).toContain(`packages: rewrote AGENTS.md (prior bytes in ${priorCommit}); this file had local edits`);
  expect(textOut).toContain(`packages: rewrote ${AGENT_REFERENCE} (prior bytes in ${priorCommit})`);
  expect(textOut).not.toContain(`rewrote ${AGENT_REFERENCE} (prior bytes in ${priorCommit}); this file had local edits`);

  // Prior commit in Git retains the hand-added line; current files match the installed Create; CLAUDE.md is untouched.
  expect(run(['git', 'show', `${priorCommit}:AGENTS.md`], dir, env).stdout).toBe(priorAgents);
  expect(run(['git', 'show', 'HEAD~1:AGENTS.md'], dir, env).stdout).toBe(priorAgents);
  expect(readFileSync(join(dir, 'AGENTS.md'))).toEqual(expectedAgentGuideFiles().get('AGENTS.md')!);
  expect(readFileSync(join(dir, AGENT_REFERENCE))).toEqual(expectedAgentGuideFiles().get(AGENT_REFERENCE)!);
  expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toBe(customClaude);
  expect(run(['git', 'status', '--porcelain'], dir, env).stdout).toBe('');
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings).toEqual([]);

  const hist = JSON.parse(historyCommand([dir, '--json']).stdout) as { command?: string; subject: string }[];
  expect(hist).toHaveLength(1);
  expect(hist[0]).toMatchObject({
    command: 'packages upgrade',
  });

  // 2. Guide-only refresh when pins, question_set and waypoint_config are already current (--json output).
  const staleAgain = `${expectedAgentGuideFiles().get('AGENTS.md')!.toString('utf8')}\nAnother hand-added note.\n`;
  writeFileSync(join(dir, 'AGENTS.md'), staleAgain);
  expect(run(['git', 'add', '--', 'AGENTS.md'], dir, env).code).toBe(0);
  expect(run(['git', 'commit', '-qm', 'hand-edit guide on current pins'], dir, env).code).toBe(0);
  const secondPrior = run(['git', 'rev-parse', 'HEAD'], dir, env).stdout.trim();

  const jsonOut = JSON.parse(packagesCommand(['upgrade', dir, '--by', 'operator', '--json'], EXAMPLE_NOW + 1000)) as {
    rehearsal: boolean;
    recorded_index: number;
    guide_rewrites: { path: string; prior_commit: string | null; local_edits?: boolean }[];
  };
  expect(jsonOut).toMatchObject({
    rehearsal: false,
    recorded_index: 1,
    guide_rewrites: [{ path: 'AGENTS.md', prior_commit: secondPrior, local_edits: true }],
  });
  expect(run(['git', 'show', `${secondPrior}:AGENTS.md`], dir, env).stdout).toBe(staleAgain);
  expect(readFileSync(join(dir, 'AGENTS.md'))).toEqual(expectedAgentGuideFiles().get('AGENTS.md')!);
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW + 1000, readOnly: true }).warnings).toEqual([]);

  // Nothing left to move: next call refuses with PACKAGE_UPGRADE_CURRENT.
  refusal(() => packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW + 2000), 'PACKAGE_UPGRADE_CURRENT');
}, 60000);
