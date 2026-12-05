import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { amendCommand } from '../src/amend-writer.ts';
import { checkProject } from '../src/check.ts';
import { interviewCommand } from '../src/interview.ts';
import { nextCommand, nextProject } from '../src/next.ts';
import { handoff, handoffCommand } from '../src/review.ts';
import { CURRENT_RIG_FILES_SINCE, currentRecordHash, outputSetHash, sha256 } from '../src/current.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { shellWord } from '../src/shell-word.ts';
import { signoffCommand } from '../src/signoff.ts';
import { ADVANCE_ACCEPTED_SINCE } from '../src/stage-progress.ts';
import type { JsonObject } from '../src/templates.ts';
import { isUnmeasuredRow } from '../src/unmeasured.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { consumerOnlyTest } from './consumer-only.ts';
import { arr, copyLegacyCurrentExample, obj } from './fixtures.ts';
import { unstampPartsInput } from './helpers.ts';

const retained = join(import.meta.dir, '../templates/example-current');

test('the current-path example checks at acceptance', () => {
  const now = EXAMPLE_ANCHOR + 60 * 60 * 1000;
  const project = JSON.parse(readFileSync(join(retained, 'project.json'), 'utf8')) as JsonObject;
  const steps = arr(obj(project.plan).steps).map(obj);
  expect(steps.map(step => step.id)).toEqual(['seethrough', 'assemble', 'bones', 'meshes', 'constraints', 'motion', 'composition']);
  for (const step of steps) expect(step).not.toHaveProperty('status');
  const report = checkProject(retained, undefined, { now });
  expect(report.refusals.map(finding => finding.code)).toEqual([]);
  expect(report.warnings.map(finding => finding.code)).toEqual([]);
  expect(nextProject(retained, now)).toMatchObject({
    stage: 'accepted', effective_stage: 'accepted', accepted: true,
    moves: [{ command: `rig-create handoff ${retained} --json` }],
  });
});

