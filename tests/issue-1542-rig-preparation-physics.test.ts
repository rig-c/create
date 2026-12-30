import { expect, test } from 'bun:test';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { optionContext } from '../src/choices.ts';
import { currentRigConfigBinding, sha256 } from '../src/current.ts';
import { type NextReport } from '../src/next.ts';
import { shellWord } from '../src/shell-word.ts';
import type { JsonObject } from '../src/templates.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { example, config, splitConfig, requirements, parts, painting, staged, proposal, reason, stillParts, riggingProject, renderedProducer, rigMove, shownProposal, stageShownRig } from './issue-1542-rig-preparation-fixture.ts';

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
