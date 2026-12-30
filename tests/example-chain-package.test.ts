import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkExampleChain, validateChainSteps, type ChainStep } from '../scripts/generate-example-chain.ts';
import { type JsonObject } from '../src/templates.ts';
import { sha256 } from '../src/choices.ts';
import { LAST_NUMBERED_CREATE_RELEASE } from '../src/numbered-retirement.ts';
import { readPartsSections } from '../src/parts-sections.ts';
import { PINNED_PACKAGES, runningCreateVersion } from '../src/pins.ts';
import { checkProject, testClock } from './clock.ts';
import { shipped, readProject, questionSetWarning, numberedPinWarning } from './example-chain-fixture.ts';

test('the finished chain binds its own approved parts, package model and signed direction', () => {
  const checked = checkExampleChain(shipped, testClock.now());
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings).toEqual([numberedPinWarning, questionSetWarning]);
  const project = readProject();
  const versions = project.versions as JsonObject[];
  const rig = versions[0]!;
  const post = versions[1]!;
  const pkg = rig.review_package as JsonObject;
  const files = pkg.files as JsonObject[];
  const direction = JSON.parse(readFileSync(join(shipped, 'evidence/direction/v2.json'), 'utf8')) as JsonObject;
  const model = (direction.rig as JsonObject).model as JsonObject;
  expect(model.path).toBe('derived/review/v1/out/check/build/skeleton.model.json');
  expect(model.sha256).toBe(files.find(file => file.path === 'out/check/build/skeleton.model.json')!.sha256);
  expect(model.sha256).toBe(sha256(readFileSync(join(shipped, String(model.path)))));
  expect(post.rig_version).toBe(rig.n);
  const verdict = JSON.parse(readFileSync(join(shipped, 'evidence/parts-review.json'), 'utf8')) as {
    source: { files: { path: string; sha256: string }[] };
  };
  expect(verdict.source.files).toHaveLength(8);
  const manifest = JSON.parse(readFileSync(join(shipped, 'derived/drafts/chain/input/parts.json'), 'utf8')) as {
    painting_in_rig: { path: string; sha256: string };
  };
  const painting = verdict.source.files.filter(source => source.path.split('/input/')[1] === manifest.painting_in_rig.path);
  expect(painting).toHaveLength(1);
  expect(painting[0]!.sha256).toBe(manifest.painting_in_rig.sha256);
  expect(sha256(readFileSync(join(shipped, 'evidence', painting[0]!.path)))).toBe(painting[0]!.sha256);
  const partSources = verdict.source.files.filter(source => source !== painting[0]);
  expect(partSources).toHaveLength(7);
  for (const source of partSources) {
    const suffix = source.path.split('/input/')[1]!;
    const packaged = files.find(file => file.path === `out/${suffix}`)!;
    expect(packaged.sha256).toBe(source.sha256);
    expect(readFileSync(join(shipped, 'derived/review/v1', String(packaged.path))))
      .toEqual(readFileSync(join(shipped, 'evidence', source.path)));
  }
  const receipt = JSON.parse(readFileSync(join(shipped, 'chain.json'), 'utf8')) as { steps: ChainStep[]; stack_equals_painting: boolean };
  validateChainSteps(receipt.steps);
  expect(receipt.stack_equals_painting).toBe(true);
  expect(receipt.steps.filter(step => step.kind === 'writer')).toHaveLength(78);
  expect(receipt.steps.some(step => step.seed?.field === 'plan.steps')).toBe(false);
  expect(receipt.steps.some(step => step.seed?.field === 'plan.steps[seethrough].status' || step.seed?.field === 'plan.steps[assemble].status')).toBe(false);
  expect(receipt.steps.filter(step => step.command[1] === 'plan' && step.command[2] === 'add').map(step => step.command[3])).toEqual([
    'seethrough', 'assemble', 'bones', 'meshes', 'constraints', 'motion',
  ]);
  expect(receipt.steps.filter(step => step.command[1] === 'plan' && step.command[2] === 'revise').map(step => step.command[3])).toEqual([
    'bones', 'meshes', 'constraints', 'motion', 'camera', 'timing', 'composition',
  ]);
  expect(receipt.steps.filter(step => step.command[1] === 'step-status').map(step => [step.command[2], step.command[3]])).toEqual([
    ['seethrough', 'in-progress'], ['seethrough', 'at-checkpoint'], ['seethrough', 'done'],
    ['assemble', 'in-progress'], ['assemble', 'at-checkpoint'], ['assemble', 'done'],
  ]);
  expect(receipt.steps.some(step => step.command.slice(0, 4).join(' ') === 'rig-create input add inputs/painting.png')).toBe(true);
  expect(receipt.steps.some(step => step.command.slice(0, 4).join(' ') === 'rig-create input add inputs/background.png')).toBe(true);
  expect(receipt.steps.some(step => step.seed?.field === 'inputs[]')).toBe(false);
  expect(receipt.steps.some(step => step.seed?.field.startsWith('scenes'))).toBe(false);
  const sceneWrite = receipt.steps.findIndex(step => step.command.slice(0, 3).join(' ') === 'rig-create scene write');
  expect(sceneWrite).toBeGreaterThan(receipt.steps.findIndex(step => step.command.slice(0, 4).join(' ') === 'rig-create input add inputs/background.png'));
  expect(sceneWrite).toBeLessThan(receipt.steps.findIndex(step => step.command.slice(0, 3).join(' ') === 'rig-create direction write'));
  expect(direction.schema).toBe('rig-create/direction@2');
  expect(direction.scene).toEqual({ n: 1, path: 'evidence/scene/s1.json', sha256: (project.scenes as JsonObject[])[0]!.sha256 });
  const moves = project.advances as JsonObject[];
  const stages = ['plan-approved', 'parts', 'parts-review', 'rigging-interview', 'rigging', 'rig-review', 'post-interview', 'post', 'direction-review', 'accepted'];
  expect(moves.map(move => move.stage)).toEqual(stages);
  expect(receipt.steps.filter(step => step.command[1] === 'advance').map(step => step.command)).toEqual(
    stages.map(stage => ['rig-create', 'advance', stage,
      ...(stage === 'parts-review' ? ['--parts-check', 'evidence/parts-check.json', '--parts', 'derived/drafts/chain/input'] : [])]));
  const partsCheck = receipt.steps.find(step => step.step === 'parts-stage check report')!;
  expect(partsCheck.kind).toBe('producer');
  expect(partsCheck.output_sha256).toBe(sha256(readFileSync(join(shipped, 'evidence/parts-check.json'))));
  expect(moves.find(move => move.stage === 'parts-review')!.parts_check).toMatchObject({ path: 'evidence/parts-check.json', parts: 'derived/drafts/chain/input', exit_code: 0 });
  expect(receipt.steps.some(step => step.seed?.field === 'project.stage')).toBe(false);
  expect(receipt.steps.every(step => step.exit === 0)).toBe(true);
  expect(receipt.steps.some(step => step.command.join(' ') === 'rig-create direction check 2 --json')).toBe(true);
  const split = receipt.steps.find(step => step.seed?.field === 'split.parts')!;
  expect(receipt.steps[split.seed!.first_consumer]!.command[1]).toBe('split-captions');
  const partsVerdict = receipt.steps.find(step => step.step === 'synthetic review-tool parts verdict (tests/parts-package.ts)')!;
  expect(partsVerdict.kind).toBe('producer');
  expect(partsVerdict.output_sha256).toBe(sha256(readFileSync(join(shipped, 'evidence/parts-review.json'))));
  const rigReview = receipt.steps.findIndex(step => step.command[1] === 'signoff' && step.command[2] === 'rig-review');
  for (const id of ['camera', 'timing', 'composition']) {
    const index = receipt.steps.findIndex(step => step.seed?.field === `plan.steps[${id}]`);
    expect(index).toBeGreaterThan(rigReview);
    expect(index).toBeLessThan(receipt.steps[index]!.seed!.first_consumer);
    expect(receipt.steps[index]!.seed!.first_consumer_command).toEqual(['rig-create', 'interview-options', 'camera_depth']);
  }
  for (const name of ['rig-review', 'direction-review']) {
    const signoff = (project.signoffs as JsonObject[]).find(s => s.stage === name)!;
    expect(signoff.target).toBeDefined();
  }
});

