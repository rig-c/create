import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../src/current.ts';
import { GITIGNORE } from '../src/init.ts';
import { TEST_NOW } from './clock.ts';
import { checkpointWorkspace } from './checkpoint-evidence-fixture.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import {
  PROJECT, UNRELATED, OPERATOR, success, git, cli, cliArgv, commitFault, interruptedCommit, bytes,
  json, put, putJson, fixtureRepo, planFixture, seed, head, unrelatedSnapshot, plantUnrelatedChanges,
  step, historyEntries,
} from './tool-write-history-fixture.ts';

test('#1165 P2-6 baseline names HISTORY_BASELINE_FAILED when the scoped commit fails', () => {
  const repo = planFixture();
  seed(repo);
  const initial = head(repo);
  const unrelated = plantUnrelatedChanges(repo);
  putJson(repo, PROJECT, { ...json(repo, PROJECT), title: 'Reviewed baseline contents' });
  const saved = bytes(repo, PROJECT);
  const index = git(repo, 'ls-files', '--stage', '--', PROJECT);
  const args = ['history', 'baseline', repo.dir, '--by', OPERATOR];

  const refused = cli(commitFault(repo, 'history baseline'), ...args);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toMatch(/HISTORY_BASELINE_FAILED:.*synthetic scoped commit failure/);
  expect(bytes(repo, PROJECT)).toEqual(saved);
  expect(head(repo)).toBe(initial);
  expect(git(repo, 'ls-files', '--stage', '--', PROJECT)).toBe(index);
  expect(unrelatedSnapshot(repo)).toEqual(unrelated);

  success(cli(repo, ...args));
  step(repo, initial, /baseline/i, [PROJECT], unrelated);
});

test('#1165 P2-6 baseline refuses differing staged and work-tree contents', () => {
  const repo = planFixture();
  seed(repo);
  const initial = head(repo);
  const original = json(repo, PROJECT);
  putJson(repo, PROJECT, { ...original, title: 'Staged baseline contents' });
  git(repo, 'add', '--', PROJECT);
  const staged = git(repo, 'show', `:${PROJECT}`);
  putJson(repo, PROJECT, { ...original, title: 'Different work-tree contents' });
  const worktree = bytes(repo, PROJECT);
  expect(staged).not.toBe(worktree.toString());
  expect(git(repo, 'status', '--porcelain', '--', PROJECT)).toBe(`MM ${PROJECT}\n`);

  const refused = cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toMatch(/PROJECT_COMMIT_DIRTY:.*project\.json.*staged and work-tree contents differ/);
  expect(head(repo)).toBe(initial);
  expect(git(repo, 'show', `:${PROJECT}`)).toBe(staged);
  expect(bytes(repo, PROJECT)).toEqual(worktree);
});

test('#1165 baseline clears a dead plan writer lock after its record was saved', async () => {
  const repo = planFixture();
  seed(repo);
  const original = json(repo, PROJECT);
  putJson(repo, PROJECT, { ...original, title: 'Saved by the interrupted writer' });
  const deadWriter = Bun.spawn(['/bin/sh', '-c', 'exit 0']);
  expect(await deadWriter.exited).toBe(0);
  const lock = join(repo.dir, '.plan.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, `${deadWriter.pid}-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa`), '');

  success(cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR));
  expect(existsSync(lock)).toBe(false);
  expect(git(repo, 'status', '--porcelain')).toBe('');
  expect(historyEntries(repo)).toEqual([expect.objectContaining({ command: 'history baseline', attribution: 'unverified' })]);
});

