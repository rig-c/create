import { afterAll, expect, test } from 'bun:test';
import { appendFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { currentHash, currentRigFileBinding, sha256 } from '../src/current.ts';
import { nextProject } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { stepStatusCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { handoff } from '../src/review-handoff.ts';
import { STEP_PLAN_SCHEMA } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { isUnmeasuredRow } from '../src/unmeasured.ts';
import {
  assertPreservedHistory, expectCleanAccepted, expectFreshOutputs, expectReplayPending, historicalReplayWarnings,
} from './amendment-replay-assertions.ts';
import {
  amend, ASSEMBLE_CONFIG, CONFIG, copyPartsRun, current, editLanternPixel, historicalReplay, type Kind,
  LAYERS, PARTS, PARTS_STAGE, publicExample, readProject, replayCases, START,
} from './amendment-replay-fixtures.ts';
import { DIRECTION_PLAN_PATH, DIRECTION_PLAN_TEXT, rigFixtures, walk } from './amendment-replay-walk.ts';
import oldReplay from './fixtures/amendment-replay-before-1279.json';
import { arr, copyLegacyCurrentExample, obj, step } from './fixtures.ts';
import { tempDir, treeDigest } from './helpers.ts';

afterAll(() => rigFixtures.cleanup());

test('#1288 next walks a changed bound layer to the occupied Parts staging advisory', async () => {
  const dir = publicExample();
  expectCleanAccepted(checkProject(dir, undefined, { now: START, readOnly: true }));
  expect(handoff(dir, null, START).ok).toBe(true);
  const before = readProject(dir);
  const parts = current(before, 'parts');
  const run = JSON.parse(readFileSync(join(dir, PARTS, 'run.json'), 'utf8')) as JsonObject;
  const wrapperPngs = arr(run.wrapper_pngs).map(obj);
  expect(wrapperPngs).toContainEqual({
    role: 'full', path: 'lantern.png', sha256: sha256(readFileSync(join(dir, replayCases.part.change))),
  });
  const pngBindings = wrapperPngs.map(row => {
    expect(row.role).toBe('full');
    const path = `${LAYERS}/${String(row.path)}`;
    expect(row.sha256).toBe(sha256(readFileSync(join(dir, path))));
    return { path, sha256: row.sha256 };
  });
  expect(parts.built_from).toEqual(expect.arrayContaining([
    ...pngBindings,
    ...[ASSEMBLE_CONFIG, 'inputs/painting.png', `${LAYERS}/layers.json`].map(path =>
      ({ path, sha256: sha256(readFileSync(join(dir, path))) })),
  ]));
  expect(arr(parts.built_from)).toHaveLength(pngBindings.length + 3);
  const partsHash = currentHash(dir, PARTS);
  expect(partsHash).toBe(parts.files_sha256 as string);
  const manifest = readFileSync(join(dir, LAYERS, 'layers.json'));
  const file = join(dir, 'project.json');
  const original = readFileSync(file);
  const digest = editLanternPixel(dir);
  expect(readFileSync(join(dir, LAYERS, 'layers.json'))).toEqual(manifest);
  expect(currentHash(dir, PARTS)).toBe(partsHash);
  expect(checkProject(dir, undefined, { now: START, readOnly: true }).warnings
    .filter(finding => finding.code === 'OUTPUT_STALE').map(finding => finding.path))
    .toEqual(['current.parts', 'current.rig', 'current.motion', 'current.direction']);
  expect(() => handoff(dir, null, START)).toThrow(expect.objectContaining({ code: 'OUTPUT_STALE' }));
  expect(readFileSync(file)).toEqual(original);

  amend(dir, 'part', START);
  const amended = readProject(dir);
  expect(arr(amended.amendments)).toEqual([expect.objectContaining({
    changes: [{ path: replayCases.part.change, sha256: digest }],
  })]);
  expectReplayPending(dir, START, replayCases.part.outputs);

  // Preserve this advisory case now that an unoccupied path admits a config-driven rebuild.
  mkdirSync(join(dir, PARTS_STAGE));
  const occupied = treeDigest(join(dir, PARTS_STAGE));
  const { advances, recorded, counts } = await walk(dir, START, { stopAtPartsAdvisory: true });
  expect(advances).toEqual([]);
  expect(recorded).toEqual([]);
  expect(counts).toEqual({ moves: 0, status: 0, advance: 0, record: 0, producer: 0, prepare: 0 });
  expect(treeDigest(join(dir, PARTS_STAGE))).toEqual(occupied);
  const after = readProject(dir);
  assertPreservedHistory(before, after);
  expect(after.amendments).toEqual(amended.amendments!);
  expect(after.current).toEqual(before.current!);
}, 90_000);

test('#1288 record parts refuses a changed wrapper PNG hash without writing', () => {
  const dir = publicExample();
  expectCleanAccepted(checkProject(dir, undefined, { now: START, readOnly: true }));
  const installed = join(dir, PARTS);
  const staged = join(dir, PARTS_STAGE);
  const output = treeDigest(installed);
  const { path, run } = copyPartsRun(dir);
  const row = arr(run.wrapper_pngs).map(obj).find(row => row.role === 'full' && row.path === 'lantern.png')!;
  const input = sha256(readFileSync(join(dir, replayCases.part.change)));
  expect(row.sha256).toBe(input);
  row.sha256 = (input[0] === '0' ? '1' : '0') + input.slice(1);
  writeFileSync(path, `${JSON.stringify(run, null, 1)}\n`);
  const tampered = treeDigest(staged);
  const file = join(dir, 'project.json');
  const original = readFileSync(file);
  expect(() => recordCommand(['parts', dir, '--from', PARTS_STAGE, '--config', ASSEMBLE_CONFIG], START))
    .toThrow(expect.objectContaining({
      code: 'RECORD_INPUT_CHANGED',
      message: expect.stringContaining(`${PARTS_STAGE}/run.json.wrapper_pngs`),
    }));
  expect(readFileSync(file)).toEqual(original);
  expect(treeDigest(installed)).toEqual(output);
  expect(treeDigest(staged)).toEqual(tampered);
});

test('#1288 an old assemble stamp replays to accepted with a wrapper PNG warning', async () => {
  const dir = publicExample();
  expectCleanAccepted(checkProject(dir, undefined, { now: START, readOnly: true }));
  const before = readProject(dir);
  const { path, run } = copyPartsRun(dir);
  expect(arr(run.wrapper_pngs).length).toBeGreaterThan(0);
  expect(Date.parse(String(run.finished_at))).toBeLessThan(START);
  delete run.wrapper_pngs;
  writeFileSync(path, `${JSON.stringify(run, null, 1)}\n`);

  editLanternPixel(dir);
  amend(dir, 'part', START);
  expect(recordCommand(['parts', dir, '--from', PARTS_STAGE, '--config', ASSEMBLE_CONFIG], START + 1000)).toMatchObject({
    exit: 0, stderr: expect.stringContaining('WARN PARTS_WRAPPER_PNGS_UNBOUND'),
  });
  const rebound = readProject(dir);
  expect(current(rebound, 'parts').built_from).not.toContainEqual(expect.objectContaining({ path: replayCases.part.change }));
  expect(current(rebound, 'parts').files_sha256).toEqual(current(before, 'parts').files_sha256!);
  const downstream = replayCases.part.outputs.slice(1);
  expectReplayPending(dir, START + 1000, downstream);
  const { advances, recorded, counts, check } = await walk(dir, START + 1000);
  console.log(`#1288 legacy stamp replay ${JSON.stringify({ advances, recorded, counts })}`);
  expect(advances).toEqual([]);
  expect(recorded).toEqual(downstream);
  expect(counts.status).toBe(0);
  expect(counts.producer).toBeGreaterThanOrEqual(downstream.length);
  expect(check).toMatchObject({
    ok: true, stage: 'accepted', effective_stage: 'accepted', refusals: [],
    warnings: [expect.objectContaining({
      code: 'PARTS_WRAPPER_PNGS_UNBOUND', path: `${PARTS}/run.json.wrapper_pngs`,
    })],
  });
  const after = readProject(dir);
  assertPreservedHistory(before, after);
  expect(after.amendments).toEqual(rebound.amendments!);
  expect(current(after, 'parts')).toEqual(current(rebound, 'parts'));
  expectFreshOutputs(dir, after, downstream, START + 1000);
}, 90_000);

async function amendmentWalk(kind: Exclude<Kind, 'part'>) {
  const dir = publicExample();
  const before = readProject(dir);
  if (kind === 'config-field') appendFileSync(join(dir, CONFIG), '\n');
  amend(dir, kind, START);
  const amended = readProject(dir);
  const { outputs } = replayCases[kind];
  expect(amended.current).toEqual(before.current!);
  expectReplayPending(dir, START, outputs);
  const requireFreshMotion = kind === 'motion-track';
  const result = await walk(dir, START, { requireFreshMotion });
  console.log(`#1279 ${kind} replay ${JSON.stringify({ advances: result.advances, recorded: result.recorded, counts: result.counts })}`);
  expect(result.advances).toEqual([]);
  expect(result.recorded).toEqual([...outputs]);
  expect(result.counts.status).toBe(0);
  expect(result.counts.producer).toBeGreaterThanOrEqual(outputs.length);
  const after = readProject(dir);
  assertPreservedHistory(before, after);
  expect(after.amendments).toEqual(amended.amendments!);
  expect(after.plan).toEqual(amended.plan!);
  expect(after.advances).toEqual(before.advances!);
  expect(current(after, 'parts')).toEqual(current(before, 'parts'));
  expectFreshOutputs(dir, after, outputs, START);
  expectCleanAccepted(result.check);
  if (kind === 'config-field') {
    const rig = current(after, 'rig');
    expect(rig.built_from).toContainEqual({ path: CONFIG, sha256: sha256(readFileSync(join(dir, CONFIG))) });
    // The whitespace edit changes the config binding while the rebuilt model is identical.
    const model = 'check/build/skeleton.model.json';
    expect(currentRigFileBinding(after, model)).toEqual(currentRigFileBinding(before, model));
  }
  if (kind === 'motion-track') {
    expect(current(after, 'rig')).toEqual(current(before, 'rig'));
  }
}

test('#1279 next alone walks a config-field amendment to accepted', () => amendmentWalk('config-field'), 90_000);
test('#1279 next alone walks a rigging motion-track amendment to accepted', () => amendmentWalk('motion-track'), 90_000);
test('#1279 next alone walks an interview-answer amendment to accepted', () => amendmentWalk('interview-answer'), 90_000);

test('#1279 a completed old replay still checks and detects a broken historical stage link', () => {
  const dir = historicalReplay(true);
  const now = START + 10 * 60_000;
  const project = readProject(dir);
  expect(arr(project.advances).slice(-4)).toEqual(oldReplay.advances);
  expect(checkProject(dir, undefined, { now, readOnly: true })).toMatchObject({
    ok: true, stage: 'accepted', effective_stage: 'accepted', refusals: [],
    warnings: historicalReplayWarnings(dir, project, true),
  });
  expect(handoff(dir, null, now)).toMatchObject({ ok: true, record: 'current.rig' });
  expect(nextProject(dir, now)).toMatchObject({ accepted: true, refusals: [] });
  const index = arr(project.advances).length - 2;
  obj(arr(project.advances)[index]).from_stage = 'parts';
  expect(checkProject(dir, project, { now, readOnly: true }).refusals).toContainEqual(
    expect.objectContaining({ code: 'STAGE_MOVE_UNLINKED', path: `advances[${index}]` }),
  );
});

test('#1279 an old mid-replay record resumes through next and detects a broken historical step link', async () => {
  const dir = historicalReplay(false);
  const now = START + 10 * 60_000;
  const project = readProject(dir);
  expect(project.stage).toBe('post');
  expect(arr(project.advances).slice(-2)).toEqual(oldReplay.advances.slice(0, 2));
  expect(checkProject(dir, undefined, { now, readOnly: true })).toMatchObject({
    ok: true, stage: 'motion', effective_stage: 'motion', refusals: [], warnings: historicalReplayWarnings(dir, project),
  });
  const broken = structuredClone(project);
  const history = arr(step(broken, 'camera').status_history);
  obj(history.at(-1)).from_status = 'done';
  expect(checkProject(dir, broken, { now, readOnly: true }).refusals).toContainEqual(
    expect.objectContaining({ code: 'STEP_STATUS_UNLINKED', path: `plan.steps[camera].status_history[${history.length - 1}]` }),
  );
  // The retained rig's packed report counts zero physics constraints.
  expect(planCommand(['revise', 'constraints', dir, '--by', 'agent', '--no-physics-required'], now).exit).toBe(0);
  expect((await walk(dir, now)).advances).toEqual(['direction', 'accepted']);
  const after = readProject(dir);
  const expected = structuredClone(project);
  const interview = obj(expected.interview);
  const priorPlans = arr(interview.step_plans);
  const addedPlans = arr(obj(after.interview).step_plans).slice(priorPlans.length);
  expect(addedPlans).toHaveLength(1);
  const plan = obj(addedPlans[0]);
  const bytes = readFileSync(join(dir, DIRECTION_PLAN_PATH));
  expect(bytes).toEqual(Buffer.from(DIRECTION_PLAN_TEXT));
  expect(plan).toMatchObject({
    schema: STEP_PLAN_SCHEMA, step: 'direction', path: DIRECTION_PLAN_PATH, by: 'agent',
    bytes: bytes.length, sha256: sha256(bytes), feedback: [],
  });
  const [enteredDirection, accepted] = arr(after.advances).slice(arr(project.advances).length).map(obj);
  expect(Date.parse(String(plan.at))).toBeGreaterThan(Date.parse(String(enteredDirection!.at)));
  expect(Date.parse(String(plan.at))).toBeLessThan(Date.parse(String(accepted!.at)));

  interview.step_plans = [...priorPlans, plan];
  expect(JSON.stringify(after.interview)).toBe(JSON.stringify(interview));
  assertPreservedHistory(expected, after);
}, 90_000);

test('#1279 an amendment with stale rig inputs refuses handoff and an old rig record without writing', () => {
  const dir = publicExample();
  appendFileSync(join(dir, CONFIG), '\n');
  const file = join(dir, 'project.json');
  const original = readFileSync(file);
  expect(checkProject(dir, undefined, { now: START, readOnly: true })).toMatchObject({
    ok: true, stage: 'accepted', effective_stage: 'accepted',
  });
  expect(() => handoff(dir, null, START)).toThrow(expect.objectContaining({ code: 'OUTPUT_STALE' }));
  expect(nextProject(dir, START).moves.some(move => move.command?.startsWith('rig-create handoff '))).toBe(false);
  expect(readFileSync(file)).toEqual(original);
  amend(dir, 'config-field', START);
  const before = readFileSync(file);
  const report = checkProject(dir, undefined, { now: START, readOnly: true });
  expect(report.warnings.filter(finding => finding.code === 'OUTPUT_STALE').map(finding => finding.path))
    .toEqual(['current.rig', 'current.motion', 'current.direction']);
  expect(() => handoff(dir, null, START)).toThrow(expect.objectContaining({ code: 'OUTPUT_STALE' }));
  cpSync(join(dir, 'outputs/rig'), join(dir, 'outputs/rig.next'), { recursive: true });
  expect(() => recordCommand(['rig', dir, '--from', 'outputs/rig.next', '--config', CONFIG], START + 1000))
    .toThrow(expect.objectContaining({ code: 'RECORD_CONFIG_MISMATCH' }));
  expect(readFileSync(file)).toEqual(before);
});

test('#1279 an interview-answer reset blocks direct rig handoff until its rig step is done', () => {
  const dir = join(tempDir(), 'project');
  copyLegacyCurrentExample(dir);
  const rig = current(readProject(dir), 'rig');
  amend(dir, 'interview-answer', START);
  const path = join(dir, 'project.json');
  const before = readFileSync(path);
  const pending = expect.objectContaining({
    code: 'HANDOFF_RIG_STEP_PENDING',
    message: expect.stringContaining('plan.steps[bones].status'),
  });
  expect(() => handoff(dir, null, START)).toThrow(pending);
  expect(readFileSync(path)).toEqual(before);
  expect(stepStatusCommand(['bones', 'in-progress', dir, '--by', 'agent'], START + 1000).exit).toBe(0);
  expect(() => handoff(dir, null, START + 1000)).toThrow(pending);
  expect(stepStatusCommand(['bones', 'done', dir, '--by', 'agent'], START + 2000).exit).toBe(0);
  expect(handoff(dir, null, START + 2000)).toMatchObject({ ok: true, record: 'current.rig', at: rig.at });
  expect(current(readProject(dir), 'rig')).toEqual(rig);
});

test('#1279 stale Parts inputs block rig handoff through the recorded dependency', () => {
  const dir = publicExample();
  const hash = currentHash(dir, 'outputs/parts');
  expect(handoff(dir, null, START).ok).toBe(true);
  expect(current(readProject(dir), 'rig').built_from).toContainEqual({ path: 'outputs/parts', sha256: hash! });
  appendFileSync(join(dir, 'derived/layers/layers.json'), '\n');
  expect(currentHash(dir, 'outputs/parts')).toBe(hash);
  expect(checkProject(dir, undefined, { now: START, readOnly: true }).warnings).toContainEqual(
    expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.parts' }),
  );
  expect(() => handoff(dir, null, START)).toThrow(expect.objectContaining({
    code: 'OUTPUT_STALE', message: expect.stringContaining('current.rig:'),
  }));
});

test('#1279 a hash-clean rigging motion-track amendment retains the direct rig handoff', () => {
  const dir = publicExample();
  const accepted = handoff(dir, null, START);
  if (accepted.record !== 'current.rig') throw new Error('expected the current rig handoff');
  const { measured, unmeasured, ...handoffBefore } = accepted;
  expect(measured).toContainEqual(expect.objectContaining({ report: 'outputs/direction/check/check.json', status: 'PASS' }));
  const rigPasses = measured?.filter(row => row.report === 'outputs/rig/check/check.json');
  expect(rigPasses).toContainEqual(expect.objectContaining({ name: 'BREATH_VISIBLE', status: 'PASS' }));
  const { unmeasured: fixtureRows } = obj(arr(readProject(dir).advances).at(-1));
  if (!Array.isArray(fixtureRows) || !fixtureRows.every(isUnmeasuredRow)) {
    throw new Error('expected valid unmeasured rows on the fixture acceptance');
  }
  expect(unmeasured).toEqual(fixtureRows);
  amend(dir, 'motion-track', START);
  const path = join(dir, 'project.json');
  const amended = readFileSync(path);
  const pending = expectReplayPending(dir, START, replayCases['motion-track'].outputs);
  expect(pending.moves).toContainEqual(expect.objectContaining({ field: 'current.motion', command: expect.stringContaining('rigc render') }));
  expect(handoff(dir, null, START)).toEqual({ ...handoffBefore, measured: rigPasses });
  expect(readFileSync(path)).toEqual(amended);
});
