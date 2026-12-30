import { afterEach, expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { nextProject, type NextReport } from '../src/next.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import type { JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { arr, obj } from './fixtures.ts';
import { cli as spawnCli, clockedCli, gitEnv, run, tempDir } from './helpers.ts';
import {
  REPO, CHAIN_DIR, freshProject, refusalOf, proposeParts, decide,
  PARTS_PLAN, cli, preparePartsPlan, approvePartsPlan,
} from './step-plans-fixture.ts';

afterEach(() => testClock.reset());

test('#983 current sign-offs verify the plan revision that covered each question when signed', () => {
  const dir = freshProject();
  approvePartsPlan(dir);
  const signoffs = arr(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).signoffs).map(obj);
  expect(Object.keys(obj(signoffs.at(-1)?.answer_hashes)).sort()).toEqual(['assemble', 'seethrough']);
  expect(Object.keys(obj(signoffs[0]?.answer_hashes))).toContain('seethrough');
  expect(signoffs.map(signoff => signoff.stage)).toEqual(['interview', 'plan-approved']);
  expect(checkProject(dir, undefined, { now: testClock.now() }).refusals.map(r => r.code)).toEqual([]);
  // A changed plan is a new revision of every question it covers.
  testClock.set(testClock.now() + 1000);
  proposeParts(dir, `${PARTS_PLAN}The hair is cut into finer locks.\n`);
  expect(checkProject(dir, undefined, { now: testClock.now() }).refusals).toEqual([]);
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  expect(project.signoffs).toEqual(signoffs);

  const original = obj(arr(obj(project.interview).step_plans)[0]);
  original.sha256 = '0'.repeat(64);
  const refusals = checkProject(dir, project, { now: testClock.now() }).refusals;
  expect(refusals).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: 'SIGNOFF_ANSWERS_STALE', path: 'signoffs[1].answer_hashes[seethrough]' }),
    // #997: a delegated value also binds the plan revision that covered it.
    expect.objectContaining({ code: 'SIGNOFF_ANSWERS_STALE', path: 'signoffs[1].answer_hashes[assemble]' }),
  ]));
});

