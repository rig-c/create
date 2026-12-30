import { expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { packagesCommand } from '../src/packages-upgrade.ts';
import { CREATE_PACKAGE } from '../src/pins.ts';
import { checkProject } from '../src/check.ts';
import { tempDir } from './helpers.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { pins, upgradeSuite, refusal } from './packages-upgrade-fixture.ts';

const { fixture, roots } = upgradeSuite();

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
