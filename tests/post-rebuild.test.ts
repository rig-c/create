import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { sha256, treeFiles } from '../src/current.ts';
import { COMPOSE_RUN_PATH } from '../src/current-direction.ts';
import { formatNext, nextProject } from '../src/next.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { shellWord } from '../src/shell-word.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { arr, obj, step } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { directionPublicationMove, withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import {
  producer, produce, renderIdle, printedMoveRunner, directionPath, windChoicePath, build, partsCli,
  verifiedSkip, legacyFixture, setup, warning, reasks, recordsDirection, create,
} from './post-rebuild-fixture.ts';
import { load, partsRoot, requirements, postRows, windAmendmentWalk } from './post-rebuild-wind-fixture.ts';

test('a changed idle period accepts a fresh tiled composition while preserving the retired picks', () => {
  const { dir, read, write } = setup('idle');
  const before = nextProject(dir, EXAMPLE_NOW);
  expect(reasks(before).map(move => move.field)).toEqual(['interview.post.items[post_composition].guide']);
  const postItems = () => arr(obj(obj(read('project.json').interview).post).items).map(obj);
  const legacy = () => postItems().filter(item => item.id === 'camera_depth' || item.id === 'post_timing');
  const retained = legacy();
  const priorComposition = postItems().find(item => item.id === 'post_composition')!.guide;

  const set = read(windChoicePath);
  for (const option of arr(obj(arr(set.asks)[0]).options).map(obj).filter(row => row.kind === 'value')) {
    const compose = obj(obj(option.fragment).compose);
    Object.assign(obj(compose.character), { idle_repeats: 2, with_idle: { wind: 5 } });
    Object.assign(compose, { idle: { duration: 10 }, repeats: { idle: 2 } });
    option.reason = 'The tiled take lasts 10 seconds.';
  }
  const binding = write('evidence/interview/changed-idle-composition.json', {
    ...set, id: 'changed-idle-composition', context: before.post_option_context!,
    drafted_at: new Date(EXAMPLE_NOW).toISOString(),
  });
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', binding.path], EXAMPLE_NOW))).toEqual(binding);
  const pending = nextProject(dir, EXAMPLE_NOW);
  expect(pending.moves).toContainEqual(expect.objectContaining({
    command: expect.stringMatching(/^rig-create candidate open .* --question post_composition /),
  }));
  const now = EXAMPLE_NOW + 1;
  const words = join(dir, 'evidence/interview/changed-idle-owner.txt');
  writeFileSync(words, 'Use the ten-second take for the rebuilt rig.\n');
  const accepted = JSON.parse(interviewAnswerCommand(['post_composition', dir, '--set', binding.path, '--sha256', binding.sha256,
    '--pick', 'post_composition=keep', '--by', 'owner', '--owner-chat', words,
    '--said-at', new Date(now).toISOString(), '--relayed-by', 'agent'], now));
  expect(accepted).toMatchObject({ choice: { set: binding }, value: { compose: { idle: { duration: 10 } } } });
  expect(legacy()).toEqual(retained);
  expect(postItems().find(item => item.id === 'post_composition')).toMatchObject({
    guide: accepted, history: expect.arrayContaining([priorComposition]),
  });
  expect(reasks(nextProject(dir, now))).toEqual([]);
});

test('#1239 next drives a strength-only wind rebuild with a genuine superseding pick',
  () => windAmendmentWalk(false), 325_000);
test('#1239 next drives a strength-only wind rebuild after two recorded Parts replacements with retained numbered output',
  () => windAmendmentWalk(true), 325_000);

const depthHelp = producer(import.meta.dir, partsCli, 'depth-apply', '--help', '--source-sha256', '0'.repeat(64));
const signedDepthUnavailable = depthHelp.exitCode === 2
  && depthHelp.stdout.toString().includes('depth-apply does not take "--source-sha256"');
if (depthHelp.exitCode !== 0 && !signedDepthUnavailable) {
  throw new Error(`rig-parts depth-apply capability probe exited ${depthHelp.exitCode}\n${depthHelp.stdout}${depthHelp.stderr}`);
}
const depthWalkTest = signedDepthUnavailable ? test.skip : test;

depthWalkTest('#1282 next returns to done after a recorded depth-only Parts replacement without re-asking', async () => {
  const dir = join(realpathSync(tempDir('create-depth-rebuild-')), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  const bytes = (path: string) => readFileSync(join(dir, path));
  const read = (path: string) => JSON.parse(bytes(path).toString()) as JsonObject;
  const put = (path: string, value: JsonObject) => writeFileSync(join(dir, path), JSON.stringify(value));
  const project = () => read('project.json');
  const current = () => obj(project().current);
  const prior = project();
  const original = obj(prior.current);
  const priorEvidence = treeFiles(dir, 'evidence');
  const priorCitations = obj(read(directionPath).citations);
  expect(Object.keys(priorCitations)).toEqual(['composition']);
  let now = EXAMPLE_NOW;
  const cli = (...args: string[]) => create(dir, now += 1000, ...args);
  const runPrinted = printedMoveRunner(dir);
  const nextWith = (refusals: { code: string; field: string }[]) => {
    const report = JSON.parse(cli('next', '.', '--json')) as ReturnType<typeof nextProject>;
    const printed = formatNext(report);
    expect(report.refusals.map(({ code, field }) => ({ code, field })), printed).toEqual(refusals);
    expect(report.moves.filter(move => move.role === 'human' || move.unanswered_by_record
      || /^rig-create (?:interview(?:-| )|signoff )/.test(move.command ?? '')), printed).toEqual([]);
    return report;
  };
  const next = () => nextWith([]);
  const stale = (report: ReturnType<typeof nextProject>) => (report.warnings ?? [])
    .filter(row => row.code === 'OUTPUT_STALE').map(row => row.path);
  const execute = (command: string, report: ReturnType<typeof nextProject>) => {
    const run = runPrinted(command, now += 1000);
    const composing = command.includes(' && rig-parts compose --scene ');
    expect(run.exitCode, `${command}\n${run.stdout}${run.stderr}\n${formatNext(report)}`).toBe(0);
    if (composing) expect(run.stdout.toString()).toMatch(verifiedSkip);
  };
  const accepted = (report: ReturnType<typeof nextProject>) => {
    expect(report, formatNext(report)).toMatchObject({
      stage: 'accepted', effective_stage: 'accepted', accepted: true, awaits: [],
      moves: [expect.objectContaining({
        role: 'agent', field: 'current.rig', command: expect.stringContaining('rig-create handoff '),
      })],
    });
    expect(report.direction_intent_follow_up).toBeUndefined();
  };
  const baseline = next();
  accepted(baseline);
  expect(stale(baseline)).toEqual([]);

  const fixedConfig = 'specs/rig/config.json';
  const turnConfig = 'specs/rig/depth-rebuild-assembly.json';
  const staged = 'outputs/parts.next';
  const rigStage = 'outputs/rig.next';
  const sheetName = 'lantern_depth.png';
  const sheet = `${partsRoot}/parts/${sheetName}`;
  const model = 'outputs/rig/check/build/skeleton.model.json';
  const turn = { body: { bone: 'body', pivot: 15, roles: { lantern: 'surface' } } };
  put(turnConfig, { ...read(fixedConfig), turn });
  produce(dir, partsCli, 'assemble', '--source', 'inputs/painting.png', '--full', 'derived/layers',
    '--config', turnConfig, '--out', staged);
  produce(dir, partsCli, 'check-parts', '--parts', `${staged}/rig`, '--out', `${staged}/check`);
  cli('record', 'parts', '.', '--from', staged, '--config', turnConfig);
  expect(current()).toEqual({ ...original, parts: expect.objectContaining({ built_from: expect.arrayContaining([
    { path: turnConfig, sha256: sha256(bytes(turnConfig)) },
  ]) }) });
  const part = arr(read(`${partsRoot}/parts.json`).parts).map(obj).find(row => row.name === 'lantern')!;
  const width = Number(part.w), height = Number(part.h);
  const colours = () => treeFiles(dir, `${partsRoot}/parts`).filter(file => file.path.endsWith('.png') && file.path !== sheet);
  const colourBefore = colours();
  const { replacementTreeDigest, readReplacementRecord } = load('@rig-c/parts/replace-parts') as
    ReturnType<typeof import('../src/record-replacement.ts').partsReplacementApi>;
  const binding = (path: string) => ({ path, sha256: sha256(bytes(path)) });

  const recordDepth = (pass: string, median: number) => {
    const before = current();
    const sourceDigest = replacementTreeDigest(join(dir, partsRoot));
    const input = `derived/depth-rebuild-${pass}`;
    const bundle = `specs/rig/depth-rebuild-${pass}`;
    const recipe = `${input}/recipe.json`;
    const map = `${input}/lantern.json`;
    const generatedConfig = `${bundle}/config.json`;
    mkdirSync(join(dir, input), { recursive: true });
    put(recipe, { spec: 'rig-parts-depth/1', prepare: { longSide: 64, paddingFraction: 0, padding: 0 },
      groups: { body: { near: 'white', zScale: 30, pivot: 15 } },
      parts: { lantern: { map: 'lantern.json', source: 'depth', frame: 'part', group: 'body', median, relief: 2 } }, clear: [] });
    put(map, { spec: 'rig-parts-map/1', width, height, channels: 1,
      data: Array.from({ length: width * height }, (_, i) => i / (width * height)) });
    produce(dir, partsCli, 'depth-prepare', '--parts', partsRoot, '--config', recipe, '--out', `${input}/prepared`);
    produce(dir, partsCli, 'depth-bind', '--map', map, '--input', `${input}/prepared/lantern.png`, '--part', 'lantern');
    produce(dir, partsCli, 'depth-apply', '--parts', partsRoot, '--manifest', `${input}/prepared/manifest.json`,
      '--config', recipe, '--rig-config', turnConfig, '--out', bundle, '--source-sha256', sourceDigest);
    const depthReport = read(`${bundle}/depth-report.json`);
    expect(depthReport.spec).toBe('rig-parts-depth-report/1');
    const [depthRow, ...otherRows] = arr(depthReport.parts).map(obj);
    expect(otherRows).toEqual([]);
    expect(depthRow).toMatchObject({ part: 'lantern', median, sheetSha256: binding(`${bundle}/set/parts/${sheetName}`).sha256 });
    expect(read(generatedConfig)).toMatchObject({ turn });
    const pointer = read(`${bundle}/set/parts.json`).replacement_record;
    expect(pointer).toBe(`.parts-replacements/${sourceDigest}.json`);
    const receipt = bytes(`${bundle}/set/${pointer}`);
    const replacement = readReplacementRecord(receipt);
    expect(replacement).toMatchObject({ change: 'depth', source_sha256: sourceDigest,
      rederived: ['parts.json', `parts/${sheetName}`].sort(), omitted: [] });
    mkdirSync(join(dir, staged));
    renameSync(join(dir, bundle, 'set'), join(dir, staged, 'rig'));
    produce(dir, partsCli, 'check-parts', '--parts', `${staged}/rig`, '--out', `${staged}/check`);
    cli('record', 'parts', '.', '--from', staged, '--replacement-record', `${staged}/rig/${pointer}`);
    const parts = obj(current().parts);
    expect(parts).toMatchObject({
      replacement: { change: 'depth', previous: before.parts, source: partsRoot,
        source_sha256: sourceDigest, result_sha256: replacement.result_sha256 },
      run: { path: `${partsRoot}/${pointer}`, sha256: sha256(receipt) },
    });
    expect(current()).toEqual({ ...before, parts });
    expect(bytes(`${partsRoot}/${pointer}`)).toEqual(receipt);
    expect(colours()).toEqual(colourBefore);
    expect(parts.files).toContainEqual(expect.objectContaining(binding(sheet)));
    return generatedConfig;
  };

  const rebuildRig = (pass: string, generatedConfig: string, replayConfig?: string) => {
    const report = next();
    const printed = formatNext(report);
    process.stdout.write(`\n${pass} Parts recorded\n${printed}\n`);
    expect(stale(report), printed).toEqual(['current.rig', 'current.motion', 'current.direction']);
    const move = report.moves[0];
    expect(move?.field, printed).toBe('current.rig');
    expect(report.moves.filter(row => row.command && row.field === 'current.direction'), printed).toEqual([]);
    // Use the generated config when the seed replay names the public fixed-view
    // config. The revision starts from a rig that already uses a compatible config.
    const config = move?.command ? replayConfig ?? generatedConfig : generatedConfig;
    if (move?.command) {
      const offeredConfig = replayConfig ?? fixedConfig;
      expect(move.command, printed).toContain(`rig-parts rig --config ${offeredConfig} --parts ${partsRoot} --out ${rigStage}`);
      expect(move.command, printed).toContain(`rig-parts check --rig ${rigStage}`);
      expect(move.command, printed).toContain(`--from ${rigStage} --config ${offeredConfig}`);
      if (replayConfig === undefined) {
        const refused = producer(dir, partsCli, 'rig', '--config', fixedConfig, '--parts', partsRoot, '--out', 'derived/old-config-rig');
        const diagnostic = `${refused.stdout}${refused.stderr}`;
        expect(refused.exitCode, diagnostic).not.toBe(0);
        expect(diagnostic).toContain('ASSEMBLY_CONFIG_STALE');
        expect(existsSync(join(dir, 'derived/old-config-rig'))).toBe(false);
        expect(move.command.split(`--config ${fixedConfig}`)).toHaveLength(3);
      }
      execute(move.command.replaceAll(`--config ${offeredConfig}`, `--config ${config}`), report);
    } else {
      expect(move?.act, printed).toContain('The recorded Parts replacement superseded this rig.');
      if (move?.command === null) {
        expect(move.act, printed).toContain(`Run rig-parts rig and rig-parts check with --parts ${partsRoot}`);
      }
      produce(dir, partsCli, 'rig', '--config', config, '--parts', partsRoot, '--out', rigStage);
      produce(dir, partsCli, 'check', '--rig', rigStage, '--parts', partsRoot, '--source', 'inputs/painting.png',
        '--page-edges', 'free', '--pack-shape', 'polygon', '--requirements', requirements, '--no-extremes', '--out', `${rigStage}/check`);
      cli('record', 'rig', '.', '--from', rigStage, '--config', config);
    }
    const live = current();
    const rig = obj(live.rig);
    expect(rig.built_from).toEqual(expect.arrayContaining([
      { path: 'outputs/parts', sha256: obj(live.parts).files_sha256 }, binding(config),
    ]));
    const sidecar = 'outputs/rig/depth_sheets.json';
    expect(rig.files).toContainEqual(expect.objectContaining(binding(sidecar)));
    const depth = read(sidecar);
    expect(depth.spec).toBe('rig-parts-depth-sheets/1');
    const [row, ...otherSheets] = arr(depth.parts).map(obj);
    expect(otherSheets).toEqual([]);
    expect(row?.part).toBe('lantern');
    expect(obj(row?.depth)).toMatchObject({ image: sheetName, near: 'white', zScale: 30 });
    expect(read('outputs/rig/check/check.json').PASS).toBe(true);
  };

  const rebuildTake = async (pass: string, previousMotion: JsonObject): Promise<{ acceptance: JsonObject; reviewJob: JsonObject }> => {
    const afterRig = next();
    const printed = formatNext(afterRig);
    expect(stale(afterRig), printed).toEqual(['current.motion', 'current.direction']);
    const motionMove = afterRig.moves.find(move => move.field === 'current.motion');
    expect(motionMove?.command, printed).not.toBeNull();
    expect(motionMove?.command ?? '', printed).toContain('rigc render ');
    expect(motionMove?.command ?? '', printed).toContain('rig-create record motion ');
    execute(motionMove!.command!, afterRig);
    const motion = obj(current().motion);
    expect(motion.at).not.toBe(previousMotion.at);
    expect(motion.built_from).toContainEqual(binding(model));

    const directionMoves: string[] = [];
    let composedFrom: string | undefined;
    for (let i = 0; i < 5 && !directionMoves.includes('record direction'); i++) {
      const report = next();
      const formatted = formatNext(report);
      expect(stale(report), formatted).toEqual(['current.direction']);
      const [move, ...other] = report.moves.filter(row => row.command !== null);
      expect(other, formatted).toEqual([]);
      const command = move?.command ?? '';
      if (command.startsWith('rig-create scene stage-compose ')) {
        renameSync(join(dir, build), join(dir, `derived/compose-character-before-${pass}`));
        directionMoves.push('stage-compose');
      } else if (command.includes('&& rig-parts compose ')) {
        composedFrom = / --out (outputs\/direction\.next-[a-f0-9]{64}) /.exec(command)?.[1];
        expect(composedFrom, formatted).toBeDefined();
        expect(warning(report), formatted).toContain('post_composition carried pending compose');
        directionMoves.push('compose');
      } else if (command.startsWith('rig-create record direction ')) {
        expect(composedFrom, formatted).toBeDefined();
        expect(command, formatted).toContain(`--from ${composedFrom} --direction ${directionPath}`);
        expect(existsSync(join(dir, composedFrom!, COMPOSE_RUN_PATH)), formatted).toBe(true);
        expect(warning(report), formatted).toContain('post_composition carried (');
        directionMoves.push('record direction');
      } else if (!/^rig-create (?:scene|direction) write /.test(command)) {
        throw new Error(`Depth replacement walk stalled at ${report.effective_stage}\n${formatted}`);
      }
      execute(command, report);
    }
    expect(directionMoves).toEqual(['stage-compose', 'compose', 'record direction']);
    const direction = obj(current().direction);
    expect(direction.run).toEqual(binding(`outputs/direction/${COMPOSE_RUN_PATH}`));
    expect(direction.built_from).toEqual(expect.arrayContaining([
      binding(model), binding(`${partsRoot}/parts.json`), { path: 'outputs/motion', sha256: motion.files_sha256 },
    ]));
    expect(read(directionPath).citations).toEqual(priorCitations);

    // The acceptance cites the earlier direction: publish the new one and accept again, with no owner words.
    const unpublished = [{ code: 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', field: 'current.direction' }];
    const advance = `rig-create advance accepted ${shellWord(dir)}`;
    const toPublish = nextWith(unpublished);
    expect(toPublish.moves.map(move => move.command), formatNext(toPublish)).toEqual([directionPublicationMove(dir), advance]);
    await withPublishedCurrentDirection(dir, now += 1000, () => {
      const toAccept = nextWith(unpublished);
      expect(toAccept.moves.map(move => move.command), formatNext(toAccept)).toEqual([advance]);
      execute(advance, toAccept);
      const toClose = next();
      expect(toClose.moves.map(move => move.command), formatNext(toClose)).toEqual([
        `rig-create job close ${shellWord(dir)}`, `rig-create handoff ${shellWord(dir)} --json`,
      ]);
    });
    cli('interview', '--check', '.');
    const done = next();
    expect(stale(done), formatNext(done)).toEqual([]);
    accepted(done);
    const acceptance = obj(arr(project().advances).at(-1));
    expect(acceptance).toMatchObject({ from_stage: 'accepted', stage: 'accepted' });
    expect(obj(acceptance.direction_publication).seeded).toBeUndefined();
    // job open records the Review job it published through; closing the job keeps the reference.
    const reviewJob = obj(project().review_job);
    expect(Object.keys(reviewJob).sort()).toEqual(['jobId', 'origin']);
    expect(reviewJob.jobId).toBe(obj(acceptance.direction_publication).job_id);
    expect(String(reviewJob.origin)).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    return { acceptance, reviewJob };
  };

  // Establish an accepted turn-compatible baseline before reapplying depth.
  const seedConfig = recordDepth('seed', 14);
  rebuildRig('seed', seedConfig);
  const { acceptance: seedAcceptance, reviewJob: seedJob } = await rebuildTake('seed', obj(original.motion));
  const before = current();
  const seedSheet = binding(sheet);
  const seedReceipt = obj(obj(before.parts).run);
  expect(project()).toEqual({ ...prior, current: before, advances: [...arr(prior.advances), seedAcceptance], review_job: seedJob });

  const revisedConfig = recordDepth('revision', 15);
  expect(binding(sheet).sha256).not.toBe(seedSheet.sha256);
  expect<JsonObject>(binding(String(seedReceipt.path))).toEqual(seedReceipt);
  expect(bytes(revisedConfig)).toEqual(bytes(seedConfig));
  rebuildRig('revision', revisedConfig, seedConfig);
  const { acceptance: revisionAcceptance, reviewJob: revisionJob } = await rebuildTake('revision', obj(before.motion));
  const after = current();
  for (const kind of ['rig', 'motion', 'direction']) expect(obj(after[kind]).at).not.toBe(obj(before[kind]).at);
  expect(project()).toEqual({ ...prior, current: after, advances: [...arr(prior.advances), seedAcceptance, revisionAcceptance],
    review_job: revisionJob });
  expect(treeFiles(dir, 'evidence')).toEqual(priorEvidence);
}, 240_000);

test('#1270 a same-rig motion-track amendment waits for fresh motion before carrying post answers', () => {
  const dir = legacyFixture();
  const project = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  let now = EXAMPLE_NOW;
  const cli = (...args: string[]) => create(dir, now += 1000, ...args);
  cli('plan', 'revise', 'constraints', '.', '--by', 'agent', '--no-physics-required',
    '--reason', 'The retained rig has zero physics constraints in its packed build report.');
  const original = project();
  const rig = obj(original.current).rig;
  const words = 'evidence/interview/motion-amendment-words.txt';
  writeFileSync(join(dir, words), 'Rerender the recorded idle with the same rig.\n');
  cli('amend', 'rigging', '.', '--kind', 'motion-track', '--target', 'idle', '--change', 'specs/motion/loop-seam.json',
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(now).toISOString(), '--relayed-by', 'agent');
  expect(nextProject(dir, now).moves).toContainEqual(expect.objectContaining({
    command: `rig-create step-status motion in-progress ${dir} --by agent`,
  }));
  for (const status of ['in-progress', 'done']) cli('step-status', 'motion', status, '.', '--by', 'agent');
  cli('advance', 'motion', '.');
  const waiting = nextProject(dir, now);
  expect(waiting.refusals).toEqual([]);
  expect(warning(waiting)).toBeUndefined();
  expect(reasks(waiting)).toEqual([]);
  expect(waiting.moves.some(move => move.field === 'current.motion')).toBe(true);
  expect(waiting.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(false);
  expect(recordsDirection(waiting)).toBe(false);
  const recordFile = join(dir, 'project.json');
  const beforeAdvance = readFileSync(recordFile);
  expect(() => advanceCommand(['direction', dir], now)).toThrow(expect.objectContaining({
    code: 'JOB_PUBLICATION_INVALID', message: expect.stringContaining('current.motion'),
  }));
  expect(readFileSync(recordFile)).toEqual(beforeAdvance);

  renderIdle(dir);
  cli('record', 'motion', '.', '--from', 'outputs/motion.next');
  const carried = nextProject(dir, now);
  expect(carried.refusals).toEqual([]);
  expect(reasks(carried)).toEqual([]);
  expect(warning(carried)).toContain('post_timing carried (');
  expect(warning(carried)).toContain('camera_depth carried pending compose');
  expect(warning(carried)).toContain('post_composition carried pending compose');
  expect(recordsDirection(carried)).toBe(false);
  const after = project();
  expect(obj(after.current).rig).toEqual(rig!);
  expect(after.interview).toEqual(original.interview!);
  expect(obj(after.plan).replaced).toEqual(obj(original.plan).replaced);
}, 30_000);

test('#1270 a rigging config-field amendment retains the full reset', () => {
  const dir = legacyFixture();
  const project = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const before = project();
  const words = 'evidence/interview/config-amendment-words.txt';
  writeFileSync(join(dir, words), 'Revisit the rig configuration.\n');
  create(dir, EXAMPLE_NOW, 'amend', 'rigging', '.', '--kind', 'config-field', '--target', 'bones', '--change', 'specs/rig/config.json',
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(EXAMPLE_NOW).toISOString(), '--relayed-by', 'agent');
  const after = project();
  for (const id of ['bones', 'meshes', 'constraints', 'motion', ...postRows.map(([row]) => row)]) {
    expect(step(before, id)).toHaveProperty('status', 'done');
    expect(step(after, id)).toEqual({ ...step(before, id), status: 'pending' });
  }
  expect(after.interview).toEqual(before.interview!);
  const next = nextProject(dir, EXAMPLE_NOW);
  expect(next).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', refusals: [] });
  expect(next.moves).toContainEqual(expect.objectContaining({
    command: `rig-create step-status bones in-progress ${dir} --by agent`,
  }));
  expect(warning(next)).toBeUndefined();
});
