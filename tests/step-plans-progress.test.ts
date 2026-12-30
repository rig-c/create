import { afterEach, expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { DERIVED_PLAN_SINCE } from '../src/derived-plan.ts';
import { writePackageJson } from '../src/init.ts';
import { nextCommand, nextProject } from '../src/next.ts';
import { PINNED_PACKAGES } from '../src/pins.ts';
import { interviewCommand as interviewRead } from '../src/interview.ts';
import type { JsonObject } from '../src/templates.ts';
import { stepStatusCommand } from '../src/progress-writers.ts';
import { stepStatusEntry } from '../src/stage-progress.ts';
import { planCommand, testClock } from './clock.ts';
import { arr, fixture, obj, step } from './fixtures.ts';
import { cli as spawnCli, gitEnv, tempDir } from './helpers.ts';
import { REPO, freshProject, refusalOf, proposeParts, decide, PARTS_PLAN, cli } from './step-plans-fixture.ts';

afterEach(() => testClock.reset());

test('#997 a step-plan value recorded after a dependent step marks that step for revision', () => {
  const dir = freshProject();
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  project.stage = 'rigging-interview';
  writeFileSync(file, JSON.stringify(project));
  const plan = join(dir, 'rigging.md');
  const quote = 'Keep the synthetic mesh rigid.';
  writeFileSync(plan, quote);
  expect(planCommand(['propose', 'rigging', dir, '--file', plan, '--by', 'agent']).exit).toBe(0);
  testClock.set(testClock.now() + 1000);
  expect(cli(['plan', 'add', 'meshes', dir, '--by', 'agent', '--phase', 'rig', '--order', '1',
    '--does', 'Draft the mesh.', '--produces', 'The synthetic mesh.',
    '--rests-on', 'meshes', '--bar', 'Keep the synthetic input.']).code).toBe(0);
  testClock.set(testClock.now() + 1000);
  decide(dir, 'meshes', {}, quote);
  const report = checkProject(dir, undefined, { now: testClock.now() });
  expect(report.refusals).toContainEqual(expect.objectContaining({
    code: 'PLAN_STEP_PREDATES_ANSWER', path: 'plan.steps[meshes]',
  }));
});

test('#1495 pending compact seethrough warns until its prepared Layers are bound', () => {
  const dir = freshProject();
  writePackageJson(dir, 'synthetic-fresh');
  expect(cli(['owner-language', 'set', 'en', dir]).code).toBe(0);
  expect(cli(['input', 'painting', 'inputs/painting.png', dir, '--projects-root', join(dir, '..')]).code).toBe(0);
  proposeParts(dir, PARTS_PLAN);
  testClock.set(testClock.now() + 1_000);
  decide(dir, 'rig_type', 'character.idle', 'This is a standing character with an idle loop.');
  decide(dir, 'assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks on a plain ground.');
  testClock.set(testClock.now() + 1_000);
  expect(planCommand(['add', 'seethrough', dir, '--by', 'agent']).exit).toBe(0);

  const check = () => checkProject(dir, undefined, { now: testClock.now(), readOnly: true });
  const pending = check();
  const warning = expect.objectContaining({ code: 'PLANNED_SEETHROUGH_LAYERS_MISSING', path: 'plan.steps[seethrough]' });
  expect(pending).toMatchObject({ ok: true, stage: 'parts', refusals: [], warnings: [warning] });
  expect(pending.bound_layers).toBeUndefined();

  cpSync(join(REPO, 'templates/example-current/inputs/layers'), join(dir, 'inputs/layers'), { recursive: true });
  expect(check().warnings).toEqual([warning]);
  testClock.set(testClock.now() + 1_000);
  expect(cli(['derived', 'add', dir, '--source', 'inputs/painting.png', '--file', 'inputs/layers']).code).toBe(0);
  expect(check()).toMatchObject({ ok: true, stage: 'parts', refusals: [], warnings: [], bound_layers: 'inputs/layers' });
});

test('#1423 compact add, revise and replace omit status and explicit progress refuses without writing', () => {
  testClock.set(Date.parse(DERIVED_PLAN_SINCE) + 1000);
  const dir = freshProject();
  proposeParts(dir, PARTS_PLAN);
  testClock.set(testClock.now() + 1000);
  decide(dir, 'rig_type', 'character.idle', 'This is a standing character with an idle loop.');
  decide(dir, 'assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks on a plain ground.');
  const move = nextProject(dir, testClock.now()).moves.find(row => row.command?.startsWith('rig-create plan add seethrough '));
  expect(move?.command).toBe(`rig-create plan add seethrough ${dir} --by agent`);
  expect(planCommand(['add', 'seethrough', dir, '--by', 'agent']).exit).toBe(0);
  const path = join(dir, 'project.json');
  const read = (): JsonObject => JSON.parse(readFileSync(path, 'utf8'));
  const bytes = readFileSync(path);
  const stored = read();
  const row = step(stored, 'seethrough');
  expect(row).toMatchObject({
    id: 'seethrough', phase: 'rig', order: 1, rests_on: ['seethrough'],
  });
  expect(row).not.toHaveProperty('status');
  expect(refusalOf(() => stepStatusCommand(['seethrough', 'in-progress', dir, '--by', 'agent'], testClock.now())).code)
    .toBe('STEP_STATUS_TRANSITION');
  expect(readFileSync(path)).toEqual(bytes);

  // A retained scalar and its journal still validate and remain in the archived definition.
  const baseline = checkProject(dir, stored, { now: testClock.now(), readOnly: true }).refusals;
  row.status_history = [stepStatusEntry(row, 'in-progress', 'agent', testClock.now())];
  row.status = 'in-progress';
  writeFileSync(path, JSON.stringify(stored));
  expect(checkProject(dir, stored, { now: testClock.now(), readOnly: true }).refusals).toEqual(baseline);
  const unlinked = structuredClone(stored);
  step(unlinked, 'seethrough').status = 'done';
  expect(checkProject(dir, unlinked, { now: testClock.now(), readOnly: true }).refusals)
    .toContainEqual(expect.objectContaining({ code: 'STEP_STATUS_UNLINKED', path: 'plan.steps[seethrough].status' }));
  testClock.set(testClock.now() + 1000);
  expect(planCommand(['revise', 'seethrough', dir, '--by', 'agent', '--reason', 'Keep the existing layer plan.']).exit).toBe(0);
  const revised = read();
  const revisedRow = step(revised, 'seethrough');
  expect(revisedRow).not.toHaveProperty('status');
  expect(revisedRow.status_history).toEqual(row.status_history!);
  expect(obj(arr(obj(revised.plan).replaced)[0])).toMatchObject({ action: 'revised', step: row });

  testClock.set(testClock.now() + 1000);
  const prior = readFileSync(path);
  const replace = ['replace', 'seethrough', dir, '--by', 'agent'];
  expect(refusalOf(() => planCommand([...replace, '--phase', 'post'])).code).toBe('PLAN_OPTION_INVALID');
  expect(readFileSync(path)).toEqual(prior);
  expect(planCommand(replace).exit).toBe(0);
  const replaced = read();
  expect(step(replaced, 'seethrough')).not.toHaveProperty('status');
  expect(step(replaced, 'seethrough')).not.toHaveProperty('status_history');
  expect(obj(arr(obj(replaced.plan).replaced)[1])).toMatchObject({ action: 'removed', step: revisedRow });
  expect(checkProject(dir, replaced, { now: testClock.now(), readOnly: true }).refusals).toEqual(baseline);
});

test('#1423 an authored turn in a compact plan keeps its explicit exception status and note journal', () => {
  const dir = fixture(project => {
    const rows = arr(obj(project.plan).steps);
    const bones = step(project, 'bones');
    rows.splice(rows.indexOf(bones), 0, {
      id: 'turn', phase: 'rig', order: 2.5, rests_on: ['turn'], does: 'Review the turn recipe.',
      produces: 'A reviewed turn recipe.', bar: 'Keep the chosen view.', drafted_at: bones.drafted_at!, status: 'pending',
    });
  }, 'example-current/project.json');
  const path = join(dir, 'project.json');
  const note = join(dir, 'turn-note.txt');
  writeFileSync(note, 'The unused body dial stays in the turn recipe.\n');
  const args = ['turn', 'in-progress', dir, '--by', 'agent'];
  const bytes = readFileSync(path);
  expect(refusalOf(() => stepStatusCommand(args, testClock.now())).code).toBe('STEP_STATUS_TRANSITION');
  expect(readFileSync(path)).toEqual(bytes);
  const result = stepStatusCommand([...args, '--note-file', note, '--json'], testClock.now());
  expect(result.exit).toBe(0);
  const entry = JSON.parse(result.stdout) as JsonObject;
  const noteBytes = readFileSync(note);
  expect(entry).toMatchObject({ from_status: 'pending', status: 'in-progress', note: noteBytes.toString('utf8'),
    note_sha256: createHash('sha256').update(noteBytes).digest('hex') });
  expect(step(JSON.parse(readFileSync(path, 'utf8')), 'turn')).toMatchObject({ status: 'in-progress', status_history: [entry] });
});

test('#1373 a pre-cutoff plan keeps the archived next commands and interview check bytes', () => {
  // The train 1 commands are retained, with the new placeholder notes rendered alongside them.
  testClock.set(Date.parse('2026-12-03T19:00:00Z'));
  const root = tempDir();
  const dir = join(root, 'synthetic');
  expect(spawnCli(['init', dir, '--no-install', '--owner-language', 'en', '--painting',
    join(REPO, 'templates/example-current/inputs/painting.png'), '--origin', 'Synthetic geometric painting.',
    '--projects-root', root], root, gitEnv()).code).toBe(0);
  const rigType = 'Build a standing idle character.';
  const assemble = 'Use core projection and keep the synthetic painted outlines.';
  proposeParts(dir, `${rigType} ${assemble}\n`);
  testClock.set(testClock.now() + 1000);
  decide(dir, 'rig_type', 'character.idle', rigType);
  decide(dir, 'assemble', { project: 'core' }, assemble);
  const at = Date.parse('2026-12-04T00:00:00Z');
  const normalize = (value: string) => value.replaceAll(dir, '<project>');
  const next = nextCommand([dir], at);
  expect(next.exit).toBe(0);
  expect(normalize(next.stderr ?? '')).toBe('');
  expect(normalize(next.stdout)).toBe([
    'next: synthetic — stage: parts',
    'awaits: plan.steps',
    'moves (3):',
    "  [agent] (plan.steps -> plan.steps) rig-create plan add seethrough <project> --by agent --phase rig --order 1 --does '<work>' --produces '<result>' --rests-on seethrough --bar '<acceptance bar>'",
    '    author the seethrough plan step at interview; replace the work, result and acceptance bar placeholders',
    '    unanswered by record: plan.steps',
    "  [agent] (plan.steps -> plan.steps) rig-create plan add assemble <project> --by agent --phase rig --order 2 --does '<work>' --produces '<result>' --rests-on assemble --bar '<acceptance bar>'",
    '    author the assemble plan step at interview; replace the work, result and acceptance bar placeholders',
    '    unanswered by record: plan.steps',
    "  [agent] (interview.step_plans[0].feedback -> interview.step_plans[0].feedback) rig-create plan feedback parts <project> --sha256 ca2964dc994c0d488895ea89b2383058d611f50aa17a7c5960752601fcb3e73a --words-file '<words file>' --by '<owner>' --said-at '<ISO date>' --relayed-by '<operator>'",
    '    Read the proposed plan at "plans/parts.md". If it says to ask the owner about a question it covers, ask it in chat and record the owner\'s exact reply with this command. Skip questions already answered. Stage work can continue before a reply.',
  ].join('\n'));
  const check = interviewRead(['--check', dir], at);
  expect(check.exit).toBe(0);
  expect(normalize(check.stderr ?? '')).toBe('');
  expect(normalize(check.stdout)).toBe([
    'interview --check: <project>',
    `  @rig-c/parts ${PINNED_PACKAGES['@rig-c/parts']} (CONFIG_SECTIONS): 7 waypoints (seethrough, assemble, bones, meshes, constraints, turn, motion), 1 post items`,
    '  stage parts',
    'clean: 0 warnings; the record is complete for stage parts',
    'invariants: 0 entries, 12 gaps (translated from the guide; not a rig check)',
  ].join('\n'));
});
