import { beforeEach, expect, test } from 'bun:test';
import { cpSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../src/choices.ts';
import { GITIGNORE } from '../src/init.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { checkpointWorkspace } from './checkpoint-evidence-fixture.ts';
import { fixture } from './fixtures.ts';
import { gitEnv, tempDir } from './helpers.ts';
import { testTimeoutWithChild } from './child-deadline.ts';
import {
  PROJECT, UNRELATED, CLOCKED_CLI, run, type Repo, type HistoryRow, success, git, resetClock, tick,
  cli, bytes, put, putJson, head, committedPaths, plantUnrelated, snapshot, fullState,
  assertCommittedStep, assertRefusedUnchanged, assertClonedOwnerChat,
} from './converted-writers-history-fixture.ts';

beforeEach(resetClock);

test('#1168 group 5: ledger, correction, and diff-classes commit exact paths and leave unrelated/refused/no-op states intact', () => {
  // Use example-current at direction-review so current.direction exists for correction record/resolve.
  const dir = fixture(() => {}, 'example-current/project.json');
  const repo = { dir, env: gitEnv({ name: 'Synthetic Writer', email: 'writer@example.test' }) };
  const record = JSON.parse(bytes(repo, PROJECT).toString('utf8')) as JsonObject;
  record.stage = 'direction-review';
  record.signoffs = (record.signoffs as JsonObject[]).filter(row => row.stage !== 'direction-review');
  record.advances = (record.advances as JsonObject[]).filter(row => row.stage !== 'accepted');
  delete record.corrections_contract;
  delete record.corrections;
  putJson(repo, PROJECT, record);
  put(repo, UNRELATED, 'initial unrelated\n');
  git(repo, 'init', '-q');
  git(repo, 'add', '--', '.');
  git(repo, 'commit', '-qm', 'Seed current direction-review fixture');

  const unrelated = plantUnrelated(repo);
  let parent = head(repo);

  // correction --adopt + unchanged retry
  success(cli(repo, 'correction', '--adopt', repo.dir));
  parent = assertCommittedStep(repo, parent, 'correction', [PROJECT], unrelated);
  const beforeAdoptRetry = fullState(repo);
  success(cli(repo, 'correction', '--adopt', repo.dir));
  expect(fullState(repo)).toEqual(beforeAdoptRetry);

  // Refused correction record (missing verbatim file) leaves HEAD, index and tree unchanged.
  assertRefusedUnchanged(repo, [
    'correction', 'record', repo.dir, '--id', 'dir-fix-1', '--path', 'described',
    '--stage', 'direction-review', '--by', 'synthetic-owner',
  ], 'CORRECTION_USAGE');

  // correction record (described on current.direction)
  put(repo, 'scratch/corr-words.txt', 'Slow the camera settle slightly at the loop seam.\n');
  success(cli(repo,
    'correction', 'record', repo.dir, '--id', 'dir-fix-1', '--path', 'described',
    '--stage', 'direction-review', '--by', 'synthetic-owner', '--verbatim-file', 'scratch/corr-words.txt',
  ));
  parent = assertCommittedStep(repo, parent, 'correction', [PROJECT], unrelated);

  // ledger add + refused duplicate + ledger retire + refused double retire
  put(repo, 'scratch/ledger-quote.txt', 'Slow the camera settle slightly at the loop seam.\n');
  assertRefusedUnchanged(repo, [
    'ledger', 'add', 'L1', repo.dir, '--by', 'agent', '--check', 'seam-settle',
    '--bar', 'seam delta <= 8', '--note', 'corrections[unknown]', '--verbatim-file', 'scratch/ledger-quote.txt',
  ], 'FIX_LEDGER_NOTE_UNKNOWN');

  success(cli(repo,
    'ledger', 'add', 'L1', repo.dir, '--by', 'agent', '--check', 'seam-settle',
    '--bar', 'seam delta <= 8', '--note', 'corrections[dir-fix-1]', '--verbatim-file', 'scratch/ledger-quote.txt',
  ));
  parent = assertCommittedStep(repo, parent, 'ledger add', [PROJECT], unrelated);

  put(repo, 'scratch/retire-reason.txt', 'Superseded by scene loop-seam bar.\n');
  success(cli(repo, 'ledger', 'retire', 'L1', repo.dir, '--by', 'synthetic-owner', '--reason-file', 'scratch/retire-reason.txt'));
  assertCommittedStep(repo, parent, 'ledger retire', [PROJECT], unrelated);
  assertRefusedUnchanged(repo, [
    'ledger', 'retire', 'L1', repo.dir, '--by', 'synthetic-owner', '--reason-file', 'scratch/retire-reason.txt',
  ], 'LEDGER_ROW_RETIRED');

  // Update current.direction.files_sha256 in a fresh record commit or test correction resolve refusal + success:
  // Refused correction resolve (unchanged current.direction output) leaves HEAD, index and tree unchanged.
  put(repo, 'scratch/resolve-reason.txt', 'Recomposed direction with updated loop timing.\n');
  assertRefusedUnchanged(repo, [
    'correction', 'resolve', 'dir-fix-1', repo.dir, '--by', 'agent', '--reasoning-file', 'scratch/resolve-reason.txt',
  ], 'CORRECTION_OUTCOME');

  // diff-classes on example-numbered fixture with a newly added diff-report file
  const draftDir = fixture(() => {}, 'example-numbered/example-project.json');
  const diffRepo = { dir: draftDir, env: repo.env };
  const draftRecord = JSON.parse(bytes(diffRepo, PROJECT).toString('utf8')) as JsonObject;
  delete draftRecord.diff_map;
  putJson(diffRepo, PROJECT, draftRecord);
  put(diffRepo, UNRELATED, 'initial unrelated\n');
  git(diffRepo, 'init', '-q');
  git(diffRepo, 'add', '--', '.');
  git(diffRepo, 'commit', '-qm', 'Seed numbered fixture for diff-classes');
  const diffUnrelated = plantUnrelated(diffRepo);
  const diffParent = head(diffRepo);

  const reportRel = 'evidence/fresh-diff-components.json';
  const srcReport = join(import.meta.dir, '..', 'templates', 'example-numbered', 'evidence', 'diff-components.json');
  cpSync(srcReport, join(diffRepo.dir, reportRel));

  // Read-only diff-classes makes no commit and leaves untracked report + unrelated edits untouched.
  const classesOut = success(cli(diffRepo, 'diff-classes', diffRepo.dir, '--diff-report', reportRel));
  expect(head(diffRepo)).toBe(diffParent);
  expect(snapshot(diffRepo)).toEqual(diffUnrelated);

  // Refused diff-classes (--by human) leaves HEAD, index and tree unchanged.
  const parsedClasses = JSON.parse(classesOut) as { id: string; key: { coverage_band: string; border_parts: string[] } }[];
  const triage: Record<string, { status: string; why: string }> = {};
  for (const cls of parsedClasses) {
    triage[cls.id] = { status: 'in-painting', why: `Measured ${cls.key.coverage_band} border ${cls.key.border_parts[0] ?? 'edge'}.` };
  }
  put(diffRepo, 'scratch/triage.json', `${JSON.stringify({ classes: triage })}\n`);
  assertRefusedUnchanged(diffRepo, [
    'diff-classes', diffRepo.dir, '--diff-report', reportRel, '--triage-file', 'scratch/triage.json', '--by', 'human-user',
  ], 'DIFF_MAP_NOT_AGENT');

  // Valid diff-classes commits project.json and the bound diff report.
  success(cli(diffRepo, 'diff-classes', diffRepo.dir, '--diff-report', reportRel, '--triage-file', 'scratch/triage.json', '--by', 'agent'));
  assertCommittedStep(diffRepo, diffParent, 'diff-classes', [PROJECT, reportRel], diffUnrelated);
}, testTimeoutWithChild(30_000));

test('#1168 group 6: restart, derived add, intake-report, checkpoint-evidence, signoff, amend, and collection-binding commit exact paths and preserve refused/replay invariants', () => {
  // 1) restart, derived add, intake-report, signoff, and amend on a seeded numbered fixture
  const dir = fixture(() => {}, 'example-numbered/example-project.json');
  const repo: Repo = { dir, env: gitEnv({ name: 'Synthetic Writer', email: 'writer@example.test' }) };
  put(repo, '.gitignore', GITIGNORE);
  put(repo, UNRELATED, 'initial unrelated\n');
  git(repo, 'init', '-q');
  git(repo, 'add', '--', '.');
  git(repo, 'commit', '-qm', 'Seed numbered fixture for group 6');
  const unrelated = plantUnrelated(repo);
  let parent = head(repo);

  // amend: domain refusal (agent signer) + dirty project.json refusal + valid forward amendment
  put(repo, 'inputs/replacement-panel.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  put(repo, 'scratch/amend-words.txt', 'Replace the synthetic panel outline.\n');
  assertRefusedUnchanged(repo, [
    'amend', 'parts', repo.dir, '--kind', 'part', '--target', 'panel',
    '--change', 'inputs/replacement-panel.svg', '--by', 'agent', '--verbatim-file', 'scratch/amend-words.txt',
  ], 'SIGNOFF_NOT_HUMAN');

  const cleanBeforeDirtyAmend = bytes(repo, PROJECT);
  put(repo, PROJECT, `${cleanBeforeDirtyAmend.toString('utf8')}\n`);
  assertRefusedUnchanged(repo, [
    'amend', 'parts', repo.dir, '--kind', 'part', '--target', 'panel',
    '--change', 'inputs/replacement-panel.svg', '--by', 'synthetic-owner', '--verbatim-file', 'scratch/amend-words.txt',
  ], 'PROJECT_COMMIT_DIRTY');
  put(repo, PROJECT, cleanBeforeDirtyAmend);

  const amendChat = 'evidence/amend-words.txt';
  put(repo, amendChat, bytes(repo, 'scratch/amend-words.txt'));
  success(cli(repo,
    'amend', 'parts', repo.dir, '--kind', 'part', '--target', 'panel',
    '--change', 'inputs/replacement-panel.svg', '--by', 'synthetic-owner', '--owner-chat', amendChat,
    '--said-at', new Date(TEST_NOW).toISOString(), '--relayed-by', 'synthetic-operator',
  ));
  parent = assertCommittedStep(repo, parent, 'amend', [PROJECT, 'inputs/replacement-panel.svg', amendChat], unrelated);
  assertClonedOwnerChat(repo, amendChat);

  // signoff (paused): terminal accepted pause refuses, agent signer refuses, valid signoff commits project.json
  put(repo, 'scratch/pause-sign.txt', 'Pause work temporarily.\n');
  assertRefusedUnchanged(repo, ['pause', repo.dir, '--by', 'synthetic-owner', '--verbatim-file', 'scratch/pause-sign.txt'], 'PAUSE_STAGE_INVALID');
  assertRefusedUnchanged(repo, ['signoff', 'paused', repo.dir, '--by', 'agent', '--verbatim-file', 'scratch/pause-sign.txt'], 'SIGNOFF_NOT_HUMAN');
  success(cli(repo, 'signoff', 'paused', repo.dir, '--by', 'synthetic-owner', '--verbatim-file', 'scratch/pause-sign.txt'));
  parent = assertCommittedStep(repo, parent, 'signoff', [PROJECT], unrelated);

  // derived add: domain refusal (missing file) + trackable derived output + ignored derived/ output
  assertRefusedUnchanged(repo, [
    'derived', 'add', repo.dir, '--source', 'inputs/painting.png', '--file', 'evidence/missing-prep.png', '--operation', 'crop plate',
  ], 'DERIVED_FILE_UNREADABLE');

  put(repo, 'evidence/prepared-plate.png', 'synthetic prepared plate bytes');
  success(cli(repo, 'derived', 'add', repo.dir, '--source', 'inputs/painting.png', '--file', 'evidence/prepared-plate.png', '--operation', 'crop plate'));
  parent = assertCommittedStep(repo, parent, 'derived add', [PROJECT, 'evidence/prepared-plate.png'], unrelated);

  put(repo, 'derived/ignored-prep.png', 'synthetic ignored derived bytes');
  success(cli(repo, 'derived', 'add', repo.dir, '--source', 'inputs/painting.png', '--file', 'derived/ignored-prep.png', '--operation', 'denoise plate'));
  assertCommittedStep(repo, parent, 'derived add', [PROJECT], unrelated);

  // restart: prepare writer-dated inputs first so restart keeps them cleanly
  const restartDir = fixture(p => {
    const stamp = new Date(TEST_NOW).toISOString();
    for (const raw of (p.inputs as JsonObject[])) raw.at = stamp;
  }, 'example-numbered/example-project.json');
  const restartRepo: Repo = { dir: restartDir, env: repo.env };
  put(restartRepo, '.gitignore', GITIGNORE);
  put(restartRepo, UNRELATED, 'initial unrelated\n');
  git(restartRepo, 'init', '-q');
  git(restartRepo, 'add', '--', '.');
  git(restartRepo, 'commit', '-qm', 'Seed restart repo');
  const restartUnrelated = plantUnrelated(restartRepo);
  const restartParent = head(restartRepo);

  const restartChat = 'evidence/restart-chat.txt';
  put(restartRepo, restartChat, 'Start v1 fresh while keeping inputs and ledger.\n');
  const saidAt = new Date(TEST_NOW).toISOString();
  assertRefusedUnchanged(restartRepo, [
    'restart', restartRepo.dir, '--by', 'agent',
    '--owner-chat', restartChat, '--said-at', saidAt, '--relayed-by', 'synthetic-operator',
  ], 'SIGNOFF_NOT_HUMAN');
  success(cli(restartRepo,
    'restart', restartRepo.dir, '--by', 'synthetic-owner',
    '--owner-chat', join(restartRepo.dir, restartChat), '--said-at', saidAt, '--relayed-by', 'synthetic-operator',
  ));
  assertCommittedStep(restartRepo, restartParent, 'restart', [PROJECT, restartChat], restartUnrelated);
  assertClonedOwnerChat(restartRepo, restartChat);

  // intake-report: run on a parts-stage project, verify Refusal codes (PROJECT_COMMIT_DIRTY & INTAKE_REPORT_INVALID) and bound report commit
  const intakeDir = fixture(p => { p.stage = 'parts'; }, 'example-numbered/example-project.json');
  const intakeRepo: Repo = { dir: intakeDir, env: repo.env };
  put(intakeRepo, '.gitignore', GITIGNORE);
  put(intakeRepo, UNRELATED, 'initial unrelated\n');
  git(intakeRepo, 'init', '-q');
  git(intakeRepo, 'add', '--', '.');
  git(intakeRepo, 'commit', '-qm', 'Seed intake repo');
  const intakeUnrelated = plantUnrelated(intakeRepo);
  const intakeParent = head(intakeRepo);
  put(intakeRepo, 'scratch/pause-words.txt', 'Pause parts stage.\n');
  assertRefusedUnchanged(intakeRepo, ['pause', intakeRepo.dir, '--by', 'synthetic-owner', '--verbatim-file', 'scratch/pause-words.txt'], 'PAUSED_UNSIGNED');

  const preflightBytes = readFileSync(join(import.meta.dir, 'fixtures/intake/preflight.json'));
  put(intakeRepo, 'evidence/intake-preflight.json', preflightBytes);
  assertRefusedUnchanged(intakeRepo, [
    'intake-report', intakeRepo.dir, '--id', 'crop-1', '--report', 'evidence/intake-preflight.json',
    '--sha256', '0'.repeat(64), '--parts-version', '2.16.0', '--by', 'agent',
  ], 'INTAKE_REPORT_INVALID');

  const cleanIntakeProject = bytes(intakeRepo, PROJECT);
  put(intakeRepo, PROJECT, `${cleanIntakeProject.toString('utf8')}\n`);
  assertRefusedUnchanged(intakeRepo, [
    'intake-report', intakeRepo.dir, '--id', 'crop-1', '--report', 'evidence/intake-preflight.json',
    '--sha256', sha256(preflightBytes), '--parts-version', '2.16.0', '--by', 'agent',
  ], 'PROJECT_COMMIT_DIRTY');
  put(intakeRepo, PROJECT, cleanIntakeProject);

  success(cli(intakeRepo,
    'intake-report', intakeRepo.dir, '--id', 'crop-1', '--report', 'evidence/intake-preflight.json',
    '--sha256', sha256(preflightBytes), '--parts-version', '2.16.0', '--by', 'agent',
  ));
  assertCommittedStep(intakeRepo, intakeParent, 'intake-report', [PROJECT, 'evidence/intake-preflight.json'], intakeUnrelated);

  // Checkpoint attachment is retired; clearing retained evidence remains atomic.
  const cw = checkpointWorkspace();
  cw.attach();
  const cpRepo: Repo = { dir: cw.root, env: repo.env };
  put(cpRepo, '.gitignore', GITIGNORE);
  put(cpRepo, UNRELATED, 'initial unrelated\n');
  const cpBoundAssets = [...cw.packet.tiles.map(tile => tile.path), cw.packet.table.path];
  git(cpRepo, 'init', '-q');
  git(cpRepo, 'add', '--', '.gitignore', PROJECT, UNRELATED, ...cpBoundAssets);
  git(cpRepo, 'commit', '-qm', 'Seed retained checkpoint workspace');
  const cpUnrelated = plantUnrelated(cpRepo);
  const cpParent = head(cpRepo);
  assertRefusedUnchanged(cpRepo, ['checkpoint-evidence', cpRepo.dir, '--file', 'scratch/bad-packets.json'],
    'CHECKPOINT_EVIDENCE_ATTACHMENT_REMOVED');

  // --clear commits project.json; repeating --clear makes no commit.
  success(cli(cpRepo, 'checkpoint-evidence', cpRepo.dir, '--clear'));
  assertCommittedStep(cpRepo, cpParent, 'checkpoint-evidence', [PROJECT], cpUnrelated);
  const beforeClearReplay = fullState(cpRepo);
  success(cli(cpRepo, 'checkpoint-evidence', cpRepo.dir, '--clear'));
  expect(fullState(cpRepo)).toEqual(beforeClearReplay);

  // signoff parts-review on current.parts binds and commits its structure snapshot
  const currentDir = join(tempDir(), 'current-signoff');
  cpSync(join(import.meta.dir, '../templates/example-current'), currentDir, { recursive: true });
  const currentRepo: Repo = { dir: currentDir, env: repo.env };
  const currentRecord = JSON.parse(bytes(currentRepo, PROJECT).toString('utf8')) as JsonObject;
  currentRecord.stage = 'parts-review';
  currentRecord.signoffs = (currentRecord.signoffs as JsonObject[]).filter(s => ['interview', 'plan-approved'].includes(String(s.stage)));
  currentRecord.advances = (currentRecord.advances as JsonObject[]).slice(0, 3);
  delete (currentRecord.current as JsonObject).rig;
  delete (currentRecord.current as JsonObject).motion;
  delete (currentRecord.current as JsonObject).direction;
  delete currentRecord.scenes;
  delete currentRecord.directions;
  delete (currentRecord.interview as JsonObject).rigging_context;
  putJson(currentRepo, PROJECT, currentRecord);
  put(currentRepo, UNRELATED, 'initial unrelated\n');
  const structureFiles = readdirSync(join(currentDir, 'evidence/structure/current-parts'))
    .map(name => `evidence/structure/current-parts/${name}`);
  const structureSaved = new Map(structureFiles.map(p => [p, bytes(currentRepo, p)]));
  git(currentRepo, 'init', '-q');
  git(currentRepo, 'add', '--', '.');
  for (const p of structureFiles) git(currentRepo, 'rm', '-f', '--cached', '--', p);
  git(currentRepo, 'commit', '-qm', 'Seed current parts-review before signoff');
  for (const [p, content] of structureSaved) put(currentRepo, p, content);
  const currentUnrelated = plantUnrelated(currentRepo);
  const currentParent = head(currentRepo);

  const signoffChat = 'evidence/parts [approval].txt';
  put(currentRepo, signoffChat, 'Parts look clean.\n');
  const currentSignOut = JSON.parse(success(cli(currentRepo,
    'signoff', 'parts-review', currentRepo.dir, '--by', 'owner',
    '--owner-chat', signoffChat, '--said-at', saidAt, '--relayed-by', 'example-agent', '--json',
  ))) as { structure: { path: string }; verbatim: string };
  expect(currentSignOut.verbatim).toBe('Parts look clean.\n');
  assertCommittedStep(currentRepo, currentParent, 'signoff', [PROJECT, currentSignOut.structure.path, signoffChat], currentUnrelated);
  assertClonedOwnerChat(currentRepo, signoffChat);

  // collection-binding: commits member project.json and snapshot in the collection repository, and replays cleanly
  const colRoot = join(tempDir(), 'collection');
  const colRepo: Repo = { dir: colRoot, env: repo.env };
  success(run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, new Date(tick()).toISOString(), 'init', '--collection', colRoot, '--no-install'], tempDir(), repo.env));
  git(colRepo, 'config', '--local', 'user.name', 'Synthetic Writer');
  git(colRepo, 'config', '--local', 'user.email', 'writer@example.test');
  const memberDir = join(colRoot, 'members/alpha');
  cpSync(join(import.meta.dir, '../templates/example-current'), memberDir, { recursive: true });
  const memberRepo: Repo = { dir: memberDir, env: repo.env };
  const memberRecord = JSON.parse(bytes(memberRepo, PROJECT).toString('utf8')) as JsonObject;
  memberRecord.name = 'alpha';
  delete memberRecord.collection;
  putJson(memberRepo, PROJECT, memberRecord);
  const colRecord = JSON.parse(bytes(colRepo, 'collection.json').toString('utf8')) as JsonObject;
  colRecord.members = [{ name: 'alpha', project: 'members/alpha/project.json', input: null, note: null }];
  putJson(colRepo, 'collection.json', colRecord);
  put(memberRepo, UNRELATED, 'initial member unrelated\n');
  git(colRepo, 'add', '--', '.');
  git(colRepo, 'commit', '-qm', 'Commit member seed');
  const memberUnrelated = plantUnrelated(memberRepo);
  let colParent = head(colRepo);

  assertRefusedUnchanged(memberRepo, ['collection-binding', memberDir, '--unknown-flag'], 'UNKNOWN_OPTION');
  const cleanMemberProject = bytes(memberRepo, PROJECT);
  put(memberRepo, PROJECT, `${cleanMemberProject.toString('utf8')}\n`);
  assertRefusedUnchanged(memberRepo, ['collection-binding', memberDir, '--out', 'evidence/custom-binding.json'], 'PROJECT_COMMIT_DIRTY');
  expect( { exists: run(['test', '-e', join(memberDir, 'evidence/custom-binding.json')], memberDir, repo.env).code }).toEqual({ exists: 1 });
  put(memberRepo, PROJECT, cleanMemberProject);

  success(cli(memberRepo, 'collection-binding', memberDir, '--out', 'evidence/custom-binding.json'));
  const colSha = head(colRepo);
  expect(colSha).not.toBe(colParent);
  expect(committedPaths(colRepo)).toEqual([
    'members/alpha/evidence/custom-binding.json',
    'members/alpha/project.json',
  ]);
  expect(snapshot(memberRepo)).toEqual(memberUnrelated);
  const memberHistory = JSON.parse(success(cli(memberRepo, 'history', memberDir, '--json'))) as HistoryRow[];
  expect(memberHistory.find(row => row.sha === colSha)).toMatchObject({ sha: colSha, command: 'collection-binding' });
  colParent = colSha;

  // Unchanged retry makes no commit.
  const beforeBindingRetry = fullState(memberRepo);
  success(cli(memberRepo, 'collection-binding', memberDir, '--out', 'evidence/custom-binding.json'));
  expect(fullState(memberRepo)).toEqual(beforeBindingRetry);
  expect(head(colRepo)).toBe(colParent);
}, testTimeoutWithChild(30_000));
