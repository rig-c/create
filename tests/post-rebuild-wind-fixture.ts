import { expect } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { optionContext } from '../src/choices.ts';
import { hasNumberedOutputs, sha256, treeFiles } from '../src/current.ts';
import { COMPOSE_RUN_PATH } from '../src/current-direction.ts';
import { MOTION_LOOP_SEAM_POLICY_PATH } from '../src/motion-loop-seam.ts';
import { formatNext, nextProject } from '../src/next.ts';
import { readTemplate, TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { arr, obj, plantHistoricalAdvance, step } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import {
  produce, renderIdle, printedMoveRunner, scenePath, directionPath, intentPath, motionPath, build,
  seamFlags, partsCli, idleSeamRequest, verifiedSkip, legacyFixture, warning, recordsDirection,
  create, createWithExit,
} from './post-rebuild-fixture.ts';

export const load = createRequire(import.meta.url);
export const partsRoot = 'outputs/parts/rig';
const rigConfig = 'specs/rig/wind-config.json';
const animations = 'specs/rig/wind-animations.json';
export const requirements = 'specs/rig/interview-requirements.json';
export const postRows = [['camera', 'camera_depth'], ['timing', 'post_timing'], ['composition', 'post_composition']] as const;

function replaceParts(dir: string, channel: number, record: (...args: string[]) => string) {
  const { replacementTreeDigest } = load('@rig-c/parts/replace-parts') as { replacementTreeDigest: (root: string) => string };
  const { decodePng, encodePng } = load('@rig-c/core/plate') as {
    decodePng: (bytes: Uint8Array) => { width: number; height: number; data: Uint8Array };
    encodePng: (width: number, height: number, data: Uint8Array) => Uint8Array;
  };
  const manifest = JSON.parse(readFileSync(join(dir, partsRoot, 'parts.json'), 'utf8')) as {
    rig_size: [number, number]; parts: { name: string; x: number; y: number; w: number; h: number }[];
  };
  const part = manifest.parts.find(({ name }) => name === 'lantern')!;
  const original = readFileSync(join(dir, partsRoot, 'parts/lantern.png'));
  const { width, height, data } = decodePng(original);
  data[channel] = (data[channel]! + 1) % 256;
  const edited = Buffer.from(encodePng(width, height, data));
  const folder = `derived/wind-replacement-${channel}`;
  mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, folder, 'lantern.png'), edited);
  const edits = `${folder}/edits.json`;
  writeFileSync(join(dir, edits), JSON.stringify({
    rig_size: manifest.rig_size, dir: '.', edits: [{ box: [part.x, part.y, part.w, part.h], receipt: {
      part: part.name, file: 'lantern.png', sha256: sha256(edited), from_sha256: sha256(original), editor: 'synthetic-editor',
    } }],
  }));
  const staged = 'outputs/parts.next/rig';
  const sourceDigest = replacementTreeDigest(join(dir, partsRoot));
  produce(dir, partsCli, 'replace-parts', '--parts', partsRoot, '--edits', edits, '--out', staged, '--source-sha256', sourceDigest);
  produce(dir, partsCli, 'check-parts', '--parts', staged, '--out', 'outputs/parts.next/check');
  const pointer = JSON.parse(readFileSync(join(dir, staged, 'parts.json'), 'utf8')).replacement_record;
  expect(typeof pointer).toBe('string');
  return JSON.parse(record('record', 'parts', '.', '--from', 'outputs/parts.next', '--replacement-record', `${staged}/${pointer}`, '--json')) as JsonObject;
}

function retainedNumberedRig() {
  const version = obj(arr(readTemplate('example-chain/project.json').versions)[0]);
  const { evidence: _evidence, provenance: _provenance, review_package: _package, ...history } = version;
  const output = obj(arr(version.outputs)[0]);
  const path = String(output.path);
  const bytes = readFileSync(join(TEMPLATES_DIR, 'example-chain', path));
  expect(output).toMatchObject({ sha256: sha256(bytes), bytes: bytes.length });
  return { version: { ...history, provenance: { sections: {} } }, path, bytes };
}

