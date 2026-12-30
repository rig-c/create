import { beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { packagesCommand } from '../src/packages-upgrade.ts';
import { packageUpgradeFindings } from '../src/package-upgrades.ts';
import { CREATE_PACKAGE, PINNED_PACKAGES } from '../src/pins.ts';
import { readTemplate } from '../src/templates.ts';
import { checkProject } from '../src/check.ts';
import { Refusal } from '../src/refusal.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { tempDir } from './helpers.ts';
import { runChildSync, testTimeoutWithChild } from './child-deadline.ts';
import { seedFixtureInstallCache } from './fixture-install-cache.ts';
import { EXAMPLE_ANCHOR, EXAMPLE_NOW } from '../scripts/example-time.ts';
import {
  FIXTURE_INSTALL_TIMEOUT_MS, LEGACY_INSTALL_TIMEOUT_MS, PUBLISH_READINESS_TIMEOUT_MS, pins,
  legacyPins, olderSyntheticPins, upgradeSuite, refusal, snapshot,
} from './packages-upgrade-fixture.ts';

const { fixture, roots, createOverrides, fixtureManifest } = upgradeSuite();

// Register suite cleanup at file scope so the cache survives beforeAll.
const legacyCacheRoot = tempDir('rig-create-install-cache-', { scope: 'suite' });
let legacyInstallEnv: Record<string, string | undefined>;
beforeAll(() => {
  const manifest = fixtureManifest(olderSyntheticPins);
  legacyInstallEnv = seedFixtureInstallCache(legacyCacheRoot, '#1394 legacy package upgrade', manifest, process.env, LEGACY_INSTALL_TIMEOUT_MS);
}, testTimeoutWithChild(FIXTURE_INSTALL_TIMEOUT_MS, LEGACY_INSTALL_TIMEOUT_MS));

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

test('#1679 a newer Review pin blocks a pending Parts upgrade atomically', () => {
  const { dir } = fixture({ ...olderSyntheticPins, '@rig-c/review': '999.0.0' });
  const before = snapshot(dir);
  refusal(() => packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW), 'PACKAGE_UPGRADE_DOWNGRADE');
  expect(snapshot(dir)).toEqual(before);
});

test('#1679 an interrupted manifest write preserves the lock and installed tree', () => {
  const { dir, manifest } = fixture(olderSyntheticPins);
  writeFileSync(join(dir, 'package.json'), manifest.slice(0, manifest.lastIndexOf('}')));
  const before = snapshot(dir);
  refusal(() => packagesCommand(['upgrade', dir, '--by', 'operator'], EXAMPLE_NOW), 'PACKAGE_UPGRADE_INPUT');
  expect(snapshot(dir)).toEqual(before);
});
