import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyChainSeed, checkExampleChain, validateChainSteps, type ChainStep } from '../scripts/generate-example-chain.ts';
import { readTemplate, type JsonObject } from '../src/templates.ts';
import { collectItems } from '../src/check.ts';
import { nextProject } from '../src/next.ts';
import { optionContext, sha256 } from '../src/choices.ts';
import { stepHash } from '../src/step-hash.ts';
import { LAST_NUMBERED_CREATE_RELEASE } from '../src/numbered-retirement.ts';
import { readPartsSections } from '../src/parts-sections.ts';
import { PINNED_PACKAGES, runningCreateVersion } from '../src/pins.ts';
import { checkProject, interviewAnswerCommand, interviewOptionsCommand, signoffCommand, testClock } from './clock.ts';
import { clockedCli, ownerChatArgs } from './helpers.ts';
import { copyWithRunningCreatePin, copyWithRunningPins } from './copied-create-pin.ts';

const hash = 'a'.repeat(64);
function receipt(): ChainStep[] {
  return [
    { kind: 'seed', step: 'declare plan', command: [], exit: 0, output_sha256: hash, consumes: [], bindings: {},
      seed: { field: 'plan.steps', value: [], citation: 'docs/PROJECT.md:450', first_consumer: 1,
        first_consumer_command: ['rig-create', 'signoff', 'plan-approved'] } },
    { kind: 'writer', step: 'approve plan', command: ['rig-create', 'signoff', 'plan-approved'], exit: 0,
      output_sha256: hash, consumes: ['declare plan'], bindings: { 'plan.steps': hash } },
  ];
}

test('a declared seed precedes its own binding consumer', () => {
  expect(() => validateChainSteps(receipt())).not.toThrow();
  const steps = receipt();
  steps.reverse();
  expect(() => validateChainSteps(steps)).toThrow('seed must precede its declared first consumer');
});

test('the real generator seed path rejects a mislabelled apply before changing the source record', () => {
  const project = readTemplate('project.json');
  const original = structuredClone(project);
  expect(() => applyChainSeed(project, 'inputs[]', [], candidate => {
    candidate.inputs = [];
    (candidate.signoffs as JsonObject[]).push({ stage: 'interview', by: 'user' });
  })).toThrow('seed changes a path outside its declared field');
  expect(project).toEqual(original);
  expect(() => applyChainSeed(project, 'inputs[]', [], candidate => {
    candidate.inputs = ['different inventory'];
  })).toThrow('written subtree differs from declared value');
  (project.plan as JsonObject).steps = [{ id: 'assemble', status: 'pending' }];
  const renamed = { id: 'camera', status: 'pending' };
  expect(() => applyChainSeed(project, 'plan.steps[camera]', renamed, candidate => {
    (candidate.plan as JsonObject).steps = [renamed];
  })).toThrow('seed changes a path outside its declared field');
});

test('status seeds on the real generator path reject backward and unsupported progress', () => {
  const project = readTemplate('project.json');
  (project.plan as JsonObject).steps = [{ id: 'assemble', status: 'done' }];
  const setStatus = (value: string): void => {
    applyChainSeed(project, 'plan.steps[assemble].status', value, candidate => {
      ((candidate.plan as JsonObject).steps as JsonObject[])[0]!.status = value;
    });
  };
  expect(() => setStatus('pending')).toThrow('status must move forward to a supported value');
  expect(() => setStatus('invented-status')).toThrow('status must move forward to a supported value');
});

test('the real generator seed path preserves the fields a plan signature bound', () => {
  const project = readTemplate('project.json');
  const step: JsonObject = { id: 'assemble', status: 'pending', bar: 'original bar', checkpoint: null };
  (project.plan as JsonObject).steps = [step];
  project.signoffs = [{ stage: 'plan-approved', step_hashes: { assemble: stepHash(step) } }];
  const changed = { ...step, bar: 'changed bar' };
  expect(() => applyChainSeed(project, 'plan.steps[assemble]', changed, candidate => {
    (candidate.plan as JsonObject).steps = [changed];
  })).toThrow('seed changes a signed plan');
  expect(() => applyChainSeed(project, 'plan.steps', [], candidate => {
    (candidate.plan as JsonObject).steps = [];
  })).toThrow('seed changes a signed plan');
  const progressed = applyChainSeed(project, 'plan.steps[assemble].status', 'done', candidate => {
    ((candidate.plan as JsonObject).steps as JsonObject[])[0]!.status = 'done';
  });
  expect(stepHash(((progressed.plan as JsonObject).steps as JsonObject[])[0]!)).toBe(stepHash(step));
});

