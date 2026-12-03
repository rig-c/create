import { expect, test } from 'bun:test';
import { cpSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject, collectItems } from '../src/check.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { sha256 } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { nextProject } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, copyLegacyCurrentExample, obj } from './fixtures.ts';
import { ownerChatArgs, tempDir } from './helpers.ts';

function motionProject() {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const recordPath = join(dir, 'project.json');
  const read = (): JsonObject => JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  const project = read();
  const advances = arr(project.advances).map(obj);
  const now = Date.parse(String(advances.at(-1)!.at)) + 120_000;
  const motionArrival = advances.findIndex(move => move.order === PROJECT_STAGE_ORDER && move.stage === 'motion');
  expect(motionArrival).toBeGreaterThanOrEqual(0);
  project.stage = 'motion';
  project.advances = advances.slice(0, motionArrival + 1);
  project.signoffs = arr(project.signoffs).filter(signature =>
    !['rig-review', 'post-interview', 'direction-review'].includes(String(obj(signature).stage)));
  delete obj(project.current).motion;
  delete obj(project.current).direction;
  const interview = obj(project.interview);
  interview.step_plans = arr(interview.step_plans).filter(plan => obj(plan).step !== 'direction');
  const post = obj(interview.post);
  const composition = arr(post.items).map(obj).find(item => item.id === 'post_composition')!;
  const retired = ['camera_depth', 'post_timing'].map(id => ({ id, guide: null }));
  post.items = [{ ...composition, guide: null }, ...retired];
  obj(project.plan).steps = arr(obj(project.plan).steps).filter(step => obj(step).phase === 'rig');
  writeFileSync(recordPath, JSON.stringify(project));
  return { dir, now, read };
}

test('#1305 a retained three-answer current project checks and stays accepted', () => {
  const dir = join(tempDir(), 'project');
  copyLegacyCurrentExample(dir);
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const now = Date.parse(String(obj(arr(project.advances).at(-1)).at)) + 1000;
  expect(collectItems(project, { collection: null }).filter(item => item.kind === 'post' && item.state.state === 'user')
    .map(item => item.id)).toEqual(['camera_depth', 'post_timing', 'post_composition']);
  expect(checkProject(dir, undefined, { now, readOnly: true })).toMatchObject({
    ok: true, stage: 'accepted', refusals: [],
    warnings: [
      { code: 'AGENT_GUIDE_STALE', path: 'AGENTS.md' },
      { code: 'QUESTION_SET_STALE', path: 'interview.question_set' },
    ],
  });
  expect(nextProject(dir, now)).toMatchObject({
    accepted: true, awaits: [], moves: [{ field: 'current.rig' }], refusals: [],
  });
});

test('#1305 the rig publication move tells the agent to share the link once before advancing to direction', () => {
  const { dir, now } = motionProject();
  const before = nextProject(dir, now);
  expect(before.stage).toBe('motion');
  expect(before.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(false);

  renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now + 1).exit).toBe(0);
  const report = nextProject(dir, now + 2);
  const opens = report.moves.filter(move => move.command?.includes('--current rig'));
  expect(opens).toHaveLength(1);
  expect(opens[0]?.act).toContain('Check the owner chat for this rig’s link and send it once');
  expect(report.awaits).toEqual(['project.stage']);
  const advance = report.moves.findIndex(move => move.command?.startsWith('rig-create advance direction '));
  expect(advance).toBeGreaterThan(report.moves.indexOf(opens[0]!));

  expect(advanceCommand(['direction', dir], now + 2).exit).toBe(0);
  const after = nextProject(dir, now + 3);
  expect(after.stage).toBe('direction');
  expect(after.moves.some(move => move.command?.includes('--current rig'))).toBe(false);
  expect(after.awaits).not.toContain('current.rig');
});