test('#1054 a fresh project records current parts and advances with a retained check', () => {
  const root = tempDir();
  const dir = join(root, "synthetic owner's project");
  const source = join(dir, 'inputs/source');
  const env = gitEnv({ name: 'Synthetic author', email: 'synthetic@example.test' });
  expect(spawnCli(['init', dir, '--no-install'], root, env).code).toBe(0);
  expect(run(['git', 'config', '--local', 'user.name', 'Synthetic author'], dir, env).code).toBe(0);
  expect(run(['git', 'config', '--local', 'user.email', 'synthetic@example.test'], dir, env).code).toBe(0);
  cpSync(join(REPO, 'templates/example-composed-direction/inputs/source'), source, { recursive: true });
  expect(cli(['input', 'add', 'inputs/source/painting.png', dir, '--origin', 'synthetic source', '--painting'])).toEqual({ code: 0, stderr: '' });
  preparePartsPlan(dir);
  expect(cli(['derived', 'add', dir, '--source', 'inputs/source/painting.png', '--file', 'inputs/source/layers']))
    .toEqual({ code: 0, stderr: '' });
  for (const id of ['seethrough', 'assemble']) {
    for (const status of ['in-progress', 'done']) {
      testClock.set(testClock.now() + 1000);
      expect(cli(['step-status', id, status, dir, '--by', 'agent'])).toMatchObject({ code: 0, stderr: '' });
    }
  }

  const projectFile = join(dir, 'project.json');
  const bytes = readFileSync(projectFile, 'utf8');
  expect(JSON.parse(bytes).current).toBeUndefined();
  const next = () => {
    const result = spawnCli(['next', dir, '--json'], root, env);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    return JSON.parse(result.stdout) as NextReport;
  };
  const fresh = next();
  expect(fresh.refusals).toEqual([]);
  const assembleMove = fresh.moves.find(move => move.command !== null);
  expect(assembleMove).toMatchObject({ role: 'producer', field: 'current.parts' });
  expect(assembleMove?.command).toContain('rig-parts assemble ');
  expect(fresh.moves.some(move => move.command?.startsWith('rig-create record parts '))).toBe(false);
  expect(fresh.moves.some(move => /draft-rig/.test(`${move.command} ${move.act}`))).toBe(false);
  expect(readFileSync(projectFile, 'utf8')).toBe(bytes);

  const config = 'inputs/source/config.json';
  const staged = 'outputs/parts.next';
  const partsBin = join(REPO, 'node_modules/@rig-c/parts/bin/rig-parts.cjs');
  const assembleAt = testClock.iso();
  const assembled = run([process.execPath, partsBin, 'assemble', '--source', 'inputs/source/painting.png',
    '--full', 'inputs/source/layers', '--config', config, '--out', staged], dir, {
    ...env, SOURCE_DATE_EPOCH: String(Math.trunc(testClock.now() / 1000)),
  });
  expect(assembled).toMatchObject({ code: 0, stderr: '' });
  expect(JSON.parse(readFileSync(join(dir, staged, 'run.json'), 'utf8'))).toMatchObject({
    started_at: assembleAt, finished_at: assembleAt,
  });
  expect(next().moves.find(move => move.field === 'current.parts')).toMatchObject({
    role: 'producer', command: expect.stringContaining('rig-parts check-parts '),
  });
  const checked = run([process.execPath, partsBin, 'check-parts', '--parts', `${staged}/rig`, '--out', `${staged}/check`], dir, env);
  expect(checked).toMatchObject({ code: 0, stderr: '' });
  expect(next().moves.find(move => move.field === 'current.parts')?.command).toContain(`--config ${config}`);
  expect(spawnCli(['record', 'parts', dir, '--from', staged, '--config', config], root, env))
    .toMatchObject({ code: 0, stderr: '' });

  // Run the printed commands unchanged, with the repository CLIs and the test clock.
  writeFileSync(join(root, 'rig-create'), '#!/bin/sh\nexec "$TEST_BUN" "$TEST_CLI" "$TEST_TIME" "$@"\n', { mode: 0o700 });
  const [clockedEntry, at] = clockedCli();
  const runOffered = (command: string) => run(['/bin/sh', '-c', command], root, {
    ...env, TEST_BUN: process.execPath, TEST_CLI: clockedEntry!, TEST_TIME: at!,
    PATH: [root, join(REPO, 'node_modules/.bin'), env.PATH].join(':'),
  });
  expect(next().moves.some(move => move.command?.includes('rig-parts check-parts '))).toBe(false);

  const snapshot = next().moves.find(move => move.command?.startsWith('rig-create structure-snapshot '));
  expect(snapshot?.role).toBe('agent');
  expect(next().moves.some(move => move.command?.startsWith('rig-create signoff parts-review '))).toBe(false);
  expect(spawnCli(['structure-snapshot', dir], root, env)).toMatchObject({ code: 0, stderr: '' });
  expect(next().moves.some(move => move.command?.startsWith('rig-create signoff parts-review '))).toBe(false);
  const advance = next().moves.find(move => move.field === 'stage')?.command;
  expect(advance).toContain('rig-create advance rigging ');
  expect(advance).toEndWith(' --retain-parts-check evidence/parts-check.json');
  expect(checkProject(dir, undefined, { now: testClock.now() }).refusals).toEqual([]);
  expect(runOffered(advance!)).toMatchObject({ code: 0, stderr: '' });
  const project = JSON.parse(readFileSync(projectFile, 'utf8')) as JsonObject;
  expect(project).toMatchObject({ stage: 'rigging', signoffs: [] });
  const evidence = obj(obj(arr(project.advances).at(-1)).parts_check);
  expect(evidence).toMatchObject({ parts: 'outputs/parts/rig', path: 'evidence/parts-check.json' });
  expect(evidence.sha256).toBe(createHash('sha256').update(readFileSync(join(dir, String(evidence.path)))).digest('hex'));
  const arrived = checkProject(dir, undefined, { now: testClock.now(), rawStageReport: true });
  expect(arrived.effective_stage).toBe('rigging-interview');
  expect(arrived.refusals.map(({ code, path }) => [code, path])).toEqual(
    ['bones', 'meshes', 'constraints', 'turn', 'motion'].map(id => ['INTERVIEW_INCOMPLETE', `interview.waypoints[${id}].guide`]),
  );
  const planMoves = next().moves.filter(move => move.command?.startsWith('rig-create plan propose '));
  const motion = planMoves.find(move => move.awaits === 'interview.step_plans[step=motion]');
  expect(motion?.act).toContain('plan a visible chest breath in the idle (a translate track on the bone that moves the torso)');
  expect(motion?.act).toContain('the rig check requires it and offers no waiver.');
  expect(planMoves.filter(move => move.act?.includes('visible chest breath'))).toEqual([motion!]);
  const words = join(root, 'parts-approval.txt');
  writeFileSync(words, 'Approve the synthetic parts.\n');
  testClock.set(testClock.now() + 1000);
  expect(spawnCli(['signoff', 'parts-review', dir, '--by', 'synthetic-owner', '--owner-chat', words,
    '--said-at', testClock.iso(), '--relayed-by', 'agent'], root, env)).toMatchObject({ code: 0, stderr: '' });
  const signed = JSON.parse(readFileSync(projectFile, 'utf8')) as JsonObject;
  expect(signed.stage).toBe('rigging');
  expect(signed.advances).toEqual(project.advances!);
  expect(obj(arr(signed.signoffs).at(-1))).toMatchObject({
    stage: 'parts-review', target: { subject: 'current.parts' },
  });
});