// #981: packaged parts are no longer compared with the parts approval; the package integrity guard still binds them.
test.each([
  ['out/parts.json', 'REVIEW_PACKAGE_CHANGED'],
  ['out/parts/torso.png', 'REVIEW_PACKAGE_CHANGED'],
])('the chain actually exercises the identity guard for %s', (path, code) => {
  const candidate = readProject();
  const pkg = (candidate.versions as JsonObject[])[0]!.review_package as JsonObject;
  const file = (pkg.files as JsonObject[]).find(file => file.path === path)!;
  // Alter the candidate identity only. Never rewrite or rebind retained files.
  file.sha256 = 'f'.repeat(64);
  expect(checkProject(shipped, candidate).refusals.map(finding => finding.code)).toContain(code);
});

test('generator --check verifies every frozen file hash, reader result and checkpoint against the baseline', () => {
  const root = mkdtempSync(join(tmpdir(), 'chain-reproduce-'));
  const inventory = (dir: string, prefix = ''): Record<string, string> => {
    const result: Record<string, string> = {};
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) Object.assign(result, inventory(join(dir, entry.name), name));
      else result[name] = sha256(readFileSync(join(dir, entry.name)));
    }
    return result;
  };
  try {
    const script = join(import.meta.dir, '../scripts/generate-example-chain.ts');
    const command = Bun.spawnSync([process.execPath, script, join(root, 'checked'), '--check'], { stdout: 'pipe', stderr: 'pipe', timeout: 30_000 });
    expect(command.stderr.toString()).toBe('');
    expect(command.exitCode).toBe(0);
    expect(command.stdout.toString()).toContain('example chain: 439 file hashes, 5 reader results and 6 checkpoints match');
    const expected = inventory(shipped);
    const checkpoints = JSON.parse(readFileSync(join(shipped, 'chain.json'), 'utf8')).checkpoints as { name: string }[];
    const producerVersion = readPartsSections(shipped).version;
    for (const prefix of ['', ...checkpoints.map(({ name }) => `checkpoints/${name}/`)]) {
      const manifestPath = `${prefix}package.json`;
      const manifest = JSON.parse(readFileSync(join(shipped, manifestPath), 'utf8')) as { dependencies: Record<string, string> };
      expect(manifest.dependencies['@rig-c/create']).toBe(LAST_NUMBERED_CREATE_RELEASE);
      const historicalParts = manifest.dependencies['@rig-c/parts'];
      manifest.dependencies['@rig-c/create'] = runningCreateVersion();
      manifest.dependencies['@rig-c/core'] = PINNED_PACKAGES['@rig-c/core'];
      manifest.dependencies['@rig-c/parts'] = PINNED_PACKAGES['@rig-c/parts'];
      expected[manifestPath] = sha256(Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));

      const projectPath = `${prefix}project.json`;
      const project = readFileSync(join(shipped, projectPath), 'utf8');
      const questionSet = `waypoints read from @rig-c/parts ${historicalParts})`;
      expect(project).toContain(questionSet);
      expected[projectPath] = sha256(Buffer.from(project.replace(questionSet, `waypoints read from @rig-c/parts ${producerVersion})`)));
    }
    expect(inventory(join(root, 'checked'))).toEqual(expected);
  } finally { rmSync(root, { recursive: true }); }
}, 60_000);

