import { expect, test } from 'bun:test';
import { cpSync, existsSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { candidateBatchPaths, candidateOptionPaths, CANDIDATE_STORAGE_PATH } from '../src/candidate-storage.ts';
import { checkProject, collectItems } from '../src/check.ts';
import { interviewAnswerCommand, interviewDecisionCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { currentRigPhysicsConstraintCount, sha256 } from '../src/current.ts';
import { currentCompositionChoice } from '../src/direction-compose.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { inputCommand } from '../src/inputs.ts';
import { SOURCE_CONDITION_FLAG } from '../src/job-writer.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { planCommand } from '../src/plan-writers.ts';
import { derivedCommand } from '../src/prepared-inputs.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { resolveAnswerValue } from '../src/scene-authority.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { shellWord } from '../src/shell-word.ts';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import { stepStatusEntry } from '../src/stage-progress.ts';
import type { JsonObject } from '../src/templates.ts';
import { CANDIDATE_NOW, CANDIDATE_QUESTION } from './candidate-fixture.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { arr, copyLegacyCurrentExample, obj, step } from './fixtures.ts';
import { ownerChatArgs, run, tempDir } from './helpers.ts';

const COMPOSITION_ANSWER = 'interview.post.items[post_composition].guide';
const PICK_CHRONOLOGY = 'POST_COMPOSITION_PICK_CHRONOLOGY';
const iso = (at: number): string => new Date(at).toISOString();

function compositionItem(project: JsonObject): JsonObject {
  return arr(obj(obj(project.interview).post).items).map(obj).find(item => item.id === 'post_composition')!;
}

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
  const rigSteps = arr(obj(project.plan).steps).map(obj).filter(step => step.phase === 'rig');
  obj(project.plan).steps = rigSteps;
  // Rewind to the in-progress motion step before its render was recorded.
  const motion = rigSteps.find(step => step.id === 'motion')!;
  if (motion.status_history !== undefined) {
    const history = arr(motion.status_history);
    expect(history.at(-1)).toMatchObject({ from_status: 'in-progress', status: 'done' });
    motion.status_history = history.slice(0, -1);
  }
  if (motion.status_history === undefined) {
    // Exercise the retained explicit completion gate on the otherwise compact fixture.
    Object.assign(motion, { does: 'Render the motion.', produces: 'Verified motion frames.', status: 'pending' });
    motion.status_history = [stepStatusEntry(motion, 'in-progress', 'agent', now - 1)];
  }
  motion.status = 'in-progress';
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
      { code: 'PLANNED_SEETHROUGH_LAYERS_MISSING', path: 'plan.steps[seethrough]' },
      { code: 'PLANNED_RIG_PHYSICS_UNDECLARED', path: 'plan.steps[constraints].physics_required' },
      { code: 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', path: 'current.direction' },
      { code: PICK_CHRONOLOGY, path: `${COMPOSITION_ANSWER}.choice.registered_at` },
      { code: 'DIRECTION_MOTION_SEAMS_MISSING', path: 'current.direction.motion_seams' },
    ],
  });
  expect(nextProject(dir, now)).toMatchObject({
    accepted: true, awaits: [], moves: [{ field: 'current.rig' }], refusals: [],
  });
});

