import { expect } from 'bun:test';
import { encodePng } from '@rig-c/core/plate';
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_ANCHOR, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { main } from '../src/cli.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { shellWord } from '../src/shell-word.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { tempDir, treeDigest } from './helpers.ts';

export const example = join(import.meta.dir, '../templates/example-current');
export const config = 'specs/rig/config.json';
export const assembly = 'specs/rig/assemble.json';
export const splitConfig = 'specs/rig/rig-only.json';
export const requirements = 'specs/rig/interview-requirements.json';
export const parts = 'outputs/parts/rig';
export const painting = 'inputs/painting.png';
const layers = 'inputs/layers';
export const staged = 'outputs/rig.next';
export const proposal = 'scratch/proposal';
export const reason = "The costume's rigid breastplate keeps its painted shape.";
export const stillParts = "If you drop proposed motion tracks and intentionally hold a handwear or bottomwear part still, list its exact part name under not_swinging in the rig's requirements JSON (see node_modules/@rig-c/parts/docs/AUTHORING.md#CHECK_CARRIER_NOT_EXCITED and #CHECK_TIP_OVER_ROOT). Before running rig-parts rig, set the rig config's requirements field to that JSON file's path relative to the config. If the field already names a file, add not_swinging to that file.";

export function riggingProject({ excluded = false, physics = false, addBottomwear = true, withSleeves = false, sharedConfig = false, rigScale,
  followNext = false, scratch = tempDir('create-1542-') }: {
  excluded?: boolean; physics?: boolean; addBottomwear?: boolean; withSleeves?: boolean; sharedConfig?: boolean; rigScale?: number; followNext?: boolean; scratch?: string;
} = {}) {
  const dir = join(scratch, 'project');
  const gitIdentity = {
    GIT_AUTHOR_NAME: 'Synthetic operator', GIT_COMMITTER_NAME: 'Synthetic operator',
    GIT_AUTHOR_EMAIL: 'operator@example.invalid', GIT_COMMITTER_EMAIL: 'operator@example.invalid',
  };
  const env = {
    ...process.env,
    ...gitIdentity,
    PATH: [dirname(process.execPath), join(dir, 'node_modules/.bin'), process.env.PATH ?? ''].join(delimiter),
    SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
  };
  let now = EXAMPLE_ANCHOR;
  const create = (...args: string[]): void => {
    const restore = Object.keys(gitIdentity).map(key => [key, process.env[key]] as const);
    const stdout = process.stdout.write;
    let output = '';
    try {
      Object.assign(process.env, gitIdentity);
      process.stdout.write = ((chunk: string) => { output += chunk; return true; }) as typeof stdout;
      const exit = main(args, now += 1000);
      process.stdout.write = stdout;
      expect(exit, `${args.join(' ')}\n${output}`).toBe(0);
    } finally {
      process.stdout.write = stdout;
      for (const [key, value] of restore) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  };
  const runShell = (command: string) =>
    Bun.spawnSync(['/bin/sh', '-c', command], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe', timeout: 20_000 });
  const shell = (command: string) => {
    const result = runShell(command);
    expect(result.exitCode, `${command}\n${result.stdout}\n${result.stderr}`).toBe(0);
  };
  const write = (path: string, bytes: string) => {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    return file;
  };
  const json = (path: string, value: Json) => write(path, JSON.stringify(value));
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const next = (...flags: string[]) => nextCommand([dir, ...flags], now + 1).stdout;
  const walkOutputs: string[] = [];
  let moves = '';
  const readMoves = () => {
    moves = next();
    walkOutputs.push(moves);
  };
  const runMove = (prefix: string, substitutions: Record<string, string> = {}, suffix = '', output = moves) => {
    const wrapped = `(cd ${shellWord(dir)} && bun x --no-install rig-create `;
    let command = output.split('\n').flatMap(line => {
      const shown = /^  \[agent\] \([^)]+\) (.*)$/.exec(line)?.[1];
      if (shown?.startsWith(wrapped) && shown.endsWith(')')) return [shown.slice(wrapped.length, -1)];
      return shown?.startsWith('rig-create ') ? [shown.slice('rig-create '.length)] : [];
    }).find(args => args.startsWith(`${prefix} `) && args.endsWith(suffix));
    if (!command) throw new Error(`Missing ${prefix}${suffix} in next:\n${output}`);
    for (const [placeholder, path] of Object.entries(substitutions)) {
      command = command.replace(`'${placeholder}'`, shellWord(path));
    }
    // Preserve the shell quoting in the printed arguments and call the CLI at the fixture clock.
    const argv = runShell(`printf '%s\\0' ${command}`);
    expect(argv.exitCode, argv.stderr.toString()).toBe(0);
    create(...argv.stdout.toString().split('\0').slice(0, -1));
  };
  const plan = (step: string, line: string, fromNext = false) => {
    const file = write(`plans/${step}.md`, `${line}\n`);
    if (fromNext) runMove(`plan propose ${step}`, { [`<plans/${step}.md>`]: file });
    else create('plan', 'propose', step, dir, '--by', 'agent', '--file', file);
  };
  const decide = (id: string, value: Json, quote: string, fromNext = false) => {
    const why = write('scratch/reason.txt', 'Use the proposed treatment.\n');
    const input = json('scratch/value.json', value);
    const sentence = write('scratch/quote.txt', quote);
    if (fromNext) runMove(`interview-decision ${id}`, { '<why.md>': why, '<value.json>': input, '<plan sentence>': sentence });
    else create('interview-decision', id, dir, '--by', 'agent', '--reasoning-file', why, '--value-file', input, '--plan-quote-file', sentence);
  };

  create('init', dir, '--no-install', '--owner-language', 'en', '--painting', join(example, painting),
    '--origin', 'Synthetic geometric painting.', '--projects-root', scratch);
  symlinkSync(join(import.meta.dir, '../node_modules'), join(dir, 'node_modules'), 'dir');
  plan('parts', 'Build a standing idle character. Use core projection and keep the painted outlines.');
  decide('rig_type', 'character.idle', 'Build a standing idle character.');
  decide('assemble', { project: 'core' }, 'Use core projection and keep the painted outlines.');
  for (const step of ['seethrough', 'assemble']) create('plan', 'add', step, dir, '--by', 'agent');

  cpSync(join(example, layers), join(dir, layers), { recursive: true });
  const assembleConfig = sharedConfig ? config : assembly;
  cpSync(join(example, assembly), join(dir, assembleConfig));
  const spec = read(assembleConfig);
  const assemble = spec.assemble as JsonObject;
  if (rigScale !== undefined) assemble.rig_scale = rigScale;
  if (addBottomwear) {
    // The bottomwear gives the proposer distinct chest and hip art.
    const top = withSleeves ? 76 : 65;
    const bottom = withSleeves ? 126 : 120;
    const skirt = new Uint8Array(48 * (bottom - top) * 4);
    for (let offset = 0; offset < skirt.length; offset += 4) skirt.set([64, 144, 192, 255], offset);
    writeFileSync(join(dir, layers, 'skirt.png'), encodePng(48, bottom - top, skirt));
    const layerIndex = read(`${layers}/layers.json`);
    (layerIndex.layers as Json[]).push({
      name: 'bottomwear', filename: 'skirt.png', left: 40, top, right: 88, bottom, depth_median: null,
    });
    if (withSleeves) {
      // A short bodice gives the proposer two trunk carriers and distinct sleeve seams.
      const shirt = (layerIndex.layers as JsonObject[]).find(layer => layer.name === 'topwear')!;
      const shirtPixels = new Uint8Array(48 * 28 * 4);
      for (let offset = 0; offset < shirtPixels.length; offset += 4) shirtPixels.set([96, 128, 192, 255], offset);
      writeFileSync(join(dir, layers, 'torso.png'), encodePng(48, 28, shirtPixels));
      shirt.bottom = 84;
      for (const [side, left] of [['r', 16], ['l', 86]] as const) {
        const pixels = new Uint8Array(26 * 44 * 4);
        for (let offset = 0; offset < pixels.length; offset += 4) pixels.set([160, 80, 48, 255], offset);
        const name = `sleeve_${side}`;
        const tag = `handwear-${side}`;
        writeFileSync(join(dir, layers, `${name}.png`), encodePng(26, 44, pixels));
        (layerIndex.layers as Json[]).push({
          name: tag, filename: `${name}.png`, left, top: 54, right: left + 26, bottom: 98, depth_median: null,
        });
        (assemble.plan as Json[]).splice(2, 0, [name, 'full', tag]);
      }
    }
    json(`${layers}/layers.json`, layerIndex);
    (assemble.plan as Json[]).splice(2, 0, ['skirt', 'full', 'bottomwear']);
  }
  if (rigScale !== undefined || addBottomwear) json(assembleConfig, spec);

  create('derived', 'add', dir, '--source', painting, '--file', layers);
  shell(`rig-parts assemble --source ${painting} --full ${layers} --config ${assembleConfig} --out outputs/parts.next`);
  shell('rig-parts check-parts --parts outputs/parts.next/rig --out outputs/parts.next/check');
  create('record', 'parts', dir, '--from', 'outputs/parts.next', '--config', assembleConfig);
  const enterRigging = () => {
    if (followNext) {
      readMoves();
      runMove('structure-snapshot');
      runMove('advance rigging');
      readMoves();
    } else {
      create('structure-snapshot', dir);
      create('advance', 'rigging', dir, '--retain-parts-check', 'evidence/parts-check.json');
    }
  };
  const prepareRigging = ({ depth = false } = {}) => {
    enterRigging();
    const constraintsPlan = followNext ? (physics ? 'Use physics for the skirt.' : 'Use no physics.') : '';
    const turn = depth ? 'Turn the head with per-part depth.' : 'Keep the painted view.';
    plan('rigging', `${turn} ${excluded ? reason : 'Keep the bust.'} ${constraintsPlan}`.trim(), followNext);
    plan('motion', 'Give the body a four-second breathing loop.', followNext);
    if (depth) create('plan', 'add', 'turn', dir, '--by', 'agent', '--phase', 'rig', '--order', '2.5',
      '--does', 'Prepare a per-part depth turn.', '--produces', 'Bound head depth.', '--rests-on', 'turn',
      '--bar', 'Use the recorded Parts as the depth source.');
    if (followNext) readMoves();
    decide('turn', { mode: depth ? 'depth' : 'fixed' }, turn, followNext);
    if (depth) create('plan', 'revise', 'turn', dir, '--by', 'agent', '--reason', 'The recorded depth decision matches the turn step.');
    decide('meshes', excluded ? { bust: { excluded: true, reason } } : {}, excluded ? reason : 'Keep the bust.', followNext);
    for (const step of ['bones', 'meshes', 'constraints', 'motion']) {
      const flag = step === 'constraints' ? (physics ? '--physics-required' : '--no-physics-required') : undefined;
      if (followNext) runMove(`plan add ${step}`, {}, flag ? ` ${flag}` : '');
      else create('plan', 'add', step, dir, '--by', 'agent', ...(flag ? [flag] : []));
    }
    if (followNext) {
      readMoves();
      runMove('advance motion');
    } else create('advance', 'motion', dir);
    if (!followNext && !sharedConfig) json(config, {
      ...spec, ...(physics ? { cloth: { bottomwear: { chains: 1, links: 2, wind: [2, 10], gravity: [5, 30] } } } : {}),
    });
  };
  if (!followNext) prepareRigging();

  const relayRiggingFeedback = (words: string): string => {
    const saidAt = new Date(now).toISOString();
    create('plan', 'feedback', 'rigging', dir, '--words-file', write('scratch/rigging-feedback.txt', words),
      '--by', 'synthetic-owner', '--said-at', saidAt, '--relayed-by', 'synthetic-operator');
    return saidAt;
  };
  const recordRig = (path = config) => create('record', 'rig', dir, '--from', staged, '--config', path);
  return { dir, next, runShell, shell, json, read, write, relayRiggingFeedback, recordRig, create, enterRigging, prepareRigging,
    runMove, walkOutputs, now: () => now };
}

export function rigMove(project: ReturnType<typeof riggingProject>) {
  const before = readFileSync(join(project.dir, 'project.json'));
  const report = JSON.parse(project.next('--json')) as NextReport;
  expect(report.stage).toBe('motion');
  expect(report.refusals).toEqual([]);
  const move = report.moves.find(entry => entry.field === 'current.rig' && entry.command?.includes('rig-parts rig --config'));
  expect(move?.command).toBe(`(cd ${shellWord(project.dir)} && rig-parts rig --config ${config} --parts ${parts} --out ${staged})`);
  const text = project.next();
  expect(readFileSync(join(project.dir, 'project.json'))).toEqual(before);
  return { move, text };
}

export function shownProposal(text: string): string {
  const command = text.split('\n').map(line => line.trim())
    .find(line => line.startsWith('rig-parts propose ') || line.includes('&& bun x --no-install rig-parts propose '));
  if (!command) throw new Error(text);
  return command.replace("'<new-proposal-folder>'", proposal);
}

export function stageShownRig(project: ReturnType<typeof riggingProject>, proposalCommand: string) {
  const before = readFileSync(join(project.dir, assembly));
  const beforeConfig = readFileSync(join(project.dir, config));
  const beforeProject = readFileSync(join(project.dir, 'project.json'));
  const beforeParts = treeDigest(join(project.dir, parts));
  project.shell(proposalCommand);
  expect(readFileSync(join(project.dir, config))).toEqual(beforeConfig);
  const { bones, meshes, regions, motion, constraints } = project.read(`${proposal}/proposal.json`);
  project.json(config, { ...project.read(config), bones, meshes, regions, motion,
    ...(constraints === undefined ? {} : { constraints }) });
  const { move } = rigMove(project);
  project.shell(move!.runnable_command ?? move!.command!);
  const next = JSON.parse(project.next('--json')) as NextReport;
  expect(next.moves).toContainEqual(expect.objectContaining({
    field: 'current.rig', command: expect.stringContaining('rig-parts check --rig outputs/rig.next'),
  }));
  expect(readFileSync(join(project.dir, assembly))).toEqual(before);
  expect(readFileSync(join(project.dir, 'project.json'))).toEqual(beforeProject);
  expect(treeDigest(join(project.dir, parts))).toEqual(beforeParts);
}

export function renderedProducer(project: ReturnType<typeof riggingProject>, field: string, prefix: string) {
  const report = JSON.parse(project.next('--json')) as NextReport;
  const move = report.moves.find(row => row.field === field && row.command?.includes(prefix));
  if (!move) throw new Error(`Missing ${prefix}: ${JSON.stringify(report.moves)}`);
  const text = project.next();
  const label = `  [producer] (${field} -> ${field}) `;
  const lines = text.split('\n');
  const index = lines.findIndex(line => line === label + (move.runnable_command ?? move.command));
  expect(index, text).toBeGreaterThanOrEqual(0);
  const after = lines.slice(index + 1);
  const end = after.findIndex(line => !line.startsWith('    '));
  return { move, text: [lines[index], ...after.slice(0, end === -1 ? undefined : end)].join('\n') };
}