test('the labelled draft, package and production model retain a producer-made mesh on unchanged parts', () => {
  for (const path of ['derived/drafts/chain/out/mesh_report.json', 'derived/review/v1/out/rig/mesh_report.json', 'outputs/v1/out/rig/mesh_report.json']) {
    const report = JSON.parse(readFileSync(join(shipped, path), 'utf8')) as { part: string; vertices: number; triangles: number }[];
    expect(report).toContainEqual(expect.objectContaining({ part: 'torso' }));
    expect(report.find(part => part.part === 'torso')!.vertices).toBeGreaterThan(0);
    expect(report.find(part => part.part === 'torso')!.triangles).toBeGreaterThan(0);
  }
  for (const path of ['derived/drafts/chain/out/check/build/skeleton.model.json', 'derived/review/v1/out/check/build/skeleton.model.json', 'outputs/v1/out/check/build/skeleton.model.json']) {
    const model = JSON.parse(readFileSync(join(shipped, path), 'utf8')) as { skins: { attachments: Record<string, Record<string, { kind: string; triangles: number[] }>> }[] };
    const attachments = model.skins.flatMap(skin => Object.values(skin.attachments).flatMap(slot => Object.entries(slot)));
    const torso = attachments.find(([name]) => name === 'torso')![1];
    expect(torso.kind).toBe('mesh');
    expect(torso.triangles.length).toBeGreaterThan(0);
  }
});