test('#1514 keys retained chronology findings on registration evidence', () => {
  const dir = join(tempDir(), 'project');
  copyLegacyCurrentExample(dir);
  const project = obj(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')));
  const original = obj(compositionItem(project).guide);
  const set = obj(JSON.parse(readFileSync(join(dir, String(obj(obj(original.choice).set).path)), 'utf8')));
  const cutoff = Date.parse('2026-12-04T12:00:00Z');
  const finding = { code: PICK_CHRONOLOGY, path: `${COMPOSITION_ANSWER}.said_at` };
  const stampFinding = { code: PICK_CHRONOLOGY, path: `${COMPOSITION_ANSWER}.choice.registered_at` };
  const historyStampFinding = { code: PICK_CHRONOLOGY, path: `${COMPOSITION_ANSWER}.history[0].choice.registered_at` };
  const chronologyWarnings = ({ warnings }: ReturnType<typeof checkProject>) => warnings
    .filter(({ code }) => code === PICK_CHRONOLOGY)
    .map(({ code, path }) => ({ code, path }));

  const replay = (at: number, registration?: string, earlyWords = true) => {
    const candidate = structuredClone(project);
    const item = compositionItem(candidate);
    // Keep the original pick available at the time of the recorded direction output.
    item.history = [original];
    const answer = obj(item.guide);
    answer.at = iso(at);
    expect(obj(answer.choice)).not.toHaveProperty('registered_at');
    if (registration !== undefined) {
      obj(answer.choice).registered_at = registration;
      answer.owner_words = answer.verbatim!;
    }
    if (earlyWords) {
      answer.said_at = set.drafted_at!;
      const background = arr(candidate.inputs).map(obj).find(input => input.path === 'inputs/background.png')!;
      background.at = iso(Date.parse(String(set.drafted_at)) + 1);
    }
    return checkProject(dir, candidate, { now: cutoff + 1, readOnly: true });
  };

  const unstampedLegacy = replay(cutoff - 1, undefined, false);
  expect(unstampedLegacy).toMatchObject({ ok: true, refusals: [] });
  expect(chronologyWarnings(unstampedLegacy)).toEqual([historyStampFinding, stampFinding]);

  const legacy = replay(cutoff - 1);
  expect(legacy).toMatchObject({ ok: true, refusals: [] });
  expect(chronologyWarnings(legacy)).toEqual([historyStampFinding, finding]);
  const current = replay(cutoff);
  expect(current).toMatchObject({ ok: true, refusals: [] });
  expect(chronologyWarnings(current)).toEqual([historyStampFinding, finding]);

  // Relays on an earlier writer's set warn even after the former cutoff.
  for (const at of [cutoff, cutoff + 60_000]) {
    const earlierWriter = replay(at, undefined, false);
    expect(earlierWriter).toMatchObject({ ok: true, refusals: [] });
    expect(chronologyWarnings(earlierWriter)).toEqual([historyStampFinding, stampFinding]);
  }
  const stampedInvalid = replay(cutoff - 1, 'invalid', false);
  expect(stampedInvalid.ok).toBe(false);
  expect(stampedInvalid.refusals.filter(({ code }) => code === PICK_CHRONOLOGY))
    .toEqual([expect.objectContaining(stampFinding)]);
  expect(chronologyWarnings(stampedInvalid)).toEqual([historyStampFinding]);
});

test('#1305 the rig publication move tells the agent to share the link once before advancing to direction', () => {
  const { dir, now } = motionProject();
  const before = nextProject(dir, now);
  expect(before.stage).toBe('motion');
  expect(before.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(false);

  renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now + 1).exit).toBe(0);
  expect(stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now + 2).exit).toBe(0);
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

test('#1305 advance requires a published motion output without a planned motion step', () => {
  const { dir, now, read } = motionProject();
  expect(planCommand(['remove', 'motion', dir, '--by', 'agent'], now).exit).toBe(0);
  expect(arr(obj(read().plan).steps).map(obj).some(step => step.id === 'motion')).toBe(false);
  const recordPath = join(dir, 'project.json');
  const beforeAdvance = readFileSync(recordPath);
  expect(() => advanceCommand(['direction', dir], now + 1)).toThrow(expect.objectContaining({
    code: 'JOB_PUBLICATION_INVALID', message: expect.stringContaining('current.motion:'),
  }));
  expect(readFileSync(recordPath)).toEqual(beforeAdvance);

  renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now + 2).exit).toBe(0);
  expect(advanceCommand(['direction', dir], now + 3).exit).toBe(0);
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
  expect(() => advanceCommand(['direction', dir], now)).toThrow(expect.objectContaining({
    code: 'PLANNED_STEP_INCOMPLETE', message: expect.stringContaining('plan.steps[motion].status'),
  }));
  expect(readFileSync(recordPath)).toEqual(beforeAdvance);
  expect(() => stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now)).toThrow(expect.objectContaining({
    code: 'PLANNED_MOTION_RENDER_MISSING', message: expect.stringContaining('plan.steps[motion]'),
  }));
  expect(readFileSync(recordPath)).toEqual(beforeAdvance);

  renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
  expect(nextProject(dir, now + 1).moves.find(move => move.field === 'current.motion')?.command).toStartWith('rig-create record motion ');
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now + 1).exit).toBe(0);
  expect(stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now + 2).exit).toBe(0);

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
  expect(registrations[0]?.act).toBe("draft an option-set file for post_composition, then register it for the owner's pick in chat"
    + '. Set fragment.compose.character.offset to [x, y] in pixels from the top-left of the output canvas sized by fragment.compose.canvas, placing the character rig stage’s top-left there (x right, y down).'
    + ' Keep the bounds of the assembled part boxes inside the canvas unless the owner requested otherwise.'
    + ' Keep fragment.compose.character.scale at 1 because compose may refuse other scales, and if the owner asks to resize the character in frame, explain that this release has no supported resize and offer an offset adjustment.');
  expect(ready.moves.some(move => move.field === 'stage')).toBe(false);

  const draftText = nextCommand([dir], now + 4).stdout;
  expect(draftText).toContain(`rig-create next ${dir} --json`);
  expect(draftText).not.toContain(JSON.stringify(ready.post_option_context));
  const draftJson = JSON.parse(nextCommand([dir, '--json'], now + 4).stdout) as NextReport;
  expect(draftJson.post_option_context).toEqual(optionContext(read(), 'post-interview', now + 4, dir));

  const path = 'evidence/interview/post_composition.json';
  const set = JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  set.drafted_at = iso(now + 3);
  set.context = optionContext(read(), 'post-interview', now + 4, dir);

  const red = structuredClone(set);
  red.id = 'pending-off-canvas';
  const low = arr(obj(arr(red.asks)[0]).options).map(obj).find(option => option.id === 'alternative')!;
  obj(obj(low.fragment).compose).character = { scale: 1, offset: [8, 320] };
  const redPath = 'evidence/interview/pending-off-canvas.json';
  writeFileSync(join(dir, redPath), JSON.stringify(red));
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', redPath], now + 3))).toMatchObject({ path: redPath });
  const beforeRedNext = readFileSync(recordPath);
  const redNext = JSON.parse(nextCommand([dir, '--json'], now + 4).stdout) as NextReport;
  expect(redNext.refusals).toEqual([]);
  const redraft = redNext.moves.find(move => move.field === COMPOSITION_ANSWER);
  expect(redraft).toMatchObject({ role: 'agent', command: registrations[0]?.command, awaits: COMPOSITION_ANSWER });
  expect(redraft?.act).toContain(`option "alternative" in ${redPath}`);
  expect(redraft?.act).toContain('clip: "empty"');
  expect(redraft?.act).toContain('keeps the bounds of the assembled part boxes in frame');
  expect(redNext.moves.some(move => move.field === 'interview.post.items[post_composition].pending_options')).toBe(false);
  const redText = nextCommand([dir], now + 4).stdout;
  expect(redText).toContain(redraft!.act);
  expect(redText).not.toContain('candidate open');
  expect(redText).not.toContain('ask the owner in chat');
  expect(compositionItem(read()).guide).toBeNull();
  expect(readFileSync(recordPath)).toEqual(beforeRedNext);
  expect(existsSync(join(dir, CANDIDATE_STORAGE_PATH))).toBe(false);

  const keep = arr(obj(arr(set.asks)[0]).options).map(obj).find(option => option.id === 'keep')!;
  const placement = { scale: 0.75, offset: [8, 12] };
  obj(obj(keep.fragment).compose).character = placement;
  const bytes = JSON.stringify(set);
  writeFileSync(join(dir, path), bytes);
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', path], now + 4))).toEqual({ path, sha256: sha256(bytes) });
  expect(readFileSync(join(dir, path), 'utf8')).toBe(bytes);
  expect(compositionItem(read()).pending_options_registered_at).toBe(iso(now + 4));

  const pending = nextProject(dir, now + 5);
  expect(nextCommand([dir], now + 5).stdout).not.toContain('post_option_context');
  const preview = pending.moves.findIndex(move => move.command?.startsWith('rig-create candidate open '));
  const chat = pending.moves.findIndex(move => move.role === 'human' && move.act.includes('ask the owner in chat'));
  expect(preview).toBeGreaterThanOrEqual(0);
  expect(chat).toBeGreaterThan(preview);
  expect(pending.moves[chat]?.act).toContain('Fixed camera · 4 s');
  expect(pending.moves[chat]?.act).not.toContain('auto —');
  expect(pending.moves[chat]?.act).not.toContain('Ask the agent to decide.');
  const answer = pending.moves.find(move => move.command?.startsWith('rig-create interview-answer post_composition '));
  expect(answer?.command).toContain('--sha256 ' + sha256(bytes));
  expect(answer?.command).toContain('--owner-chat');
  expect(pending.moves.some(move => /(?:camera_depth|post_timing)/.test(move.command ?? ''))).toBe(false);

  const words = join(dir, 'owner.txt');
  const ownerWords = 'Keep the painted framing and use the idle loop.\n';
  writeFileSync(words, ownerWords);
  const pick = ['post_composition', dir, '--set', path, '--sha256', sha256(bytes),
    '--pick', 'post_composition=keep', '--by', 'owner'];
  const beforePick = readFileSync(recordPath);
  expect(() => interviewAnswerCommand([...pick, ...ownerChatArgs(words, iso(now + 2))], now + 5))
    .toThrow(expect.objectContaining({ code: 'INTERVIEW_PICK_PREDATES_OPTIONS' }));
  expect(readFileSync(recordPath)).toEqual(beforePick);
  expect(() => interviewAnswerCommand([...pick, ...ownerChatArgs(words, iso(now + 3))], now + 5))
    .toThrow(expect.objectContaining({ code: PICK_CHRONOLOGY, message: expect.stringContaining(`${COMPOSITION_ANSWER}.said_at:`) }));
  expect(readFileSync(recordPath)).toEqual(beforePick);
  const picked = obj(JSON.parse(interviewAnswerCommand([...pick, ...ownerChatArgs(words, iso(now + 5))], now + 5)));
  expect(picked).toMatchObject({
    by: 'owner', relayed_by: 'synthetic-relay', source: OWNER_CHAT_SOURCE,
    owner_words: ownerWords, verbatim: ownerWords, said_at: iso(now + 5), delegated: false,
    choice: { registered_at: iso(now + 4) },
  });
  expect('owner_delegated' in picked).toBe(false);
  expect(obj(picked.choice)).not.toHaveProperty('delegation_reason');
  expect(obj(picked.choice).picks).toEqual([{
    ask: 'post_composition', option_id: 'keep',
    shown: { label: 'Keep the proposed post_composition', effect: 'Use the proposed value.' },
  }]);
  expect(compositionItem(read())).not.toHaveProperty('pending_options_registered_at');
  expect(compositionItem(read()).guide).toEqual(picked);

  const workRows = (at: number) => nextProject(dir, at).moves
    .filter(move => move.command?.startsWith('rig-create plan add '));
  const works = workRows(now + 6);
  const [work] = works;
  expect(works).toHaveLength(1);
  const addComposition = ['add', 'composition', dir, '--by', 'agent'];
  expect(work?.command).toBe(`rig-create plan ${addComposition.map(shellWord).join(' ')}`);

  const beforeScene = nextProject(dir, now + 7);
  expect(beforeScene.stage).toBe('direction');
  expect(beforeScene.moves.some(move => move.field === 'stage')).toBe(false);
  expect(workRows(now + 7)).toEqual([expect.objectContaining({ command: work?.command })]);
  expect(beforeScene.moves.some(move => move.command?.startsWith('rig-create direction write '))).toBe(false);

  const manualScene = 'specs/direction/compose-scene.json';
  const scene = obj(JSON.parse(readFileSync(join(dir, manualScene), 'utf8')));
  Object.assign(obj(arr(scene.characters)[0]), placement);
  writeFileSync(join(dir, manualScene), JSON.stringify(scene));
  expect(sceneCommand(['write', dir, '--compose-scene', manualScene], now + 7).exit).toBe(0);
  const intent = 'specs/direction/intent.json';
  const { take } = obj(JSON.parse(readFileSync(join(dir, intent), 'utf8')));
  writeFileSync(join(dir, intent), JSON.stringify({ take,
    citations: { composition: { guide: 'post_composition', asks: ['post_composition'], quote: picked.verbatim } } }));
  const beforeWrite = readFileSync(join(dir, 'project.json'));
  expect(() => directionCommand(['write', dir, '--file', intent], now + 8)).toThrow(expect.objectContaining({
    code: 'DIRECTION_CITATION', message: expect.stringContaining('plan.steps[composition]'),
  }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(beforeWrite);

  expect(planCommand(addComposition, now + 8).exit).toBe(0);
  expect(step(read(), 'composition')).toMatchObject({ phase: 'post', rests_on: ['post_composition'] });
  expect(directionCommand(['write', dir, '--file', intent], now + 9).exit).toBe(0);

  const move = nextProject(dir, now + 10).moves.find(move => move.command?.includes('rig-parts compose --scene'));
  expect(move?.command).toContain(`--scene ${manualScene}`);
  const composed = run(['sh', '-c', move!.runnable_command ?? move!.command!], dir, {
    ...process.env, PATH: [dirname(process.execPath), join(import.meta.dir, '../node_modules/.bin'), process.env.PATH].join(delimiter),
  });
  expect(composed.code, composed.stdout + composed.stderr).toBe(0);
  const from = join(dir, 'outputs/direction.next');
  const report = obj(JSON.parse(readFileSync(join(from, 'scene.json'), 'utf8')));
  expect(arr(report.characters)[0]).toMatchObject({ ...placement, bounds: [8, 12, 104, 108], shift: [-8, 20] });
  expect(obj(JSON.parse(readFileSync(join(from, 'check/check.json'), 'utf8'))).PASS).toBe(true);
}, 30_000);