test('a seed declares its actual consuming command and that command must run after it', () => {
  const steps = receipt();
  steps[0]!.seed!.first_consumer_command = ['rig-create', 'review-package'];
  expect(() => validateChainSteps(steps)).toThrow('seed must precede its declared first consumer');
});

test('a seed cannot change an already-bound field or byte', () => {
  const steps = receipt();
  steps.unshift({ kind: 'writer', step: 'earlier binding', command: ['rig-create'], exit: 0,
    output_sha256: hash, consumes: [], bindings: { 'plan.steps[assemble].bar': hash } });
  steps[1]!.seed!.first_consumer = 2;
  expect(() => validateChainSteps(steps)).toThrow('seed changes an already-bound field or byte');
  const inputs = receipt();
  inputs[0]!.seed!.field = 'inputs[]';
  inputs[0]!.seed!.value = [{ path: 'inputs/painting.png', sha256: hash, bytes: 8, origin: 'synthetic' }];
  inputs.unshift({ kind: 'writer', step: 'bind source', command: ['rig-create'], exit: 0,
    output_sha256: hash, consumes: [], bindings: { 'inputs[]': hash } });
  inputs[1]!.seed!.first_consumer = 2;
  expect(() => validateChainSteps(inputs)).toThrow('seed changes an already-bound field or byte');
});

test('a seed cannot set a binding record, including one nested in an allowed declaration', () => {
  const steps = receipt();
  steps[0]!.seed!.field = 'signoffs';
  expect(() => validateChainSteps(steps)).toThrow('seeded binding field');
  steps[0]!.seed!.field = 'versions[]';
  steps[0]!.seed!.value = { n: 1, review_package: { files: [] } };
  expect(() => validateChainSteps(steps)).toThrow('seeded binding field');
});

test('stage seeds are refused by the mutation path and receipt validator', () => {
  const project = readTemplate('project.json');
  expect(() => applyChainSeed(project, 'project.stage', 'parts', candidate => { candidate.stage = 'parts'; })).toThrow('unsupported seed kind');
  const steps = receipt();
  steps[0]!.seed!.field = 'project.stage';
  steps[0]!.seed!.value = 'parts';
  expect(() => validateChainSteps(steps)).toThrow('unsupported seed kind');
});