// Keep three idle repeats and two wind repeats landing on the same endpoint.
const windIdleSeconds = 1;
const windClipSeconds = 1.5;
const windTakeSeconds = 3;
const tiledActor = { idle_repeats: 3, with_idle: { wind: 2 } };
const composeFields = { repeats: { idle: 3 }, idle: { duration: windTakeSeconds } };
const backdropHold = [{ bone: 'backdrop', property: 'translate', keys: [{ t: 0, v: [0, 0] }, { t: windIdleSeconds, v: [0, 0] }] }];

function windWalkProject(dir: string, start: number, citations: JsonObject) {
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const put = (path: string, value: JsonObject) => {
    const bytes = `${JSON.stringify(value, null, 2)}\n`;
    writeFileSync(join(dir, path), bytes);
    return sha256(bytes);
  };
  const project = () => read('project.json');
  let now = start;
  const tick = () => now += 1000;
  const cli = (...args: string[]) => create(dir, tick(), ...args);
  const next = () => nextProject(dir, now);
  const relay = (subject: string, words: string) => {
    const file = `evidence/interview/${subject}-words.txt`;
    writeFileSync(join(dir, file), `${words}\n`);
    return ['--by', 'owner', '--owner-chat', file, '--said-at', new Date(now).toISOString(), '--relayed-by', 'agent'];
  };
  const status = (id: string, value: string) => cli('step-status', id, value, '.', '--by', 'agent');
  const amend = (stage: string, kind: string, target: string, change: string, words: string) =>
    cli('amend', stage, '.', '--kind', kind, '--target', target, '--change', change, ...relay(`amend-${target}`, words));
  const putWind = (strength: number) => put(animations, { spec: 'rigc-motion/1', animations: { wind: {
    duration: windClipSeconds, loop: true, tracks: [{ physics: 'body_wind', property: 'wind',
      keys: [{ t: 0, v: [0] }, { t: windClipSeconds / 2, v: [strength] }, { t: windClipSeconds, v: [0] }] }],
  } } });
  const pick = (question: typeof postRows[number][1], run: string, selection = 'keep') => {
    const set = read(`evidence/interview/${question}.json`);
    set.id = `wind-${run}-${question.replaceAll('_', '-')}`;
    set.drafted_at = new Date(now).toISOString();
    set.context = optionContext(project(), 'post-interview', now, dir);
    if (question === 'post_timing' || question === 'post_composition') {
      const options = arr(obj(arr(set.asks)[0]).options).map(obj).filter(row => row.kind === 'value');
      for (const option of options) {
        if (question === 'post_timing') {
          obj(option.fragment).seconds = option.id === 'keep' ? windIdleSeconds : 2 * windIdleSeconds;
          continue;
        }
        const compose = obj(obj(option.fragment).compose);
        Object.assign(obj(compose.character), tiledActor, { offset: [0, 0] });
        Object.assign(compose, composeFields);
        option.reason = `The tiled take lasts ${windTakeSeconds} seconds.`;
        if (option.id === 'alternative') compose.idle_tracks = backdropHold;
      }
    }
    const path = `evidence/interview/${set.id}.json`;
    const digest = put(path, set);
    cli('interview-options', question, '.', '--file', path);
    return JSON.parse(cli('interview-answer', question, '.', '--set', path, '--sha256', digest,
      '--pick', `${question}=${selection}`, ...relay(`${run}-${question}`, `Use ${selection} for ${question}.`))) as JsonObject;
  };
  const cite = (row: string, question: string, answer: JsonObject) => {
    citations[row] = { guide: question, asks: [question], quote: answer.verbatim! };
  };
  const authorScene = (tracks: JsonObject[]) => {
    const scene = read(scenePath);
    Object.assign(obj(arr(scene.characters)[0]), tiledActor);
    scene.repeats = composeFields.repeats;
    Object.assign(obj(obj(scene.animations).idle), { duration: windTakeSeconds, tracks });
    put(scenePath, scene);
    put(intentPath, { take: { duration: windTakeSeconds, loop: true }, citations });
  };
  return { get now() { return now; }, tick, read, put, project, cli, next, relay, status, amend, putWind, pick, cite, authorScene };
}