test('#1054 numbered parts keep draft evidence moves', () => {
  const report = nextProject(join(CHAIN_DIR, 'checkpoints/1-parts-verdict'), testClock.now());
  expect(report.stage).toBe('parts');
  expect(report.refusals).toEqual([]);
  expect(report.moves.map(move => [move.role, move.field, move.awaits, move.command?.split(' ').slice(0, 2).join(' ')])).toEqual([
    ['agent', 'drafts[chain]', 'evidence/structure-chain.json', 'rig-create structure-snapshot'],
    ['producer', 'drafts[chain].parts', 'evidence/diff-components.json', 'rig-parts diff-components'],
  ]);
});

test('#997 re-recording a step-plan value with a step resting on it marks that step for revision instead of refusing', () => {
  const dir = freshProject();
  proposeParts(dir, PARTS_PLAN);
  testClock.set(testClock.now() + 1000);
  decide(dir, 'assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks on a plain ground.');
  expect(cli(['plan', 'add', 'assemble', dir, '--by', 'agent', '--phase', 'rig', '--order', '1', '--does', 'work', '--produces', 'result',
    '--rests-on', 'assemble', '--bar', 'the parts check passes']).code).toBe(0);
  testClock.set(testClock.now() + 1000);
  decide(dir, 'assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks on a plain ground.');
  const codes = checkProject(dir, undefined, { now: testClock.now() }).refusals.map(r => r.code);
  expect(codes).not.toContain('PLAN_STEP_PREDATES_ANSWER');
});

test('#983 without a covering plan a silent rests_on question still refuses the sign-off by code', () => {
  const dir = freshProject();
  const project = () => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  expect(refusalOf(() => selectAnswerHashes(dir, project(), { stage: 'plan-approved' }, ['seethrough'])).code).toBe('SIGNOFF_ANSWERS_UNANSWERED');
  proposeParts(dir, PARTS_PLAN);
  expect(Object.keys(obj(selectAnswerHashes(dir, project(), { stage: 'plan-approved' }, ['seethrough'])))).toEqual(['seethrough']);
  // A rigging question is not covered by the parts plan.
  expect(refusalOf(() => selectAnswerHashes(dir, project(), { stage: 'plan-approved' }, ['bones'])).code).toBe('SIGNOFF_ANSWERS_UNANSWERED');
});
