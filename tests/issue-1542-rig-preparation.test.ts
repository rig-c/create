import { beforeAll, describe, expect, test } from 'bun:test';
import { encodePng } from '@rig-c/core/plate';
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_ANCHOR, EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { checkProject, collectItems, type Finding } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { main } from '../src/cli.ts';
import { currentRigConfigBinding, sha256 } from '../src/current.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { shellWord } from '../src/shell-word.ts';
import { currentStepPlan } from '../src/stages.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { tempDir, treeDigest } from './helpers.ts';

const example = join(import.meta.dir, '../templates/example-current');
const config = 'specs/rig/config.json';
const assembly = 'specs/rig/assemble.json';
const splitConfig = 'specs/rig/rig-only.json';
const requirements = 'specs/rig/interview-requirements.json';
const parts = 'outputs/parts/rig';
const painting = 'inputs/painting.png';
const layers = 'inputs/layers';
const staged = 'outputs/rig.next';
const proposal = 'scratch/proposal';
const reason = "The costume's rigid breastplate keeps its painted shape.";
const stillParts = "If you drop proposed motion tracks and intentionally hold a handwear or bottomwear part still, list its exact part name under not_swinging in the rig's requirements JSON (see node_modules/@rig-c/parts/docs/AUTHORING.md#CHECK_CARRIER_NOT_EXCITED and #CHECK_TIP_OVER_ROOT). Before running rig-parts rig, set the rig config's requirements field to that JSON file's path relative to the config. If the field already names a file, add not_swinging to that file.";

