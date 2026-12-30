import { expect, test } from 'bun:test';
import { cpSync, existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { COMPOSE_REFUSAL_PATH } from '../src/compose-refusal.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { formatNext, nextProject } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { arr, obj, step } from './fixtures.ts';
import {
  producer, printedMoveRunner, scenePath, directionPath, intentPath, motionPath, windChoicePath,
  seamFlags, partsCli, verifiedSkip, setup, warning, reasks, composeMove, recordsDirection,
  refusalGuidance, prepare, create,
} from './post-rebuild-fixture.ts';

test('a strength-only rebuild carries timing, verifies the pair through real Parts compose, then records direction', () => {
  const { dir, read, originalMotion } = setup('strength');
  expect(read(motionPath)).toEqual({
    ...originalMotion, animations: { ...obj(originalMotion.animations), wind: expect.objectContaining({
      ...obj(obj(originalMotion.animations).wind), tracks: [{ physics: 'body_wind', property: 'wind',
        keys: [{ t: 0, v: [0] }, { t: 1, v: [2] }, { t: 2, v: [0] }] }],
    }) },
  });
  const pending = nextProject(dir, EXAMPLE_NOW);
  expect(pending.refusals).toEqual([]);
  expect(pending.accepted).toBe(false);
  expect(reasks(pending)).toEqual([]);
  expect(warning(pending)).toContain('post_timing carried (its looping period matches');
  expect(warning(pending)).toContain('camera_depth carried pending compose');
  expect(warning(pending)).toContain('post_composition carried pending compose');
  const from = prepare(dir);

  // Copied pre-rebuild output cannot verify the replaced source.
  cpSync(join(dir, 'outputs/direction'), join(dir, from), { recursive: true });
  const stale = nextProject(dir, EXAMPLE_NOW);
  expect(warning(stale)).toContain('post_composition carried pending compose');
  expect(recordsDirection(stale)).toBe(false);
  expect(stale.moves.find(move => move.field === 'current.direction')?.act).toMatch(/DIRECTION_COMPOSE_RUN_(SCENE|RIG)/);
  rmSync(join(dir, from), { recursive: true });

  const command = composeMove(nextProject(dir, EXAMPLE_NOW))?.command;
  expect(command).toBeString();
  const result = printedMoveRunner(dir)(command!, EXAMPLE_NOW);
  expect(result.exitCode, `${result.stdout}${result.stderr}`).toBe(0);
  expect(result.stdout.toString()).toMatch(verifiedSkip);
  const green = nextProject(dir, EXAMPLE_NOW);
  expect(reasks(green)).toEqual([]);
  expect(warning(green)).toContain('camera_depth carried (');
  expect(warning(green)).toContain('post_composition carried (');
  expect(warning(green)).not.toContain('pending compose');
  expect(green.moves).toContainEqual(expect.objectContaining({
    command: `rig-create record direction ${dir} --from ${from} --direction ${directionPath}`,
  }));
  const before = read('project.json').interview;
  const recorded = recordCommand(['direction', dir, '--from', from, '--direction', directionPath], EXAMPLE_NOW);
  expect(recorded.exit, recorded.stderr).toBe(0);
  expect(read('project.json').interview).toEqual(before);
}, 60_000);

test('after a real Parts preview refusal, a fresh composition pick supersedes the carried choices', () => {
  const { dir, read, write } = setup('strength', 'post');
  const from = prepare(dir);
  const next = nextProject(dir, EXAMPLE_NOW);
  expect(reasks(next)).toEqual([]);
  expect(recordsDirection(next)).toBe(false);
  expect(existsSync(join(dir, from))).toBe(false);
  expect(warning(next)).toContain('camera_depth carried pending compose');
  expect(warning(next)).toContain('post_composition carried pending compose');
  const text = formatNext(next);
  expect(text).toContain(`    Compose the scene bound by the direction spec. After Parts succeeds, run next to verify the receipt and get the record command. ${refusalGuidance}`);
  expect(text.split('\n').find(line => line.includes('WARN [POST_REBUILD_ANSWERS_CARRIED]:'))).toContain(refusalGuidance);
  expect(next.post_option_context?.kind).toBe('current-rig');

  const red = producer(dir, partsCli, 'compose', '--scene', scenePath, '--out', from, ...seamFlags, '--output-profile', 'preview');
  expect(red.exitCode).toBe(1);
  expect(`${red.stdout}${red.stderr}`).toContain('COMPOSE_PREVIEW_REQUIRED_CHECK');
  expect(existsSync(join(dir, from, 'compose-run.json'))).toBe(false);
  const afterRed = nextProject(dir, EXAMPLE_NOW);
  expect(recordsDirection(afterRed)).toBe(false);
  expect(warning(afterRed)).toBe(warning(next));

  const item = (id: string) => arr(obj(obj(read('project.json').interview).post).items).map(obj)
    .find(row => row.id === id)!;
  const historical = ['camera_depth', 'post_timing'].map(item);
  const question = 'post_composition';
  const carried = item(question).guide;
  const earlierPicks = arr(item(question).history);
  const original = read(windChoicePath);
  const [, alternative] = arr(obj(arr(original.asks)[0]).options).map(obj);
  const alternateCompose = obj(obj(alternative!.fragment).compose);
  obj(alternateCompose.character).with_idle = { wind: 2 };
  alternateCompose.idle = { duration: 4 };
  alternative!.reason = 'The take lasts 4 seconds.';
  const id = 'post_composition-after-rebuild';
  const set = write(`evidence/interview/${id}.json`, {
    ...original, id, context: next.post_option_context!, drafted_at: new Date(EXAMPLE_NOW).toISOString(),
  });
  expect(JSON.parse(create(dir, EXAMPLE_NOW, 'interview-options', question, '.', '--file', set.path))).toEqual(set);
  expect(item(question).pending_options).toEqual(set);
  const registered = nextProject(dir, EXAMPLE_NOW);
  expect(registered.refusals).toEqual([]);
  expect(registered.moves).toContainEqual(expect.objectContaining({
    command: expect.stringContaining(`rig-create interview-answer ${question} `),
  }));
  expect(registered.moves).toContainEqual(expect.objectContaining({
    command: expect.stringMatching(/^rig-create candidate open .* --question post_composition /),
  }));
  expect(composeMove(registered)).toBeUndefined();
  expect(recordsDirection(registered)).toBe(false);

  const now = EXAMPLE_NOW + 1;
  const path = 'evidence/interview/post_composition-owner.txt';
  const ownerWords = 'Keep the proposed composition for the rebuilt rig.\n';
  writeFileSync(join(dir, path), ownerWords);
  const answer = JSON.parse(create(dir, now, 'interview-answer', question, '.', '--set', set.path, '--sha256', set.sha256,
    '--pick', 'post_composition=keep', '--by', 'owner', '--owner-chat', path,
    '--said-at', new Date(now).toISOString(), '--relayed-by', 'agent'));
  expect(answer).toMatchObject({ source: 'owner chat, relayed', owner_words: ownerWords, choice: { set } });
  expect(item(question).guide).toEqual(answer);
  expect(item(question).history).toEqual([...earlierPicks, carried]);
  expect(item(question).pending_options).toBeUndefined();
  expect(['camera_depth', 'post_timing'].map(item)).toEqual(historical);
  const reanswered = nextProject(dir, now);
  expect(reanswered.refusals).toEqual([]);
  expect(warning(reanswered) ?? '').not.toMatch(/camera_depth carried|post_composition carried/);
  expect(reanswered.moves).toContainEqual(expect.objectContaining({
    command: expect.stringContaining('rig-create plan replace composition '),
  }));
  const row = step(read('project.json'), 'composition');
  create(dir, now + 1, 'plan', 'replace', 'composition', '.', '--by', 'agent', '--phase', 'post',
    '--order', String(row.order), '--does', 'Compose the newly selected four-second take.',
    '--produces', String(row.produces), '--rests-on', 'post_composition', '--bar', String(row.bar));
  expect(nextProject(dir, now + 1).moves).toContainEqual(expect.objectContaining({
    command: expect.stringContaining('rig-create direction write '),
    act: expect.stringContaining('Cite only citations.composition'),
  }));
  const citations = { composition: { guide: question, asks: [question], quote: answer.verbatim } };
  write(intentPath, { ...read(intentPath), citations });
  const sealed = directionCommand(['write', dir, '--file', intentPath], now + 2);
  expect(sealed.exit, sealed.stderr).toBe(0);
  expect(read(directionPath).citations).toEqual(citations);
  expect(recordsDirection(reanswered)).toBe(false);
  // Parts 2.76 keeps its scene-bound refusal report in the refused staging directory, with no receipt.
  expect(readdirSync(join(dir, from))).toEqual([COMPOSE_REFUSAL_PATH]);
}, 25_000);