test('the ordinary check rejects an invalid seeded value', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chain-invalid-'));
  try {
    const project = readTemplate('project.json');
    project.stage = 'invented-stage';
    writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project)}\n`);
    expect(() => checkExampleChain(dir, testClock.now())).toThrow('STAGE_UNKNOWN');
  } finally { rmSync(dir, { recursive: true }); }
});

const shipped = join(import.meta.dir, '../templates/example-chain');
function readProject(): JsonObject {
  return JSON.parse(readFileSync(join(shipped, 'project.json'), 'utf8')) as JsonObject;
}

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

interface CheckpointDeclaration {
  schema: string;
  stage: number;
  name: string;
  chain_step: number;
  pending: { act: string; commands: string[]; command_roles: string[]; awaits: string[] };
  expected_findings: { refusals: { code: string; path: string }[]; warnings: unknown[] };
  project_sha256: string;
  files: { path: string; sha256: string }[];
}

const questionSetWarning = expect.objectContaining({ code: 'QUESTION_SET_STALE', path: 'interview.question_set' });
const numberedPinWarning = expect.objectContaining({
  code: 'CREATE_PIN_MISMATCH',
  path: 'package.json.dependencies[@rig-c/create]',
  message: expect.stringContaining(`(@rig-c/create@${LAST_NUMBERED_CREATE_RELEASE}) to keep writing on the numbered path`),
});

function fileInventory(dir: string, prefix = ''): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(result, fileInventory(join(dir, entry.name), path));
    else result[path] = sha256(readFileSync(join(dir, entry.name)));
  }
  return result;
}

test.each([
  ['0a-interview-options', 0, 8, 'parts', 4],
  ['0b-plan-pending', 0, 26, 'parts', 0],
  ['1-parts-verdict', 1, 39, 'parts', 0],
  ['2-rigging-answers', 2, 49, 'rigging', 5],
  ['3-rig-review', 3, 78, 'rigging', 0],
  ['4-direction-post', 4, 102, 'motion', 0],
] as const)('checkpoint %s preserves its complete prefix and pending state', (name, stage, index, projectStage, count) => {
  const root = join(shipped, 'checkpoints', name);
  const declaration = JSON.parse(readFileSync(`${root}.json`, 'utf8')) as CheckpointDeclaration;
  const chain = JSON.parse(readFileSync(join(shipped, 'chain.json'), 'utf8')) as {
    checkpoints: { stage: number; name: string; chain_step: number }[];
    steps: ChainStep[];
  };
  expect(declaration.schema).toBe('rig-create/example-checkpoint@1');
  expect(declaration.stage).toBe(stage);
  expect(declaration.chain_step).toBe(index);
  expect(chain.checkpoints).toContainEqual({ stage, name, chain_step: index });
  expect(declaration.project_sha256).toBe(sha256(readFileSync(join(root, 'project.json'))));
  expect(fileInventory(root)).toEqual(Object.fromEntries(declaration.files.map(file => [file.path, file.sha256])));
  expect(declaration.files.every(file => !file.path.startsWith('checkpoints/') && file.path !== 'chain.json')).toBe(true);
  const report = checkProject(root, undefined, { runningCreateVersion: LAST_NUMBERED_CREATE_RELEASE });
  expect(report.stage).toBe(projectStage);
  expect(report.refusals).toHaveLength(count);
  expect(report.warnings).toEqual([...declaration.expected_findings.warnings, questionSetWarning]);
  expect(report.refusals.map(({ code, path }) => ({ code, path }))).toEqual(
    declaration.expected_findings.refusals.map(({ code, path }) => ({ code, path })),
  );
  for (const finding of report.refusals) {
    expect(finding.code).toBe('INTERVIEW_INCOMPLETE');
    expect(finding.message).toContain(`not answered yet in stage ${projectStage}; propose the `);
  }
  const live = checkProject(root);
  expect(live.refusals).toEqual(report.refusals);
  expect(live.warnings).toEqual([numberedPinWarning, ...declaration.expected_findings.warnings, questionSetWarning]);
  expect(declaration.pending.commands[0].split(' --sha256 ')[0]).toBe(chain.steps[index]!.command.join(' ').split(' --sha256 ')[0]!);
  expect(declaration.pending.command_roles).toHaveLength(declaration.pending.commands.length);
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const signoffs = project.signoffs as JsonObject[];
  const closingStages: Record<string, string> = {
    '0a-interview-options': 'interview',
    '0b-plan-pending': 'plan-approved',
    '1-parts-verdict': 'parts-review',
    '2-rigging-answers': 'rigging-interview',
    '3-rig-review': 'rig-review',
    '4-direction-post': 'direction-review',
  };
  const awaited = closingStages[name];
  expect(signoffs.some(signoff => signoff.stage === awaited)).toBe(false);
  if (stage === 0) {
    expect(Object.keys(fileInventory(root)).some(path => path.endsWith('skeleton.model.json'))).toBe(false);
    expect(declaration.files.some(file => file.path.endsWith('skeleton.model.json'))).toBe(false);
  }
  if (name === '0a-interview-options') {
    expect(report.refusals.map(finding => [finding.code, finding.path])).toEqual([
      ['INTERVIEW_INCOMPLETE', 'interview.framing[rig_type].answer'],
      ['INTERVIEW_INCOMPLETE', 'interview.framing[reference].answer'],
      ['INTERVIEW_INCOMPLETE', 'interview.waypoints[seethrough].guide'],
      ['INTERVIEW_INCOMPLETE', 'interview.waypoints[assemble].guide'],
    ]);
    expect((project.plan as JsonObject).steps).toEqual([]);
    expect(declaration.pending.command_roles).toEqual([
      'human', 'agent', 'agent', 'human', 'agent', 'agent', 'human', 'agent', 'agent', 'human',
      'agent', 'agent', 'agent', 'agent', 'agent', 'agent', 'human',
    ]);
  }
  if (name === '0b-plan-pending') {
    expect(report.refusals).toEqual([]);
    expect(((project.plan as JsonObject).steps as JsonObject[]).map(step => step.id)).toEqual([
      'seethrough', 'assemble', 'bones', 'meshes', 'constraints', 'motion',
    ]);
    expect(declaration.pending.commands).toEqual(['rig-create signoff plan-approved --by user --verbatim-file evidence/approval.txt']);
    expect(declaration.pending.command_roles).toEqual(['human']);
  }
  if (stage === 1) {
    expect(report.refusals).toEqual([]);
    expect(declaration.files.some(file => file.path === 'evidence/parts-review.json')).toBe(false);
    expect(declaration.files.some(file => file.path === 'evidence/structure-chain.json')).toBe(false);
    expect(declaration.pending.command_roles).toEqual(['producer', 'agent', 'agent', 'producer', 'human', 'agent', 'human']);
  }
  if (stage === 2) {
    expect(report.refusals.map(finding => [finding.code, finding.path])).toEqual(
      ['bones', 'meshes', 'constraints', 'turn', 'motion'].map(id => ['INTERVIEW_INCOMPLETE', `interview.waypoints[${id}].guide`]));
    expect(declaration.pending.command_roles).toEqual(['human', 'agent', 'agent', 'human', 'agent', 'agent', 'human', 'agent', 'agent', 'human', 'agent', 'agent', 'human',
      'agent', 'agent', 'agent', 'agent', 'human']);
  }
  if (stage === 3) {
    expect(report.refusals).toEqual([]);
    expect((project.versions as JsonObject[])[0]!.verdicts).toEqual([]);
  }
  if (stage === 1 || stage === 4) {
    expect(declaration.pending.awaits).toContain('project.stage');
    expect(declaration.pending.commands).toContain(`rig-create advance ${stage === 1 ? 'parts-review' : 'direction-review'}${stage === 1 ? ' --parts-check evidence/parts-check.json --parts derived/drafts/chain/input' : ''}`);
  }
  if (stage === 4) {
    expect(report.refusals).toEqual([]);
    expect((project.versions as JsonObject[]).some(version => version.kind === 'post')).toBe(false);
    expect(declaration.files.some(file => file.path === 'evidence/direction-input.json')).toBe(false);
    expect(project.scenes).toBeUndefined();
    expect(declaration.files.some(file => file.path === 'inputs/background.png')).toBe(false);
    expect(declaration.pending.commands[0]).toBe('copy parts-producer background part inputs/background.png');
    expect(declaration.pending.commands).toContain('agent draft evidence/direction-input.json');
    expect(declaration.pending.command_roles).toEqual(['producer', 'human', 'agent', 'human', 'agent', 'human', 'agent', 'human', 'human', 'human']);
  }
});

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

test.each(['0a-interview-options', '2-rigging-answers'])('pending answers in %s use available drafted files and run-time hashes', name => {
  const declaration = JSON.parse(readFileSync(join(shipped, 'checkpoints', `${name}.json`), 'utf8')) as CheckpointDeclaration;
  const available = new Set(declaration.files.map(file => file.path));
  for (const command of declaration.pending.commands) {
    if (command.startsWith('agent draft ')) available.add(command.slice('agent draft '.length));
    if (command.startsWith('rig-create interview-options ')) expect(available.has(command.split(' --file ')[1]!)).toBe(true);
    if (command.startsWith('rig-create interview-answer ')) {
      const path = command.split(' --set ')[1]!.split(' ')[0]!;
      expect(available.has(path)).toBe(true);
      expect(command).toContain(`--sha256 <sha256 of ${path}>`);
      expect(command).not.toMatch(/--sha256 [a-f0-9]{64}/);
    }
  }
});

test.each(['0a-interview-options', '0b-plan-pending', '2-rigging-answers'])('%s pending writers succeed at the real clock with retained producer inputs', name => {
  const dir = mkdtempSync(join(tmpdir(), 'chain-pending-'));
  const declaration = JSON.parse(readFileSync(join(shipped, 'checkpoints', `${name}.json`), 'utf8')) as CheckpointDeclaration;
  const chain = JSON.parse(readFileSync(join(shipped, 'chain.json'), 'utf8')) as { steps: ChainStep[] };
  const acts = chain.steps.slice(declaration.chain_step, declaration.chain_step + declaration.pending.commands.length);
  try {
    copyWithRunningPins(join(shipped, 'checkpoints', name), dir);
    for (const step of acts) {
      if (step.kind === 'producer') {
        for (const [path, hash] of Object.entries(step.outputs!)) {
          const bytes = readFileSync(join(shipped, path));
          expect(sha256(bytes)).toBe(hash);
          mkdirSync(dirname(join(dir, path)), { recursive: true });
          writeFileSync(join(dir, path), bytes);
        }
        continue;
      }
      expect(step.kind).toBe('writer');
      const args = step.command.slice(1);
      const hashIndex = args.indexOf('--sha256');
      if (hashIndex >= 0) args[hashIndex + 1] = sha256(readFileSync(join(dir, args[args.indexOf('--set') + 1]!)));
      const checkpointIndex = args.indexOf('--checkpoint-proposed');
      if (checkpointIndex >= 0) {
        const recordPath = join(dir, 'project.json');
        const original = readFileSync(recordPath);
        const retired = Bun.spawnSync([process.execPath, ...clockedCli(), ...args], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
        expect(retired.exitCode).toBe(2);
        expect(retired.stderr.toString()).toContain('PLAN_OPTION_INVALID');
        expect(readFileSync(recordPath)).toEqual(original);
        // Replay the authoring step without the retired flag. The sealed command stays in the checkpoint.
        args.splice(checkpointIndex, 2);
      }
      const result = Bun.spawnSync([process.execPath, ...clockedCli(), ...args], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
      expect(result.stderr.toString()).toBe('');
      expect(result.exitCode).toBe(0);
    }
    const report = checkProject(dir);
    // #981: a stage that lags its signoffs is no longer a finding; the pending advance is the agent's next move.
    expect(report.refusals.map(f => f.code)).toEqual([]);
    expect(report.warnings.map(f => f.code)).toEqual([]);
  } finally { rmSync(dir, { recursive: true }); }
}, 30_000);

test.each(['1-parts-verdict', '3-rig-review', '4-direction-post'])('%s retired numbered verdict and signoff writers refuse with NUMBERED_WRITER_REMOVED', name => {
  const dir = mkdtempSync(join(tmpdir(), 'chain-retired-pending-'));
  const declaration = JSON.parse(readFileSync(join(shipped, 'checkpoints', `${name}.json`), 'utf8')) as CheckpointDeclaration;
  const chain = JSON.parse(readFileSync(join(shipped, 'chain.json'), 'utf8')) as { steps: ChainStep[] };
  const acts = chain.steps.slice(declaration.chain_step, declaration.chain_step + declaration.pending.commands.length);
  const retired = acts.filter(step => step.kind === 'writer' && (
    step.command[1] === 'parts-review'
    || step.command[1] === 'review'
    || (step.command[1] === 'signoff' && ['parts-review', 'rig-review', 'direction-review'].includes(step.command[2]!))
  ));
  expect(retired.length).toBeGreaterThan(0);
  try {
    copyWithRunningPins(join(shipped, 'checkpoints', name), dir);
    const before = readFileSync(join(dir, 'project.json'));
    for (const step of retired) {
      const result = Bun.spawnSync([process.execPath, ...clockedCli(), ...step.command.slice(1)], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
      expect(result.exitCode).toBe(2);
      expect(result.stderr.toString()).toContain('NUMBERED_WRITER_REMOVED:');
      expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
    }
  } finally { rmSync(dir, { recursive: true }); }
}, 30_000);

test('the parts-review structure snapshot is written by structure-snapshot after the verdict, not authored by hand', () => {
  const chain = JSON.parse(readFileSync(join(shipped, 'chain.json'), 'utf8')) as { steps: ChainStep[] };
  const path = 'evidence/structure-chain.json';
  const at = (command: string[]): number => chain.steps.findIndex(step => command.every((arg, index) => step.command[index] === arg));
  const writer = at(['rig-create', 'structure-snapshot']);
  expect(chain.steps[writer]!.kind).toBe('writer');
  expect(chain.steps[writer]!.output_path).toBe(path);
  expect(chain.steps[writer]!.output_sha256).toBe(sha256(readFileSync(join(shipped, path))));
  expect(chain.steps.some(step => step.outputs?.[path] !== undefined)).toBe(false);
  expect(at(['partsPackage'])).toBeLessThan(writer);
  expect(writer).toBeLessThan(at(['rig-create', 'signoff', 'parts-review']));
  const config = JSON.parse(readFileSync(join(shipped, 'derived/drafts/chain/config.json'), 'utf8')) as { meshes: Record<string, unknown> };
  const snapshot = JSON.parse(readFileSync(join(shipped, path), 'utf8')) as { entries: { path: string; value: unknown }[] };
  expect(snapshot.entries).toEqual(Object.entries(config.meshes).map(([part, value]) => ({ path: `/meshes/${part}`, value })));
});

test.each([
  ['plan-approved', 'rig_type', ['interview']],
  ['parts', 'rig_type', ['interview']],
  ['accepted', 'rig_type', ['interview']],
  ['accepted', 'assemble', ['interview', 'plan-approved']],
] as const)('correct %s answer %s and re-sign only its bindings', (stage, question, approvals) => {
  const root = mkdtempSync(join(tmpdir(), 'create-correction-'));
  const dir = join(root, 'chain');
  const now = Date.parse('2026-11-21T00:00:00Z');
  testClock.set(now);
  try {
    const source = stage === 'accepted' ? shipped : join(shipped, 'checkpoints',
      stage === 'parts' ? '1-parts-verdict' : '0b-plan-pending');
    copyWithRunningCreatePin(source, dir);
    const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
    const baseline = checkProject(dir);
    expect(baseline.refusals).toEqual([]);
    expect(baseline.effective_stage).toBe(stage === 'plan-approved' ? 'parts' : stage);
    const item = collectItems(project, { collection: null }).find(item => item.id === question)!;
    const binding = ((item.raw as JsonObject).choice as JsonObject).set as JsonObject;
    const set = JSON.parse(readFileSync(join(dir, String(binding.path)), 'utf8')) as JsonObject;
    set.id = 'synthetic-correction';
    set.drafted_at = new Date(now - 1000).toISOString();
    set.context = optionContext(project, String(set.stage), now - 1000, dir);
    const path = 'evidence/interview/synthetic-correction.json';
    const bytes = JSON.stringify(set);
    writeFileSync(join(dir, path), bytes);
    interviewOptionsCommand([question, dir, '--file', path]);
    const words = join(dir, 'approval.txt');
    writeFileSync(words, 'Keep the shown options in the corrected record.');
    const picks = (set.asks as JsonObject[]).flatMap(ask => ['--pick', `${String(ask.id)}=keep`]);
    const args = [question, dir, '--set', path, '--sha256', sha256(Buffer.from(bytes)), '--by', 'user',
      ...picks, ...ownerChatArgs(words)];
    const before = readFileSync(join(dir, 'project.json'));
    const wrongSet = [...args];
    wrongSet[wrongSet.indexOf('--sha256') + 1] = '0'.repeat(64);
    expect(() => interviewAnswerCommand(wrongSet)).toThrow(expect.objectContaining({
      code: 'INTERVIEW_OPTIONS_STALE',
    }));
    expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
    interviewAnswerCommand(args);
    const stale = checkProject(dir).refusals.filter(finding => finding.code === 'SIGNOFF_ANSWERS_STALE');
    expect(stale.map(finding => finding.path)).toEqual(approvals.map(approval =>
      `signoffs[${(project.signoffs as JsonObject[]).findIndex(s => s.stage === approval)}].answer_hashes[${question}]`));
    const moves = nextProject(dir, now).moves;
    const reSign = moves.filter(move => move.command?.startsWith('rig-create signoff '));
    expect(reSign.map(move => move.command?.split(' ')[2])).toEqual([...approvals]);
    for (const move of reSign) {
      expect(move.role).toBe('human');
      expect(move.command).toContain('--owner-chat');
    }
    for (const approval of approvals) {
      expect(signoffCommand([approval, dir, '--by', 'user', ...ownerChatArgs(words)]).exit).toBe(0);
    }
    const result = checkProject(dir);
    expect(result.refusals).toEqual([]);
    expect(result.warnings).toEqual(baseline.warnings);
    expect(result.effective_stage).toBe(baseline.effective_stage);
  } finally {
    testClock.reset();
    rmSync(root, { recursive: true, force: true });
  }
});