function recordCandidateRigAndStageMotion(dir: string, at: number, physics: boolean): void {
  const specs = 'specs/rig';
  const config = obj(JSON.parse(readFileSync(join(dir, specs, 'config.json'), 'utf8')));
  const rigConfig = `${specs}/candidate-config.json`;
  // Keep the real compose and render quick with a one-second loop.
  const idle = obj(config.motion);
  idle.duration = 1;
  // The translated torso still has to clear Parts' visible-breath check.
  Object.assign(obj(arr(idle.tracks)[0]), { period: 1, amp: 2 });
  if (physics) {
    obj(arr(config.bones)[0]).tip = [64, 16];
    config.constraints = [{ type: 'physics', name: 'body_wind', bone: 'body', rotate: 1, inertia: 0, wind: 0.1 }];
  }
  writeFileSync(join(dir, rigConfig), JSON.stringify(config));

  const produce = (bin: string, args: string[]) => {
    const result = run([process.execPath, Bun.fileURLToPath(import.meta.resolve(bin)), ...args], dir, {
      ...process.env,
      PATH: [dirname(process.execPath), join(import.meta.dir, '../node_modules/.bin'), process.env.PATH].join(delimiter),
      SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
    });
    expect(result.code, `${args[0]}: ${result.stdout}\n${result.stderr}`).toBe(0);
  };
  const parts = '@rig-c/parts/bin/rig-parts.cjs';
  const staged = 'outputs/rig.next';
  produce(parts, ['rig', '--config', rigConfig, '--parts', 'outputs/parts/rig', '--out', staged]);
  produce(parts, ['check', '--rig', staged, '--parts', 'outputs/parts/rig', '--source', 'inputs/painting.png',
    '--requirements', `${specs}/interview-requirements.json`, '--out', `${staged}/check`,
    '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes']);
  expect(recordCommand(['rig', dir, '--from', staged, '--config', rigConfig], at).exit).toBe(0);
  produce('@rig-c/core/bin/rigc', ['render', '--candidate', 'outputs/rig/check/build', '--out', 'outputs/motion.next',
    '--animation', 'idle', '--fps', '2', '--max', '32', '--poser', 'core', '--loop-seam-bar', '8,0', '--loop-seam-cap', '12']);
}