test('agent-authored inputs are declared at their true position before public writer consumption', () => {
  const chain = JSON.parse(readFileSync(join(shipped, 'chain.json'), 'utf8')) as { steps: ChainStep[] };
  const inputs: [string, string[]][] = [
    ['evidence/approval.txt', ['rig-create', 'signoff', 'interview']],
    ['inputs/painting.png', ['rig-create', 'interview-options', 'rig_type']],
    ['evidence/split-config.json', ['rig-create', 'split-captions']],
    ['evidence/setup.png', ['rig-create', 'review-package', '1']],
    ['evidence/v1/config.json', ['rig-create', 'review-package', '1']],
    ['inputs/background.png', ['rig-create', 'input', 'add', 'inputs/background.png']],
    ['evidence/scene-citations.json', ['rig-create', 'scene', 'write']],
    ['evidence/direction-input.json', ['rig-create', 'direction', 'write']],
  ];
  for (const id of ['rig_type', 'reference', 'seethrough', 'assemble', 'bones', 'meshes', 'constraints', 'turn', 'motion', 'camera_depth', 'post_timing', 'post_composition']) {
    const path = `evidence/interview/${id}.json`;
    inputs.push([path, ['rig-create', 'interview-options', id]]);
    const draft = chain.steps.find(step => step.step === `agent-drafted option set ${id}`)!;
    expect(draft.kind).toBe('producer');
    expect(draft.authored_by).toBe('agent');
    expect(draft.command).toEqual(['agent', 'draft', path]);
    expect(draft.output_path).toBe(path);
  }
  for (const [name, consumer] of [
    ['retain labelled draft inputs and outputs', ['rig-create', 'draft-rig']],
    ['retain production inputs, outputs and setup evidence', ['rig-create', 'review-package', '1']],
  ] as const) {
    const copy = chain.steps.find(step => step.step === name)!;
    for (const path of Object.keys(copy.outputs!)) inputs.push([path, [...consumer]]);
  }
  for (const [path, consumer] of inputs) {
    const producer = chain.steps.findIndex(step => step.outputs?.[path] !== undefined);
    const writer = chain.steps.findIndex(step => consumer.every((arg, index) => step.command[index] === arg));
    expect(producer).toBeGreaterThanOrEqual(0);
    expect(producer).toBeLessThan(writer);
    expect(chain.steps[producer]!.outputs![path]).toBe(sha256(readFileSync(join(shipped, path))));
  }
});
