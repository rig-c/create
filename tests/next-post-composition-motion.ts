import { expect } from 'bun:test';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { CANDIDATE_STORAGE_PATH } from '../src/candidate-storage.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { sha256 } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { shellWord } from '../src/shell-word.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj, step } from './fixtures.ts';
import { ownerChatArgs, run } from './helpers.ts';
import { COMPOSITION_ANSWER, PICK_CHRONOLOGY, compositionItem, iso, motionProject } from './next-post-composition-fixture.ts';

export function registerMotionHandoff(test: typeof import('bun:test').test): void {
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
}