test.each(['nonphysics', 'physics'] as const)('#1573 %s scale-1 offset draft opens a real candidate preview', async variant => {
  const { dir: copy, read } = motionProject();
  const dir = realpathSync(copy);
  const now = CANDIDATE_NOW;
  const physics = variant === 'physics';
  recordCandidateRigAndStageMotion(dir, now - 5, physics);
  expect(currentRigPhysicsConstraintCount(dir, read())).toBe(physics ? 1 : 0);
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now - 4).exit).toBe(0);
  expect(stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now - 3).exit).toBe(0);
  expect(advanceCommand(['direction', dir], now - 2).exit).toBe(0);
  const plan = 'plans/direction.md';
  writeFileSync(join(dir, plan), 'Keep the camera fixed and adjust the framing with an offset.\n');
  expect(planCommand(['propose', 'direction', dir, '--file', plan, '--by', 'agent'], now - 1).exit).toBe(0);

  const draft = nextProject(dir, now);
  const registration = draft.moves.find(move => move.command?.startsWith(`rig-create interview-options ${CANDIDATE_QUESTION} `));
  expect(registration?.act).toContain('Keep fragment.compose.character.scale at 1');
  expect(draft.post_option_context).toBeDefined();
  const set = obj(JSON.parse(readFileSync(join(dir, 'evidence/interview/post_composition.json'), 'utf8')));
  set.id = 'unit-scale-offset';
  set.drafted_at = iso(now);
  set.context = draft.post_option_context!;
  const options = arr(obj(arr(set.asks)[0]).options).map(obj);
  const keep = options.find(option => option.id === 'keep')!;
  const alternative = options.find(option => option.id === 'alternative')!;
  const offset = [8, 12];
  obj(obj(keep.fragment).compose).character = { scale: 1, offset };
  // Keep a second drafting choice without composing an unrelated second preview.
  alternative.fragment = { scene: { background: { path: 'inputs/background.png', rect: { x: -64, y: 0, width: 128, height: 128 } } } };
  const setPath = 'evidence/interview/unit-scale-offset.json';
  writeFileSync(join(dir, setPath), JSON.stringify(set));
  expect(JSON.parse(interviewOptionsCommand([CANDIDATE_QUESTION, dir, '--file', setPath], now))).toMatchObject({ path: setPath });

  const offered = (JSON.parse(nextCommand([dir, '--json'], now).stdout) as NextReport).moves
    .find(move => move.command?.startsWith('rig-create candidate open '))?.command;
  if (!offered) throw Error('next did not print a candidate open command');
  const cli = [process.execPath, SOURCE_CONDITION_FLAG, join(import.meta.dir, 'cli-at.ts'), iso(now)].map(shellWord).join(' ');
  const command = offered.replace(/^rig-create /, `${cli} `).replace("'<reviewer>'", 'owner');

  const recordPath = join(dir, 'project.json');
  const before = readFileSync(recordPath);
  const storage = join(dir, CANDIDATE_STORAGE_PATH);
  const host = Bun.spawn(['/bin/sh', '-c', `exec ${command}`], {
    cwd: dir, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  });
  const startup = setTimeout(() => host.kill(), 22_000);
  const hostStderr = new Response(host.stderr).text();
  const reader = host.stdout.getReader();
  const decoder = new TextDecoder();
  let links = '';
  try {
    while (!links.includes('\n')) {
      const chunk = await reader.read();
      if (chunk.done) throw Error(`initial candidate open exited ${await host.exited}: ${await hostStderr}`);
      links += decoder.decode(chunk.value, { stream: true });
    }
    // The first open prints while holding the batch lock, then stays alive as the preview host.
    while (existsSync(join(storage, '.lock'))) {
      if (host.exitCode !== null || host.signalCode !== null) throw Error(`candidate host stopped: ${await hostStderr}`);
      await Bun.sleep(10);
    }
    clearTimeout(startup);
    const url = new URL(links.trim().split(' ').at(-1)!);
    expect(url.origin).toMatch(/^http:\/\/127\.0\.0\.1:/);
    const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
    await response.body?.cancel();
    expect(response.status).toBe(200);

    const rows = candidateBatchPaths(storage).flatMap(candidateOptionPaths);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    const scene = obj(JSON.parse(readFileSync(join(row, 'camera-free.scene.json'), 'utf8')));
    expect(arr(scene.characters)).toEqual([expect.objectContaining({ scale: 1, offset })]);
    const report = obj(JSON.parse(readFileSync(join(row, 'producer/scene.json'), 'utf8')));
    expect(arr(report.characters)).toEqual([expect.objectContaining({ offset })]);
    expect(obj(JSON.parse(readFileSync(join(row, 'producer/check.json'), 'utf8'))).PASS).toBe(true);

    host.kill();
    expect(await host.exited, await hostStderr).toBe(0);
    expect(readFileSync(recordPath)).toEqual(before);
  } finally {
    clearTimeout(startup);
    reader.releaseLock();
    if (host.exitCode === null && host.signalCode === null) host.kill();
    await Promise.all([host.exited, hostStderr]);
  }
}, 30_000);