test('handoff verifies the current rig when the retained numbered rig differs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'create-current-handoff-'));
  const now = EXAMPLE_ANCHOR + 60 * 60 * 1000;
  try {
    cpSync(retained, dir, { recursive: true });
    const recordPath = join(dir, 'project.json');
    const project = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
    const rig = obj(obj(project.current).rig);
    const historic = 'outputs/v1/out/check/build/skeleton.model.json';
    mkdirSync(dirname(join(dir, historic)), { recursive: true });
    const historicBytes = readFileSync(join(import.meta.dir, '../templates/example-chain', historic));
    writeFileSync(join(dir, historic), historicBytes);
    const historicHash = sha256(historicBytes);
    project.versions = [{ n: 1, kind: 'rig', at: '2026-11-01T00:00:00.000Z',
      outputs: [{ path: historic, sha256: historicHash, bytes: historicBytes.length }],
      // This synthetic history retains a model, not a numbered config with citable sections.
      provenance: { sections: {} },
      verdicts: [{ by: 'owner', at: '2026-11-01T00:00:00.000Z', review: 'rig-review', verdict: 'accepted',
        verbatim: 'Historic synthetic rig.', source: 'synthetic fixture', on_items: [] }] }];
    const save = () => writeFileSync(recordPath, JSON.stringify(project));
    save();

    const files = arr(rig.files).map(raw => {
      const { path, sha256: expected } = obj(raw) as { path: string; sha256: string };
      expect(sha256(readFileSync(join(dir, path)))).toBe(expected);
      return { path, sha256: expected };
    });
    expect(files.some(file => file.sha256 === historicHash)).toBe(false);
    const { unmeasured } = obj(arr(project.advances).at(-1));
    if (!Array.isArray(unmeasured) || !unmeasured.every(isUnmeasuredRow)) {
      throw new Error('expected valid unmeasured rows on the fixture acceptance');
    }
    expect(handoff(dir, null, now)).toEqual({
      ok: true, project_dir: dir, record: 'current.rig', at: String(rig.at), files, unmeasured, measured: expect.any(Array),
    });
    expect(() => handoff(dir, 1, now)).toThrow(expect.objectContaining({
      code: 'HANDOFF_RIG_INVALID', message: 'current.rig: omit --rig to hand off the current rig',
    }));

    project.stage = 'rig-review';
    save();
    expect(() => handoff(dir, null, now)).toThrow(expect.objectContaining({
      code: 'RIG_VERSION_UNACCEPTED', message: 'current.rig: advance to motion before handoff',
    }));
    project.stage = 'accepted';
    save();
    const packedReport = files.find(file => file.path.endsWith('/check/build-report.json'))!;
    writeFileSync(join(dir, packedReport.path), 'changed');
    const drift = handoffCommand([dir, '--json'], now);
    expect(drift.exit).toBe(1);
    expect(JSON.parse(drift.stdout).refusals).toEqual([
      expect.objectContaining({ code: 'SIGNOFF_TARGET_STALE', path: 'signoffs[1].target' }),
      ...(Date.parse(String(rig.at)) >= Date.parse(CURRENT_RIG_FILES_SINCE)
        ? [expect.objectContaining({ code: 'CURRENT_RIG_FILES_CHANGED', path: 'current.rig.files' })]
        : []),
      expect.objectContaining({ code: 'PLANNED_RIG_PHYSICS_UNAVAILABLE', path: 'plan.steps[constraints].physics_required' }),
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#1237 completing the motion reset preserves the hash-clean rig handoff', () => {
  const dir = mkdtempSync(join(tmpdir(), 'create-amended-handoff-'));
  let now = EXAMPLE_ANCHOR + 5 * 60_000;
  try {
    cpSync(retained, dir, { recursive: true });
    const projectFile = join(dir, 'project.json');
    const read = () => JSON.parse(readFileSync(projectFile, 'utf8')) as JsonObject;
    const current = obj(read().current);
    const rig = obj(current.rig);
    const motion = obj(current.motion);
    const change = 'evidence/motion-change.json';
    const words = join(dir, 'owner-words.txt');
    writeFileSync(join(dir, change), '{"wind":2}\n');
    writeFileSync(words, 'Change the wind track.\n');
    expect(amendCommand(['rigging', dir, '--kind', 'motion-track', '--target', 'wind', '--change', change,
      '--by', 'owner', '--owner-chat', words, '--said-at', new Date(now - 1000).toISOString(),
      '--relayed-by', 'agent'], now).exit).toBe(0);
    const amended = checkProject(dir, undefined, { now, readOnly: true });
    expect(amended).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', refusals: [] });
    const next = nextProject(dir, now);
    expect(next.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.motion' }));
    expect(next.moves).toContainEqual(expect.objectContaining({
      role: 'producer', field: 'current.motion', awaits: 'current.motion',
      command: expect.stringContaining(`rig-create record motion ${shellWord(dir)} --from outputs/motion.next`),
    }));

    // Reuse the producer render bound to this rig to exercise the motion writer.
    cpSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'), { recursive: true });
    expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now += 1000).exit).toBe(0);
    expect(obj(read().current).motion).toMatchObject({
      at: new Date(now).toISOString(), files_sha256: motion.files_sha256, run: motion.run,
    });
    expect(advanceCommand(['motion', dir], now += 1000).exit).toBe(0);
    const resumed = read();
    const advance = obj(arr(resumed.advances).at(-1));
    expect(advance.steps_before).toContainEqual(expect.objectContaining({ id: 'motion', status: 'done' }));
    expect(obj(obj(resumed.current).rig)).toEqual(rig);
    expect(handoff(dir, null, now)).toMatchObject({ ok: true, record: 'current.rig', at: rig.at });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#1238 check dates incomplete recorded current acceptance by the move', () => {
  const project = JSON.parse(readFileSync(join(retained, 'project.json'), 'utf8')) as JsonObject;
  const last = obj(arr(project.advances).at(-1));
  last.from_stage = 'motion';
  const finding = expect.objectContaining({
    code: 'ADVANCE_ACCEPTED_INCOMPLETE', path: 'project.json.stage',
    message: expect.stringContaining('effective stage is motion'),
  });
  expect(checkProject(retained, project, { now: EXAMPLE_ANCHOR, readOnly: true }).refusals).toContainEqual(finding);
  last.at = new Date(Date.parse(ADVANCE_ACCEPTED_SINCE) - 1).toISOString();
  const historical = checkProject(retained, project, { now: EXAMPLE_ANCHOR, readOnly: true });
  expect(historical.refusals).not.toContainEqual(finding);
  expect(historical.warnings).toContainEqual(finding);
});

test('#1238 a later direction edit preserves historical acceptance and refuses a new accepted move', () => {
  const dir = mkdtempSync(join(tmpdir(), 'create-accepted-direction-edit-'));
  const now = EXAMPLE_ANCHOR + 5 * 60_000;
  try {
    cpSync(retained, dir, { recursive: true });
    const direction = join(dir, 'specs/direction/direction.json');
    writeFileSync(direction, `${readFileSync(direction, 'utf8')}\n`);
    const report = checkProject(dir, undefined, { now, readOnly: true });
    expect(report.refusals.map(f => f.code)).not.toContain('ADVANCE_ACCEPTED_INCOMPLETE');
    expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.direction' }));
    const project = join(dir, 'project.json');
    const before = readFileSync(project);
    expect(() => advanceCommand(['accepted', dir], now)).toThrow(expect.objectContaining({
      code: 'ADVANCE_ACCEPTED_INCOMPLETE', message: expect.stringContaining('current.direction is stale'),
    }));
    expect(readFileSync(project)).toEqual(before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('handoff uses the writer-built replacement of an adopted numbered rig', () => {
  const dir = mkdtempSync(join(tmpdir(), 'create-adopted-handoff-'));
  const now = EXAMPLE_ANCHOR + 60 * 60 * 1000;
  const read = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  try {
    cpSync(join(import.meta.dir, '../templates/example-chain'), dir, { recursive: true });
    expect(recordCommand(['rig', dir, '--adopt'], now).exit).toBe(0);
    const adopted = read();
    const adoptedRig = obj(obj(adopted.current).rig);
    expect(adoptedRig.adopted).toEqual({ version: 1 });
    expect(arr(obj(arr(adopted.versions)[0]).verdicts).map(verdict => obj(verdict).verdict)).toEqual(['accepted']);
    expect(checkProject(dir, undefined, { now, readOnly: true }).refusals).toEqual([]);
    expect(handoff(dir, null, now)).toMatchObject({ record: 'current.rig', at: adoptedRig.at });

    cpSync(join(retained, 'outputs/rig'), join(dir, 'outputs/rig.next'), { recursive: true });
    // The chain project has no outputs/parts/rig for the example rig's Parts stamp to bind.
    unstampPartsInput(join(dir, 'outputs/rig.next'));
    cpSync(join(retained, 'specs/rig'), join(dir, 'specs/rig'), { recursive: true });
    expect(recordCommand(['rig', dir, '--from', 'outputs/rig.next', '--config', 'specs/rig/config.json'], now + 1000).exit).toBe(0);
    const replaced = read();
    const rig = obj(obj(replaced.current).rig);
    expect(rig.adopted).toBeUndefined();
    expect(replaced.versions).toEqual(adopted.versions!);
    expect(checkProject(dir, undefined, { now: now + 1000, readOnly: true }).refusals).toEqual([]);

    const files = arr(rig.files).map(raw => {
      const file = obj(raw);
      return { path: String(file.path), sha256: String(file.sha256) };
    });
    const model = files.find(file => file.path === 'outputs/rig/check/build/skeleton.model.json')!;
    for (const version of arr(replaced.versions).map(obj).filter(version => version.kind === 'rig')) {
      const numberedModel = arr(version.outputs).map(obj).find(file => String(file.path).endsWith('/check/build/skeleton.model.json'));
      expect(numberedModel?.sha256).toBeDefined();
      expect(model.sha256).not.toBe(numberedModel!.sha256);
    }
    expect(handoff(dir, null, now + 1000)).toEqual({
      ok: true, project_dir: dir, record: 'current.rig', at: String(rig.at), files, measured: expect.any(Array),
    });
    for (const file of files) expect(sha256(readFileSync(join(dir, file.path)))).toBe(file.sha256);

    // Plant a new binding on the old adopted node and recompute its internal seal.
    const tampered = obj(arr(adoptedRig.files)[0]);
    tampered.sha256 = model.sha256;
    adoptedRig.files_sha256 = outputSetHash(arr(adoptedRig.files).map(raw => {
      const file = obj(raw);
      return { path: String(file.path), sha256: String(file.sha256) };
    }));
    expect(checkProject(dir, adopted, { now: now + 1000, readOnly: true }).refusals).toContainEqual(
      expect.objectContaining({ code: 'CURRENT_MALFORMED', path: 'current.rig.files[0]',
        message: expect.stringContaining('differs from the rig binding in versions[v1].outputs') }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function signHistoricalInterview(dir: string, now: number): void {
  const words = join(dir, 'historical-plan-words.txt');
  writeFileSync(words, 'Approve the original synthetic parts plan.\n');
  expect(signoffCommand(['interview', dir, '--by', 'owner', '--owner-chat', words,
    '--said-at', new Date(now - 1_000).toISOString(), '--relayed-by', 'example-agent'], now).exit).toBe(0);
}

test('a revised parts plan keeps its old signatures verifiable and offers a new accepted boundary', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'create-revised-plan-'));
  const now = EXAMPLE_ANCHOR + 60 * 60 * 1000;
  const read = () => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  try {
    cpSync(retained, dir, { recursive: true });
    signHistoricalInterview(dir, now - 1000);
    const original = read();
    const accepted = obj(arr(original.advances).at(-1));
    expect(accepted).toMatchObject({ plan_evidence: expect.any(Array), plan_evidence_stamp: expect.any(Object) });
    const plan = 'specs/revised-parts.md';
    writeFileSync(join(dir, plan), 'Synthetic revised parts plan.\n');
    expect(planCommand(['propose', 'parts', dir, '--file', plan, '--by', 'agent'], now).exit).toBe(0);
    const check = interviewCommand(['--check', dir, '--json'], now + 1000);
    expect(check.exit).toBe(0);
    const path = `advances[${arr(original.advances).length - 1}].plan_evidence[parts]`;
    expect(JSON.parse(check.stdout)).toMatchObject({ ok: true, refusals: [], warnings: expect.arrayContaining([
      expect.objectContaining({ code: 'ADVANCE_ACCEPTED_PLAN_REVISED', path }),
    ]) });
    const expectPartsRebuild = () => {
      const report = nextProject(dir, now + 1000);
      expect(report.moves.some(move => /^rig-create (handoff|advance accepted) /.test(move.command ?? ''))).toBe(false);
      expect(report).toMatchObject({ stage: 'accepted', accepted: false, refusals: [] });
      expect(report.moves).toContainEqual(expect.objectContaining({
        role: 'producer', field: 'current.parts', command: expect.stringContaining('rig-parts assemble'),
      }));
    };
    expectPartsRebuild();

    // A replacement proposal leaves the original plan file as stamped evidence.
    const priorPlan = join(dir, 'plans/parts.md');
    const priorBytes = readFileSync(priorPlan);
    writeFileSync(priorPlan, 'Unrecorded edit of the previous plan.\n');
    const drift = checkProject(dir, undefined, { now: now + 1000 });
    expect(drift.refusals).toContainEqual(expect.objectContaining({ code: 'ADVANCE_ACCEPTED_PLAN_STALE', path }));
    writeFileSync(priorPlan, priorBytes);
    expectPartsRebuild();

    const tampered = read();
    const signedParts = obj(arr(obj(tampered.interview).step_plans)[0]);
    signedParts.sha256 = '0'.repeat(64);
    const index = arr(tampered.signoffs).findIndex(entry => obj(entry).stage === 'interview');
    expect(checkProject(dir, tampered, { now: now + 1000 }).refusals).toContainEqual(expect.objectContaining({
      code: 'SIGNOFF_ANSWERS_STALE', path: `signoffs[${index}].answer_hashes[reference]`,
    }));
    await withPublishedCurrentDirection(dir, now + 1000, () => {
      expectPartsRebuild();
      const before = readFileSync(join(dir, 'project.json'));
      expect(() => advanceCommand(['accepted', dir], now + 2000)).toThrow(expect.objectContaining({
        code: 'ADVANCE_ACCEPTED_PLAN_OUTPUT_STALE',
      }));
      expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
    });
    expect(read().signoffs).toEqual(original.signoffs!);
    expect(arr(read().advances).at(-1)).toEqual(accepted);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 70_000);

test('#1506 a revised plan on an accepted project whose earlier direction lacks the spec binding offers the direction repair', () => {
  const dir = mkdtempSync(join(tmpdir(), 'create-revised-unbound-direction-'));
  const now = EXAMPLE_ANCHOR + 60 * 60 * 1000;
  const file = join(dir, 'project.json');
  try {
    rmSync(dir, { recursive: true });
    copyLegacyCurrentExample(dir);
    const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
    expect(obj(arr(project.advances).at(-1)).direction_publication).toBeUndefined();
    // A direction recorded before the direction spec was bound.
    const direction = obj(obj(project.current).direction);
    direction.built_from = arr(direction.built_from).filter(entry => obj(entry).path !== 'specs/direction/direction.json');
    // Its direction-review signoff signed that record.
    const signed = arr(project.signoffs).map(obj).filter(row => row.stage === 'direction-review');
    expect(signed).toHaveLength(1);
    obj(signed[0]!.target).record_sha256 = currentRecordHash(direction);
    writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
    expect(checkProject(dir, undefined, { now, readOnly: true }).refusals).toEqual([]);
    writeFileSync(join(dir, 'plans/revised-direction.md'), 'Synthetic revised direction plan.\n');
    expect(planCommand(['propose', 'direction', dir, '--file', 'plans/revised-direction.md', '--by', 'agent'], now).exit).toBe(0);

    const report = nextProject(dir, now + 1000);
    expect(report).toMatchObject({ stage: 'accepted', accepted: false, refusals: [], awaits: ['current.direction'] });
    expect(report.moves).toEqual([expect.objectContaining({
      role: 'producer', field: 'current.direction', awaits: 'current.direction',
      act: expect.stringMatching(/^ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED: current\.direction does not bind specs\/direction\/direction\.json\. Compose the scene bound by the direction spec\./),
    })]);
    expect(report.moves.some(move => move.field === 'signoffs')).toBe(false);
    const json = nextCommand([dir, '--json'], now + 1000);
    expect(JSON.parse(json.stdout)).toMatchObject({ accepted: false, awaits: ['current.direction'] });
    const text = nextCommand([dir], now + 1000).stdout;
    expect(text).toContain('ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED: current.direction does not bind specs/direction/direction.json.');
    expect(text).not.toContain('no remaining move (project is accepted)');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test('a later recorded answer preserves the signed answer revision', () => {
  const dir = mkdtempSync(join(tmpdir(), 'create-revised-answer-'));
  const now = EXAMPLE_ANCHOR + 60 * 60 * 1000;
  try {
    cpSync(retained, dir, { recursive: true });
    signHistoricalInterview(dir, now - 1000);
    const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
    const item = obj(arr(obj(project.interview).framing).find(entry => obj(entry).id === 'rig_type'));
    const prior = obj(item.answer);
    item.history = [prior];
    item.answer = { ...prior, at: new Date(now).toISOString(), agent_decision: {
      ...obj(prior.agent_decision), at: new Date(now).toISOString(), reasoning: 'Keep the same rig type after reviewing the parts plan.',
    } };
    expect(checkProject(dir, project, { now: now + 1000 }).refusals).toEqual([]);
    obj(arr(item.history)[0]).plan_quote = 'Tampered quote.';
    const index = arr(project.signoffs).findIndex(entry => obj(entry).stage === 'interview');
    expect(checkProject(dir, project, { now: now + 1000 }).refusals).toContainEqual(expect.objectContaining({
      code: 'SIGNOFF_ANSWERS_STALE', path: `signoffs[${index}].answer_hashes[rig_type]`,
    }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

consumerOnlyTest('tests/example-current.test.ts', 'the current-path example reproduces from the release-pinned producers', () => {
  const root = mkdtempSync(join(tmpdir(), 'create-example-current-'));
  const generator = join(import.meta.dir, '../scripts/generate-example-current.ts');
  try {
    const run = Bun.spawnSync([process.execPath, generator, join(root, 'generated'), '--check'], {
      stdout: 'pipe', stderr: 'pipe', timeout: 120_000,
    });
    expect(run.exitCode, `${run.stdout}\n${run.stderr}`).toBe(0);
    expect(run.stderr.toString()).not.toContain('PROJECT_COMMIT_FAILED');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 130_000);
