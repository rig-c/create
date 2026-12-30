import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { choiceVerbatim, optionContext } from '../src/choices.ts';
import { sha256 } from '../src/current.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { nextProject } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj, step } from './fixtures.ts';
import { ownerChatArgs, run, tempDir } from './helpers.ts';

export const manualScene = 'specs/direction/compose-scene.json';
export const manualIntent = 'specs/direction/intent.json';
export const optionPath = 'evidence/interview/post_composition.json';
export const words = '  이번에는 중앙으로 해 주세요.\nUse the centered take.\n';
export const example = resolve(import.meta.dir, '../templates/example-current');
export const atCli = join(import.meta.dir, 'cli-at.ts');

export function fixture(at?: number, historical = false) {
  const dir = join(tempDir(), 'project with spaces');
  cpSync(example, dir, { recursive: true });
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8'));
  const put = (path: string, doc: JsonObject) => {
    const bytes = `${JSON.stringify(doc, null, 2)}\n`;
    writeFileSync(join(dir, path), bytes);
    return sha256(bytes);
  };
  const project = read('project.json');
  project.stage = 'direction';
  project.advances = arr(project.advances).slice(0, -1);
  project.signoffs = arr(project.signoffs).filter(signoff => obj(signoff).stage !== 'direction-review');
  delete obj(project.current).direction;
  const comp = step(project, 'composition');
  const item = obj(arr(obj(obj(project.interview).post).items)[0]);
  const answer = obj(item.guide);
  expect(answer.owner_words).not.toBe(words);
  answer.owner_words = words;
  const choice = obj(answer.choice);
  expect(choice.registered_at).toBeDefined();
  if (historical) {
    // An earlier release stored the displayed contributions and no registration time.
    delete choice.registered_at;
    answer.verbatim = choiceVerbatim(arr(choice.picks).map(obj), choice.note);
  } else {
    // A relay of registered options keeps the owner's words as its verbatim.
    answer.verbatim = words;
  }
  put('project.json', project);
  const intent = read(manualIntent);
  obj(obj(intent.citations).composition).quote = answer.verbatim;
  put(manualIntent, intent);
  for (const path of [CURRENT_SCENE_PATH, CURRENT_DIRECTION_PATH, 'outputs/direction']) rmSync(join(dir, path), { recursive: true });

  const now = at ?? Date.parse(String(comp.at ?? answer.at)) + 300_000;
  const cli = (...args: string[]) => run([process.execPath, atCli, new Date(now).toISOString(), ...args], dir, {});
  const next = () => nextProject(dir, now);
  const seal = (...args: string[]) => sceneCommand(['write', dir, '--from-composition', ...args], now);
  const source = () => obj(read(CURRENT_SCENE_PATH).compose);
  function repick(pick: string, chat: string, edit?: (set: JsonObject) => void) {
    const set = read(optionPath);
    set.id = 'direction-repick';
    set.drafted_at = new Date(now - 60_000).toISOString();
    set.context = optionContext(read('project.json'), 'post-interview', now - 60_000, dir);
    edit?.(set);
    const path = 'evidence/interview/repick.json';
    const hash = put(path, set);
    interviewOptionsCommand(['post_composition', dir, '--file', path], now - 50_000);
    const chatFile = join(dir, 'scratch/pick.txt');
    mkdirSync(join(dir, 'scratch'), { recursive: true });
    writeFileSync(chatFile, chat);
    interviewAnswerCommand(['post_composition', dir, '--set', path, '--sha256', hash,
      '--pick', `post_composition=${pick}`, '--by', 'owner', ...ownerChatArgs(chatFile, new Date(now - 40_000).toISOString())], now - 40_000);
    planCommand(['revise', 'composition', dir, '--by', 'agent',
      '--reason', 'Compose the selected take and match the recorded composition.'], now - 30_000);
    return path;
  }
  return { dir, read, put, project, answer, item, now, cli, next, seal, source, repick };
}
