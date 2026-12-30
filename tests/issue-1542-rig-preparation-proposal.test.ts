import { expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { type Finding } from '../src/check.ts';
import { currentRigConfigBinding, sha256 } from '../src/current.ts';
import { type NextReport } from '../src/next.ts';
import { shellWord } from '../src/shell-word.ts';
import { currentStepPlan } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { tempDir } from './helpers.ts';
import { example, config, assembly, requirements, parts, painting, staged, proposal, stillParts, riggingProject, rigMove, shownProposal } from './issue-1542-rig-preparation-fixture.ts';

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