test('#1168 baseline recovers bound assets across inputs, amendments, derived, intake, and diff_map after commit failure', () => {
  const dir = fixture(p => {
    p.stage = 'parts';
    delete p.diff_map;
  }, 'example-numbered/example-project.json');
  const repo = fixtureRepo(dir);
  put(repo, '.gitignore', GITIGNORE);
  seed(repo);
  const unrelated = plantUnrelatedChanges(repo);
  let parent = head(repo);
  const decoy = 'evidence/decoy-unbound.json';
  put(repo, decoy, '{"decoy":true}\n');

  const expectFailedThenBaseline = (faultWriter: string, args: string[], expectedPaths: string[]) => {
    const beforeBytes = bytes(repo, PROJECT);
    const failed = cli(commitFault(repo, faultWriter), ...args);
    expect(failed.code).toBe(1);
    expect(failed.stderr).toMatch(/PROJECT_COMMIT_FAILED:.*synthetic scoped commit failure/);
    expect(failed.stderr).not.toMatch(/WARN PROJECT_COMMIT_FAILED:/);
    expect(bytes(repo, PROJECT)).toEqual(beforeBytes);
    expect(head(repo)).toBe(parent);

    interruptedCommit(repo, faultWriter, cliArgv(args));
    expect(bytes(repo, PROJECT)).not.toEqual(beforeBytes);
    expect(head(repo)).toBe(parent);

    success(cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR));
    parent = step(repo, parent, /^history baseline: attribution unverified$/, [PROJECT, ...expectedPaths], unrelated);
    expect(historyEntries(repo)[0]).toMatchObject({
      sha: parent,
      command: 'history baseline',
      attribution: 'unverified',
      operator: OPERATOR,
      files: [PROJECT, ...expectedPaths].sort(),
    });
    expect(git(repo, 'status', '--porcelain', '--', decoy)).toBe(`?? ${decoy}\n`);
  };

  // 1) inputs
  put(repo, 'inputs/extra-ref.png', 'synthetic extra input bytes');
  expectFailedThenBaseline(
    'input add',
    ['input', 'add', 'inputs/extra-ref.png', repo.dir, '--origin', 'synthetic reference'],
    ['inputs/extra-ref.png'],
  );

  // 2) amendments
  put(repo, 'inputs/amended-panel.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  put(repo, 'scratch/amend.txt', 'Replace the panel outline.\n');
  expectFailedThenBaseline(
    'amend',
    ['amend', 'parts', repo.dir, '--kind', 'part', '--target', 'panel', '--change', 'inputs/amended-panel.svg', '--by', 'owner', '--verbatim-file', 'scratch/amend.txt'],
    ['inputs/amended-panel.svg'],
  );

  // 3) derived
  put(repo, 'evidence/derived-plate.png', 'synthetic derived plate');
  expectFailedThenBaseline(
    'derived add',
    ['derived', 'add', repo.dir, '--source', 'inputs/painting.png', '--file', 'evidence/derived-plate.png', '--operation', 'crop plate'],
    ['evidence/derived-plate.png'],
  );

  // 4) intake
  const preflight = readFileSync(join(import.meta.dir, 'fixtures/intake/preflight.json'));
  put(repo, 'evidence/intake-recovery.json', preflight);
  expectFailedThenBaseline(
    'intake-report',
    ['intake-report', repo.dir, '--id', 'rec-intake-1', '--report', 'evidence/intake-recovery.json', '--sha256', sha256(preflight), '--parts-version', '2.16.0', '--by', 'agent'],
    ['evidence/intake-recovery.json'],
  );

  // 5) diff_map
  const diffRel = 'evidence/diff-recovery.json';
  cpSync(join(import.meta.dir, '../templates/example-numbered/evidence/diff-components.json'), join(repo.dir, diffRel));
  const classes = JSON.parse(success(cli(repo, 'diff-classes', repo.dir, '--diff-report', diffRel))) as { id: string; key: { coverage_band: string; border_parts: string[] } }[];
  const triage = Object.fromEntries(classes.map(c => [c.id, { status: 'in-painting', why: `Measured ${c.key.coverage_band} border ${c.key.border_parts[0] ?? 'edge'}.` }]));
  put(repo, 'scratch/triage.json', `${JSON.stringify({ classes: triage })}\n`);
  expectFailedThenBaseline(
    'diff-classes',
    ['diff-classes', repo.dir, '--diff-report', diffRel, '--triage-file', 'scratch/triage.json', '--by', 'agent'],
    [diffRel],
  );
}, 30_000);