function riggingProject({ excluded = false, physics = false, addBottomwear = true, withSleeves = false, sharedConfig = false, rigScale,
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

test.each([true, false])('#1614 next after re-proposing a rigging plan (owner replied: %s)', replied => {
  const project = riggingProject({ followNext: true });
  project.enterRigging();
  const offer = project.next();
  const file = project.write('plans/rigging.md', 'Keep the painted view. Use no physics.\n');
  const propose = () => project.runMove('plan propose rigging', { '<plans/rigging.md>': file }, '', offer);
  const feedbackCommand = 'rig-create plan feedback rigging ';
  propose();
  const before = project.next();
  expect(before).toContain(feedbackCommand);
  const words = 'Keep the hips still.';
  if (replied) {
    project.runMove('plan feedback rigging', {
      '<words file>': project.write('scratch/rigging-feedback.txt', words),
      '<owner>': 'synthetic-owner',
      '<ISO date>': new Date(project.now()).toISOString(),
      '<operator>': 'synthetic-operator',
    }, '', before);
    expect(project.next()).not.toContain(feedbackCommand);
  }
  project.write('plans/rigging.md', 'Keep the painted view and hold the hips still. Use no physics.\n');
  propose();
  const proposals = ((project.read('project.json').interview as JsonObject).step_plans as JsonObject[])
    .filter(plan => plan.step === 'rigging');
  expect(proposals).toHaveLength(2);
  expect(proposals[0]?.sha256).not.toBe(proposals[1]?.sha256);
  expect(proposals[0]?.feedback).toEqual(replied ? [expect.objectContaining({ owner_words: words })] : []);
  expect(proposals[1]?.feedback).toEqual([]);
  const after = project.next();
  if (replied) expect(after).not.toContain(feedbackCommand);
  else {
    expect(after).toContain(`--sha256 ${proposals[1]?.sha256}`);
    console.log('NO_REPLY_NEXT_SHA256', sha256(after.replaceAll(project.dir, '<project>')));
  }
});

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

test('#1552 a kept bust runs the printed proposal with scaled and rounded painting landmarks', () => {
  const project = riggingProject({ rigScale: 1.1 });
  const { move, text } = rigMove(project);
  const propose = "rig-parts propose --parts outputs/parts/rig --source inputs/painting.png --out '<new-proposal-folder>' --bust-landmarks '<file>'";
  const preparation = [
    'Draft bones, meshes, regions, motion with rig-parts propose from the recorded Parts and source painting. Run the proposal without --write-config. Review proposal.json against render/landmarks.png, then include all four sections (bones, meshes, regions and motion) in a separate rig config, keeping at least one bone and both motion.duration and motion.tracks, and using {} for an unused meshes or regions map. Keep referenced bones and chains. Drop unused chains and unplanned motion or physics. Copy proposed_rig_scale and plan-required limbs, constraints or turn. Leave notes and proposed motion_seams in the proposal. Preserve recorded assembly settings. Use that file for rig --config.',
    stillParts,
    'For pose-guided limb cuts, author the painted joint positions as a keypoints JSON file and pass it to rig-parts propose --keypoints. Keypoints are optional for an ordinary draft. Limb cuts need joint origins in the declared bones (rig-parts propose --help, node_modules/@rig-c/parts/docs/AUTHORING.md, §3).',
    'For a kept bust, use the owner’s supplied landmarks, preferably given inline in chat. Put them in a JSON file: a top-level object with required apex_r and apex_l and optional cleavage, no other keys. Each point is a finite numeric [x, y] pair in rig pixels (crop origin at top left, y down). Each coordinate must be a multiple of 1/256 px within ±32768 px, inclusive. For points given in painting pixels, multiply each coordinate by assemble.rig_scale in the recorded Parts assembly config, then round to the nearest 1/256 rig px. Omitting the bust changes the meshes decision; it is not a way to get landmarks.',
    'If the owner supplied those points in words about the existing rigging plan, rig-create plan feedback rigging can optionally retain their exact words as plan discussion. It does not write or bind the landmarks file, or gate progress.',
    'Use an unused project-relative folder for <new-proposal-folder>.',
  ];
  const cwd = shellWord(project.dir);
  const rig = `rig-parts rig --config ${config} --parts ${parts} --out ${staged}`;
  expect(move?.act).toBe([...preparation, propose].join('\n'));
  const moveLines = text.split('\n');
  const start = moveLines.findIndex(line => line.startsWith('  [producer] (current.rig -> current.rig) '));
  const end = moveLines.findIndex((line, index) => index > start && line.startsWith('  ['));
  expect(moveLines.slice(start, end)).toEqual([
    `  [producer] (current.rig -> current.rig) (cd ${cwd} && bun x --no-install ${rig})`,
    ...preparation.map(line => `    ${line}`),
    `    (cd ${cwd} && bun x --no-install ${propose})`,
  ]);
  expect(text).not.toMatch(/bust-landmarks --from-act|temporary --no-bust/);
  const command = shownProposal(text);

  const scale = (project.read(assembly).assemble as JsonObject).rig_scale as number;
  expect(scale).toBe(1.1);
  const paintingPixels = { apex_r: [47, 69], apex_l: [69, 69], cleavage: [58, 69] };
  const unrounded = Object.fromEntries(Object.entries(paintingPixels).map(([key, point]) =>
    [key, point.map(pixel => pixel * scale)]));
  const landmarks = Object.fromEntries(Object.entries(unrounded).map(([key, point]) =>
    [key, point.map(pixel => Math.round(pixel * 256) / 256)]));
  const file = 'scratch/owner landmarks.json';
  const runProposal = command.replace("'<file>'", shellWord(file));
  const projectBefore = readFileSync(join(project.dir, 'project.json'));
  const configBefore = readFileSync(join(project.dir, config));
  project.json(file, { ...landmarks, cleavage: [landmarks.cleavage![0]!, unrounded.cleavage![1]!] });
  const refused = project.runShell(runProposal);
  expect(refused.exitCode).toBe(1);
  expect(refused.stdout.toString()).toMatch(/CONFIG_FIELD_TYPE: config\.meshes\.torso\.contour\.bust\.cleavage\[1\]/);
  project.json(file, landmarks);
  project.shell(runProposal);
  expect(project.read(`${proposal}/proposal.json`)).toMatchObject({
    meshes: { torso: { contour: { bust: landmarks } } },
  });
  expect(readFileSync(join(project.dir, 'project.json'))).toEqual(projectBefore);
  expect(readFileSync(join(project.dir, config))).toEqual(configBefore);

  const planBefore = currentStepPlan(project.read('project.json'), 'rigging');
  expect(planBefore?.feedback).toEqual([]);
  const words = 'In painting pixels, use [47, 69] for the right apex, [69, 69] for the left apex, and [58, 69] for the cleavage.';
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

test.each([['split', false], ['shared', true]] as const)(
  '#1555 the Parts warning gives recording guidance for the %s config only when it clears',
  (_mode, shared) => {
    const dir = tempDir('create-1555-');
    cpSync(example, dir, { recursive: true });
    const cli = join(import.meta.dir, 'cli-at.ts');
    const partsBin = join(import.meta.dir, '../node_modules/@rig-c/parts/bin/rig-parts.cjs');
    const env = { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH };
    const run = (...args: string[]) => {
      const result = Bun.spawnSync([process.execPath, ...args], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' });
      expect(result.exitCode, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`).toBe(0);
      return result.stdout.toString();
    };
    const create = (...args: string[]) => run(cli, new Date(EXAMPLE_NOW).toISOString(), ...args);
    const partsWarnings = () => {
      const check = JSON.parse(create('interview', '--check', dir, '--json')) as { warnings: Finding[]; refusals: Finding[] };
      expect(check.refusals).toEqual([]);
      return check.warnings.filter(finding => finding.code === 'OUTPUT_CONFIG_UNAFFECTED' && finding.path === 'current.parts');
    };

    if (shared) {
      run(partsBin, 'assemble', '--source', painting, '--full', 'derived/layers', '--config', config, '--out', 'outputs/parts.next');
      run(partsBin, 'check-parts', '--parts', 'outputs/parts.next/rig', '--out', 'outputs/parts.next/check');
      create('record', 'parts', dir, '--from', 'outputs/parts.next', '--config', config);
    }
    const readProject = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
    const beforeParts = (readProject().current as JsonObject).parts;
    const path = join(dir, config);
    const edited = JSON.parse(readFileSync(path, 'utf8')) as { bones: { at: number[] }[] };
    edited.bones[0]!.at[0] = edited.bones[0]!.at[0]! + 1;
    writeFileSync(path, JSON.stringify(edited));

    const unaffectedReason = shared ? 'its producer-stamped assembly inputs are unchanged' : 'the edit is outside its recorded inputs';
    const restoration = 'the config bytes match the SHA-256 in every current build binding for that path.';
    const remedy = shared ? restoration : `you record a rig rebuilt from this config or when ${restoration}`;
    const expected = [{
      code: 'OUTPUT_CONFIG_UNAFFECTED',
      path: 'current.parts',
      message: `current.parts: ${config} differs from its recorded SHA-256 but does not affect this output because ${unaffectedReason}. Keep the recorded output for this edit. The warning clears when ${remedy}`,
    }];
    expect(partsWarnings()).toEqual(expected);

    run(partsBin, 'rig', '--config', config, '--parts', parts, '--out', staged);
    run(partsBin, 'check', '--rig', staged, '--parts', parts, '--source', painting, '--requirements', requirements,
      '--out', `${staged}/check`, '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
    create('record', 'rig', dir, '--from', staged, '--config', config);
    const project = readProject();
    expect((project.current as JsonObject).parts).toEqual(beforeParts);
    expect(currentRigConfigBinding(dir, project)).toEqual({ path: config, sha256: sha256(readFileSync(path)) });
    expect(partsWarnings()).toEqual(shared ? expected : []);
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
  expect(text).not.toContain('For a physics-only wind clip');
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

test.each([['all rigid regions', false], ['cloth physics', true]] as const)(
  '#1590 the printed proposal instructions build a rig with %s',
  (_kind, physics) => {
    const project = riggingProject({ excluded: true, physics });
    const { move, text } = rigMove(project);
    project.shell(shownProposal(text));
    const { bones, meshes: proposedMeshes, regions: proposedRegions, motion, constraints } =
      project.read(`${proposal}/proposal.json`);
    // The rigid rig's art direction uses a rigid attachment for every proposed mesh.
    const meshes = physics ? proposedMeshes : {};
    const regions = physics ? proposedRegions : {
      ...(proposedRegions as JsonObject),
      ...Object.fromEntries(Object.keys(proposedMeshes as JsonObject).map(part => [part, 'root'])),
    };
    if (physics) {
      expect(constraints).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'physics' })]));
    }

    const draft = { ...project.read(config), bones, regions, motion };
    // The old instruction says to copy only needed sections, so an empty mesh map is skipped.
    const keepsEmptySections = text.includes('include all four sections (bones, meshes, regions and motion)');
    project.json(config, {
      ...draft,
      ...(keepsEmptySections || physics ? { meshes } : {}),
      ...(physics ? { constraints } : {}),
    });
    project.shell(move!.runnable_command ?? move!.command!);
    expect(keepsEmptySections).toBe(true);
  },
);

function renderedProducer(project: ReturnType<typeof riggingProject>, field: string, prefix: string) {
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

test('#1549 the printed cloth and render moves preserve the Parts-bound config through acceptance', async () => {
  const project = riggingProject({ excluded: true, physics: true, sharedConfig: true });
  const { dir, create, json, read, write, shell } = project;
  const linkedPath = join(dir, config);
  const linkedBytes = readFileSync(linkedPath);
  expect(existsSync(join(dir, splitConfig))).toBe(false);
  const rig = renderedProducer(project, 'current.rig', 'rig-parts rig --config');
  const rigCommand = `(cd ${shellWord(dir)} && rig-parts rig --config ${splitConfig} --parts ${parts} --out ${staged})`;
  expect(rig.move.command).toBe(rigCommand);
  const proposalTemplate = `rig-parts propose --parts ${parts} --source ${painting} --out '<new-proposal-folder>' --no-bust ${shellWord(reason)} --cloth ${splitConfig}`;
  const rigNotes = [
    `Start the separate rig config at the --cloth path shown below from the recorded Parts assembly config. Keep the recorded bytes of the Parts-bound config ${config}.`,
    'Draft bones, meshes, regions, motion with rig-parts propose from the recorded Parts and source painting. Run the proposal without --write-config. Review proposal.json against render/landmarks.png, then include all four sections (bones, meshes, regions and motion) in that rig config, keeping at least one bone and both motion.duration and motion.tracks, and using {} for an unused meshes or regions map. Keep referenced bones and chains. Drop unused chains and unplanned motion or physics. Copy proposed_rig_scale and plan-required limbs, constraints or turn. Leave notes and proposed motion_seams in the proposal. Preserve recorded assembly settings.',
    stillParts,
    'Author the cloth block for the matching Parts tags in the separate rig config. Run the proposal with --cloth and copy its physics constraints and the chain’s bones, meshes, regions and tracks into the rig config (node_modules/@rig-c/parts/docs/AUTHORING.md, §3, “Recipe: cloth and hair that answer the world”).',
    'For a physics-only wind clip in motion.animations_from, see node_modules/@rig-c/core/docs/AUTHORING.md#44-tracks--one-target-one-property.',
    'For pose-guided limb cuts, author the painted joint positions as a keypoints JSON file and pass it to rig-parts propose --keypoints. Keypoints are optional for an ordinary draft. Limb cuts need joint origins in the declared bones (rig-parts propose --help, node_modules/@rig-c/parts/docs/AUTHORING.md, §3).',
    'Use --no-bust <reason> only for an explicit exclusion in the recorded meshes decision, with its recorded reason. This omits the bust; it is not a landmarks route.',
    'Use an unused project-relative folder for <new-proposal-folder>.',
  ];
  expect(rig.move.act).toBe([...rigNotes, proposalTemplate].join('\n'));
  const runnableRig = rigCommand.replace('&& rig-parts', '&& bun x --no-install rig-parts');
  const runnableProposal = `(cd ${shellWord(dir)} && bun x --no-install ${proposalTemplate})`;
  expect(rig.text).toBe([`  [producer] (current.rig -> current.rig) ${runnableRig}`,
    ...[...rigNotes, runnableProposal].map(line => `    ${line}`)].join('\n'));
  const proposalCommand = shownProposal(rig.text);

  json(splitConfig, { ...read(config), cloth: { bottomwear: { chains: 1, links: 2, wind: [2, 10], gravity: [5, 30] } } });
  cpSync(join(example, requirements), join(dir, requirements));
  shell(proposalCommand);
  const { bones, meshes, regions, motion, constraints, notes } = read(`${proposal}/proposal.json`);
  expect(constraints).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'physics' })]));
  // Art direction for this synthetic torso: the draft breath is below the Parts visibility floor.
  for (const track of (motion as JsonObject).tracks as JsonObject[]) {
    if (track.bone === 'chest' && track.prop === 'translatey') Object.assign(track, { amp: 0.84, base: 0.84 });
    if (track.bone === 'chest' && track.prop === 'scalex') Object.assign(track, { amp: 0.016, base: 1.016 });
  }
  json(splitConfig, { ...read(splitConfig), bones, meshes, regions, motion, constraints });
  const build = renderedProducer(project, 'current.rig', 'rig-parts rig --config');
  expect(build.move.command).toBe(rigCommand);
  const buildNotes = [
    `Use the separate rig config at ${splitConfig}. Keep the recorded bytes of the Parts-bound config ${config}.`,
    'For a physics-only wind clip in motion.animations_from, see node_modules/@rig-c/core/docs/AUTHORING.md#44-tracks--one-target-one-property.',
  ];
  expect(build.move.act).toBe(buildNotes.join('\n'));
  expect(build.text).toBe([`  [producer] (current.rig -> current.rig) ${runnableRig}`,
    ...buildNotes.map(line => `    ${line}`)].join('\n'));
  shell(build.move.runnable_command ?? build.move.command!);
  const check = renderedProducer(project, 'current.rig', 'rig-parts check --rig').move;
  shell(check.runnable_command ?? check.command!);
  project.recordRig(splitConfig);
  expect(currentRigConfigBinding(dir, read('project.json'))?.path).toBe(splitConfig);

  const render = renderedProducer(project, 'current.motion', 'rigc render');
  const renderCommand = `(cd ${shellWord(dir)} && rigc render --candidate outputs/rig/check/build --out outputs/motion.next --animation idle --fps '<frames-per-second>')`;
  const renderAct = 'Render the recorded rig at the requested sample rate (if declaring a loop-seam budget in specs/motion/loop-seam.json, write it first so next adds --loop-seam-bar and --loop-seam-cap), then record the staged motion.'
    + ' For a starting budget, use {"channel_delta":8,"pixels_above":0,"warmup_cap":12}.'
    + ' --max defaults to 256 pixels on the long side. Fill <frames-per-second> with the fps from the motion plan file plans/motion.md or the notes in proposal.json in the rig-parts propose --out folder (look for “once per ... idle at ... fps”).';
  expect(render.move.command).toBe(renderCommand);
  expect(render.move.act).toBe(renderAct);
  expect(render.text).toBe(`  [producer] (current.motion -> current.motion) ${renderCommand.replace('&& rigc', '&& bun x --no-install rigc')}\n    ${renderAct}`);
  const fps = (notes as string[]).join('\n').match(/idle at (\d+) fps/)?.[1];
  expect(fps).toBe('12');
  shell((render.move.runnable_command ?? render.move.command!).replace("'<frames-per-second>'", fps!));
  expect(read('outputs/motion.next/frames.json').sets).toEqual(expect.arrayContaining([expect.objectContaining({ fps: Number(fps) })]));
  create('record', 'motion', dir, '--from', 'outputs/motion.next');
  create('advance', 'direction', dir);

  const duration = (motion as JsonObject).duration!;
  create('plan', 'propose', 'direction', dir, '--file', write('plans/direction.md', 'Keep the camera fixed for one idle loop.\n'), '--by', 'agent');
  const background = 'inputs/background.png';
  cpSync(join(dir, parts, 'parts/background.png'), join(dir, background));
  create('input', 'add', background, dir, '--origin', 'Synthetic backdrop from Parts assemble.');
  const optionsPath = 'evidence/interview/post_composition.json';
  const options = JSON.parse(readFileSync(join(example, optionsPath), 'utf8')) as JsonObject;
  const at = project.now();
  json(optionsPath, { ...options, drafted_at: new Date(at).toISOString(), context: optionContext(read('project.json'), 'post-interview', at, dir) });
  create('interview-options', 'post_composition', dir, '--file', optionsPath);
  const words = 'Choose the centered synthetic take.';
  const wordsFile = join(dir, 'scratch/owner-words.txt');
  writeFileSync(wordsFile, words);
  create('interview-answer', 'post_composition', dir, '--set', optionsPath, '--sha256', sha256(readFileSync(join(dir, optionsPath))),
    '--pick', 'post_composition=keep', '--by', 'owner', '--owner-chat', wordsFile,
    '--said-at', new Date(project.now()).toISOString(), '--relayed-by', 'agent');
  create('plan', 'add', 'composition', dir, '--by', 'agent');
  const scenePath = 'specs/direction/compose-scene.json';
  const scene = JSON.parse(readFileSync(join(example, scenePath), 'utf8')) as JsonObject;
  json(scenePath, { ...scene, animations: { idle: { duration, tracks: [] } } });
  create('scene', 'stage-compose', dir, '--compose-scene', scenePath);
  create('scene', 'write', dir, '--compose-scene', scenePath);
  const intent = 'specs/direction/intent.json';
  json(intent, { take: { duration, loop: true }, citations: { composition: { guide: 'post_composition', asks: ['post_composition'], quote: words } } });
  create('direction', 'write', dir, '--file', intent);
  const compose = renderedProducer(project, 'current.direction', 'rig-parts compose --scene').move;
  shell(compose.runnable_command ?? compose.command!);
  create('record', 'direction', dir, '--from', 'outputs/direction.next', '--direction', 'specs/direction/direction.json');
  await withPublishedCurrentDirection(dir, project.now(), () => { create('advance', 'accepted', dir); });
  const accepted = JSON.parse(project.next('--json')) as NextReport;
  expect(accepted).toMatchObject({ stage: 'accepted', accepted: true, refusals: [] });
  expect(accepted.warnings ?? []).not.toContainEqual(expect.objectContaining({ code: 'OUTPUT_CONFIG_UNAFFECTED' }));
  expect(readFileSync(linkedPath)).toEqual(linkedBytes);
}, 60_000);

describe.each([['physics', true], ['no physics', false]] as const)('#1592 first rig build (%s)', (_plan, physics) => {
  const scratch = tempDir('create-1542-', { scope: 'suite' });
  let project: ReturnType<typeof riggingProject>;
  beforeAll(() => { project = riggingProject({ excluded: true, physics, followNext: true, scratch }); });

  test('follows next from recorded Parts through the first rig build', () => {
    project.prepareRigging();
    const pointer = 'For a physics-only wind clip in motion.animations_from, see node_modules/@rig-c/core/docs/AUTHORING.md#44-tracks--one-target-one-property.';
    expect(existsSync(join(project.dir, config))).toBe(false);
    expect(existsSync(join(project.dir, staged))).toBe(false);
    const first = project.next();
    const label = '  [producer] (current.rig -> current.rig) ';
    const build = first.split('\n').find(line => line.startsWith(label) && line.includes('rig-parts rig --config'));
    if (!build) throw new Error(first);
    const proposalCommand = shownProposal(first).replace("'<rig-config.json>'", config);
    project.json(config, { ...project.read(assembly),
      ...(physics ? { cloth: { bottomwear: { chains: 1, links: 2, wind: [2, 10], gravity: [5, 30] } } } : {}),
    });
    project.shell(proposalCommand);
    const { bones, meshes, regions, motion, constraints } = project.read(`${proposal}/proposal.json`);
    expect(Array.isArray(constraints) && constraints.some(entry =>
      entry !== null && typeof entry === 'object' && !Array.isArray(entry) && entry.type === 'physics')).toBe(physics);
    project.json(config, { ...project.read(config), bones, meshes, regions, motion,
      ...(constraints === undefined ? {} : { constraints }) });
    project.shell(build.slice(label.length).replace("'<rig-config.json>'", config));
    const built = project.next();
    expect(built).toContain('rig-parts check --rig');
    const observed = { earlier: project.walkOutputs.some(output => output.includes(pointer)),
      first: first.includes(pointer), built: built.includes(pointer) };
    expect(observed).toEqual({ earlier: false, first: physics, built: false });
  });
});

test('#1599 the printed rig draft keeps required sections without adding unplanned chains or proposal seams', () => {
  const project = riggingProject({ excluded: true, followNext: true, withSleeves: true });
  project.prepareRigging();
  const draft = renderedProducer(project, 'current.rig', 'rig-parts rig --config');
  expect(draft.text).toContain('Drop unused chains and unplanned motion or physics.');
  expect(draft.text).toContain('Leave notes and proposed motion_seams in the proposal.');
  const build = (draft.move.runnable_command ?? draft.move.command!).replace("'<rig-config.json>'", config);

  const seed = project.read(assembly);
  project.json(config, seed);
  project.shell(shownProposal(draft.text));
  const { bones, meshes, regions, motion, motion_seams, proposed_rig_scale } = project.read(`${proposal}/proposal.json`);
  expect(seed.motion_seams).toBeUndefined();
  expect(motion_seams).toEqual(expect.arrayContaining([expect.objectContaining({ part: 'torso', neighbour: 'sleeve_r' })]));
  expect(proposed_rig_scale).toBe((seed.assemble as JsonObject).rig_scale);

  const sections = { bones, meshes, regions, motion, proposed_rig_scale };
  project.json(config, { ...seed, ...sections, motion_seams });
  const stale = project.runShell(build);
  expect(stale.exitCode).toBe(1);
  expect(`${stale.stdout}\n${stale.stderr}`).toContain('ASSEMBLY_CONFIG_STALE');

  // Only the breath is planned. Keep the sleeve chains their meshes still reference,
  // and use a rigid skirt attachment so its unneeded chains can be removed.
  const { skirt: _skirt, ...keptMeshes } = meshes as JsonObject;
  const tracks = (motion as JsonObject).tracks as JsonObject[];
  expect(tracks).toContainEqual(expect.objectContaining({ chain: 'skirt_r' }));
  const breath = tracks.filter(track => track.bone === 'chest');
  expect(breath.length).toBeGreaterThan(0);
  project.json(config, {
    ...seed, proposed_rig_scale,
    bones: (bones as JsonObject[]).filter(bone => typeof bone.chain !== 'string' || !bone.chain.startsWith('skirt_')),
    meshes: keptMeshes, regions: { ...(regions as JsonObject), skirt: 'hip' },
    motion: { duration: (motion as JsonObject).duration, tracks: breath },
  });
  project.shell(build);
  expect(project.next()).toContain('rig-parts check --rig');
});

test('#1581 the wind clip pointer names a heading that exists in the pinned Core authoring guide', () => {
  const source = ['next.ts', 'next-layers-parts.ts', 'next-derive.ts']
    .map(file => readFileSync(join(import.meta.dir, '..', 'src', file), 'utf8')).join('\n');
  const match = /node_modules\/@rig-c\/core\/docs\/AUTHORING\.md#([^\s'.`]+)/.exec(source);
  expect(match?.[1]).toBe('44-tracks--one-target-one-property');
  const guide = readFileSync(join(import.meta.dir, '..', 'node_modules', '@rig-c', 'core', 'docs', 'AUTHORING.md'), 'utf8');
  const anchors = new Set(guide.split('\n').flatMap(line => {
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    return heading ? [(heading[1] as string).trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')] : [];
  }));
  expect(anchors.has(match?.[1] as string)).toBe(true);
});

test('#1550 next names the Parts, recipe, destination and manifest sources for depth prepare and bind', () => {
  const project = riggingProject({ excluded: true, followNext: true, addBottomwear: false });
  project.prepareRigging({ depth: true });
  const before = readFileSync(join(project.dir, 'project.json'));
  const record = JSON.parse(before.toString()) as JsonObject;
  const turn = collectItems(record, { collection: null }).find(item => item.id === 'turn');
  expect(turn?.state).toMatchObject({
    state: 'delegated', decided: true, answer: { agent_decision: { value: { mode: 'depth' } } },
  });
  // The motion cursor starts production rigging while current.rig is absent.
  const checked = checkProject(project.dir, undefined, { now: project.now() + 1, readOnly: true, rawStageReport: true });
  expect(checked).toMatchObject({ stage: 'motion', effective_stage: 'rigging', refusals: [] });
  const next = JSON.parse(project.next('--json')) as NextReport;
  expect(next).toMatchObject({ stage: 'motion', effective_stage: 'motion', refusals: [] });
  const prepare = next.moves.find(row => row.field === 'plan.steps[turn].moves[0]');
  const bind = next.moves.find(row => row.field === 'plan.steps[turn].moves[1]');
  const apply = next.moves.find(row => row.field === 'plan.steps[turn].moves[2]');
  for (const move of [prepare, bind, apply]) expect(move).toMatchObject({
    role: 'agent', awaits: 'current.rig', command: null,
  });
  expect(next.awaits).not.toContain('versions[].registration.depth');
  expect(prepare?.act).toContain('outputs/parts/rig for canonical current.parts');
  expect(prepare?.act).toContain('Author a separate rig-parts-depth/1 recipe');
  expect(prepare?.act).toContain('Choose an unused project-relative inference directory outside the input tree.');
  expect(bind?.act).toContain('parts[] row of the manifest.json written by depth-prepare');
  expect(bind?.act).toContain('use its part value and resolve its input path relative to that manifest');
  expect(bind?.act).toContain('map path declared for the part in the recipe, relative to the recipe file');
  expect(bind?.act).toContain('never bind an old map');
  expect(apply?.act).toContain('--source-sha256 <digest>');
  expect(apply?.act).toContain('replacementTreeDigest from @rig-c/parts/replace-parts');
  expect(apply?.act).toContain('rig-create record parts --from outputs/parts.next --replacement-record <receipt>');
  expect(apply?.act).toContain('Read replacement_record from outputs/parts.next/rig/parts.json');
  expect(apply?.act).toContain('rig-parts rig --parts outputs/parts/rig');
  expect(apply?.act).toContain('rig-create record rig --from outputs/rig.next --config <bundle>/config.json');
  expect(readFileSync(join(project.dir, 'project.json'))).toEqual(before);
});

test.each([['undeclared', false], ['declared', true]] as const)('#1612 printed rig check (%s)', (_case, declared) => {
  const project = riggingProject({ excluded: true, followNext: true, withSleeves: true });
  project.prepareRigging();
  const draft = renderedProducer(project, 'current.rig', 'rig-parts rig --config');
  const seed = project.read(assembly);
  project.json(config, seed);
  project.shell(shownProposal(draft.text));
  const { bones, meshes, regions, motion, proposed_rig_scale } = project.read(`${proposal}/proposal.json`);
  const { skirt: _skirt, ...keptMeshes } = meshes as JsonObject;
  const filename = 'idle requirements.json';
  const path = `specs/rig/${filename}`;
  if (declared) {
    expect(draft.text).toContain(stillParts);
    project.json(path, { spec: 'spine-parts-requirements/1', fps: 12, requirements: [],
      not_swinging: ['skirt', 'sleeve_r', 'sleeve_l'] });
  }
  // The synthetic torso needs a stronger breath than the exploratory proposal.
  const breath = ((motion as JsonObject).tracks as JsonObject[]).filter(track => track.bone === 'chest')
    .map(track => ({ ...track, amp: Number(track.amp) * 5 }));
  project.json(config, {
    ...seed, proposed_rig_scale,
    ...(declared ? { requirements: filename } : {}),
    bones: (bones as JsonObject[]).filter(bone => typeof bone.chain !== 'string' || !bone.chain.startsWith('skirt_')),
    meshes: keptMeshes, regions: { ...(regions as JsonObject), skirt: 'hip' },
    motion: { duration: (motion as JsonObject).duration, tracks: breath },
  });
  project.shell((draft.move.runnable_command ?? draft.move.command!).replace("'<rig-config.json>'", config));
  const check = renderedProducer(project, 'current.rig', 'rig-parts check --rig');
  const requirementFlag = declared ? ` --requirements ${shellWord(path)}` : '';
  expect(check.move.command).toBe(`(cd ${shellWord(project.dir)} && rig-parts check --rig ${staged} --parts ${parts} --source ${painting}${requirementFlag} --out ${staged}/check)`);
  const command = check.move.runnable_command ?? check.move.command!;
  const result = project.runShell(command);
  const output = `${result.stdout}\n${result.stderr}`;
  expect(result.exitCode, `${command}\n${output}`).toBe(declared ? 0 : 1);
  const failures = [...new Set(output.match(/(?<=FAIL  )CHECK_[A-Z_]+/g))].sort();
  expect(failures).toEqual(declared ? [] : ['CHECK_CARRIER_NOT_EXCITED', 'CHECK_TIP_OVER_ROOT']);
});
