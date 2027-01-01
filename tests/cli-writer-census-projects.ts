import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../src/choices.ts';
import { GITIGNORE } from '../src/init.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { checkpointWorkspace } from './checkpoint-evidence-fixture.ts';
import { fixture, step } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { runChildSync } from './child-deadline.ts';
import { copyLegacyPartsStatusFixture } from './legacy-parts-status-fixture.ts';
import {
  CLOCKED_CLI,
  STAGED_INSTALL_TIMEOUT_MS,
  run,
  type Repo,
  git,
  seedCommit,
  censusPackageManifest,
  type Census,
} from './cli-writer-census-fixture.ts';

export async function exercisePackages(census: Census, packageInstallEnv: Record<string, string>) {
  const { runCli, exercise } = census;
  const pkgDir = fixture(() => {}, 'example-current/project.json');
  const pkgRepo: Repo = { dir: pkgDir, env: packageInstallEnv };
  writeFileSync(join(pkgDir, 'package.json'), censusPackageManifest());
  const install = runChildSync([process.execPath, 'install', '--ignore-scripts', '--offline'], {
    cwd: pkgDir, env: pkgRepo.env, timeoutMs: STAGED_INSTALL_TIMEOUT_MS,
  });
  expect(install.code, install.stderr).toBe(0);
  git(pkgRepo, 'init', '-q');
  git(pkgRepo, 'add', '--', '.');
  seedCommit(pkgRepo, 'Seed legacy package pin');
  await exercise('packages', pkgRepo, () => {
    runCli(pkgRepo, 'packages', 'upgrade', pkgDir, '--by', 'census-operator');
  })();
  return pkgRepo;
}

export async function exerciseEvidence(census: Census, env: Record<string, string>) {
  const { nextIso, runCli, exercise } = census;
  // Numbered amendments, derived files and restart
  const numDir = fixture(p => {
    const stamp = new Date(TEST_NOW).toISOString();
    for (const raw of (p.inputs as JsonObject[])) raw.at = stamp;
  }, 'example-numbered/example-project.json');
  const numRepo: Repo = { dir: numDir, env };
  writeFileSync(join(numDir, '.gitignore'), GITIGNORE);
  git(numRepo, 'init', '-q');
  git(numRepo, 'add', '--', '.');
  seedCommit(numRepo, 'Seed numbered repo');

  mkdirSync(join(numDir, 'scratch'), { recursive: true });
  writeFileSync(join(numDir, 'scratch/words.txt'), 'Owner words for census.\n');

  await exercise('amend', numRepo, () => {
    writeFileSync(join(numDir, 'inputs/census-amend.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
    runCli(numRepo, 'amend', 'parts', numDir, '--kind', 'part', '--target', 'panel', '--change', 'inputs/census-amend.svg', '--by', 'owner', '--verbatim-file', 'scratch/words.txt');
  })();

  await exercise('derived', numRepo, () => {
    writeFileSync(join(numDir, 'evidence/census-prep.png'), 'prepared bytes');
    runCli(numRepo, 'derived', 'add', numDir, '--source', 'inputs/painting.png', '--file', 'evidence/census-prep.png', '--operation', 'crop');
  })();

  await exercise('restart', numRepo, () => {
    runCli(numRepo, 'restart', numDir, '--by', 'owner', '--owner-chat', 'scratch/words.txt', '--said-at', new Date(TEST_NOW).toISOString(), '--relayed-by', 'agent');
  })();

  // intake-report & diff-classes
  const partsStageDir = fixture(p => {
    p.stage = 'parts';
    delete p.diff_map;
  }, 'example-numbered/example-project.json');
  const partsStageRepo: Repo = { dir: partsStageDir, env };
  writeFileSync(join(partsStageDir, '.gitignore'), GITIGNORE);
  git(partsStageRepo, 'init', '-q');
  git(partsStageRepo, 'add', '--', '.');
  seedCommit(partsStageRepo, 'Seed parts-stage repo');

  await exercise('intake-report', partsStageRepo, () => {
    const preflight = readFileSync(join(import.meta.dir, 'fixtures/intake/preflight.json'));
    writeFileSync(join(partsStageDir, 'evidence/census-intake.json'), preflight);
    runCli(partsStageRepo, 'intake-report', partsStageDir, '--id', 'c1', '--report', 'evidence/census-intake.json', '--sha256', sha256(preflight), '--parts-version', '2.16.0', '--by', 'agent');
  })();

  await exercise('diff-classes', partsStageRepo, () => {
    const repRel = 'evidence/census-diff.json';
    cpSync(join(import.meta.dir, '../templates/example-numbered/evidence/diff-components.json'), join(partsStageDir, repRel));
    const classesOut = run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, nextIso(), 'diff-classes', partsStageDir, '--diff-report', repRel], partsStageDir, env).stdout;
    const classes = JSON.parse(classesOut) as { id: string; key: { coverage_band: string; border_parts: string[] } }[];
    const triage = Object.fromEntries(classes.map(c => [c.id, { status: 'in-painting', why: `Measured ${c.key.coverage_band} border ${c.key.border_parts[0] ?? 'edge'}.` }]));
    mkdirSync(join(partsStageDir, 'scratch'), { recursive: true });
    writeFileSync(join(partsStageDir, 'scratch/triage.json'), `${JSON.stringify({ classes: triage })}\n`);
    runCli(partsStageRepo, 'diff-classes', partsStageDir, '--diff-report', repRel, '--triage-file', 'scratch/triage.json', '--by', 'agent');
  })();

  // checkpoint-evidence
  const cw = checkpointWorkspace();
  cw.attach();
  const cpRepo: Repo = { dir: cw.root, env };
  writeFileSync(join(cw.root, '.gitignore'), GITIGNORE);
  git(cpRepo, 'init', '-q');
  git(cpRepo, 'add', '--', '.');
  seedCommit(cpRepo, 'Seed checkpoint workspace');
  await exercise('checkpoint-evidence', cpRepo, () => {
    runCli(cpRepo, 'checkpoint-evidence', cw.root, '--clear');
  })();
  return { numRepo, partsStageRepo, cpRepo };
}