test('#1487 the relayed pick checks the latest direction plan and all named inputs before writing', () => {
  const { dir, now, read } = motionProject();
  renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now + 1).exit).toBe(0);
  expect(stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now + 2).exit).toBe(0);
  expect(advanceCommand(['direction', dir], now + 2).exit).toBe(0);

  const propose = (path: string, words: string, at: number) => {
    writeFileSync(join(dir, path), words);
    expect(planCommand(['propose', 'direction', dir, '--file', path, '--by', 'agent'], at).exit).toBe(0);
  };
  propose('plans/direction.md', 'Keep the painted framing.\n', now + 3);

  const path = 'evidence/interview/post_composition.json';
  const set = obj(JSON.parse(readFileSync(join(dir, path), 'utf8')));
  set.drafted_at = iso(now + 4);
  set.context = optionContext(read(), 'post-interview', now + 4, dir);
  const alternative = arr(obj(arr(set.asks)[0]).options).map(obj).find(option => option.id === 'alternative')!;
  const alternativePath = 'inputs/alternative-background.png';
  const otherPath = 'inputs/other-background.png';
  obj(arr(obj(obj(alternative.fragment).compose).plates)[0]).image = alternativePath;
  const setBytes = JSON.stringify(set);
  const setSha = sha256(setBytes);
  writeFileSync(join(dir, path), setBytes);
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', path], now + 4)))
    .toEqual({ path, sha256: setSha });

  const words = join(dir, 'owner.txt');
  writeFileSync(words, 'Keep the proposed framing.\n');
  const recordPath = join(dir, 'project.json');
  const pick = (id: string, saidAt: number, at: number, extra: string[] = []) => interviewAnswerCommand([
    'post_composition', dir, '--set', path, '--sha256', setSha, '--pick', `post_composition=${id}`,
    '--by', 'owner', ...ownerChatArgs(words, iso(saidAt)), ...extra,
  ], at);
  const expectEarlyPick = (detail: string, relay: () => string) => {
    const before = readFileSync(recordPath);
    expect(relay).toThrow(expect.objectContaining({
      code: PICK_CHRONOLOGY, message: expect.stringContaining(detail),
    }));
    expect(readFileSync(recordPath)).toEqual(before);
  };

  cpSync(join(dir, 'inputs/background.png'), join(dir, alternativePath));
  expect(inputCommand(['add', alternativePath, dir, '--origin', 'Synthetic alternative plate'], now + 6).exit).toBe(0);
  expectEarlyPick(alternativePath, () => pick('keep', now + 5, now + 6));

  cpSync(join(dir, 'inputs/background.png'), join(dir, otherPath));
  expect(derivedCommand(['add', dir, '--source', 'inputs/background.png', '--file', otherPath,
    '--operation', 'Prepare the synthetic Other plate'], now + 8).exit).toBe(0);
  const otherFragment = join(dir, 'other.json');
  writeFileSync(otherFragment, JSON.stringify({
    scene: { background: { path: otherPath, rect: { x: -64, y: 0, width: 128, height: 128 } } },
  }));
  writeFileSync(words, 'Use the prepared background instead.\n');
  expectEarlyPick(otherPath, () => pick('other', now + 7, now + 8, [
    '--other', `post_composition=${words}`, '--other-fragment', `post_composition=${otherFragment}`,
  ]));

  propose('plans/revised-direction.md', 'Keep the framing and use the idle loop.\n', now + 10);
  writeFileSync(words, 'Keep the proposed framing.\n');
  expectEarlyPick(iso(now + 10), () => pick('keep', now + 9, now + 11));
  expect(JSON.parse(pick('keep', now + 10, now + 11))).toMatchObject({ said_at: iso(now + 10) });

  propose('plans/later-direction.md', 'Retain the fixed camera.\n', now + 12);
  expect(checkProject(dir, undefined, { now: now + 13, readOnly: true })).toMatchObject({ ok: true, refusals: [], warnings: [] });
}, 15_000);

/**
 * A direction-stage project with the post_composition set registered at now + 4, offering `alternative` on a second
 * plate. The set is drafted at now + `drafted`; the direction plan is proposed at now + 3.
 */
function registeredCompositionSet(drafted = 4) {
  const { dir, now, read } = motionProject();
  renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now + 1).exit).toBe(0);
  expect(stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now + 2).exit).toBe(0);
  expect(advanceCommand(['direction', dir], now + 2).exit).toBe(0);
  writeFileSync(join(dir, 'plans/direction.md'), 'Keep the painted framing.\n');
  expect(planCommand(['propose', 'direction', dir, '--file', 'plans/direction.md', '--by', 'agent'], now + 3).exit).toBe(0);
  const path = 'evidence/interview/post_composition.json';
  const set = obj(JSON.parse(readFileSync(join(dir, path), 'utf8')));
  set.drafted_at = iso(now + drafted);
  set.context = optionContext(read(), 'post-interview', now + drafted, dir);
  const alternativePath = 'inputs/alternative-background.png';
  const alternative = arr(obj(arr(set.asks)[0]).options).map(obj).find(option => option.id === 'alternative')!;
  obj(arr(obj(obj(alternative.fragment).compose).plates)[0]).image = alternativePath;
  const bytes = JSON.stringify(set);
  writeFileSync(join(dir, path), bytes);
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', path], now + 4))).toEqual({ path, sha256: sha256(bytes) });
  const recordPath = join(dir, 'project.json');
  const words = join(dir, 'owner.txt');
  writeFileSync(words, 'Keep the proposed framing.\n');
  const pick = (saidAt: number, at: number) => interviewAnswerCommand([
    'post_composition', dir, '--set', path, '--sha256', sha256(bytes), '--pick', 'post_composition=keep',
    '--by', 'owner', ...ownerChatArgs(words, iso(saidAt)),
  ], at);
  const addAlternative = (at: number) => {
    cpSync(join(dir, 'inputs/background.png'), join(dir, alternativePath));
    expect(inputCommand(['add', alternativePath, dir, '--origin', 'Synthetic alternative plate'], at).exit).toBe(0);
  };
  /** Store the set as an earlier release did: registered, with no registration time. */
  const unstamp = () => {
    const project = read();
    const item = compositionItem(project);
    expect(item.pending_options_registered_at).toBe(iso(now + 4));
    delete item.pending_options_registered_at;
    writeFileSync(recordPath, JSON.stringify(project));
  };
  const refusedPick = (code: string, detail: string, relay: () => string) => {
    const before = readFileSync(recordPath);
    expect(relay).toThrow(expect.objectContaining({ code, message: expect.stringContaining(detail) }));
    expect(readFileSync(recordPath)).toEqual(before);
  };
  return { dir, now, read, path, bytes, recordPath, pick, addAlternative, unstamp, refusedPick };
}

