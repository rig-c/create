import { beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject, collectItems } from '../src/check.ts';
import { type NextReport } from '../src/next.ts';
import { shellWord } from '../src/shell-word.ts';
import type { JsonObject } from '../src/templates.ts';
import { tempDir } from './helpers.ts';
import { recordCommand } from '../src/record.ts';
import { config, assembly, parts, painting, staged, proposal, stillParts, riggingProject, renderedProducer, shownProposal } from './issue-1542-rig-preparation-fixture.ts';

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

test.each(['outputs/rig.next/config.json', 'outputs/rig/config.json'])(
  '#1699 refuses a rig config inside the staged or recorded output (%s)', path => {
    const project = riggingProject();
    const file = join(project.dir, 'project.json');
    const before = readFileSync(file);
    expect(() => recordCommand(['rig', project.dir, '--from', staged, '--config', path], project.now()))
      .toThrow(expect.objectContaining({ code: 'RECORD_CONFIG_MISMATCH' }));
    expect(readFileSync(file)).toEqual(before);
    expect(existsSync(join(project.dir, staged))).toBe(false);
  },
);
