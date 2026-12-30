import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { packagesCommand } from '../src/packages-upgrade.ts';
import { packageUpgradeFindings, packageUpgradeWarnings } from '../src/package-upgrades.ts';
import { CREATE_PACKAGE, runningCreateVersion } from '../src/pins.ts';
import { readTemplate } from '../src/templates.ts';
import { checkProject } from '../src/check.ts';
import { tempDir } from './helpers.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { pins, legacyPins, upgradeSuite, refusal, snapshot } from './packages-upgrade-fixture.ts';

const { fixture, roots } = upgradeSuite();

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