export async function exerciseProgress(census: Census, env: Record<string, string>) {
  const { runCli, exercise } = census;
  // signoff, pause, resume, advance, and direction on the compact current fixture
  const curDir = realpathSync(fixture(p => {
    p.stage = 'parts';
    p.signoffs = (p.signoffs as JsonObject[]).filter(s => ['interview', 'plan-approved'].includes(String(s.stage)));
    p.advances = [];
    delete (p.current as JsonObject).rig;
    delete (p.current as JsonObject).motion;
    delete (p.current as JsonObject).direction;
    delete p.scenes;
    delete p.directions;
    delete p.direction_contract;
    delete (p.interview as JsonObject).rigging_context;
    for (const item of (((p.interview as JsonObject).post as JsonObject).items as JsonObject[])) item.guide = null;
    for (const wp of ((p.interview as JsonObject).waypoints as JsonObject[])) {
      if (['turn', 'meshes'].includes(String(wp.id))) wp.guide = null;
    }
    (p.interview as JsonObject).step_plans = ((p.interview as JsonObject).step_plans as JsonObject[]).filter(plan => plan.step === 'parts');
    (p.plan as JsonObject).steps = ((p.plan as JsonObject).steps as JsonObject[]).filter(step => ['seethrough', 'assemble'].includes(String(step.id)));
  }, 'example-current/project.json'));
  const curRepo: Repo = { dir: curDir, env };
  git(curRepo, 'init', '-q');
  git(curRepo, 'add', '--', '.');
  seedCommit(curRepo, 'Seed current census repo');
  mkdirSync(join(curDir, 'scratch'), { recursive: true });
  writeFileSync(join(curDir, 'scratch/words.txt'), 'Owner words.\n');

  await exercise('signoff', curRepo, () => {
    runCli(curRepo, 'signoff', 'paused', curDir, '--by', 'owner', '--verbatim-file', 'scratch/words.txt');
  })();
  await exercise('pause', curRepo, () => {
    runCli(curRepo, 'pause', curDir, '--by', 'owner', '--verbatim-file', 'scratch/words.txt');
  })();
  await exercise('resume', curRepo, () => {
    runCli(curRepo, 'resume', 'parts', curDir, '--by', 'owner', '--verbatim-file', 'scratch/words.txt');
  })();
  const statusRepo: Repo = { dir: join(tempDir(), 'legacy-status'), env };
  copyLegacyPartsStatusFixture(statusRepo.dir);
  git(statusRepo, 'init', '-q');
  git(statusRepo, 'add', '--', '.');
  seedCommit(statusRepo, 'Seed retained Parts status repo');
  await exercise('step-status', statusRepo, () => {
    for (const id of ['seethrough', 'assemble']) {
      for (const status of ['in-progress', 'done']) {
        runCli(statusRepo, 'step-status', id, status, statusRepo.dir, '--by', 'agent');
        const project = JSON.parse(readFileSync(join(statusRepo.dir, 'project.json'), 'utf8')) as JsonObject;
        expect(step(project, id).status).toBe(status);
      }
    }
  })();
  await exercise('advance', curRepo, () => {
    runCli(curRepo, 'advance', 'rigging', curDir, '--parts-check', 'evidence/parts-check.json', '--parts', 'outputs/parts/rig');
  })();
  await exercise('direction', curRepo, () => {
    runCli(curRepo, 'direction', '--adopt', curDir);
  })();
  return curRepo;
}

export async function exerciseCollection(census: Census, env: Record<string, string>) {
  const { nextIso, runCli, exercise } = census;
  const colRoot = join(tempDir(), 'census-col');
  expect(run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, nextIso(), 'init', '--collection', colRoot, '--no-install'], tempDir(), env).code).toBe(0);
  const colRepo: Repo = { dir: colRoot, env };
  const memberDir = join(colRoot, 'members/alpha');
  cpSync(join(import.meta.dir, '../templates/example-current'), memberDir, { recursive: true });
  const mRec = JSON.parse(readFileSync(join(memberDir, 'project.json'), 'utf8')) as JsonObject;
  mRec.name = 'alpha';
  delete mRec.collection;
  writeFileSync(join(memberDir, 'project.json'), `${JSON.stringify(mRec, null, 2)}\n`);
  const cRec = JSON.parse(readFileSync(join(colRoot, 'collection.json'), 'utf8')) as JsonObject;
  cRec.members = [{ name: 'alpha', project: 'members/alpha/project.json', input: null, note: null }];
  writeFileSync(join(colRoot, 'collection.json'), `${JSON.stringify(cRec, null, 2)}\n`);
  git(colRepo, 'add', '--', '.');
  seedCommit(colRepo, 'Seed member');
  const memberRepo: Repo = { dir: memberDir, env, repoRoot: colRoot };
  await exercise('collection-binding', memberRepo, () => {
    runCli(memberRepo, 'collection-binding', memberDir);
  })();
  return memberRepo;
}
