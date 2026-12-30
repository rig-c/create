import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type ChainStep } from '../scripts/generate-example-chain.ts';
import { type JsonObject } from '../src/templates.ts';
import { collectItems } from '../src/check.ts';
import { nextProject } from '../src/next.ts';
import { optionContext, sha256 } from '../src/choices.ts';
import { LAST_NUMBERED_CREATE_RELEASE } from '../src/numbered-retirement.ts';
import { checkProject, interviewAnswerCommand, interviewOptionsCommand, signoffCommand, testClock } from './clock.ts';
import { clockedCli, ownerChatArgs } from './helpers.ts';
import { copyWithRunningCreatePin, copyWithRunningPins } from './copied-create-pin.ts';
import { shipped, type CheckpointDeclaration, questionSetWarning, numberedPinWarning, fileInventory } from './example-chain-fixture.ts';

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
