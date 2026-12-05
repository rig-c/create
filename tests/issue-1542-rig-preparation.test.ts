import { expect, test } from 'bun:test';
import { encodePng } from '@rig-c/core/plate';
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_ANCHOR, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { main } from '../src/cli.ts';
import { currentRigConfigBinding, sha256 } from '../src/current.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { shellWord } from '../src/shell-word.ts';
import { currentStepPlan } from '../src/stages.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { tempDir, treeDigest } from './helpers.ts';

const example = join(import.meta.dir, '../templates/example-current');
const config = 'specs/rig/config.json';
const assembly = 'specs/rig/assemble.json';
const requirements = 'specs/rig/interview-requirements.json';
const parts = 'outputs/parts/rig';
const painting = 'inputs/painting.png';
const layers = 'inputs/layers';
const staged = 'outputs/rig.next';
const proposal = 'scratch/proposal';
const reason = "The costume's rigid breastplate keeps its painted shape.";

function riggingProject({ excluded = false, physics = false, addBottomwear = true } = {}) {
  const scratch = tempDir('create-1542-');
  const dir = join(scratch, 'project');
  const gitIdentity = {
    GIT_AUTHOR_NAME: 'Synthetic operator', GIT_COMMITTER_NAME: 'Synthetic operator',
    GIT_AUTHOR_EMAIL: 'operator@example.invalid', GIT_COMMITTER_EMAIL: 'operator@example.invalid',
  };
  const env = {
    ...process.env,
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
  const shell = (command: string) => {
    const result = Bun.spawnSync(['/bin/sh', '-c', command], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe', timeout: 12_000 });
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
  const plan = (step: string, line: string) => create('plan', 'propose', step, dir, '--by', 'agent',
    '--file', write(`plans/${step}.md`, `${line}\n`));
  const decide = (id: string, value: Json, quote: string) => create('interview-decision', id, dir, '--by', 'agent',
    '--reasoning-file', write('scratch/reason.txt', 'Use the proposed treatment.\n'),
    '--value-file', json('scratch/value.json', value), '--plan-quote-file', write('scratch/quote.txt', quote));

  create('init', dir, '--no-install', '--owner-language', 'en', '--painting', join(example, painting),
    '--origin', 'Synthetic geometric painting.', '--projects-root', scratch);
  symlinkSync(join(import.meta.dir, '../node_modules'), join(dir, 'node_modules'), 'dir');
  plan('parts', 'Build a standing idle character. Use core projection and keep the painted outlines.');
  decide('rig_type', 'character.idle', 'Build a standing idle character.');
  decide('assemble', { project: 'core' }, 'Use core projection and keep the painted outlines.');
  for (const step of ['seethrough', 'assemble']) create('plan', 'add', step, dir, '--by', 'agent');

  cpSync(join(example, layers), join(dir, layers), { recursive: true });
  cpSync(join(example, assembly), join(dir, assembly));
  const spec = read(assembly);
  if (addBottomwear) {
    // The bottomwear gives the proposer distinct chest and hip art.
    const skirt = new Uint8Array(48 * 55 * 4);
    for (let offset = 0; offset < skirt.length; offset += 4) skirt.set([64, 144, 192, 255], offset);
    writeFileSync(join(dir, layers, 'skirt.png'), encodePng(48, 55, skirt));
    const layerIndex = read(`${layers}/layers.json`);
    (layerIndex.layers as Json[]).push({
      name: 'bottomwear', filename: 'skirt.png', left: 40, top: 65, right: 88, bottom: 120, depth_median: null,
    });
    json(`${layers}/layers.json`, layerIndex);
    ((spec.assemble as JsonObject).plan as Json[]).splice(2, 0, ['skirt', 'full', 'bottomwear']);
    json(assembly, spec);
  }

  create('derived', 'add', dir, '--source', painting, '--file', layers);
  shell(`rig-parts assemble --source ${painting} --full ${layers} --config ${assembly} --out outputs/parts.next`);
  shell('rig-parts check-parts --parts outputs/parts.next/rig --out outputs/parts.next/check');
  create('record', 'parts', dir, '--from', 'outputs/parts.next', '--config', assembly);
  create('structure-snapshot', dir);
  create('advance', 'rigging', dir, '--retain-parts-check', 'evidence/parts-check.json');
  plan('rigging', `Keep the painted view. ${excluded ? reason : 'Keep the bust.'}`);
  plan('motion', 'Give the body a four-second breathing loop.');
  decide('turn', { mode: 'fixed' }, 'Keep the painted view.');
  decide('meshes', excluded ? { bust: { excluded: true, reason } } : {}, excluded ? reason : 'Keep the bust.');
  for (const step of ['bones', 'meshes', 'constraints', 'motion']) {
    create('plan', 'add', step, dir, '--by', 'agent', ...(step === 'constraints'
      ? [physics ? '--physics-required' : '--no-physics-required'] : []));
  }
  create('advance', 'motion', dir);
  json(config, {
    ...spec, ...(physics ? { cloth: { bottomwear: { chains: 1, links: 2, wind: [2, 10], gravity: [5, 30] } } } : {}),
  });

  const next = (...flags: string[]) => nextCommand([dir, ...flags], now + 1).stdout;
  const relayRiggingFeedback = (words: string): string => {
    const saidAt = new Date(now).toISOString();
    create('plan', 'feedback', 'rigging', dir, '--words-file', write('scratch/rigging-feedback.txt', words),
      '--by', 'synthetic-owner', '--said-at', saidAt, '--relayed-by', 'synthetic-operator');
    return saidAt;
  };
  const recordRig = () => create('record', 'rig', dir, '--from', staged, '--config', config);
  return { dir, next, shell, json, read, relayRiggingFeedback, recordRig };
}

function rigMove(project: ReturnType<typeof riggingProject>) {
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

function shownProposal(text: string): string {
  const command = text.split('\n').map(line => line.trim())
    .find(line => line.startsWith('rig-parts propose ') || line.includes('&& bun x --no-install rig-parts propose '));
  if (!command) throw new Error(text);
  return command.replace("'<new-proposal-folder>'", proposal);
}

function stageShownRig(project: ReturnType<typeof riggingProject>, proposalCommand: string) {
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

test('#1546 a kept bust runs the printed proposal with owner rig-pixel landmarks', () => {
  const project = riggingProject();
  const { move, text } = rigMove(project);
  expect(move?.act).toContain('owner’s supplied landmarks');
  expect(move?.act).toContain('in rig pixels');
  expect(text).toMatch(/\[x,\s*y\]/);
  expect(text).toContain('apex_r');
  expect(text).toContain('apex_l');
  expect(text).toMatch(/optional[^\n]*cleavage|cleavage[^\n]*optional/i);
  expect(text).not.toMatch(/bust-landmarks --from-act|temporary --no-bust/);
  const command = shownProposal(text);
  expect(command).toContain("--bust-landmarks '<file>'");

  const landmarks = { apex_r: [52, 76], apex_l: [76, 76], cleavage: [64, 76] };
  project.json('scratch/owner landmarks.json', landmarks);
  const projectBefore = readFileSync(join(project.dir, 'project.json'));
  const configBefore = readFileSync(join(project.dir, config));
  project.shell(command.replace("'<file>'", shellWord('scratch/owner landmarks.json')));
  expect(project.read(`${proposal}/proposal.json`)).toMatchObject({
    meshes: { torso: { contour: { bust: landmarks } } },
  });
  expect(readFileSync(join(project.dir, 'project.json'))).toEqual(projectBefore);
  expect(readFileSync(join(project.dir, config))).toEqual(configBefore);

  const planBefore = currentStepPlan(project.read('project.json'), 'rigging');
  expect(planBefore?.feedback).toEqual([]);
  expect(move?.act).toContain('rig-create plan feedback rigging can optionally retain their exact words');
  const words = 'Use [52, 76] for the right apex, [76, 76] for the left apex, and [64, 76] for the cleavage.';
  const saidAt = project.relayRiggingFeedback(words);
  const planAfter = currentStepPlan(project.read('project.json'), 'rigging');
  expect(planAfter?.sha256).toBe(planBefore?.sha256 ?? '');
  expect(planAfter?.feedback).toMatchObject([{
    source: 'owner chat, relayed', owner_words: words, by: 'synthetic-owner',
    said_at: saidAt, relayed_by: 'synthetic-operator',
  }]);
  expect(shownProposal(rigMove(project).text)).toBe(command);
}, 30_000);

test.each([['keeps', false], ['excludes', true]] as const)(
  '#1546 recorded rig handoff checks the bound no-bust config when meshes %s the bust',
  (_choice, excluded) => {
    const project = riggingProject({ excluded, addBottomwear: false });
    for (const path of [config, requirements]) cpSync(join(example, path), join(project.dir, path));
    expect(project.read(config).meshes).toEqual({});
    project.shell(`rig-parts rig --config ${config} --parts ${parts} --out ${staged}`);
    project.shell(`rig-parts check --rig ${staged} --parts ${parts} --source ${painting} --requirements ${requirements} --out ${staged}/check`);
    expect(project.read(`${staged}/check/check.json`).PASS).toBe(true);
    project.recordRig();

    const binding = currentRigConfigBinding(project.dir, project.read('project.json'));
    expect(binding).toEqual({ path: config, sha256: sha256(readFileSync(join(project.dir, config))) });
    const report = JSON.parse(project.next('--json')) as NextReport;
    expect(report.refusals).toEqual([]);
    const open = report.moves.find(move => move.field === 'current.rig'
      && move.command?.startsWith('rig-create job open ') && move.command.includes(' --current rig '));
    expect(open, project.next()).toBeDefined();
    const note = `The recorded meshes decision keeps the bust, but the bound rig config ${config} has no contour.bust.`;
    if (excluded) {
      expect(open?.act).not.toContain(note);
      expect(project.next()).not.toContain(note);
    } else {
      expect(open?.act).toContain(note);
      expect(project.next()).toContain(note);
    }
  },
  30_000,
);

test('#1542 a recorded bust exclusion is ready to run with the exact reason', () => {
  const project = riggingProject({ excluded: true });
  const { move, text } = rigMove(project);
  expect(move?.act).toContain('only for an explicit exclusion in the recorded meshes decision');
  const command = shownProposal(text);
  expect(command).toContain(`--no-bust ${shellWord(reason)}`);
  expect(command).not.toContain('--bust-landmarks');
  expect(command).not.toContain('--cloth');
  stageShownRig(project, command);
  expect(JSON.stringify(project.read(`${proposal}/proposal.json`).bones)).not.toContain('"boob_r"');
});

test('#1542 a physics declaration gives a runnable cloth recipe and its installed guide section', () => {
  const project = riggingProject({ excluded: true, physics: true });
  const { move, text } = rigMove(project);
  const guide = 'node_modules/@rig-c/parts/docs/AUTHORING.md';
  const section = 'Recipe: cloth and hair that answer the world';
  expect(move?.act).toContain(guide);
  expect(move?.act).toContain(section);
  expect(readFileSync(join(project.dir, guide), 'utf8')).toContain(`### ${section}\n`);
  const command = shownProposal(text);
  expect(command).toContain(`--cloth ${config}`);
  stageShownRig(project, command);
  expect(project.read(config).constraints).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'physics' })]));
});