test('#1305 records motion before entering direction, then offers one composition choice and preserves the chat pick binding', () => {
  const { dir, now, read } = motionProject();
  const before = nextProject(dir, now);
  expect(before.moves.find(move => move.field === 'current.motion')?.command).toContain('rigc render');
  expect(before.moves.some(move => move.command?.startsWith('rig-create plan propose direction '))).toBe(false);
  expect(before.moves.some(move => move.command?.startsWith('rig-create interview-options '))).toBe(false);
  expect(before.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(false);
  const recordPath = join(dir, 'project.json');
  const beforeAdvance = readFileSync(recordPath);
  expect(() => advanceCommand(['direction', dir], now)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(readFileSync(recordPath)).toEqual(beforeAdvance);

  renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
  expect(nextProject(dir, now + 1).moves.find(move => move.field === 'current.motion')?.command).toStartWith('rig-create record motion ');
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now + 1).exit).toBe(0);

  const motionRecorded = nextProject(dir, now + 2);
  expect(motionRecorded.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(true);
  expect(motionRecorded.moves.some(move => move.command?.startsWith('rig-create interview-options '))).toBe(false);
  expect(advanceCommand(['direction', dir], now + 2).exit).toBe(0);
  const entered = nextProject(dir, now + 3);
  expect(entered.stage).toBe('direction');
  expect(entered.moves.some(move => move.command?.startsWith('rig-create plan propose direction '))).toBe(true);
  const plan = 'plans/direction.md';
  writeFileSync(join(dir, plan), 'Keep the painted framing and use the idle loop.\n');
  expect(planCommand(['propose', 'direction', dir, '--file', plan, '--by', 'agent'], now + 3).exit).toBe(0);

  const ready = nextProject(dir, now + 4);
  const registrations = ready.moves.filter(move => move.command?.startsWith('rig-create interview-options '));
  expect(registrations.map(move => move.command!.split(' ')[2])).toEqual(['post_composition']);
  expect(ready.moves.some(move => move.field === 'stage')).toBe(false);

  const path = 'evidence/interview/post_composition.json';
  const set = JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  set.drafted_at = new Date(now + 4).toISOString();
  set.context = optionContext(read(), 'post-interview', now + 4, dir);
  const bytes = JSON.stringify(set);
  writeFileSync(join(dir, path), bytes);
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', path], now + 4))).toEqual({ path, sha256: sha256(bytes) });
  expect(readFileSync(join(dir, path), 'utf8')).toBe(bytes);

  const pending = nextProject(dir, now + 5);
  const preview = pending.moves.findIndex(move => move.command?.startsWith('rig-create candidate open '));
  const chat = pending.moves.findIndex(move => move.role === 'human' && move.act.includes('ask the owner in chat'));
  expect(preview).toBeGreaterThanOrEqual(0);
  expect(chat).toBeGreaterThan(preview);
  expect(pending.moves[chat]?.act).toContain('Fixed camera · 4 s');
  const answer = pending.moves.find(move => move.command?.startsWith('rig-create interview-answer post_composition '));
  expect(answer?.command).toContain('--sha256 ' + sha256(bytes));
  expect(answer?.command).toContain('--owner-chat');
  expect(pending.moves.some(move => /(?:camera_depth|post_timing)/.test(move.command ?? ''))).toBe(false);

  const words = join(dir, 'owner.txt');
  writeFileSync(words, 'Keep the painted framing and use the idle loop.\n');
  const picked = obj(JSON.parse(interviewAnswerCommand(
    ['post_composition', dir, '--set', path, '--sha256', sha256(bytes), '--pick', 'post_composition=keep',
      '--by', 'owner', ...ownerChatArgs(words, new Date(now + 5).toISOString())], now + 5)));

  const workRows = (at: number) => nextProject(dir, at).moves
    .filter(move => move.command?.startsWith('rig-create plan add '));
  const works = workRows(now + 6);
  const [work] = works;
  expect(works).toHaveLength(1);
  expect(work?.command).toStartWith('rig-create plan add composition ');
  expect(work?.command).toContain('--rests-on post_composition');

  const beforeScene = nextProject(dir, now + 7);
  expect(beforeScene.stage).toBe('direction');
  expect(beforeScene.moves.some(move => move.field === 'stage')).toBe(false);
  expect(workRows(now + 7)).toEqual([expect.objectContaining({ command: work?.command })]);
  expect(beforeScene.moves.some(move => move.command?.startsWith('rig-create direction write '))).toBe(false);

  expect(sceneCommand(['write', dir, '--compose-scene', 'specs/direction/compose-scene.json'], now + 7).exit).toBe(0);
  const intent = 'specs/direction/intent.json';
  const { take } = obj(JSON.parse(readFileSync(join(dir, intent), 'utf8')));
  writeFileSync(join(dir, intent), JSON.stringify({ take,
    citations: { composition: { guide: 'post_composition', asks: ['post_composition'], quote: picked.verbatim } } }));
  const beforeWrite = readFileSync(join(dir, 'project.json'));
  expect(() => directionCommand(['write', dir, '--file', intent], now + 8)).toThrow(expect.objectContaining({
    code: 'DIRECTION_CITATION', message: expect.stringContaining('plan.steps[composition]'),
  }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(beforeWrite);

  expect(planCommand(['add', 'composition', dir, '--by', 'agent', '--phase', 'post', '--order', '20',
    '--does', 'Compose the selected view.', '--produces', 'A looping take.', '--rests-on', 'post_composition',
    '--bar', 'Use the selected framing and recorded rig idle.'], now + 8).exit).toBe(0);
  expect(directionCommand(['write', dir, '--file', intent], now + 9).exit).toBe(0);
}, 10_000);