test('#1168 baseline recovers bound assets across checkpoint_evidence, advances parts_check, and signoffs structure', () => {
  // 6) checkpoint_evidence
  const cw = checkpointWorkspace();
  const cpRepo = fixtureRepo(cw.root);
  put(cpRepo, '.gitignore', GITIGNORE);
  const cpAssets = [...cw.packet.tiles.map(t => t.path), cw.packet.table.path];
  const savedCp = new Map(cpAssets.map(p => [p, bytes(cpRepo, p)]));
  put(cpRepo, UNRELATED, 'original\n');
  git(cpRepo, 'init', '-q');
  git(cpRepo, 'add', '--', '.');
  git(cpRepo, 'rm', '-f', '--cached', '--', ...cpAssets);
  git(cpRepo, 'commit', '-qm', 'Seed checkpoint workspace');
  for (const [p, b] of savedCp) put(cpRepo, p, b);
  const cpUnrelated = plantUnrelatedChanges(cpRepo);
  const cpInitial = head(cpRepo);

  put(cpRepo, 'scratch/packets.json', `${JSON.stringify([cw.packet], null, 2)}\n`);
  const cpBefore = bytes(cpRepo, PROJECT);
  const cpArgs = ['checkpoint-evidence', cpRepo.dir, '--file', 'scratch/packets.json'];
  const cpFailed = cli(cpRepo, ...cpArgs);
  expect(cpFailed.code).toBe(2);
  expect(cpFailed.stderr).toContain('CHECKPOINT_EVIDENCE_ATTACHMENT_REMOVED');
  expect(bytes(cpRepo, PROJECT)).toEqual(cpBefore);
  expect(head(cpRepo)).toBe(cpInitial);
  cw.attach();

  success(cli(cpRepo, 'history', 'baseline', cpRepo.dir, '--by', OPERATOR));
  const cpRecovered = step(cpRepo, cpInitial, /^history baseline: attribution unverified$/, [PROJECT, ...cpAssets], cpUnrelated);
  expect(historyEntries(cpRepo)[0]).toMatchObject({
    sha: cpRecovered,
    command: 'history baseline',
    attribution: 'unverified',
    files: [PROJECT, ...cpAssets].sort(),
  });

  // 7) advances.parts_check and 8) signoffs.structure
  const curDir = join(tempDir(), 'cur-recovery');
  cpSync(join(import.meta.dir, '../templates/example-current'), curDir, { recursive: true });
  const curRepo = fixtureRepo(curDir);
  const curRec = json(curRepo, PROJECT);
  curRec.stage = 'parts';
  curRec.signoffs = arr(curRec.signoffs).filter(s => ['interview', 'plan-approved'].includes(String(obj(s).stage)));
  curRec.advances = [];
  delete obj(curRec.current).rig;
  delete obj(curRec.current).motion;
  delete obj(curRec.current).direction;
  delete curRec.scenes;
  delete curRec.directions;
  delete obj(curRec.interview).rigging_context;
  for (const item of arr(obj(obj(curRec.interview).post).items).map(obj)) item.guide = null;
  for (const wp of arr(obj(curRec.interview).waypoints).map(obj)) {
    if (['turn', 'meshes'].includes(String(wp.id))) wp.guide = null;
  }
  obj(curRec.interview).step_plans = arr(obj(curRec.interview).step_plans).filter(plan => obj(plan).step === 'parts');
  obj(curRec.plan).steps = arr(obj(curRec.plan).steps).filter(s => ['seethrough', 'assemble'].includes(String(obj(s).id)));
  putJson(curRepo, PROJECT, curRec);
  put(curRepo, UNRELATED, 'original\n');

  const partsCheckBytes = bytes(curRepo, 'evidence/parts-check.json');
  const structureRel = readdirSync(join(curDir, 'evidence/structure/current-parts')).map(name => `evidence/structure/current-parts/${name}`)[0]!;
  const structureBytes = bytes(curRepo, structureRel);

  git(curRepo, 'init', '-q');
  git(curRepo, 'add', '--', '.');
  git(curRepo, 'rm', '-f', '--cached', '--', 'evidence/parts-check.json', structureRel);
  git(curRepo, 'commit', '-qm', 'Seed current before rigging advance');
  put(curRepo, 'evidence/parts-check.json', partsCheckBytes);
  put(curRepo, structureRel, structureBytes);
  const curUnrelated = plantUnrelatedChanges(curRepo);
  let curParent = head(curRepo);

  const advBefore = bytes(curRepo, PROJECT);
  const advArgs = ['advance', 'rigging', curRepo.dir, '--parts-check', 'evidence/parts-check.json', '--parts', 'outputs/parts/rig'];
  const advFailed = cli(commitFault(curRepo, 'advance'), ...advArgs);
  expect(advFailed.code).toBe(1);
  expect(advFailed.stderr).toMatch(/PROJECT_COMMIT_FAILED:/);
  expect(bytes(curRepo, PROJECT)).toEqual(advBefore);
  expect(head(curRepo)).toBe(curParent);
  interruptedCommit(curRepo, 'advance', cliArgv(advArgs));

  success(cli(curRepo, 'history', 'baseline', curRepo.dir, '--by', OPERATOR));
  curParent = step(curRepo, curParent, /^history baseline: attribution unverified$/, [PROJECT, 'evidence/parts-check.json'], curUnrelated);
  expect(historyEntries(curRepo)[0]).toMatchObject({ sha: curParent, command: 'history baseline', files: ['evidence/parts-check.json', PROJECT] });

  put(curRepo, 'scratch/sign-parts.txt', 'Parts approved.\n');
  const signBefore = bytes(curRepo, PROJECT);
  const signArgs = [
    'signoff', 'parts-review', curRepo.dir, '--by', 'owner',
    '--owner-chat', 'scratch/sign-parts.txt', '--said-at', new Date(TEST_NOW).toISOString(), '--relayed-by', OPERATOR,
  ];
  const signFailed = cli(commitFault(curRepo, 'signoff'), ...signArgs);
  expect(signFailed.code).toBe(1);
  expect(signFailed.stderr).toMatch(/PROJECT_COMMIT_FAILED:/);
  expect(bytes(curRepo, PROJECT)).toEqual(signBefore);
  expect(head(curRepo)).toBe(curParent);
  interruptedCommit(curRepo, 'signoff', cliArgv(signArgs));

  success(cli(curRepo, 'history', 'baseline', curRepo.dir, '--by', OPERATOR));
  curParent = step(curRepo, curParent, /^history baseline: attribution unverified$/, [PROJECT, structureRel], curUnrelated);
  expect(historyEntries(curRepo)[0]).toMatchObject({ sha: curParent, command: 'history baseline', files: [structureRel, PROJECT].sort() });
}, 30_000);

test('#1679 a truncated baseline trailer cannot shadow a complete history entry', () => {
  const repo = planFixture();
  seed(repo);
  putJson(repo, PROJECT, { ...json(repo, PROJECT), title: 'First revision' });
  success(cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR));
  const original = head(repo);
  const message = git(repo, 'show', '-s', '--format=%B', original).trimEnd();
  expect(message.split('\n').at(-1)).toMatch(/^create: @rig-c\/create /);
  putJson(repo, PROJECT, { ...json(repo, PROJECT), title: 'Second revision' });
  git(repo, 'add', '--', PROJECT);
  git(repo, 'commit', '-qm', message.split('\n').slice(0, -1).join('\n'));
  const incomplete = head(repo);
  const before = bytes(repo, PROJECT);
  expect(historyEntries(repo).map(row => row.sha)).toEqual([original]);
  expect(head(repo)).toBe(incomplete);
  expect(bytes(repo, PROJECT)).toEqual(before);
});