test('#1487 every option registration writer stamps the stored post_composition set', () => {
  // Only interview-options assigns pending_options; the destructuring in current-direction drops the set.
  const writers = readdirSync(join(import.meta.dir, '../src')).filter(name => name.endsWith('.ts')).sort().flatMap(name =>
    readFileSync(join(import.meta.dir, '../src', name), 'utf8').split('\n')
      .filter(line => /(?:\.pending_options\s*=(?!=)|[{,]\s*pending_options\s*:)/.test(line))
      .map(line => `${name}: ${line.trim()}`));
  expect(writers).toEqual([
    'choice-writers.ts: item.record.pending_options = binding;',
    'current-direction.ts: const { pending_options: _, ...rest } = entry;',
  ]);

  const f = registeredCompositionSet();
  const stamp = () => compositionItem(f.read()).pending_options_registered_at;
  const commands: [string, number, () => void][] = [
    ['interview-options registers a new set', f.now + 4, () => undefined],
    ['interview-options re-registers an unchanged set stored without a stamp', f.now + 5, () => {
      f.unstamp();
      expect(stamp()).toBeUndefined();
      expect(JSON.parse(interviewOptionsCommand(['post_composition', f.dir, '--file', f.path], f.now + 5)))
        .toEqual({ path: f.path, sha256: sha256(f.bytes) });
    }],
    ['interview-options replaces the pending set with a redraft', f.now + 6, () => {
      const redraft = obj(JSON.parse(f.bytes));
      redraft.id = 'post-composition-redraft';
      redraft.drafted_at = iso(f.now + 6);
      redraft.context = optionContext(f.read(), 'post-interview', f.now + 6, f.dir);
      const path = 'evidence/interview/post_composition-redraft.json';
      writeFileSync(join(f.dir, path), JSON.stringify(redraft));
      expect(JSON.parse(interviewOptionsCommand(['post_composition', f.dir, '--file', path], f.now + 6)).path).toBe(path);
    }],
  ];
  for (const [command, at, run] of commands) {
    run();
    expect({ command, stamp: stamp() }).toEqual({ command, stamp: iso(at) });
  }
}, 15_000);

test('#1487 a set registered by an earlier release takes a relayed pick with a WARN, and its other times still bind', () => {
  // Words after the set was drafted but before the selected plan's time refuse.
  const f = registeredCompositionSet(2);
  f.addAlternative(f.now + 4);
  f.unstamp();
  f.refusedPick(PICK_CHRONOLOGY, `the selected direction plan at ${iso(f.now + 3)}`, () => f.pick(f.now + 2, f.now + 6));

  // Words before a named input's record time refuse.
  const late = registeredCompositionSet();
  late.unstamp();
  late.addAlternative(late.now + 6);
  late.refusedPick(PICK_CHRONOLOGY, 'inputs/alternative-background.png', () => late.pick(late.now + 5, late.now + 7));

  // Honest words after both are written without a registration time, with the stored-record WARN.
  const answer = obj(JSON.parse(f.pick(f.now + 6, f.now + 7)));
  expect(answer.said_at).toBe(iso(f.now + 6));
  expect(obj(answer.choice).registered_at).toBeUndefined();
  const stored = compositionItem(f.read()).guide;
  expect(stored).toEqual(answer);
  const report = checkProject(f.dir, undefined, { now: f.now + 8, readOnly: true });
  expect(report.refusals).toEqual([]);
  const warning = report.warnings.find(finding => finding.code === PICK_CHRONOLOGY);
  expect(warning).toMatchObject({ path: `${COMPOSITION_ANSWER}.choice.registered_at`,
    message: `${COMPOSITION_ANSWER}.choice.registered_at: the option set was registered by an earlier release, which did not record its registration time. The pick stands; no action is needed.` });
}, 15_000);

test('#1487 an earlier release set whose bytes changed refuses the pick until it is re-registered with a stamp', () => {
  const f = registeredCompositionSet();
  f.addAlternative(f.now + 4);
  f.unstamp();
  const file = join(f.dir, f.path);
  writeFileSync(file, `${f.bytes} `);
  f.refusedPick('INTERVIEW_OPTIONS_FILE', 'changed after an earlier release registered it', () => f.pick(f.now + 5, f.now + 6));
  writeFileSync(file, f.bytes);
  expect(JSON.parse(interviewOptionsCommand(['post_composition', f.dir, '--file', f.path], f.now + 7)))
    .toEqual({ path: f.path, sha256: sha256(f.bytes) });
  expect(compositionItem(f.read()).pending_options_registered_at).toBe(iso(f.now + 7));
  // The stamp now binds the relay to the registration time.
  f.refusedPick(PICK_CHRONOLOGY, `option registration at ${iso(f.now + 7)}`, () => f.pick(f.now + 6, f.now + 8));
  const answer = obj(JSON.parse(f.pick(f.now + 7, f.now + 8)));
  expect(obj(answer.choice).registered_at).toBe(iso(f.now + 7));
  expect(checkProject(f.dir, undefined, { now: f.now + 9, readOnly: true }).warnings
    .filter(finding => finding.code === PICK_CHRONOLOGY)).toEqual([]);
}, 15_000);

test('#1324 hides auto from the owner option list, resolves delegated picks to recommended, refuses unrecommended sets, and feeds concrete id downstream', async () => {
  const { dir, now, read } = motionProject();
  renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now + 1).exit).toBe(0);
  expect(stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now + 2).exit).toBe(0);
  expect(advanceCommand(['direction', dir], now + 2).exit).toBe(0);
  const plan = 'plans/direction.md';
  writeFileSync(join(dir, plan), 'Keep the painted framing and use the idle loop.\n');
  expect(planCommand(['propose', 'direction', dir, '--file', plan, '--by', 'agent'], now + 3).exit).toBe(0);

  const path = 'evidence/interview/post_composition.json';
  const set = JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  set.drafted_at = new Date(now + 4).toISOString();
  set.context = optionContext(read(), 'post-interview', now + 4, dir);
  const bytes = JSON.stringify(set);
  writeFileSync(join(dir, path), bytes);
  const setSha = sha256(bytes);
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', path], now + 4))).toEqual({ path, sha256: setSha });

  // 1. next hides auto from the owner option list and explains it on the relay move in text and JSON.
  const nextText = nextCommand([dir], now + 5).stdout;
  const nextJson = JSON.parse(nextCommand([dir, '--json'], now + 5).stdout) as NextReport;
  expect(nextText).toContain('keep — Keep the proposed post_composition (Fixed camera · 4 s)');
  expect(nextText).toContain('alternative — Change the proposed post_composition (Fixed camera · 4 s)');
  expect(nextText).toContain('other — Other');
  expect(nextText).not.toContain('auto —');
  expect(nextText).not.toContain('Ask the agent to decide.');
  const humanMove = nextJson.moves.find(move => move.role === 'human' && move.field === 'interview.post.items[post_composition].pending_options');
  expect(humanMove?.act).toContain('keep — Keep the proposed post_composition (Fixed camera · 4 s)');
  expect(humanMove?.act).toContain('other — Other');
  expect(humanMove?.act).not.toContain('auto —');
  expect(humanMove?.act).not.toContain('Delegate');
  expect(humanMove?.act).not.toContain('Ask the agent to decide.');
  const relayMove = nextJson.moves.find(move => move.command?.startsWith('rig-create interview-answer post_composition '));
  const delegationHint = /If the owner hands the choice back.*--pick .*post_composition=auto.*recommended option/;
  expect(relayMove?.act).toMatch(delegationHint);
  expect(nextText).toMatch(delegationHint);

  // 2. A stored set without a recommended option refuses a delegated pick with POST_DELEGATION_NO_RECOMMENDED and leaves project.json unchanged.
  const recordPath = join(dir, 'project.json');
  const words = join(dir, 'owner.txt');
  const ownerWords = '  You decide.\r\n';
  writeFileSync(words, ownerWords);
  const noRecPath = 'evidence/interview/post_composition-no-rec.json';
  const noRecSet = structuredClone(set);
  noRecSet.id = 'current-post-composition-no-rec';
  for (const option of arr(obj(arr(noRecSet.asks)[0]).options).map(obj)) {
    option.recommended = false;
    delete option.reason;
  }
  const noRecBytes = JSON.stringify(noRecSet);
  const noRecSha = sha256(noRecBytes);
  writeFileSync(join(dir, noRecPath), noRecBytes);
  const savedProjectBytes = readFileSync(recordPath);
  const withNoRecPending = read();
  arr(obj(obj(withNoRecPending.interview).post).items).map(obj)
    .find(item => item.id === 'post_composition')!.pending_options = { path: noRecPath, sha256: noRecSha };
  const beforeNoRec = `${JSON.stringify(withNoRecPending, null, 2)}\n`;
  writeFileSync(recordPath, beforeNoRec);
  const noRecText = nextCommand([dir], now + 5).stdout;
  const noRecReport = JSON.parse(nextCommand([dir, '--json'], now + 5).stdout) as NextReport;
  expect(noRecReport.refusals).toContainEqual(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_INVALID' }));
  expect(noRecReport.moves.some(move => delegationHint.test(move.act))).toBe(false);
  expect(noRecText).not.toMatch(delegationHint);
  let noRecFailure: unknown;
  try {
    interviewAnswerCommand(
      ['post_composition', dir, '--set', noRecPath, '--sha256', noRecSha, '--pick', 'post_composition=auto',
        '--by', 'owner', ...ownerChatArgs(words, new Date(now + 5).toISOString())], now + 5);
  } catch (error) {
    noRecFailure = error;
  }
  expect(noRecFailure).toMatchObject({ code: 'POST_DELEGATION_NO_RECOMMENDED' });
  expect((noRecFailure as Error).message).toMatch(/keep.*alternative.*other/);
  expect((noRecFailure as Error).message).toContain('concrete pick');
  expect(readFileSync(recordPath, 'utf8')).toBe(beforeNoRec);
  writeFileSync(recordPath, savedProjectBytes);

  // 3. interview-decision on post_composition and an unrelayed auto pick both refuse with POST_OWNER_CHOICE_REQUIRED, leaving project.json unchanged.
  expect(() => interviewDecisionCommand(['post_composition', dir, '--by', 'agent', '--reasoning-file', words, '--fragment', `post_composition=${join(dir, path)}`], now + 5))
    .toThrow(expect.objectContaining({
      code: 'POST_OWNER_CHOICE_REQUIRED',
      message: expect.stringContaining('interview-decision cannot decide post_composition'),
    }));
  expect(readFileSync(recordPath)).toEqual(savedProjectBytes);

  let noChatFailure: unknown;
  try {
    interviewAnswerCommand(['post_composition', dir, '--set', path, '--sha256', setSha, '--pick', 'post_composition=auto', '--by', 'owner'], now + 5);
  } catch (error) {
    noChatFailure = error;
  }
  expect(noChatFailure).toMatchObject({ code: 'POST_OWNER_CHOICE_REQUIRED' });
  expect((noChatFailure as Error).message).toContain("a delegated pick must be relayed with the owner's words");
  expect(readFileSync(recordPath)).toEqual(savedProjectBytes);

  // 4. Relaying the set's auto option id resolves to the recommended option id, stores owner_delegated: true, and checks clean.
  const delegated = obj(JSON.parse(interviewAnswerCommand(
    ['post_composition', dir, '--set', path, '--sha256', setSha, '--pick', 'post_composition=auto',
      '--by', 'owner', ...ownerChatArgs(words, new Date(now + 5).toISOString())], now + 5)));
  const recommended = arr(obj(arr(set.asks)[0]).options).map(obj).find(option => option.recommended === true)!;
  expect(delegated).toMatchObject({
    by: 'owner', relayed_by: 'synthetic-relay', source: OWNER_CHAT_SOURCE,
    owner_words: ownerWords, verbatim: ownerWords, said_at: iso(now + 5),
    delegated: false, owner_delegated: true,
    choice: { registered_at: iso(now + 4), delegation_reason: recommended.reason },
  });
  expect(compositionItem(read()).guide).toEqual(delegated);
  expect(arr(obj(delegated.choice).picks)).toEqual([{
    ask: 'post_composition',
    option_id: 'keep',
    shown: { label: 'Keep the proposed post_composition', effect: 'Use the proposed value.' },
  }]);
  expect(delegated.asks).toEqual([{ id: 'post_composition', state: 'user' }]);
  expect(checkProject(dir, undefined, { now: now + 5, readOnly: true })).toMatchObject({
    ok: true, refusals: [], warnings: [],
  });

  // 5. Check accepts owner_delegated only as true on post_composition with the recommended option id.
  const afterDelegated = read();
  const item = collectItems(afterDelegated, { collection: null }).find(item => item.id === 'post_composition')!;
  expect(item.raw).toEqual(delegated);
  const citation = { guide: 'post_composition', asks: ['post_composition'], quote: ownerWords };
  const resolved = { value: delegated.value, valuePath: `${item.path}.value` };
  expect(resolveAnswerValue(dir, item.path, obj(item.raw), citation)).toEqual(resolved);

  const legacy = structuredClone(afterDelegated);
  const legacyItem = collectItems(legacy, { collection: null }).find(item => item.id === 'post_composition')!;
  const legacyGuide = obj(legacyItem.raw);
  const legacyQuote = 'Keep the proposed post_composition\nUse the proposed value.';
  legacyGuide.verbatim = legacyQuote;
  // An earlier writer stored neither the registration stamp nor the delegation reason.
  delete obj(legacyGuide.choice).registered_at;
  delete obj(legacyGuide.choice).delegation_reason;
  expect(checkProject(dir, legacy, { now: now + 5, readOnly: true })).toMatchObject({
    ok: true, refusals: [], warnings: [{ code: PICK_CHRONOLOGY, path: `${item.path}.choice.registered_at` }],
  });
  expect(resolveAnswerValue(dir, item.path, legacyGuide, { ...citation, quote: legacyQuote })).toEqual(resolved);
  expect(() => resolveAnswerValue(dir, item.path, { ...delegated, verbatim: ownerWords.trim() }, citation))
    .toThrow(expect.objectContaining({ code: 'SCENE_CHOICE_MISSING' }));

  const nonRecCandidate = structuredClone(afterDelegated);
  const nonRecGuide = obj(arr(obj(obj(nonRecCandidate.interview).post).items).map(obj).find(i => i.id === 'post_composition')!.guide);
  const altOption = arr(obj(arr(set.asks)[0]).options).map(obj).find(o => o.id === 'alternative')!;
  obj(arr(obj(nonRecGuide.choice).picks)[0]).option_id = 'alternative';
  obj(arr(obj(nonRecGuide.choice).picks)[0]).shown = { label: altOption.label!, effect: altOption.effect! };
  nonRecGuide.value = altOption.fragment!;
  expect(checkProject(dir, nonRecCandidate, { now: now + 5, readOnly: true }).refusals)
    .toContainEqual(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID', path: 'interview.post.items[post_composition].guide' }));

  const wrongReasonCandidate = structuredClone(afterDelegated);
  obj(obj(compositionItem(wrongReasonCandidate).guide).choice).delegation_reason = 'A different reason.';
  expect(checkProject(dir, wrongReasonCandidate, { now: now + 5, readOnly: true }).refusals)
    .toContainEqual(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID', path: COMPOSITION_ANSWER }));

  const falseFlagCandidate = structuredClone(afterDelegated);
  obj(arr(obj(obj(falseFlagCandidate.interview).post).items).map(obj).find(i => i.id === 'post_composition')!.guide).owner_delegated = false;
  expect(checkProject(dir, falseFlagCandidate, { now: now + 5, readOnly: true }).refusals)
    .toContainEqual(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID', path: 'interview.post.items[post_composition].guide' }));

  const wrongItemCandidate = structuredClone(afterDelegated);
  obj(arr(obj(wrongItemCandidate.interview).framing).map(obj).find(i => i.id === 'rig_type')!.answer).owner_delegated = true;
  expect(checkProject(dir, wrongItemCandidate, { now: now + 5, readOnly: true }).refusals)
    .toContainEqual(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID', path: 'interview.framing[rig_type].answer' }));

  const missingOwnerWordsCandidate = structuredClone(afterDelegated);
  const strippedGuide = obj(arr(obj(obj(missingOwnerWordsCandidate.interview).post).items).map(obj).find(i => i.id === 'post_composition')!.guide);
  delete strippedGuide.owner_words;
  delete strippedGuide.said_at;
  delete strippedGuide.relayed_by;
  strippedGuide.source = 'review questionnaire';
  expect(checkProject(dir, missingOwnerWordsCandidate, { now: now + 5, readOnly: true }).refusals)
    .toContainEqual(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID', path: 'interview.post.items[post_composition].guide' }));

  for (const field of ['owner_words', 'said_at', 'relayed_by'] as const) {
    const partialChatCandidate = structuredClone(afterDelegated);
    delete obj(arr(obj(obj(partialChatCandidate.interview).post).items).map(obj).find(i => i.id === 'post_composition')!.guide)[field];
    expect(checkProject(dir, partialChatCandidate, { now: now + 5, readOnly: true }).refusals)
      .toContainEqual(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID', path: 'interview.post.items[post_composition].guide' }));
  }

  // Custom auto option ids (kind: 'auto' with id !== 'auto') also stay hidden in next and resolve to recommended.
  const customAutoPath = 'evidence/interview/post_composition-delegate.json';
  const customAutoSet = structuredClone(set);
  customAutoSet.id = 'current-post-composition-delegate';
  customAutoSet.drafted_at = new Date(now + 5).toISOString();
  arr(obj(arr(customAutoSet.asks)[0]).options).map(obj).find(o => o.kind === 'auto')!.id = 'let_agent_pick';
  const customAutoBytes = JSON.stringify(customAutoSet);
  const customAutoSha = sha256(customAutoBytes);
  writeFileSync(join(dir, customAutoPath), customAutoBytes);
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', customAutoPath], now + 5)))
    .toEqual({ path: customAutoPath, sha256: customAutoSha });
  const customAutoNext = nextCommand([dir], now + 5).stdout;
  expect(customAutoNext).not.toContain('let_agent_pick —');
  expect(customAutoNext).toContain("--pick 'post_composition=let_agent_pick'");
  const reDelegated = obj(JSON.parse(interviewAnswerCommand(
    ['post_composition', dir, '--set', customAutoPath, '--sha256', customAutoSha, '--pick', 'post_composition=let_agent_pick',
      '--by', 'owner', ...ownerChatArgs(words, new Date(now + 5).toISOString())], now + 5)));
  expect(reDelegated.owner_delegated).toBe(true);
  expect(reDelegated.verbatim).toBe(ownerWords);
  expect(arr(obj(reDelegated.choice).picks).map(obj)[0]?.option_id).toBe('keep');

  // 6. Downstream readers (next answers, currentCompositionChoice, scene write, direction write, record direction) see only the concrete id.
  const afterNext = nextProject(dir, now + 6);
  expect(afterNext.answers?.find(row => row.question_id === 'post_composition')?.picks).toEqual([
    { ask: 'post_composition', option_id: 'keep', label: 'Keep the proposed post_composition' },
  ]);
  expect(currentCompositionChoice(dir, read())?.picked).toEqual({ setPath: customAutoPath, optionId: 'keep' });

  expect(planCommand(['add', 'composition', dir, '--by', 'agent', '--phase', 'post', '--order', '20',
    '--does', 'Compose the selected view.', '--produces', 'A looping take.', '--rests-on', 'post_composition',
    '--bar', 'Use the selected framing and recorded rig idle.'], now + 6).exit).toBe(0);
  expect(stepStatusCommand(['composition', 'in-progress', dir, '--by', 'agent'], now + 7).exit).toBe(0);
  expect(sceneCommand(['write', dir, '--compose-scene', 'specs/direction/compose-scene.json'], now + 8).exit).toBe(0);
  const intent = 'specs/direction/intent.json';
  const { take } = obj(JSON.parse(readFileSync(join(dir, intent), 'utf8')));
  writeFileSync(join(dir, intent), JSON.stringify({ take,
    citations: { composition: { guide: 'post_composition', asks: ['post_composition'], quote: delegated.verbatim } } }));
  expect(directionCommand(['write', dir, '--file', intent], now + 9).exit).toBe(0);
  renameSync(join(dir, 'outputs/direction'), join(dir, 'outputs/direction.next'));
  expect(recordCommand(['direction', dir, '--from', 'outputs/direction.next', '--direction', 'specs/direction/direction.json'], now + 10).exit).toBe(0);
  expect(stepStatusCommand(['composition', 'done', dir, '--by', 'agent'], now + 11).exit).toBe(0);
  await withPublishedCurrentDirection(dir, now + 11, () => {
    expect(advanceCommand(['accepted', dir], now + 12).exit).toBe(0);
  });
  expect(checkProject(dir, undefined, { now: now + 13, readOnly: true })).toMatchObject({
    ok: true, stage: 'accepted', refusals: [], warnings: [],
  });
}, 70_000);
