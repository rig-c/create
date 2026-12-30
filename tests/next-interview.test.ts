import { afterEach, expect, test } from 'bun:test';
import { cpSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROJECT_STAGE_ORDER, stageIndex } from '../src/stages.ts';
import { renderAgentGuide } from '../src/agent-guide.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { testClock } from './clock.ts';
import { arr, fixture, obj, retainSignoffs } from './fixtures.ts';
import { tempDir, treeDigest } from './helpers.ts';
import { stepHash } from '../src/step-hash.ts';
import type { JsonObject } from '../src/templates.ts';
import { REPO, CHECKPOINTS_DIR, CHAIN_NOW, sha256, runMainCapture, printedArgs, expectNumberedPostReadOnly, preparePrintedOptions, postInterviewPlan } from './next-test-helpers.ts';

afterEach(() => testClock.reset());

test('#490 answers expose current picks, ids, labels, author and time; refresh registers a new set', () => {
  const dir = join(tempDir(), 'answered-interview');
  cpSync(join(CHECKPOINTS_DIR, '0b-plan-pending'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  project.stage = 'interview'; project.signoffs = []; project.advances = [];
  writeFileSync(file, JSON.stringify(project));
  const before = readFileSync(file);
  const report = JSON.parse(nextCommand([dir, '--json'], CHAIN_NOW).stdout) as NextReport;
  const answer = report.answers!.find(answer => answer.question_id === 'rig_type')!;
  const raw = obj(arr(obj(project.interview).framing)[0]).answer as JsonObject;
  expect(answer.by).toBe(raw.by!); expect(answer.at).toBe(raw.at!);
  expect(answer.picks).toEqual(arr(obj(raw.choice).picks).map(value => ({ ask: obj(value).ask, option_id: obj(value).option_id, label: obj(obj(value).shown).label })));
  expect(readFileSync(file)).toEqual(before);
  expect(runMainCapture(preparePrintedOptions(dir, answer.command!, CHAIN_NOW), CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });
  expect(obj(arr(obj(JSON.parse(readFileSync(file, 'utf8')).interview).framing)[0]).answer).toEqual(raw);
});

test('#490 post plan additions name the post phase and run before signoff', () => {
  const dir = join(tempDir(), 'post-plan');
  cpSync(join(CHECKPOINTS_DIR, '4-direction-post'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  project.stage = 'post-interview';
  retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('post-interview'));
  project.advances = arr(project.advances).filter(row => stageIndex(String(obj(row).stage)) <= stageIndex('post-interview'));
  obj(project.plan).steps = arr(obj(project.plan).steps).filter(row => obj(row).phase !== 'post');
  writeFileSync(file, JSON.stringify(project));
  for (const [index, id] of ['camera', 'timing', 'composition'].entries()) {
    const report = nextProject(dir, CHAIN_NOW);
    expect(report.refusals).toEqual([]);
    const move = report.moves.find(move => move.command?.startsWith(`rig-create plan add ${id} `))!;
    expect(move.command).toContain(`--phase post --order ${index + 7}`);
    expect(move.command).toContain(`--rests-on ${id === 'camera' ? 'camera_depth' : id === 'timing' ? 'post_timing' : 'post_composition'}`);
    const result = runMainCapture(printedArgs(move.command!).slice(1), CHAIN_NOW);
    expect(result).toMatchObject({ code: 0, stderr: '' });
  }
  expect(nextProject(dir, CHAIN_NOW).moves.some(move => move.command?.startsWith('rig-create plan add'))).toBe(false);
});

test('#490 numbered post stays read-only even before a direction contract exists', () => {
  const dir = join(tempDir(), 'post-writers');
  cpSync(join(CHECKPOINTS_DIR, '4-direction-post'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  delete project.direction_contract;
  writeFileSync(file, JSON.stringify(project));
  const before = treeDigest(dir);
  const report = nextProject(dir, CHAIN_NOW);
  expect(report.refusals).toEqual([]);
  expectNumberedPostReadOnly(report);
  expect(treeDigest(dir)).toEqual(before);
});

test.each([
  ['1-parts-verdict', 'parts', 'assemble', false],
  ['1-parts-verdict', 'parts', 'assemble', true],
  ['3-rig-review', 'rigging', 'meshes', false],
  ['4-direction-post', 'post', 'camera', false],
] as const)('#1136 %s offers executable done at %s/%s (signed=%p)', (waypointName, stage, id, signed) => {
  testClock.set(CHAIN_NOW);
  const dir = join(tempDir(), 'checkpoint-order');
  cpSync(join(CHECKPOINTS_DIR, waypointName), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  project.stage = stage;
  project.advances = arr(project.advances).filter(row => stageIndex(String(obj(row).stage)) <= stageIndex(stage));
  const step = arr(obj(project.plan).steps).map(obj).find(step => step.id === id)!;
  obj(step.checkpoint).value = true;
  step.checkpoint_proposed = true;
  for (const signoff of arr(project.signoffs).map(obj)) {
    if (signoff.step_hashes && obj(signoff.step_hashes)[id] !== undefined) obj(signoff.step_hashes)[id] = stepHash(step);
  }
  const startedAt = Date.parse(String(obj(arr(project.advances).at(-1)).at)) + 1000;
  step.status = 'at-checkpoint';
  step.status_history = [
    { from_status: 'pending', status: 'in-progress', by: 'agent', at: new Date(startedAt).toISOString(), checkpoint_required: true, signoff: null },
    { from_status: 'in-progress', status: 'at-checkpoint', by: 'agent', at: new Date(startedAt + 1000).toISOString(), checkpoint_required: true, signoff: null },
  ];
  if (!signed) project.signoffs = arr(project.signoffs).filter(row => obj(row).checkpoint !== id);
  writeFileSync(file, JSON.stringify(project));
  const result = runMainCapture(['next', dir, '--json'], CHAIN_NOW);
  expect({ code: result.code, stderr: result.stderr }).toEqual({ code: 0, stderr: '' });
  const report = JSON.parse(result.stdout) as NextReport;
  expect(report.refusals).toEqual([]);
  expect(report.awaits).not.toContain(`signoffs[checkpoint=${id}]`);
  expect(report.moves.some(move => move.command?.includes(`--checkpoint ${id}`))).toBe(false);
  const done = report.moves.find(move => move.field === `plan.steps[${id}].status`);
  expect(done?.role).toBe('agent');
  expect(done?.command).toBe(`rig-create step-status ${id} done ${dir} --by agent`);
  expect(runMainCapture(printedArgs(done!.command!).slice(1), CHAIN_NOW))
    .toEqual({ code: 0, stdout: `step-status: ${id} done\n`, stderr: '' });
  const saved = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const completed = arr(obj(saved.plan).steps).map(obj).find(step => step.id === id)!;
  expect(completed.status).toBe('done');
  expect(arr(completed.status_history).slice(0, 2)).toEqual(step.status_history);
  const completion = obj(arr(completed.status_history).at(-1));
  expect(completion).toMatchObject({ schema: 'rig-create/step-status@2', from_status: 'at-checkpoint', status: 'done' });
  expect(completion).not.toHaveProperty('checkpoint_required');
  expect(completion).not.toHaveProperty('signoff');
});

test('#1136 relayed post-interview signoff does not recreate checkpoint fields or a progress hop', () => {
  const dir = join(tempDir(), 'current-post-checkpoint');
  cpSync(join(REPO, 'templates/example-current'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const read = (): JsonObject => JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const project = read();
  const retainedDirection = structuredClone(obj(obj(project.current).direction));
  const advances = arr(project.advances).map(obj);
  const directionArrival = advances.findIndex(row => row.order === PROJECT_STAGE_ORDER && row.stage === 'direction');
  expect(directionArrival).toBeGreaterThanOrEqual(0);
  project.stage = 'direction';
  project.advances = advances.slice(0, directionArrival + 1);
  project.signoffs = arr(project.signoffs).filter(row => obj(row).stage !== 'direction-review');
  delete obj(project.current).direction;
  for (const step of arr(obj(project.plan).steps).map(obj).filter(step => step.phase === 'post')) {
    delete step.checkpoint;
    delete step.checkpoint_proposed;
    step.status = 'pending';
    delete step.status_history;
  }
  writeFileSync(file, JSON.stringify(project));
  const composition = () => arr(obj(read().plan).steps).map(obj).find(step => step.id === 'composition')!;
  const write = (args: string[], at: number) => {
    const result = runMainCapture(args, at);
    expect(result.code, result.stderr).toBe(0);
  };
  write(['plan', 'replace', 'composition', dir, '--by', 'agent', '--phase', 'post', '--order', '9',
    '--does', 'Prepare synthetic composition.', '--produces', 'Synthetic composition evidence.',
    '--rests-on', 'post_composition', '--bar', 'Retain the proposed synthetic result.'], CHAIN_NOW);
  expect(composition()).not.toHaveProperty('checkpoint');

  const words = join(dir, 'owner-words.txt');
  writeFileSync(words, 'The synthetic post plan is ready.');
  write(['signoff', 'post-interview', dir, '--by', 'owner', '--owner-chat', words,
    '--said-at', new Date(CHAIN_NOW).toISOString(), '--relayed-by', 'operator'], CHAIN_NOW + 1000);
  expect(composition()).not.toHaveProperty('checkpoint');
  write(['step-status', 'composition', 'in-progress', dir, '--by', 'agent'], CHAIN_NOW + 3000);

  const bytesBeforeCheckpoint = readFileSync(file);
  const refused = runMainCapture(['step-status', 'composition', 'at-checkpoint', dir, '--by', 'agent'], CHAIN_NOW + 4000);
  expect(refused).toMatchObject({ code: 1, stderr: expect.stringContaining('STEP_STATUS_TRANSITION') });
  expect(readFileSync(file)).toEqual(bytesBeforeCheckpoint);

  const beforeDirection = JSON.parse(runMainCapture(['next', dir, '--json'], CHAIN_NOW + 4500).stdout) as NextReport;
  expect(beforeDirection.moves.some(move => move.command === `rig-create step-status composition done ${dir} --by agent`)).toBe(false);

  const withOutputs = read();
  obj(withOutputs.current).direction = { ...retainedDirection, at: new Date(CHAIN_NOW + 4800).toISOString() };
  writeFileSync(file, `${JSON.stringify(withOutputs, null, 2)}\n`);

  const atDone = CHAIN_NOW + 5000;
  const doneResult = runMainCapture(['next', dir, '--json'], atDone);
  expect(doneResult.code, doneResult.stderr).toBe(0);
  const doneReport = JSON.parse(doneResult.stdout) as NextReport;
  expect(doneReport.refusals).toEqual([]);
  expect(doneReport.awaits, doneResult.stdout).not.toContain('signoffs[checkpoint=composition]');
  const doneCmd = doneReport.moves.find(move => move.field === 'plan.steps[composition].status')?.command;
  expect(doneCmd).toBe(`rig-create step-status composition done ${dir} --by agent`);
  write(printedArgs(doneCmd!).slice(1), atDone);
  expect(composition().status).toBe('done');
  expect(obj(arr(composition().status_history).at(-1))).not.toHaveProperty('signoff');
});

test('#490 agent guide remains below 10000 rendered bytes', () => {
  expect(Buffer.byteLength(renderAgentGuide())).toBeLessThan(10_000);
});

test('#1137 reserved post options require a concrete owner pick', () => {
  const dir = postInterviewPlan();
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  arr(obj(obj(project.interview).post).items).map(obj).find(item => item.id === 'camera_depth')!.guide = null;
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);

  const optionMove = nextProject(dir, CHAIN_NOW).moves.find(move => move.field === 'interview.post.items[camera_depth].guide')!;
  const optionArgv = preparePrintedOptions(dir, optionMove.command!, CHAIN_NOW);
  expect(runMainCapture(optionArgv, CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });
  const setBytes = readFileSync(join(dir, 'evidence/printed-options.json'));
  const before = readFileSync(file);
  const answer = [
    'interview-answer', 'camera_depth', dir, '--set', 'evidence/printed-options.json',
    '--sha256', sha256(setBytes), '--by', 'user', '--pick',
  ];
  const refusedAuto = runMainCapture([...answer, 'camera_depth=auto'], CHAIN_NOW);
  expect(refusedAuto.code).toBe(1);
  expect(refusedAuto.stderr).toContain('POST_OWNER_CHOICE_REQUIRED');
  expect(refusedAuto.stderr).toContain('option "auto"');
  expect(refusedAuto.stderr).not.toContain('register a set with interview-options');
  expect(readFileSync(file)).toEqual(before);
  expect(runMainCapture([...answer, 'camera_depth=keep'], CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });
});

test('#596 a sentence-format delegation without an adopted choice keeps the authored-record move', () => {
  const dir = postInterviewPlan();
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  arr(obj(obj(project.interview).post).items).map(obj).find(item => item.id === 'camera_depth')!.guide = {
    delegated: true, by: 'user', at: new Date(CHAIN_NOW).toISOString(), verbatim: 'You choose.',
    asks: [{ id: 'camera_depth', state: 'delegated' }],
  };
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);

  const move = nextProject(dir, CHAIN_NOW + 1000).moves.find(m => m.field === 'interview.post.items[camera_depth].guide');
  expect(move).toMatchObject({ role: 'human', command: null, awaits: 'interview.post.items[camera_depth].guide.agent_decision' });
});

test('#596 pending Other flags INTERVIEW_CHOICE_REQUIRED and offers the agent option-set redraft before stage signoff', () => {
  const dir = postInterviewPlan();
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  arr(obj(obj(project.interview).post).items).map(obj).find(item => item.id === 'post_timing')!.guide = null;
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);

  const optionMove = nextProject(dir, CHAIN_NOW).moves.find(move => move.field === 'interview.post.items[post_timing].guide')!;
  const optionArgv = preparePrintedOptions(dir, optionMove.command!, CHAIN_NOW);
  expect(runMainCapture(optionArgv, CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });
  const setBytes = readFileSync(join(dir, 'evidence/printed-options.json'));
  const otherWordsFile = join(dir, 'evidence/other-timing.txt');
  writeFileSync(otherWordsFile, 'Use a custom synthetic timing beat.\n');
  expect(runMainCapture([
    'interview-answer', 'post_timing', dir,
    '--set', 'evidence/printed-options.json',
    '--sha256', sha256(setBytes),
    '--by', 'user',
    '--pick', 'post_timing=other',
    '--other', `post_timing=${otherWordsFile}`,
  ], CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });

  const signRes = runMainCapture(['signoff', 'post-interview', dir, '--by', 'user', '--verbatim-file', join(dir, 'evidence/approval.txt')], CHAIN_NOW + 1000);
  expect(signRes.code).toBe(1);
  expect(signRes.stderr).toContain('INTERVIEW_CHOICE_REQUIRED');

  const report = nextProject(dir, CHAIN_NOW + 1000);
  expect(report.refusals.map(r => [r.code, r.field])).toEqual([
    ['INTERVIEW_CHOICE_REQUIRED', 'interview.post.items[post_timing].guide'],
  ]);
  expect(report.moves[0]).toMatchObject({
    role: 'agent',
    field: 'interview.post.items[post_timing].guide',
    awaits: 'interview.post.items[post_timing].guide',
    unanswered_by_record: 'interview.post.items[post_timing].guide',
  });
  expect(report.moves[0]!.command).toContain('rig-create interview-options post_timing ');
  expect(report.moves.some(move => move.command?.startsWith('rig-create signoff '))).toBe(false);
  expect(report.moves.find(move => move.field === 'signoffs')).toMatchObject({
    role: 'human',
    command: null,
    unanswered_by_record: 'interview.post.items[post_timing].guide',
  });
});

test('#596 numbered post with an open step stays read-only until there is a current record', () => {
  const dir = realpathSync(fixture(project => {
    project.stage = 'post';
    project.versions = arr(project.versions).filter(v => obj(v).kind === 'rig');
    delete project.direction_contract;
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('direction-review'));
    project.advances = arr(project.advances).filter(row => stageIndex(String(obj(row).stage)) <= stageIndex('post'));
    for (const step of arr(obj(project.plan).steps).map(obj).filter(s => s.phase === 'post')) {
      step.status = step.id === 'camera' ? 'in-progress' : 'pending';
      delete step.status_history;
    }
  }, 'example-numbered/example-project.json'));

  const beforeAdopt = nextProject(dir, CHAIN_NOW);
  expect(beforeAdopt.refusals).toEqual([]);
  expectNumberedPostReadOnly(beforeAdopt);
  const file = join(dir, 'project.json');
  const beforeContract = readFileSync(file);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(beforeContract.toString()), current: {} }));
  const currentBeforeContract = nextProject(dir, CHAIN_NOW);
  expect(currentBeforeContract.refusals).toEqual([]);
  expect(currentBeforeContract.awaits).not.toContain('direction_contract');
  expect(currentBeforeContract.moves.find(move => move.field === 'current.direction')).toMatchObject({
    role: 'agent', awaits: 'current.direction',
    command: `rig-create record direction ${dir} --from outputs/direction.next --direction specs/direction/direction.json`,
  });
  expect(currentBeforeContract.moves.some(move => move.command?.startsWith('rig-create direction --adopt '))).toBe(false);
  expect(currentBeforeContract.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(false);
  writeFileSync(file, beforeContract);
  expect(runMainCapture(['direction', '--adopt', dir], CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });

  const afterAdopt = nextProject(dir, CHAIN_NOW);
  expect(afterAdopt.refusals).toEqual([]);
  expectNumberedPostReadOnly(afterAdopt);

  const current = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  current.current = {};
  writeFileSync(file, JSON.stringify(current));
  const withCurrent = nextProject(dir, CHAIN_NOW);
  expect(withCurrent.refusals).toEqual([]);
  expect(withCurrent.moves.find(move => move.field === 'current.direction')?.command).toBe(
    `rig-create record direction ${dir} --from outputs/direction.next --direction specs/direction/direction.json`,
  );
  expect(withCurrent.moves.some(move => move.command?.startsWith('rig-create direction write 3 '))).toBe(false);
  expect(withCurrent.moves.filter(move => move.field.startsWith('plan.steps[')))
    .toEqual(afterAdopt.moves.filter(move => move.field.startsWith('plan.steps[')));
});
