import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, cpSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stageIndex } from '../src/stages.ts';
import { nextProject } from '../src/next.ts';
import { testClock } from './clock.ts';
import { arr, fixture, obj, retainSignoffs } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { seedRetainedScene } from './numbered-seed.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import type { JsonObject } from '../src/templates.ts';
import { CHAIN_DIR, CHECKPOINTS_DIR, CHAIN_NOW, sha256, runMainCapture, printedArgs, expectNumberedPostReadOnly, postInterviewPlan } from './next-test-helpers.ts';

afterEach(() => testClock.reset());

test.each([{ foreground: false, custom: false }, { foreground: true, custom: false }, { foreground: false, custom: true }, { foreground: true, custom: true }])('#502 retained numbered scene form writes exact roles and rects %j', ({ foreground, custom }) => {
  const dir = join(tempDir(), "synthetic scene's folder");
  cpSync(join(CHECKPOINTS_DIR, '4-direction-post'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const background = 'inputs/background.png';
  cpSync(join(CHAIN_DIR, background), join(dir, background));
  expect(runMainCapture(['input', 'add', background, dir, '--origin', 'synthetic plate'], CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });
  if (foreground) {
    writeFileSync(join(dir, 'inputs/foreground.png'), Buffer.concat([readFileSync(join(dir, background)), Buffer.from('\n')]));
    expect(runMainCapture(['input', 'add', 'inputs/foreground.png', dir, '--origin', 'synthetic foreground'], CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });
  }
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const answer = obj(arr(obj(obj(project.interview).post).items).map(obj).find(item => item.id === 'post_composition')!.guide);
  const binding = obj(obj(answer.choice).set);
  const set = JSON.parse(readFileSync(join(dir, String(binding.path)), 'utf8')) as JsonObject;
  const scene = obj(obj(answer.value).scene);
  const backgroundRect = custom ? { x: -48, y: 10, width: 96, height: 96 } : obj(scene.background).rect!;
  obj(scene.background).rect = backgroundRect;
  if (foreground) scene.foreground = { path: 'inputs/foreground.png', rect: custom ? { x: -40, y: 12, width: 80, height: 80 } : backgroundRect };
  const option = arr(obj(arr(set.asks)[0]).options).map(obj).find(option => option.id === 'keep')!;
  option.fragment = answer.value!;
  const bytes = JSON.stringify(set);
  writeFileSync(join(dir, String(binding.path)), bytes);
  binding.sha256 = sha256(bytes);
  // Bind synthetic setup edits before measuring next or executing any printed writer.
  for (const signature of arr(project.signoffs).map(obj)) {
    const hashes = selectAnswerHashes(dir, project, signature);
    if (hashes) signature.answer_hashes = hashes;
  }
  writeFileSync(file, JSON.stringify(project));
  const citation = { guide: 'post_composition', asks: ['post_composition'], quote: answer.verbatim };
  writeFileSync(join(dir, 'evidence/printed-scene-citations.json'), JSON.stringify({ background: citation, ...(foreground ? { foreground: citation } : {}) }));
  const beforePlan = structuredClone(project.plan);
  const report = nextProject(dir, CHAIN_NOW);
  expect(report.refusals).toEqual([]);
  expectNumberedPostReadOnly(report);
  const sceneArgs = ['write', dir, '--rig', '1', '--background', background,
    '--citations-file', 'evidence/printed-scene-citations.json'];
  if (foreground) sceneArgs.push('--foreground', 'inputs/foreground.png');
  if (custom) sceneArgs.push('--background-rect', '-48,10,96,96');
  if (custom && foreground) sceneArgs.push('--foreground-rect', '-40,12,80,80');
  expect(seedRetainedScene(sceneArgs, CHAIN_NOW).exit).toBe(0);
  const after = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  expect(after.plan).toEqual(beforePlan);
  const doc = JSON.parse(readFileSync(join(dir, String(obj(arr(after.scenes).at(-1)).path)), 'utf8')) as JsonObject;
  expect(arr(doc.plates).map(row => obj(row).role)).toEqual(foreground ? ['background', 'foreground'] : ['background']);
  expect(obj(arr(doc.plates)[0]).rect).toEqual(backgroundRect);
});

function followupReceipt(row: object): void {
  if (process.env.NEXT_FOLLOWUP_RECEIPT) appendFileSync(process.env.NEXT_FOLLOWUP_RECEIPT, JSON.stringify(row) + '\n');
}

test('#502 followup composition order follows existing camera 7 timing 8 and unrelated 9', () => {
  const dir = postInterviewPlan();
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const steps = arr(obj(project.plan).steps).map(obj);
  const composition = steps.find(step => step.id === 'composition')!;
  composition.id = 'finishing'; composition.order = 9; composition.rests_on = ['camera_depth'];
  expect(steps.find(step => step.id === 'camera')!.order).toBe(7);
  expect(steps.find(step => step.id === 'timing')!.order).toBe(8);
  writeFileSync(file, JSON.stringify(project));
  const before = readFileSync(file);
  const report = nextProject(dir, CHAIN_NOW);
  expect(report.refusals).toEqual([]);
  const adds = report.moves.filter(move => move.command?.startsWith('rig-create plan add '));
  expect(adds).toHaveLength(1);
  const move = adds[0]!;
  expect(move.command).toStartWith('rig-create plan add composition ');
  expect(move.command).toContain('--order 10');
  const existingOrders = steps.map(step => Number(step.order));
  for (const add of adds) {
    const args = printedArgs(add.command!);
    expect(existingOrders).not.toContain(Number(args[args.indexOf('--order') + 1]));
  }
  expect(readFileSync(file)).toEqual(before);
  const argv = printedArgs(move.command!).slice(1).map(arg => arg === '<work>' ? 'Write the approved scene composition'
    : arg === '<result>' ? 'A cited composition scene' : arg === '<acceptance bar>' ? 'Scene roles and placements match the approved choice' : arg);
  const result = runMainCapture(argv, CHAIN_NOW);
  expect(result).toMatchObject({ code: 0, stderr: '' });
  const recorded = arr(obj(JSON.parse(readFileSync(file, 'utf8')).plan).steps).map(obj);
  expect(recorded.find(step => step.id === 'composition')).toMatchObject({ order: 10, phase: 'post', rests_on: ['post_composition'] });
  expect(recorded.filter(step => step.id !== 'composition').map(step => step.order)).toEqual(steps.map(step => step.order));
  followupReceipt({ kind: 'order-measurement', command: move.command, argv: ['rig-create', ...argv], exit: result.code,
    existing_orders: existingOrders, printed_order: 10, recorded_order: recorded.find(step => step.id === 'composition')!.order });
});

test.each([
  { missing: ['composition'], reason: 'plan.steps has no composition post step' },
  { missing: ['composition', 'camera'], reason: 'plan.steps has no camera, composition post steps' },
  { missing: ['camera', 'timing', 'composition'], reason: 'plan.steps has no post steps' },
])('#502 followup post signoff names the missing plan steps %j', ({ missing, reason }) => {
  const dir = postInterviewPlan();
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  obj(project.plan).steps = arr(obj(project.plan).steps).filter(step => !missing.some(id => id === obj(step).id));
  writeFileSync(file, JSON.stringify(project));
  const before = readFileSync(file);
  const report = nextProject(dir, CHAIN_NOW);
  expect(report.refusals).toEqual([]);
  const signoff = report.moves.find(move => move.field === 'signoffs' && move.awaits === 'signoffs[stage=post-interview]')!;
  expect(signoff).not.toHaveProperty('review_act');
  expect(signoff).toMatchObject({ role: 'human', command: null, unanswered_by_record: 'plan.steps',
    act: `numbered stage post-interview signs only on Create 1.27.x (unanswered by record: ${reason} in project.json); use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)` });
  expect(readFileSync(file)).toEqual(before);
  followupReceipt({ kind: 'post-reason', missing, act: signoff.act });
});

test.each([
  { missing: ['motion'], reason: 'plan.steps has no motion rig step approved at rigging-interview' },
  { missing: ['motion', 'bones'], reason: 'plan.steps has no bones, motion rig steps approved at rigging-interview' },
  { missing: ['bones', 'meshes', 'constraints', 'motion'], reason: 'plan.steps has no rig steps approved at rigging-interview' },
])('#502 followup rig signoff names the missing plan steps %j', ({ missing, reason }) => {
  const dir = realpathSync(fixture(project => {
    project.stage = 'rigging-interview'; project.versions = []; project.scenes = [];
    delete project.direction_contract;
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('rigging-interview'));
    project.advances = arr(project.advances).filter(row => stageIndex(String(obj(row).stage)) <= stageIndex('rigging-interview'));
    for (const item of arr(obj(obj(project.interview).post).items).map(obj)) item.guide = null;
    obj(project.plan).steps = arr(obj(project.plan).steps).filter(step => obj(step).phase !== 'post' && !missing.some(id => id === obj(step).id));
    for (const step of arr(obj(project.plan).steps).map(obj).filter(step => !['seethrough', 'assemble'].includes(String(step.id)))) {
      step.status = 'pending'; delete step.status_history;
    }
  }, 'example-numbered/example-project.json'));
  const before = readFileSync(join(dir, 'project.json'));
  const report = nextProject(dir, CHAIN_NOW);
  expect(report.refusals).toEqual([]);
  const signoff = report.moves.find(move => move.field === 'signoffs' && move.awaits === 'signoffs[stage=rigging-interview]')!;
  expect(signoff).not.toHaveProperty('review_act');
  expect(signoff).toMatchObject({ role: 'human', command: null, unanswered_by_record: 'plan.steps',
    act: `numbered stage rigging-interview signs only on Create 1.27.x (unanswered by record: ${reason}); use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)` });
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  followupReceipt({ kind: 'rig-reason', missing, act: signoff.act });
});

test('owner chat is offered beside Review for pending interview picks, including shared images',()=>{
  const dir=join(tempDir(),'chat-options');cpSync(CHAIN_DIR,dir,{recursive:true});
  const file=join(dir,'project.json');
  cpSync(join(CHECKPOINTS_DIR,'0a-interview-options/project.json'),file);
  const result=nextProject(dir,CHAIN_NOW);
  const chats=result.moves.filter(move=>move.command?.includes('--owner-chat'));
  expect(chats.length).toBeGreaterThan(0);
  expect(chats.every(move=>move.role==='human')).toBe(true);
  expect(chats.some(move=>move.command?.includes('interview-answer') && move.command.includes('--set') && move.command.includes('--sha256') && move.command.includes('--pick'))).toBe(true);
  expect(result.moves.some(move=>move.command?.includes('job open'))).toBe(true);
});