// Register cleanup at file scope so the first walk cannot dispose of the shared prefix.
const windPrefixRoot = tempDir('rig-create-wind-prefix-', { scope: 'suite' });

function buildWindPrefix() {
  // Use the three-answer example at its historical interview boundary.
  const dir = legacyFixture(project => {
    project.stage = 'post-interview';
    const advances = arr(project.advances);
    const arrival = advances.findIndex(entry => obj(entry).stage === 'post-interview');
    expect(arrival).toBeGreaterThanOrEqual(0);
    project.advances = advances.slice(0, arrival + 1);
    project.signoffs = arr(project.signoffs).filter(entry => !['post-interview', 'direction-review'].includes(String(obj(entry).stage)));
    for (const [, question] of postRows) {
      const item = arr(obj(obj(project.interview).post).items).map(obj).find(row => row.id === question)!;
      item.guide = null;
    }
    obj(project.plan).steps = arr(obj(project.plan).steps).filter(row => obj(row).phase === 'rig');
    delete obj(project.current).motion;
    delete obj(project.current).direction;
  }, windPrefixRoot);
  for (const path of ['outputs/motion', 'outputs/direction', 'specs/direction/scene.json', directionPath, build]) {
    rmSync(join(dir, path), { recursive: true });
  }
  const clock = windWalkProject(dir, EXAMPLE_NOW, {});
  const { tick, read, put, project, cli, relay, status, putWind, pick, cite, authorScene } = clock;
  const config = read('specs/rig/config.json');
  obj(arr(config.bones)[0]).tip = [64, 16];
  config.constraints = [{ type: 'physics', name: 'body_wind', bone: 'body', rotate: 1, inertia: 0 }];
  const motion = obj(config.motion);
  const originalPeriod = Number(motion.duration);
  for (const track of arr(motion.tracks).map(obj)) {
    track.period = Number(track.period) * windIdleSeconds / originalPeriod;
  }
  Object.assign(motion, { duration: windIdleSeconds, animations_from: 'wind-animations.json' });
  put(rigConfig, config);
  putWind(1);
  produce(dir, partsCli, 'rig', '--config', rigConfig, '--parts', partsRoot, '--out', 'outputs/rig.next');
  produce(dir, partsCli, 'check', '--rig', 'outputs/rig.next', '--parts', partsRoot, '--source', 'inputs/painting.png',
    '--requirements', requirements, '--out', 'outputs/rig.next/check', '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
  expect(read('outputs/rig.next/check/check.json')).toHaveProperty('PASS', true);
  cli('record', 'rig', '.', '--from', 'outputs/rig.next', '--config', rigConfig);
  cli('plan', 'revise', 'constraints', '.', '--by', 'agent', '--physics-required',
    '--reason', 'The wind clip drives the body_wind physics constraint.');

  let firstComposition: JsonObject = {};
  for (const [index, [row, question]] of postRows.entries()) {
    const answer = pick(question, 'initial');
    if (question === 'post_composition') firstComposition = answer;
    cite(row, question, answer);
    cli('plan', 'add', row, '.', '--by', 'agent', '--phase', 'post', '--order', String(index + 7),
      '--does', `Prepare ${row} for the synthetic take.`, '--produces', `A recorded ${row} result.`,
      '--rests-on', question, '--bar', 'Match the recorded choice.');
  }
  cli('signoff', 'post-interview', '.', ...relay('initial-post-plan', 'The synthetic post plan matches the initial choices.'));
  const historicalPost = project();
  plantHistoricalAdvance(dir, historicalPost, 'post', tick());
  put('project.json', historicalPost);
  for (const [row] of postRows) status(row, 'in-progress');
  renderIdle(dir);
  cli('record', 'motion', '.', '--from', 'outputs/motion.next');

  authorScene([]);
  cli('scene', 'write', '.', '--compose-scene', scenePath);
  cli('direction', 'write', '.', '--file', intentPath);
  cli('scene', 'stage-compose', '.', '--compose-scene', scenePath);
  // #1550 row 4: read the recorded wind rig with no optional seam budget.
  const budget = join(dir, MOTION_LOOP_SEAM_POLICY_PATH);
  const heldBudget = `${budget}.held`;
  renameSync(budget, heldBudget);
  try {
    const offered = JSON.parse(create(dir, clock.now, 'next', '.', '--json')) as ReturnType<typeof nextProject>;
    const compose = offered.moves.find(move => move.field === 'current.direction' && move.role === 'producer');
    expect(compose).toMatchObject({
      command: expect.stringContaining(`rig-parts compose --scene ${scenePath} --out outputs/direction.next `),
      act: expect.stringContaining('Fill <periods> with a positive whole number of idle cycles, such as 3. See rig-parts build --help.'),
    });
  } finally {
    renameSync(heldBudget, budget);
  }
  const request = 'outputs/direction.next.motion-seams-request.json';
  writeFileSync(join(dir, request), `${idleSeamRequest}\n`);
  produce(dir, partsCli, 'compose', '--scene', scenePath, '--out', 'outputs/direction.next', ...seamFlags, '--motion-seams', request);
  // #1550 row 7: the first compose still cites the legacy pick written before any rig replacement.
  const stagedScene = 'outputs/direction.next/scene.json';
  const stagedSceneFile = join(dir, stagedScene);
  const originalScene = readFileSync(stagedSceneFile);
  const staged = read(stagedScene);
  obj(arr(staged.characters)[0]).idle_duration = 2;
  writeFileSync(stagedSceneFile, JSON.stringify(staged));
  const directionRecord = ['record', 'direction', '.', '--from', 'outputs/direction.next', '--direction', directionPath];
  try {
    const refused = createWithExit(dir, clock.now, 1, ...directionRecord);
    expect(refused.stderr.toString()).toMatch(/DIRECTION_COMPOSE_DURATION:.*post_timing.seconds=1.*report.characters\[0\].idle_duration=2/);
    expect(refused.stderr.toString()).toContain('--sha256 <sha256 printed by interview-options for this set>');
  } finally {
    writeFileSync(stagedSceneFile, originalScene);
  }
  cli(...directionRecord);
  return { dir, now: clock.now, firstComposition, outputs: treeFiles(dir, 'outputs') };
}

let windPrefix: ReturnType<typeof buildWindPrefix> | undefined;

export function windAmendmentWalk(withReplacements: boolean) {
  // Each tail changes the project. Give it a private copy of the recorded prefix.
  const prefix = windPrefix ??= buildWindPrefix();
  const dir = join(tempDir('rig-create-wind-walk-'), 'project');
  cpSync(prefix.dir, dir, { recursive: true });
  expect(treeFiles(dir, 'outputs')).toEqual(prefix.outputs);
  const citations = obj(JSON.parse(readFileSync(join(dir, intentPath), 'utf8')).citations);
  const clock = windWalkProject(dir, prefix.now, citations);
  const { tick, read, put, project, cli, next, amend, putWind, pick, cite, authorScene } = clock;
  const { firstComposition } = prefix;
  const numbered = withReplacements ? retainedNumberedRig() : undefined;
  if (numbered) {
    put('project.json', { ...project(), versions: [numbered.version] });
    const path = join(dir, numbered.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, numbered.bytes);
  }
  const packedGates = arr(read('outputs/rig/check/build-report.json').gates).map(obj)
    .filter(gate => gate.atlas === 'packed');
  expect(packedGates).toEqual([expect.objectContaining({
    failures: [], stats: expect.objectContaining({ physicsConstraints: 1 }),
  })]);
  const recordedTake = () => obj(arr(read('outputs/direction/scene.json').characters)[0]);
  expect(recordedTake()).toMatchObject({ ...tiledActor, idle_duration: windIdleSeconds });

  for (const question of ['camera_depth', 'post_composition']) {
    amend('post-interview', 'interview-answer', question, `evidence/interview/wind-initial-${question.replaceAll('_', '-')}.json`,
      `Revisit the synthetic ${question} plan.`);
  }
  const latestCamera = pick('camera_depth', 'current');
  cite('camera', 'camera_depth', latestCamera);
  cli('plan', 'revise', 'camera', '.', '--by', 'agent', '--reason', 'Keep the camera plan after the confirmed pick.');
  cli('plan', 'revise', 'composition', '.', '--by', 'agent', '--reason', `Review the first selected ${windTakeSeconds}-second take.`);
  const compositionDraft = step(project(), 'composition');
  const latestPick = pick('post_composition', 'current', 'alternative');
  cite('composition', 'post_composition', latestPick);
  cli('advance', 'motion', '.');
  const beforeAmend = project();
  const { step_plans: priorPlans, ...priorInterview } = obj(beforeAmend.interview);
  const priorInterviewFiles = treeFiles(dir, 'evidence/interview');
  const directionPlanPath = 'plans/direction.md';
  const directionPlan = Buffer.from(`Keep the selected ${windTakeSeconds}-second take with the stationary backdrop.\n`);
  const directionPlanAwait = 'interview.step_plans[step=direction]';
  expect(arr(priorPlans).some(plan => obj(plan).step === 'direction')).toBe(false);
  expect(existsSync(join(dir, directionPlanPath))).toBe(false);
  const amendments = arr(beforeAmend.amendments).map(obj);
  expect(amendments.map(row => obj(row.target).id)).toEqual(['camera_depth', 'post_composition']);
  const at = (instant: unknown) => Date.parse(String(instant));
  expect(at(firstComposition.at)).toBeLessThan(at(amendments[0]!.at));
  expect(at(amendments[0]!.at)).toBeLessThan(at(latestCamera.at));
  expect(at(amendments[1]!.at)).toBeLessThan(at(compositionDraft.drafted_at));
  expect(at(compositionDraft.drafted_at)).toBeLessThan(at(latestPick.at));

  const repairMoves = (report: ReturnType<typeof nextProject>) => report.moves.filter(move =>
    /^rig-create plan (revise|replace) /.test(move.command ?? ''));
  const noInterviewMoves = (report: ReturnType<typeof nextProject>) => {
    const printed = formatNext(report);
    expect(report.refusals, printed).toEqual([]);
    expect(report.moves.filter(move => /^rig-create interview(?:-| )/.test(move.command ?? '')), printed).toEqual([]);
  };
  const noQuestions = (report: ReturnType<typeof nextProject>) => {
    noInterviewMoves(report);
    expect(report.moves.filter(move => move.role === 'human'), formatNext(report)).toEqual([]);
  };
  const baseline = next();
  noQuestions(baseline);
  expect(warning(baseline)).toBeUndefined();
  const genuine = repairMoves(baseline);
  expect(genuine).toEqual([expect.objectContaining({ field: 'plan.steps[composition]',
    command: `rig-create plan revise composition ${dir} --by agent --rests-on post_composition --reason '<why the revised row fits the current answer>'`,
  })]);

  const originalMotion = read(motionPath);
  const changeHash = putWind(2);
  const strengthWords = 'Increase only the wind strength.';
  amend('rigging', 'motion-track', 'wind', animations, strengthWords);
  const strengthAmendment = obj(arr(project().amendments).at(-1));
  expect(strengthAmendment).toMatchObject({ target: { stage: 'rigging', kind: 'motion-track', id: 'wind' },
    changes: [{ path: animations, sha256: changeHash }] });
  expect(at(latestPick.at)).toBeLessThan(at(strengthAmendment.at));

  let recordedParts = obj(beforeAmend.current).parts;
  if (withReplacements) {
    for (const channel of [0, 1]) {
      const replacement = replaceParts(dir, channel, cli);
      expect(replacement.replacement).toMatchObject({ previous: recordedParts, source: partsRoot });
      recordedParts = replacement;
    }
  }
  const resumed = next();
  noQuestions(resumed);
  expect(resumed).toMatchObject({ stage: 'motion', effective_stage: 'motion' });
  expect(repairMoves(resumed)).toEqual(genuine);
  expect(resumed.moves, formatNext(resumed)).toContainEqual(expect.objectContaining({
    field: 'plan.steps[motion].status', command: expect.stringContaining('rig-create step-status motion in-progress '),
  }));
  expect(resumed.warnings, formatNext(resumed)).toContainEqual(expect.objectContaining({
    code: 'OUTPUT_STALE', path: 'current.rig',
  }));
  expect(resumed.moves.some(move => move.field === 'current.motion'), formatNext(resumed)).toBe(false);
  if (numbered) {
    expect(hasNumberedOutputs(project())).toBe(true);
    expect(resumed.warnings, formatNext(resumed)).toContainEqual(expect.objectContaining({
      code: 'OUTPUT_STALE', path: 'current.direction',
    }));
  }
  expect(resumed.moves.filter(move => move.field === 'stage')).toEqual([]);
  const resetField = `amendments[${amendments.length}]`;
  const redoRows = (report: ReturnType<typeof nextProject>) => report.moves
    .filter(move => move.lapse?.target_field.startsWith('plan.steps['));
  for (const id of ['camera', 'composition']) expect(step(project(), id).status).toBe('pending');

  const runPrinted = printedMoveRunner(dir);
  const runnable = /^(?:\(cd |rig-create (?:advance |step-status |plan (?:propose direction|revise) |record (?:rig|motion|direction) |scene (?:write|stage-compose) |direction write ))/;
  const reason = 'The superseding pick explicitly holds the backdrop in place for the same tiled duration.';
  const executed = new Set<string>();
  let composedFrom: string | undefined;
  let directionPlanAt: string | undefined;
  let recorded = false;
  for (let i = 0; i < 24 && !recorded; i++) {
    const report = next();
    const printed = formatNext(report);
    noQuestions(report);
    const prematureRecord = report.moves.find(move => move.command?.startsWith('rig-create record direction ')
      && !move.command.includes(' --adopt '))?.command;
    if (!composedFrom && prematureRecord) {
      // Run a planted premature offer even when another move appears first.
      const before = readFileSync(join(dir, 'project.json'));
      const refused = runPrinted(prematureRecord, clock.now + 1000);
      const receipt = `${refused.stdout}${refused.stderr}`;
      expect(refused.exitCode, receipt).toBe(1);
      expect(receipt).toContain('DIRECTION_COMPOSE_RUN:');
      expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
      throw new Error(`Wind amendment walk offered record direction before compose at ${report.effective_stage}\n${receipt}\n${printed}`);
    }
    expect(redoRows(report).every(move => move.lapse?.source_field === resetField), printed).toBe(true);
    if (report.stage === 'motion' && warning(report)) {
      const record = project();
      const current = obj(record.current);
      const motionAt = at(obj(current.motion).at);
      const freshMotion = motionAt > at(strengthAmendment.at) && motionAt >= at(obj(current.rig).at) && motionAt <= clock.now
        && !report.warnings?.some(row => row.code === 'OUTPUT_STALE' && row.path === 'current.motion');
      const motionDone = step(record, 'motion').status === 'done';
      const advances = report.moves.filter(move => move.field === 'stage' && move.command !== null);
      expect(report.moves.filter(move => move.command !== null && (move.field === 'current.direction'
        || /^rig-create (?:scene (?:write|stage-compose)|direction write|record direction) /.test(move.command))), printed).toEqual([]);
      if (freshMotion && motionDone) {
        expect(advances.map(move => move.command), printed).toEqual([`rig-create advance direction ${dir}`]);
        if (report.warnings?.some(row => row.code === 'OUTPUT_STALE' && row.path === 'current.direction')) {
          expect(report.moves, printed).toContainEqual(expect.objectContaining({
            field: 'current.direction', command: null, act: expect.stringContaining('Run rig-create scene stage-compose '),
          }));
        }
      } else {
        expect(advances, printed).toEqual([]);
        if (!freshMotion) expect(report.moves, printed).toContainEqual(expect.objectContaining({
          field: 'current.motion', command: expect.stringContaining('rig-create record motion '),
        }));
        else expect(report.moves, printed).toContainEqual(expect.objectContaining({
          field: 'plan.steps[motion].status', command: expect.stringContaining('rig-create step-status motion '),
        }));
      }
    }
    const command = printed.split('\n')
      .map(line => /^  \[(?:agent|producer)\] \(.*? -> .*?\) (.*)$/.exec(line)?.[1])
      .find(line => line !== undefined && runnable.test(line));
    if (!command || executed.has(command)) {
      throw new Error(`Wind amendment walk stalled at ${report.effective_stage}${command ? ` after repeating ${command}` : ''}\n${printed}`);
    }
    executed.add(command);
    const proposingDirection = command.startsWith('rig-create plan propose direction ');
    if (proposingDirection) {
      expect(directionPlanAt, printed).toBeUndefined();
      expect(report.stage, printed).toBe('direction');
      expect(report.awaits, printed).toContain(directionPlanAwait);
      expect(report.moves.filter(move => move.awaits === directionPlanAwait), printed).toEqual([
        expect.objectContaining({
          field: 'interview.step_plans',
          command: `rig-create plan propose direction ${dir} --file '<plans/direction.md>' --by agent`,
        }),
      ]);
      writeFileSync(join(dir, directionPlanPath), directionPlan);
    }
    if (command.startsWith('rig-create scene write ')) authorScene(backdropHold);
    if (command.startsWith('rig-create scene stage-compose ') && existsSync(join(dir, build))) {
      renameSync(join(dir, build), join(dir, 'derived/compose-character-before-amendment'));
    }
    const composing = command.includes('&& rig-parts compose ');
    if (composing || /^rig-create (?:scene (?:write|stage-compose)|direction write|record direction) /.test(command)) {
      expect(report.stage, printed).toBe('direction');
    }
    if (composing) {
      expect(warning(report), printed).toContain('post_timing carried (');
      expect(warning(report), printed).toContain('camera_depth carried pending compose');
      expect(warning(report), printed).toContain('post_composition carried pending compose');
      expect(recordsDirection(report)).toBe(false);
    }
    recorded = command.startsWith('rig-create record direction ');
    if (recorded) {
      expect(warning(report), printed).toContain('camera_depth carried (');
      expect(warning(report), printed).toContain('post_composition carried (');
      expect(warning(report), printed).not.toContain('pending compose');
      expect(command).toContain(` --from ${composedFrom} --direction `);
    }
    const filled = command.replace("'<why the revised row fits the current answer>'", `'${reason}'`)
      .replace("'<plans/direction.md>'", directionPlanPath)
      .replace("'<frames-per-second>'", '1');
    const run = runPrinted(filled, tick());
    if (composing) {
      expect(run.exitCode, `${filled}\n${run.stdout}${run.stderr}`).toBe(0);
      expect(run.stdout.toString()).toMatch(verifiedSkip);
    } else if (run.exitCode !== 0) {
      throw new Error(`Wind amendment walk failed at ${report.effective_stage}: ${filled} (exit ${run.exitCode})\n${run.stdout}${run.stderr}\n${printed}`);
    }
    if (proposingDirection) {
      directionPlanAt = new Date(clock.now).toISOString();
      const planned = next();
      expect(planned.awaits, formatNext(planned)).not.toContain(directionPlanAwait);
    }
    if (composing) {
      const from = / --out (outputs\/direction\.next-[a-f0-9]{64}) /.exec(command)?.[1];
      expect(from, printed).toBeDefined();
      expect(existsSync(join(dir, from!, COMPOSE_RUN_PATH)), printed).toBe(true);
      composedFrom = from;
    }
  }
  if (!recorded) throw new Error(`Wind amendment walk exhausted its move limit\n${formatNext(next())}`);
  expect(executed.has(`rig-create advance direction ${dir}`)).toBe(true);

  const expectedMotion = structuredClone(originalMotion);
  const wind = obj(obj(expectedMotion.animations).wind);
  obj(arr(obj(arr(wind.tracks)[0]).keys)[1]).v = [2];
  expect(JSON.stringify(read(motionPath), null, 2)).toBe(JSON.stringify(expectedMotion, null, 2));
  const after = project();
  expect(after.advances).toEqual([...arr(beforeAmend.advances), expect.objectContaining({
    from_stage: 'motion', stage: 'direction', order: 'steps',
  })]);
  if (numbered) {
    expect(after.versions).toEqual([numbered.version]);
    expect(readFileSync(join(dir, numbered.path))).toEqual(numbered.bytes);
  }
  expect(step(after, 'motion').status).toBe('done');
  expect(obj(after.current).parts).toEqual(recordedParts!);
  expect(directionPlanAt).toBeDefined();
  const { step_plans: plans, ...interview } = obj(after.interview);
  expect(JSON.stringify(interview)).toBe(JSON.stringify(priorInterview));
  expect(plans).toEqual([...arr(priorPlans), expect.objectContaining({
    schema: 'rig-create/step-plan@1', step: 'direction', by: 'agent', at: directionPlanAt,
    path: directionPlanPath, sha256: sha256(directionPlan), bytes: directionPlan.length, feedback: [],
  })]);
  expect(readFileSync(join(dir, directionPlanPath))).toEqual(directionPlan);
  const amendmentWordsPath = 'evidence/interview/amend-wind-words.txt';
  const interviewFiles = treeFiles(dir, 'evidence/interview');
  expect(interviewFiles.filter(file => file.path !== amendmentWordsPath)).toEqual(priorInterviewFiles);
  expect(readFileSync(join(dir, amendmentWordsPath))).toEqual(Buffer.from(`${strengthWords}\n`));
  expect(obj(after.plan).replaced).toEqual([...arr(obj(beforeAmend.plan).replaced), expect.objectContaining({
    action: 'revised', reason, step: compositionDraft,
  })]);
  expect(obj(after.current).direction).toMatchObject({ at: new Date(clock.now).toISOString() });
  expect(recordedTake()).toMatchObject({ ...tiledActor, idle_duration: windIdleSeconds });
  expect(read(directionPath)).toMatchObject({ take: { duration: windTakeSeconds, loop: true },
    citations: { timing: { derived_from: 'composition', seconds: windIdleSeconds, loop: true } } });
  cli('interview', '--check', '.');
  const checked = next();
  const printed = formatNext(checked);
  noInterviewMoves(checked);
  expect(checked.moves.filter(move => move.role === 'human'), printed).toEqual([]);
  expect([...checked.awaits].sort(), printed).toEqual([
    'plan.steps[camera].status', 'plan.steps[composition].status', 'plan.steps[timing].status',
  ]);
  expect(repairMoves(checked)).toEqual([]);
}
