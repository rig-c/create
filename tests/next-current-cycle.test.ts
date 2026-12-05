import { expect, mock, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { EXAMPLE_ANCHOR, EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { amendCommand } from '../src/amend-writer.ts';
import { composeCandidate, prepareCandidateScene, resolveCandidateSet } from '../src/candidate.ts';
import { asArray, checkProject, isObject } from '../src/check.ts';
import { interviewAnswerCommand, interviewDecisionCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { sha256 } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import * as cli from '../src/cli.ts';
import { shellWord } from '../src/job-acts.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { handoff } from '../src/review.ts';
import { Refusal } from '../src/refusal.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { signoffCommand } from '../src/signoff.ts';
import { PROJECT_STAGE_ORDER, STAGE_VALUES } from '../src/stages.ts';
import { stepPlanCommand } from '../src/step-plans.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { arr, obj, step } from './fixtures.ts';
import { gitEnv, run, tempDir, treeDigest, type Run } from './helpers.ts';

const requireCore = createRequire(import.meta.url);
const { decodePng } = requireCore('@rig-c/core/plate') as { decodePng: (bytes: Uint8Array) => { width: number; height: number; data: Uint8Array } };

const DIRECTION_STEPS = [
  'rigc render',
  'rig-create record motion',
  'rig-create scene write',
  'rig-create direction write',
  'rig-parts compose',
  'rig-create record direction',
];
const BUILD_STEPS = [
  'rig-parts assemble', 'rig-parts check-parts', 'rig-create record parts',
  'rig-parts rig', 'rig-parts check', 'rig-create record rig',
];
const LAYERS_EVIDENCE = 'inputs/layers';
const WORKING_LAYERS = 'derived/layers';
const CANDIDATE_ROOT = 'scratch/composition-evidence';

function readJson(path: string): JsonObject {
  return JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
}

async function renderPickedCandidate(dir: string, setId: string, at: number) {
  const project = readJson(join(dir, 'project.json'));
  const { options } = resolveCandidateSet(dir, project, 'post_composition', setId, at);
  const option = options.find(row => row.optionId === 'keep')!;
  mkdirSync(join(dir, CANDIDATE_ROOT), { recursive: true });
  const snapshots = new Map<string, Buffer>();
  const candidate = prepareCandidateScene(dir, project, option, `${CANDIDATE_ROOT}/scene.json`, snapshots);
  await composeCandidate(dir, project, `${CANDIDATE_ROOT}/take`, candidate, snapshots);
}

function comparePickedTake(dir: string) {
  const candidateSource = join(dir, CANDIDATE_ROOT, 'scene.json');
  const finalSource = join(dir, 'specs/direction/compose-scene.json');
  const fields = (path: string) => {
    const scene = readJson(path);
    const character = obj(arr(scene.characters)[0]);
    const idle = obj(obj(scene.animations).idle);
    return {
      canvas: scene.canvas, order: scene.order, offset: character.offset, scale: character.scale ?? 1,
      with_idle: character.with_idle, idle_repeats: character.idle_repeats, repeats: scene.repeats,
      tracks: idle.tracks, duration: idle.duration, loop: idle.loop !== false, camera: scene.camera,
      plates: arr(scene.plates).map(entry => {
        const { image, provenance: _provenance, ...plate } = obj(entry);
        return { ...plate, image: resolve(dirname(path), String(image)) };
      }),
    };
  };
  const finalFields = fields(finalSource);
  expect(fields(candidateSource)).toEqual(finalFields);
  console.log(`candidate/final fields matched: ${Object.keys(finalFields).join(', ')}`);
  const finalFrames = join(dir, 'outputs/direction/check/idle_frames');
  const candidateFrames = join(dir, CANDIDATE_ROOT, 'take/check/idle_frames');
  const finalManifest = readJson(join(finalFrames, 'frames.json'));
  const candidateManifest = readJson(join(candidateFrames, 'frames.json'));
  expect(finalManifest).toEqual(candidateManifest);
  const { dir: frameDir, fps, stride, written } = obj(arr(finalManifest.sets)[0]);
  const samples = [0, 1, 2, 3, 4].map(i => Math.floor(i * (Number(written) - 1) / 4));
  expect(new Set(samples).size).toBe(5);
  for (const slot of samples) {
    const frame = `f${String(slot).padStart(4, '0')}.png`;
    const left = decodePng(readFileSync(join(candidateFrames, String(frameDir), frame)));
    const right = decodePng(readFileSync(join(finalFrames, String(frameDir), frame)));
    expect([left.width, left.height]).toEqual([right.width, right.height]);
    let differingPixels = 0;
    for (let pixel = 0; pixel < left.width * left.height; pixel++) {
      const offset = pixel * 4;
      if (left.data[offset] !== right.data[offset] || left.data[offset + 1] !== right.data[offset + 1]
        || left.data[offset + 2] !== right.data[offset + 2] || left.data[offset + 3] !== right.data[offset + 3]) differingPixels++;
    }
    console.log(`${frame} at ${slot * Number(stride) / Number(fps)} s: ${differingPixels} differing pixels of ${left.width * left.height}`);
    expect(differingPixels).toBe(0);
  }
}

function commands(report: NextReport, prefix: string) {
  return report.moves.flatMap(move =>
    move.command?.split(' && ').some(command => command.startsWith(`${prefix} `)) ? [move.command] : []);
}

function planMoves(report: NextReport) {
  return report.moves.filter(move => move.act.startsWith('Tell the owner the plan in chat before advancing'));
}

/** Keep the original receipts when preparing a checkpoint in a pre-migration example. */
function rewindCurrentExample(project: JsonObject, target: 'motion' | 'direction'): boolean {
  const moves = asArray(project.advances).filter(isObject);
  const canonical = moves.findIndex(move => move.order === PROJECT_STAGE_ORDER && move.stage === target);
  const legacyTarget = target === 'motion' ? 'rig-review' : 'post';
  const index = canonical >= 0 ? canonical : moves.findIndex(move => move.stage === legacyTarget);
  if (index < 0) throw new Error(`example has no arrival for ${target}`);
  project.advances = moves.slice(0, index + 1);
  project.stage = moves[index]!.stage!;
  return canonical >= 0;
}

function installClockedCreate(dir: string, at: number): string {
  const bin = join(dir, 'node_modules/.bin');
  mkdirSync(bin, { recursive: true });
  const writer = [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(at).toISOString()];
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${writer.map(shellWord).join(' ')} "$@"\n`, { mode: 0o700 });
  return bin;
}

function verifyPartsSnapshotLiteral(dir: string, outside: string, at: number) {
  // Copy the writer-produced checkpoint so the main replay can perform its own snapshot write.
  const checkpoint = join(realpathSync(outside), "synthetic actor's parts");
  cpSync(dir, checkpoint, { recursive: true });
  installClockedCreate(checkpoint, at);

  const field = 'current.parts.structure';
  const record = join(checkpoint, 'project.json');
  const before = readFileSync(record);
  const next = () => JSON.parse(nextCommand([checkpoint, '--json'], at).stdout) as NextReport;
  const move = next().moves.find(move => move.field === field);
  const primary = `rig-create structure-snapshot ${shellWord(checkpoint)}`;
  const command = move?.runnable_command;
  if (!command) throw new Error(`next omitted the runnable Parts snapshot: ${JSON.stringify(move)}`);
  expect(move?.command).toBe(primary);
  expect(command).toBe(`(cd ${shellWord(checkpoint)} && bun x --no-install ${primary})`);
  expect(nextCommand([checkpoint], at).stdout).toContain(command);

  const env = { ...gitEnv(), PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter) };
  const result = run(['/bin/sh', '-c', command], outside, env);
  expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0);
  const path = /structure-snapshot: wrote (evidence\/structure\/current-parts\/[a-f0-9]{64}\.json) for current\.parts/.exec(result.stdout)?.[1];
  if (!path) throw new Error(`structure-snapshot did not report a new Parts snapshot: ${result.stdout}`);
  const project = readJson(record);
  expect(readJson(join(checkpoint, path))).toMatchObject({
    schema: 'rig-create/structure-decisions@0',
    target: { subject: 'current.parts', files_sha256: obj(obj(project.current).parts).files_sha256 },
  });
  expect(readFileSync(record)).toEqual(before);
  expect(next().moves.some(move => move.field === field)).toBe(false);
}

async function replay(destination: string, skipSignoffs = false): Promise<void> {
  const dir = join(destination, 'example-current');
  let writers = 0;
  let humanWriters = 0;
  let now = 0;
  let directionStep = 0;
  let printedCompose: string | undefined;
  let buildStep = 0;
  const layerSteps: string[] = [];
  let partsCheckRuns = 0;
  const toldByStage = new Map<string, string>();
  const main = cli.main;
  const retainPartsCheck = (args: string[], at: number): number => {
    const retained = 'evidence/parts-check.json';
    const parts = 'outputs/parts/rig';
    expect(args).toEqual(['advance', 'rigging', dir, '--retain-parts-check', retained]);
    expect(existsSync(join(dir, retained))).toBe(false);
    const recordPath = join(dir, 'project.json');
    const source = obj(obj(obj(readJson(recordPath).current).parts).report);
    const reportPath = join(dir, String(source.path));
    const reportBytes = readFileSync(reportPath);
    const hash = sha256(reportBytes);
    expect(source.sha256).toBe(hash);

    for (const [path, byte, code] of [
      [join(dir, parts, 'parts/torso.png'), '\0', skipSignoffs ? 'PLANNED_STEP_INCOMPLETE' : 'SIGNOFF_TARGET_STALE'],
      [reportPath, '\n', 'PARTS_CHECK_CHANGED'],
    ] as const) {
      const original = readFileSync(path);
      try {
        appendFileSync(path, byte);
        const before = treeDigest(dir);
        expect(() => advanceCommand(args.slice(1), at)).toThrow(expect.objectContaining({ code }));
        expect(treeDigest(dir), code).toEqual(before);
      } finally {
        writeFileSync(path, original);
      }
    }

    const exit = main(args, at);
    expect(exit).toBe(0);
    expect(readFileSync(join(dir, retained))).toEqual(reportBytes);
    const arrival = obj(asArray(readJson(recordPath).advances).at(-1));
    expect(arrival.parts_check).toMatchObject({ path: retained, parts, sha256: hash });
    return exit;
  };
  const observePlanMoves = (report: NextReport) => {
    const plans = planMoves(report);
    if (plans.length > 1) throw new Error(`next at ${report.stage} printed ${plans.length} plan moves`);
    if (plans.length === 1) {
      const plan = plans[0]!;
      if (plan.role !== 'agent' || plan.command !== null) {
        throw new Error(`plan move at ${report.stage} must be a non-blocking agent move`);
      }
      const planIndex = report.moves.indexOf(plan);
      const advanceIndex = report.moves.findIndex(move => move.field === 'stage' && move.command?.startsWith('rig-create advance '));
      if (advanceIndex < 0 || planIndex > advanceIndex) {
        throw new Error(`plan move at ${report.stage} must appear before advance`);
      }
      toldByStage.set(report.stage, plan.act);
    }
  };
  const assertOffered = (prefix: string, at: number) => {
    const report = JSON.parse(nextCommand([dir, '--json'], at).stdout) as NextReport;
    observePlanMoves(report);
    const offered = commands(report, prefix);
    if (offered.length === 0) throw new Error(`next at ${report.stage} omitted ${prefix}`);
    if (prefix.startsWith('rig-create signoff ') && !offered.some(command =>
      ['--by', '--owner-chat', '--said-at', '--relayed-by'].every(flag => command.includes(` ${flag} `)))) {
      throw new Error(`next at ${report.stage} omitted the owner chat relay for ${prefix}`);
    }
    if (BUILD_STEPS.includes(prefix)) {
      const expected = BUILD_STEPS[buildStep];
      const future = BUILD_STEPS.slice(buildStep + 1).filter(step => commands(report, step).length > 0);
      if (prefix !== expected || future.length > 0) {
        throw new Error(`next at ${report.stage} expected ${expected}, called ${prefix}, offered early: ${future.join(', ')}`);
      }
      buildStep++;
    }
    if (DIRECTION_STEPS.includes(prefix)) {
      const expected = DIRECTION_STEPS[directionStep];
      const future = DIRECTION_STEPS.slice(directionStep + 1).filter(step => commands(report, step).length > 0);
      if (prefix !== expected || future.length > 0) {
        throw new Error(`next at ${report.stage} expected ${expected}, called ${prefix}, offered early: ${future.join(', ')}`);
      }
      directionStep++;
    }
    if (skipSignoffs && buildStep >= BUILD_STEPS.length) console.log(`next ${report.stage}: ${offered[0]!.replaceAll(dir, '<project>')}`);
    return { report, offered };
  };
  mock.module('../src/cli.ts', () => ({
    ...cli,
    main(args: string[], at: number) {
      const writer = args[0];
      if (writer === 'history' && args[1] === 'baseline') {
        throw new Error('current walk must not require history baseline once all tool writers commit');
      }
      if (writer === 'signoff') {
        const report = nextProject(dir, now);
        expect(commands(report, `rig-create signoff ${args[1]}`)).toEqual([]);
        expect(report.awaits.some(target => target.startsWith('signoffs['))).toBe(false);
      } else if (writer !== 'init') {
        if (skipSignoffs && writer === 'advance' && args[1] === 'motion') {
          const path = join(dir, 'project.json');
          const before = readFileSync(path);
          expect(checkProject(dir, undefined, { now, readOnly: true })).toMatchObject({ ok: true, stage: 'rigging' });
          expect(() => advanceCommand(['accepted', dir], at)).toThrow(expect.objectContaining({
            code: 'ADVANCE_ACCEPTED_INCOMPLETE',
            message: expect.stringContaining('effective stage is rigging'),
          }));
          expect(readFileSync(path)).toEqual(before);
        }
        const words = writer === 'structure-snapshot' ? 1 : writer === 'plan' || writer === 'step-status' ? 3 : 2;
        const { report, offered } = assertOffered(`rig-create ${args.slice(0, words).join(' ')}`, now);
        if (writer === 'structure-snapshot' && report.stage === 'parts') {
          const snapshotIndex = report.moves.findIndex(move => move.field === 'current.parts.structure' && move.command === offered[0]);
          const openIndex = report.moves.findIndex(move => move.field === 'current.parts' && move.command?.includes(' --current parts '));
          expect(snapshotIndex).toBeGreaterThanOrEqual(0);
          expect(openIndex).toBeGreaterThan(snapshotIndex);
          if (skipSignoffs) verifyPartsSnapshotLiteral(dir, destination, now);
        }
        if (writer === 'derived' && args[1] === 'add') {
          expect(layerSteps).toEqual(['export offered', 'seed inspected']);
          expect(offered).toEqual([`rig-create derived add ${shellWord(dir)} --source inputs/painting.png --file ${LAYERS_EVIDENCE}`]);
          expect(args).toEqual(['derived', 'add', dir, '--source', 'inputs/painting.png', '--file', LAYERS_EVIDENCE]);
          expect(report.moves.find(move => move.command === offered[0])).toMatchObject({ role: 'agent', field: 'plan.steps[seethrough]' });
          expect(commands(report, 'rig-parts assemble')).toEqual([]);
          expect(commands(report, 'rig-create step-status seethrough done')).toEqual([]);
          expect(commands(report, 'rig-create advance rigging')).toEqual([]);
        }
        if (writer === 'advance') {
          expect(report.awaits.some(target => target.startsWith('signoffs['))).toBe(false);
          expect(commands(report, 'rig-create signoff')).toEqual([]);
          const stages = report.moves.flatMap(move => /^rig-create advance (\S+) /.exec(move.command ?? '')?.[1] ?? []);
          expect(stages.every(stage => STAGE_VALUES.includes(stage))).toBe(true);
          if (args[1] === 'rigging') {
            expect(offered).toEqual([`rig-create advance rigging ${dir} --retain-parts-check evidence/parts-check.json`]);
            expect(commands(report, 'rig-parts check-parts')).toEqual([]);
          }
          if (args[1] === 'direction') {
            expect(report.stage).toBe('motion');
            expect(commands(report, 'rig-create plan propose direction')).toEqual([]);
            const rigReview = report.moves.filter(move => move.command?.includes('--current rig'));
            expect(rigReview).toHaveLength(1);
            expect(rigReview[0]?.act).toContain('Check the owner chat for this rig’s link and send it once');
            const directionAdvance = report.moves.findIndex(move => move.command?.startsWith('rig-create advance direction '));
            expect(report.moves.indexOf(rigReview[0]!)).toBeLessThan(directionAdvance);
            expect(report.awaits).not.toContain('current.rig');
            if (skipSignoffs) {
              // #1426: the first remedy points at the changed Parts, before derived rig and motion rows.
              const path = join(dir, 'project.json');
              const before = readFileSync(path);
              const face = join(dir, 'outputs/parts/rig/parts/face.png');
              const original = readFileSync(face);
              const torso = readFileSync(join(dir, 'outputs/parts/rig/parts/torso.png'));
              expect(torso.equals(original)).toBe(false);
              writeFileSync(face, torso);
              try {
                const checked = checkProject(dir, undefined, { now, readOnly: true });
                expect(checked.refusals).toEqual([]);
                expect(checked.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
                const repair = nextProject(dir, now);
                const rebuild = repair.moves.find(move => move.field === 'current.parts');
                expect(rebuild).toMatchObject({
                  command: null,
                  act: expect.stringMatching(/PROJECT_COMMIT_DIRTY.*outputs\/parts\/rig\/parts\/face\.png/),
                });
                expect(commands(repair, 'rig-create advance direction')).toEqual([]);
                expect(() => advanceCommand(args.slice(1), at)).toThrow(expect.objectContaining({
                  code: 'OUTPUT_STALE',
                  message: `current.parts: outputs/parts is stale. Run rig-create next ${shellWord(dir)} and follow its Parts rebuild: rig-parts assemble, rig-parts check-parts, then rig-create record parts.`,
                }));
                expect(readFileSync(path)).toEqual(before);
              } finally {
                writeFileSync(face, original);
              }
            }
          }
        }
        if ((writer === 'plan' && args[1] === 'propose' && args[2] === 'direction')
          || (writer === 'input' && args[1] === 'add' && args[2] === 'inputs/background.png')) {
          expect(report.stage).toBe('direction');
          expect(report.moves.some(move => move.command?.includes('--current rig'))).toBe(false);
        }
        if (writer === 'record' && (args[1] === 'parts' || args[1] === 'rig')) {
          const config = args[args.indexOf('--config') + 1];
          if (!offered.some(command => command.endsWith(` --config ${config}`))) {
            throw new Error(`next omitted the config bound by the staged ${args[1]} run`);
          }
        }
        const matchedMove = report.moves.find(move => move.command !== null && offered.includes(move.command));
        if (matchedMove?.role === 'human') humanWriters++;
        writers++;
      }
      now = at;
      if (writer === 'advance' && args[1] === 'rigging') return retainPartsCheck(args, at);
      const exit = main(args, at);
      if (exit === 0 && writer === 'plan' && args[1] === 'add' && args[2] === 'seethrough') {
        const { report, offered } = assertOffered('rig-parts layers --export', now);
        expect(offered).toEqual([`(cd ${shellWord(dir)} && rig-parts layers --export ${LAYERS_EVIDENCE} '<layered-input>')`]);
        expect(report.moves.find(move => move.command === offered[0])).toMatchObject({ role: 'producer', field: 'plan.steps[seethrough]' });
        expect(commands(report, 'rig-create derived add')).toEqual([]);
        expect(commands(report, 'rig-parts assemble')).toEqual([]);
        layerSteps.push('export offered');
      }
      if (exit === 0 && writer === 'derived' && args[1] === 'add') {
        const project = readJson(join(dir, 'project.json'));
        expect(asArray(project.derived)).toEqual([expect.objectContaining({ kind: 'run', path: LAYERS_EVIDENCE,
          source: { path: 'inputs/painting.png', sha256: sha256(readFileSync(join(dir, 'inputs/painting.png'))) },
          members: expect.arrayContaining([{ path: 'layers.json', sha256: sha256(readFileSync(join(dir, LAYERS_EVIDENCE, 'layers.json'))) }]),
        })]);
        layerSteps.push('evidence recorded');
      }
      return exit;
    },
  }));
  Bun.spawnSync = new Proxy(Bun.spawnSync, {
    apply(target, receiver, args) {
      const [command, options] = args;
      if (Array.isArray(command) && command.includes('check-parts')) {
        expect(options?.cwd).toBe(dir);
        expect(command.slice(2)).toEqual(['check-parts', '--parts', 'outputs/parts.next/rig', '--out', 'outputs/parts.next/check']);
        expect(++partsCheckRuns).toBe(1);
      }
      if (options?.cwd === dir && Array.isArray(command) && typeof command[1] === 'string') {
        if (command[1].endsWith('/rigc.cjs') && command[2] === 'render') {
          const { report, offered } = assertOffered('rigc render', now);
          expect(report.stage).toBe('motion');
          expect(commands(report, 'rig-create advance direction')).toEqual([]);
          const declared = offered[0]!;
          expect(declared).toEndWith(' --loop-seam-bar 8,0 --loop-seam-cap 12)');
          const spec = join(dir, 'specs/motion/loop-seam.json');
          const original = readFileSync(spec);
          try {
            unlinkSync(spec);
            const unjudged = declared.replace(' --loop-seam-bar 8,0 --loop-seam-cap 12)', ')');
            expect(commands(nextProject(dir, now), 'rigc render')).toEqual([unjudged]);
            writeFileSync(spec, JSON.stringify({ channel_delta: 9, pixels_above: 2, warmup_cap: 6 }));
            expect(commands(nextProject(dir, now), 'rigc render')).toEqual([
              unjudged.replace(/\)$/, ' --loop-seam-bar 9,2 --loop-seam-cap 6)'),
            ]);
          } finally { writeFileSync(spec, original); }
        }
        if (command[1].endsWith('/rig-parts.cjs') && typeof command[2] === 'string') {
          if (command[2] === 'layers' && command.length === 4 && command[3] === LAYERS_EVIDENCE) {
            // The generator inspects the copied seed. The actionable move is the following derived add.
            expect(layerSteps).toEqual(['export offered']);
            const before = readFileSync(join(dir, 'project.json'));
            const evidence = treeDigest(join(dir, LAYERS_EVIDENCE));
            const inspected = Reflect.apply(target, receiver, args);
            expect(inspected.exitCode, inspected.stderr.toString()).toBe(0);
            expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
            expect(treeDigest(join(dir, LAYERS_EVIDENCE))).toEqual(evidence);
            layerSteps.push('seed inspected');
            return inspected;
          }
          if (command[2] === 'compose' && command[3] === '--verify-motion-seams') {
            const [output, , generatorRequest] = command.slice(4);
            const offeredRequest = `${output}.motion-seams-request.json`;
            const json = JSON.stringify(readJson(join(dir, generatorRequest)));
            expect(printedCompose).toContain(`printf '%s\\n' ${shellWord(json)} > ${offeredRequest}`);
            expect(printedCompose).toEndWith(` --motion-seams ${offeredRequest}`
              + ` && (status=0; receipt=$(rig-parts compose --verify-motion-seams ${output} --motion-seams ${offeredRequest} || { status=$?; printf .; exit "$status"; }; printf .) || status=$?; `
              + `receipt=\${receipt%.}; printf '%s' "$receipt"; `
              + `if [ "$status" -eq 1 ] && [ -n "$receipt" ] && [ "$receipt." = "$(printf '%s' "$receipt" | LC_ALL=C grep -E '^bound motion seams: SKIP — (NO_DECLARED_PAIRS|INCOMPLETE), [0-9]+ verified frame[(]s[)]; binding SHA-256 [a-f0-9]{64}$'; printf .)" ]; then exit 0; fi; exit "$status"))`);
            return Reflect.apply(target, receiver, args);
          }
          const { offered } = assertOffered(`rig-parts ${command[2]}`, now);
          if (command[2] === 'compose') printedCompose = offered[0];
          if (command[2] === 'assemble') {
            expect(layerSteps).toEqual(['export offered', 'seed inspected', 'evidence recorded']);
            expect(offered).toHaveLength(1);
            expect(offered[0]).toContain(` --full ${LAYERS_EVIDENCE} `);
            expect(command[command.indexOf('--full') + 1]).toBe(WORKING_LAYERS);
            expect(treeDigest(join(dir, WORKING_LAYERS))).toEqual(treeDigest(join(dir, LAYERS_EVIDENCE)));
            layerSteps.push('assembly offered');
          }
        }
      }
      return Reflect.apply(target, receiver, args);
    },
  });
  const { generateExampleCurrentLive } = await import('../scripts/generate-example-current.ts');
  const generated = await generateExampleCurrentLive(destination, {
    withSignoffs: !skipSignoffs,
    replay: skipSignoffs ? {
      recordedRig(source) {
        const recorded = join(destination, 'recorded-rig');
        renameSync(source, recorded);
        cpSync(recorded, source, { recursive: true });
        expect(readFileSync(join(source, 'project.json'))).toEqual(readFileSync(join(recorded, 'project.json')));
      },
      beforeCompositionPick(projectDir, setId, at) {
        assertOffered('rig-create candidate open', at);
        const result = run([process.execPath, import.meta.path, '--render-picked-candidate', projectDir, setId, String(at)], projectDir, gitEnv());
        if (result.code !== 0) throw new Error(`candidate producer failed: ${result.stdout}\n${result.stderr}`);
      },
    } : undefined,
  });
  expect(generated).toBe(dir);
  expect(partsCheckRuns).toBe(1);
  if (buildStep !== BUILD_STEPS.length) throw new Error(`replay finished after ${buildStep} of ${BUILD_STEPS.length} build steps`);
  if (directionStep !== DIRECTION_STEPS.length) throw new Error(`replay finished after ${directionStep} of ${DIRECTION_STEPS.length} direction steps`);
  expect(layerSteps).toEqual(['export offered', 'seed inspected', 'evidence recorded', 'assembly offered']);
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  expect(checkProject(dir, undefined, { now, readOnly: true })).toMatchObject({
    stage: 'accepted', effective_stage: 'accepted', ok: true, refusals: [], warnings: [],
  });
  console.log('current example: accepted; 0 refusals, 0 warnings');
  expect(asArray(project.signoffs)).toHaveLength(skipSignoffs ? 0 : 3);
  if (skipSignoffs) {
    if (humanWriters !== 1) throw new Error(`expected 1 human pick writers, saw ${humanWriters}`);
    const planText = new Map([
      ['parts', 'Build a standing idle character. Use core projection and keep the synthetic painted outlines.'],
      ['rigging', 'Keep the painted view. Keep the torso rigid.'],
      ['motion', 'Give the body a four-second breathing loop.'],
      ['direction', 'Keep the camera fixed on the synthetic backdrop for one four-second loop.'],
    ]);
    expect([...toldByStage.keys()]).toEqual([...planText.keys()]);
    for (const [stage, text] of planText) {
      expect(toldByStage.get(stage)).toContain(text);
    }
    expect(project.stage_values).toEqual([...STAGE_VALUES]);
    expect(asArray(project.advances).filter(isObject).map(entry => [entry.from_stage, entry.stage])).toEqual([
      ['parts', 'rigging'], ['rigging', 'motion'], ['motion', 'direction'], ['direction', 'accepted'],
    ]);
    expect(obj(asArray(project.advances)[0]).parts_check).toMatchObject({ path: 'evidence/parts-check.json' });
    const finalJson = JSON.parse(nextCommand([dir, '--json'], now).stdout) as NextReport;
    if (!finalJson.accepted || commands(finalJson, 'rig-create handoff').length !== 1 || finalJson.moves.length !== 1
      || finalJson.awaits.length !== 0 || finalJson.refusals.length !== 0) {
      throw new Error(`unexpected next --json at accepted: ${JSON.stringify(finalJson)}`);
    }
    const finalText = nextCommand([dir], now).stdout;
    if (!finalText.startsWith('next: example-current — stage: accepted\n') || !finalText.includes('rig-create handoff ')) {
      throw new Error(`unexpected next text at accepted:\n${finalText}`);
    }
    comparePickedTake(dir);
  }
  console.log(`offered_writers=${writers} human_writers=${humanWriters} build_steps=${buildStep} direction_steps=${directionStep}`);
}

/** Rewind the shipped producer receipts to just before the Parts advance. */
function partsBoundary(explicitStatus: boolean) {
  const dir = join(realpathSync(tempDir()), 'example-current');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const projectFile = join(dir, 'project.json');
  const project = readJson(projectFile);
  project.stage = 'parts';
  project.advances = [];
  project.signoffs = [];
  project.current = { parts: obj(project.current).parts };
  project.inputs = asArray(project.inputs).filter(row => obj(row).path !== 'inputs/background.png');
  const plan = obj(project.plan);
  const steps = asArray(plan.steps).map(obj).filter(row => row.id === 'seethrough' || row.id === 'assemble');
  plan.steps = explicitStatus ? steps.map(row => ({
    ...row, does: 'Prepare synthetic Parts.', produces: 'Parts evidence.', status: 'done',
  })) : steps;
  delete plan.rigging_drafted_at;
  const interview = obj(project.interview);
  interview.step_plans = asArray(interview.step_plans).filter(row => obj(row).step === 'parts');
  for (const row of asArray(interview.waypoints).map(obj)) {
    if (row.id !== 'seethrough' && row.id !== 'assemble') row.guide = null;
  }
  const post = obj(interview.post);
  post.held = false;
  post.date = null;
  for (const row of asArray(post.items).map(obj)) {
    row.guide = null;
    row.history = [];
  }
  unlinkSync(join(dir, 'evidence/parts-check.json'));
  const projectBytes = Buffer.from(`${JSON.stringify(project, null, 2)}\n`);
  writeFileSync(projectFile, projectBytes);
  const binding = obj(obj(obj(project.current).parts).report);
  const reportFile = join(dir, String(binding.path));
  const reportBytes = readFileSync(reportFile);
  expect(binding.sha256).toBe(sha256(reportBytes));
  const next = () => nextCommand([dir, '--json'], EXAMPLE_NOW).stdout;
  const retainMove = (stdout: string) => (JSON.parse(stdout) as NextReport).moves.find(
    move => move.command?.includes(' --retain-parts-check '),
  );
  return { dir, projectFile, projectBytes, reportFile, reportBytes, next, retainMove,
    part: join(dir, 'outputs/parts/rig/parts/torso.png') };
}

if (process.argv[2] === '--render-picked-candidate') {
  await renderPickedCandidate(process.argv[3]!, process.argv[4]!, Number(process.argv[5]));
} else if (process.argv[2] === '--replay-current-example') {
  await replay(process.argv[3]!, process.argv[4] === '--skip-signoffs');
} else {
  // Register suite cleanup before running either test so the second can copy the seed.
  const unsignedRoot = tempDir('rig-create-current-unsigned-', { scope: 'suite' });
  let unsignedReplay: Readonly<{ dir: string; result: Readonly<Run> }> | undefined;
  // The walk accepts on its live Review job, so advance accepted names the job close before handoff.
  const acceptedNotice = (dir: string) =>
    `next: rig-create job close ${shellWord(dir)} ends the Review job; the acceptance's direction publication citation stays valid. Then run rig-create handoff ${shellWord(dir)}.\n`;

  function getUnsignedReplay(): NonNullable<typeof unsignedReplay> {
    if (unsignedReplay) return unsignedReplay;

    const walkRoot = join(unsignedRoot, 'walk');
    const result = run([process.execPath, import.meta.path, '--replay-current-example', walkRoot, '--skip-signoffs'], unsignedRoot, gitEnv());
    const seed = { dir: join(walkRoot, 'example-current'), result };
    // Keep the accepted tree as a copy source. Each amendment writes to its own project.
    if (result.code === 0 && result.stderr === acceptedNotice(seed.dir)) unsignedReplay = seed;
    return seed;
  }

  test('#1375 next withholds --retain-parts-check on stale Parts with explicit status rows', () => {
    const { dir, projectFile, projectBytes, reportFile, reportBytes, next, retainMove, part } = partsBoundary(true);
    const before = retainMove(next());
    expect(before?.command).toBe(`rig-create advance rigging ${dir} --retain-parts-check evidence/parts-check.json`);

    const original = readFileSync(part);
    try {
      appendFileSync(part, Buffer.of(0));
      const damagedTree = treeDigest(dir);
      expect(() => advanceCommand(['rigging', dir, '--retain-parts-check', 'evidence/parts-check.json'], EXAMPLE_NOW))
        .toThrow(expect.objectContaining({ code: 'PARTS_CHECK_STALE' }));
      expect(treeDigest(dir)).toEqual(damagedTree);
      const stdout = next();
      const stale = JSON.parse(stdout) as NextReport;
      expect(stale.refusals.map(finding => finding.code), stdout).toEqual(['NEXT_NO_FORWARD_MOVE']);
      const feedbackField = 'interview.step_plans[0].feedback';
      expect(stale.moves).toEqual([expect.objectContaining({
        role: 'agent', field: feedbackField, awaits: feedbackField,
      })]);
      expect(stale.moves[0]?.command?.startsWith(`rig-create plan feedback parts ${shellWord(dir)} --sha256 `)).toBe(true);
      expect(stdout).not.toContain('--retain-parts-check');
      expect(readFileSync(projectFile)).toEqual(projectBytes);
      expect(readFileSync(reportFile)).toEqual(reportBytes);
    } finally {
      writeFileSync(part, original);
    }
    expect(retainMove(next())).toEqual(before);
    expect(readFileSync(projectFile)).toEqual(projectBytes);
    expect(readFileSync(reportFile)).toEqual(reportBytes);
  });

  test('#1375 next prints a runnable Parts rebuild for stale compact rows', () => {
    const { dir, next, retainMove, part } = partsBoundary(false);
    const bin = installClockedCreate(dir, EXAMPLE_NOW);
    symlinkSync(join(import.meta.dir, '../node_modules/.bin/rig-parts'), join(bin, 'rig-parts'));

    const before = retainMove(next());
    const primary = `rig-create advance rigging ${shellWord(dir)} --retain-parts-check evidence/parts-check.json`;
    expect(before?.command).toBe(primary);
    expect(before?.runnable_command).toBe(`(cd ${shellWord(dir)} && bun x --no-install ${primary})`);
    appendFileSync(part, Buffer.of(0));
    const stale = expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.parts' });
    const stdout = next();
    const report = JSON.parse(stdout) as NextReport;
    expect(report.refusals, stdout).toEqual([]);
    expect(report.warnings ?? [], stdout).toContainEqual(stale);
    expect(retainMove(stdout)).toBeUndefined();
    let refusal: Refusal | undefined;
    try { advanceCommand(['rigging', dir, '--retain-parts-check', 'evidence/parts-check.json'], EXAMPLE_NOW); }
    catch (error) {
      if (!(error instanceof Refusal)) throw error;
      refusal = error;
    }
    expect(refusal?.code).toBe('PLANNED_STEP_INCOMPLETE');
    expect(refusal?.message).toContain('The Layers run is verified. Run the command below and follow the prerequisite or Parts rebuild it reports.');
    const copiedNext = refusal?.message.split('\n').at(-1)?.trim();
    if (!copiedNext) throw new Error('advance omitted the runnable next remedy');
    expect(copiedNext).toBe(`(cd ${shellWord(dir)} && bun x --no-install rig-create next ${shellWord(dir)})`);
    const rebuild = report.moves.find(move => move.field === 'current.parts');
    expect(rebuild).toMatchObject({ role: 'producer', awaits: 'current.parts' });
    const command = rebuild?.runnable_command;
    if (!command) throw new Error(`next omitted the runnable Parts rebuild: ${JSON.stringify(rebuild)}`);
    expect(command.match(/\b(?:rig-parts (?:assemble|check-parts)|rig-create record parts)\b/g)).toEqual([
      'rig-parts assemble', 'rig-parts check-parts', 'rig-create record parts',
    ]);
    const outside = realpathSync(tempDir());
    const node = Bun.which('node');
    const nextEnv = { ...gitEnv(), PATH: [dirname(process.execPath), ...(node ? [dirname(node)] : []), '/usr/bin', '/bin'].join(':') };
    const nextFromRefusal = run(['/bin/sh', '-c', copiedNext], outside, nextEnv);
    expect(nextFromRefusal.code, `${nextFromRefusal.stdout}\n${nextFromRefusal.stderr}`).toBe(0);
    expect(nextFromRefusal.stdout).toContain(command);

    const result = run(['/bin/sh', '-c', command], dir, { ...gitEnv(), SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH });
    expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0);
    const repaired = next();
    const after = JSON.parse(repaired) as NextReport;
    expect(after.refusals, repaired).toEqual([]);
    expect(after.warnings ?? [], repaired).not.toContainEqual(stale);
    expect(retainMove(repaired)).toMatchObject({
      command: before?.command,
      runnable_command: before?.runnable_command,
    });
  }, 30_000);

  test('#1057 the current example follows next and accepts volunteered signoffs', () => {
    const root = tempDir();
    const result = run([process.execPath, import.meta.path, '--replay-current-example', join(root, 'replay')], root, gitEnv());
    expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stderr).toBe(acceptedNotice(join(root, 'replay', 'example-current')));
    expect(result.stdout).toContain('current example: accepted; 0 refusals, 0 warnings');
    expect(result.stdout).toMatch(/offered_writers=[1-9][0-9]* human_writers=1 build_steps=6 direction_steps=6/);
    console.log(result.stdout.trimEnd().split('\n').at(-1));
  }, 120_000);

  test('#1238 a clean rigging project refuses a cut to accepted, then walks to accepted with one pick and no signoffs', () => {
    const { dir, result } = getUnsignedReplay();
    expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stderr).toBe(acceptedNotice(dir));
    expect(result.stdout).toContain('current example: accepted; 0 refusals, 0 warnings');
    expect(result.stdout).toMatch(/offered_writers=[1-9][0-9]* human_writers=1 build_steps=6 direction_steps=6/);
    console.log(result.stdout.trimEnd());
  }, 120_000);

  test('#1062 a mid-walk relay signoff is still accepted, validated and bound, direction step plans are quoted, and accepted ignores lapsed optional signoffs', () => {
    const dir = join(tempDir(), 'current-midwalk-signoff');
    cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
    const recordPath = join(dir, 'project.json');
    const full = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
    const now = EXAMPLE_ANCHOR + 90_000;

    const stripSignoffs = (record: JsonObject): JsonObject => {
      const copy = structuredClone(record);
      copy.signoffs = [];
      for (const adv of asArray(copy.advances).filter(isObject)) {
        adv.signoff = null;
        adv.signoffs_before = [];
      }
      delete (copy.interview as JsonObject).rigging_context;
      for (const step of asArray((copy.plan as JsonObject).steps).filter(isObject)) {
        step.checkpoint = null;
      }
      return copy;
    };
    for (const [id, name] of [
      ['post_composition', 'post_composition.json'],
    ] as const) {
      const optionPath = join(dir, 'evidence/interview', name);
      const optionSet = JSON.parse(readFileSync(optionPath, 'utf8')) as JsonObject;
      delete (optionSet.context as JsonObject).signoff_at;
      const bytes = `${JSON.stringify(optionSet, null, 2)}\n`;
      writeFileSync(optionPath, bytes);
      const item = asArray(((full.interview as JsonObject).post as JsonObject).items)
        .filter(isObject).find(entry => entry.id === id)!;
      (((item.guide as JsonObject).choice as JsonObject).set as JsonObject).sha256 =
        new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
    }

    // Mid-walk in motion, a volunteered relay signoff binds current.rig.
    const atRigReview = stripSignoffs(full);
    const hasMotionArrival = rewindCurrentExample(atRigReview, 'motion');
    const current = atRigReview.current as JsonObject;
    delete current.direction;
    (atRigReview.plan as JsonObject).steps = asArray((atRigReview.plan as JsonObject).steps).filter(s => isObject(s) && s.phase === 'rig');
    for (const item of asArray(((atRigReview.interview as JsonObject).post as JsonObject).items).filter(isObject)) item.guide = null;
    writeFileSync(recordPath, `${JSON.stringify(atRigReview, null, 2)}\n`);
    if (!hasMotionArrival) expect(advanceCommand(['motion', dir], now - 1000).exit).toBe(0);

    const beforeSign = nextProject(dir, now);
    expect(beforeSign.refusals).toEqual([]);
    expect(beforeSign.awaits).toEqual(['project.stage']);
    const progressMoves = (report: NextReport) => report.moves.filter(move => move.field === 'stage' || move.field === 'signoffs');
    expect(progressMoves(beforeSign).map(move => [move.role, move.field])).toEqual([
      ['agent', 'stage'],
    ]);

    const emptyWords = join(dir, 'scratch/empty.txt');
    mkdirSync(join(dir, 'scratch'), { recursive: true });
    writeFileSync(emptyWords, '   \n');
    expect(() => signoffCommand(['rig-review', dir, '--by', 'owner', '--owner-chat', emptyWords,
      '--said-at', new Date(now).toISOString(), '--relayed-by', 'operator'], now))
      .toThrow(expect.objectContaining({ code: 'OWNER_CHAT_INVALID' } satisfies Partial<Refusal>));

    const words = join(dir, 'scratch/rig-words.txt');
    writeFileSync(words, 'The synthetic rig looks good; keep going.\n');
    const saidAt = new Date(now - 500).toISOString();
    expect(signoffCommand(['rig-review', dir, '--by', 'owner', '--owner-chat', words,
      '--said-at', saidAt, '--relayed-by', 'operator'], now).exit).toBe(0);

    const signedProject = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
    expect(asArray(signedProject.signoffs)).toHaveLength(1);
    expect(asArray(signedProject.signoffs)[0]).toMatchObject({
      stage: 'rig-review',
      by: 'owner',
      source: OWNER_CHAT_SOURCE,
      said_at: saidAt,
      relayed_by: 'operator',
      target: { subject: 'current.rig' },
    });

    const afterSign = nextProject(dir, now + 1000);
    expect(progressMoves(afterSign).map(move => [move.role, move.field])).toEqual([['agent', 'stage']]);
    expect(advanceCommand(['direction', dir], now + 2000).exit).toBe(0);
    const advanced = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
    expect(asArray(advanced.advances).at(-1)).toMatchObject({
      stage: 'direction', from_stage: 'motion',
      signoff: { stage: 'rig-review', checkpoint: null, at: new Date(now).toISOString() },
    });
    expect(checkProject(dir, undefined, { now: now + 2000, readOnly: true }).refusals.filter(r => r.code !== 'INTERVIEW_INCOMPLETE')).toEqual([]);

    // The direction plan coexists with the single owner composition choice.
    const atPostInterview = stripSignoffs(full);
    const hasDirectionArrival = rewindCurrentExample(atPostInterview, 'direction');
    delete (atPostInterview.current as JsonObject).direction;
    const interview = obj(atPostInterview.interview);
    interview.step_plans = arr(interview.step_plans).filter(plan => obj(plan).step !== 'direction');
    for (const step of asArray((atPostInterview.plan as JsonObject).steps).filter(isObject)) {
      if (step.phase === 'post') {
        step.status = 'pending';
        delete step.status_history;
      }
    }
    writeFileSync(recordPath, `${JSON.stringify(atPostInterview, null, 2)}\n`);
    if (!hasDirectionArrival) expect(advanceCommand(['direction', dir], now + 2500).exit).toBe(0);
    mkdirSync(join(dir, 'plans'), { recursive: true });
    const revisedPlanPath = 'plans/revised-direction.md';
    writeFileSync(join(dir, revisedPlanPath), 'Hold a fixed camera on the painted backdrop for one four-second loop.\n');
    expect(stepPlanCommand(['propose', 'direction', dir, '--file', revisedPlanPath, '--by', 'agent'], now + 3000).exit).toBe(0);
    const answeredPost = readFileSync(recordPath);
    const pendingPost = JSON.parse(answeredPost.toString()) as JsonObject;
    const postChoices = asArray(((pendingPost.interview as JsonObject).post as JsonObject).items).filter(isObject);
    for (const item of postChoices) item.guide = null;
    writeFileSync(recordPath, `${JSON.stringify(pendingPost, null, 2)}\n`);
    const pendingBytes = readFileSync(recordPath);
    const pendingReport = nextProject(dir, now + 4000);
    const choiceIds = ['post_composition'];
    for (const id of choiceIds) {
      const decision = [id, dir, '--by', 'agent', '--reasoning-file', words];
      for (const flags of [
        ['--value-file', words, '--plan-quote-file', join(dir, revisedPlanPath)],
        ['--fragment', `${id}=${words}`],
      ]) {
        expect(() => interviewDecisionCommand([...decision, ...flags], now + 4000))
          .toThrow(expect.objectContaining({ code: 'POST_OWNER_CHOICE_REQUIRED' } satisfies Partial<Refusal>));
        expect(readFileSync(recordPath)).toEqual(pendingBytes);
      }
      expect(commands(pendingReport, `rig-create interview-options ${id}`)).toHaveLength(1);
    }
    expect(commands(pendingReport, 'rig-create interview-decision')).toEqual([]);
    expect(commands(pendingReport, 'rig-create advance accepted')).toEqual([]);
    writeFileSync(recordPath, answeredPost);

    // 3. At accepted with 0 signoffs or with a reopened historical optional signoff, next offers no missing-signoff move.
    const acceptedZero = stripSignoffs(full);
    writeFileSync(recordPath, `${JSON.stringify(acceptedZero, null, 2)}\n`);
    expect(checkProject(dir, undefined, { now: now + 10_000, readOnly: true })).toMatchObject({ refusals: [], warnings: [] });
    expect(nextProject(dir, now + 10_000)).toMatchObject({
      stage: 'accepted',
      effective_stage: 'accepted',
      accepted: true,
      awaits: [],
      moves: [{ command: `rig-create handoff ${dir} --json` }],
    });
    expect(nextCommand([dir], now + 10_000).stdout).toContain('rig-create handoff ');

    const acceptedUnsigned = stripSignoffs(full);
    const directionSignoff = asArray(full.signoffs).filter(isObject).find(s => s.stage === 'direction-review')!;
    acceptedUnsigned.signoffs = [directionSignoff];
    const acceptance = asArray(full.advances).filter(isObject).findLast(move => move.stage === 'accepted')!;
    const reopenAt = new Date(Date.parse(String(acceptance.at)) - 1).toISOString();
    acceptedUnsigned.reopens = [{
      id: 'reopen-direction-review',
      stage: 'direction-review',
      from_stage: 'direction-review',
      by: 'owner',
      at: reopenAt,
      verbatim: 'Revisit the direction review.\n',
      source: OWNER_CHAT_SOURCE,
      said_at: reopenAt,
      relayed_by: 'operator',
      steps_before: [],
    }];
    writeFileSync(recordPath, `${JSON.stringify(acceptedUnsigned, null, 2)}\n`);
    expect(checkProject(dir, undefined, { now: now + 10_000, readOnly: true }).refusals).toEqual([]);
    const acceptedNext = nextProject(dir, now + 10_000);
    expect(acceptedNext).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', accepted: true, awaits: [], moves: [{ command: `rig-create handoff ${dir} --json` }] });
    expect(acceptedNext.warnings?.map(w => w.code)).toEqual(['REOPEN_SIGNOFF_LAPSED']);
    const acceptedText = nextCommand([dir], now + 10_000).stdout;
    expect(acceptedText).toStartWith('next: example-current — stage: accepted\n');
    expect(acceptedText).toContain('rig-create handoff ');

    // 4. A replacement pick has the same repair and write guard with either signoff state.
    assertCompositionRepick(true);
    assertCompositionRepick(false);
  });

  test('#1062 an unsigned current project walked to accepted recovers from amendments without signoff stops', () => {
    const root = tempDir();
    const { dir: walkedDir, result: walkResult } = getUnsignedReplay();
    expect(walkResult.code, `${walkResult.stdout}\n${walkResult.stderr}`).toBe(0);
    const walkedRecord = JSON.parse(readFileSync(join(walkedDir, 'project.json'), 'utf8')) as JsonObject;
    expect(walkedRecord.stage).toBe('accepted');
    expect(asArray(walkedRecord.signoffs)).toEqual([]);

    let t = EXAMPLE_ANCHOR + 5 * 60_000;
    const recordAmend = (dir: string, stage: string) => {
      mkdirSync(join(dir, 'evidence'), { recursive: true });
      mkdirSync(join(dir, 'scratch'), { recursive: true });
      writeFileSync(join(dir, 'evidence/change.json'), `{"amended":"${stage}"}\n`);
      const wordsFile = join(dir, 'scratch/amend-words.txt');
      writeFileSync(wordsFile, `Owner requested adjustment at ${stage}.\n`);
      const saidAt = new Date(t - 500).toISOString();
      expect(amendCommand([
        stage, dir,
        '--kind', 'config-field',
        '--target', 'motion',
        '--change', 'evidence/change.json',
        '--by', 'owner',
        '--owner-chat', wordsFile,
        '--said-at', saidAt,
        '--relayed-by', 'example-agent',
      ], t).exit).toBe(0);
      t += 1000;
    };

    for (const stage of ['rig-review', 'post']) {
      const dir = join(root, `amend-${stage}`);
      cpSync(walkedDir, dir, { recursive: true });
      recordAmend(dir, stage);
      const read = () => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
      expect(checkProject(dir, undefined, { now: t, readOnly: true })).toMatchObject({
        stage: 'accepted', effective_stage: 'accepted', refusals: [],
      });
      const next = () => nextProject(dir, t);
      const direction = 'specs/direction/direction.json';
      const request = 'outputs/direction.next.motion-seams-request.json';
      const json = '{"spec":"rig-parts-motion-seams-request/1","animation":"idle","fps":1}';
      const compose = `(cd ${dir} && printf '%s\\n' '${json}' > ${request} && rig-parts compose --scene specs/direction/compose-scene.json --out outputs/direction.next --loop-seam-bar 8,0 --loop-seam-cap 12 --motion-seams ${request}`
        + ` && (status=0; receipt=$(rig-parts compose --verify-motion-seams outputs/direction.next --motion-seams ${request} || { status=$?; printf .; exit "$status"; }; printf .) || status=$?; `
        + `receipt=\${receipt%.}; printf '%s' "$receipt"; `
        + `if [ "$status" -eq 1 ] && [ -n "$receipt" ] && [ "$receipt." = "$(printf '%s' "$receipt" | LC_ALL=C grep -E '^bound motion seams: SKIP — (NO_DECLARED_PAIRS|INCOMPLETE), [0-9]+ verified frame[(]s[)]; binding SHA-256 [a-f0-9]{64}$'; printf .)" ]; then exit 0; fi; exit "$status"))`;
      const pending = next();
      expect(pending.accepted).toBe(false);
      expect(pending.moves).toContainEqual(expect.objectContaining({ role: 'producer', field: 'current.direction', command: compose }));
      expect(commands(pending, 'rig-create record direction')).toEqual([]);
      expect(commands(pending, 'rig-create step-status')).toEqual([]);
      const amended = read();
      // This amendment leaves the producer inputs intact. Stage the retained take for the recorder to verify.
      cpSync(join(dir, 'outputs/direction'), join(dir, 'outputs/direction.next'), { recursive: true });
      const staged = next();
      expect(staged.accepted).toBe(false);
      expect(commands(staged, 'rig-create record direction')).toEqual([
        `rig-create record direction ${dir} --from outputs/direction.next --direction ${direction}`,
      ]);
      expect(commands(staged, 'rig-create step-status')).toEqual([]);
      expect(recordCommand(['direction', dir, '--from', 'outputs/direction.next', '--direction', direction], t += 1000).exit).toBe(0);
      expect(next()).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', accepted: true, awaits: [],
        moves: [{ command: `rig-create handoff ${dir} --json` }], refusals: [] });
      expect(handoff(dir, null, t)).toMatchObject({ ok: true, record: 'current.rig' });
      const repaired = read();
      expect(obj(obj(repaired.current).direction).at).toBe(new Date(t).toISOString());
      expect(repaired.plan).toEqual(amended.plan!);
      expect(repaired.advances).toEqual(walkedRecord.advances!);
      expect(asArray(repaired.signoffs)).toEqual([]);
    }
  }, 120_000);
}

function assertCompositionRepick(withSignoff: boolean): void {
  const dir = join(tempDir(), 'superseded-composition');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const put = (path: string, value: JsonObject): string => {
    const bytes = JSON.stringify(value);
    writeFileSync(join(dir, path), bytes);
    return sha256(bytes);
  };
  const project = read('project.json');
  const hasDirectionArrival = rewindCurrentExample(project, 'direction');
  project.signoffs = asArray(project.signoffs).filter(raw => obj(raw).stage !== 'direction-review');
  delete obj(project.current).direction;
  if (!withSignoff) {
    const optionalStage = hasDirectionArrival ? 'parts-review' : 'post-interview';
    const keep = (raw: Json) => obj(raw).stage !== optionalStage;
    project.signoffs = arr(project.signoffs).filter(keep);
    for (const move of arr(project.advances).map(obj)) {
      if (isObject(move.signoff) && !keep(move.signoff)) move.signoff = null;
      move.signoffs_before = arr(move.signoffs_before).filter(keep);
    }
    for (const row of arr(obj(project.plan).steps).map(obj).filter(row => row.phase === 'post')) row.checkpoint = null;
  }
  put('project.json', project);
  if (!hasDirectionArrival) {
    expect(advanceCommand(['direction', dir], EXAMPLE_ANCHOR + 118_000).exit).toBe(0);
    const path = 'plans/direction.md';
    writeFileSync(join(dir, path), 'Keep the camera fixed on the synthetic composition.\n');
    expect(commands(nextProject(dir, EXAMPLE_ANCHOR + 118_000), 'rig-create plan propose direction')).toHaveLength(1);
    expect(stepPlanCommand(['propose', 'direction', dir, '--file', path, '--by', 'agent'], EXAMPLE_ANCHOR + 119_000).exit).toBe(0);
  }
  const sceneSpec = 'specs/direction/scene.json';
  const sceneSource = 'specs/direction/compose-scene.json';
  const intentPath = 'specs/direction/intent.json';
  unlinkSync(join(dir, sceneSpec));

  let now = EXAMPLE_ANCHOR + 120_000;
  const question = 'post_composition';
  const restsOn = ['--rests-on', question];
  expect(planCommand(['add', 'framing', dir, '--by', 'agent', '--phase', 'post', '--order', '10', '--does', 'Check framing',
    '--produces', 'A reviewed frame', ...restsOn, '--bar', 'Use the chosen canvas'], now += 1000).exit).toBe(0);
  const initial = nextProject(dir, now);
  expect(commands(initial, 'rig-create scene write'), JSON.stringify(initial)).toHaveLength(1);
  const beforePick = read('project.json');
  const completed = step(beforePick, 'composition');
  const predatesFirstAnswer = structuredClone(beforePick);
  const firstAnswer = obj(asArray(obj(obj(beforePick.interview).post).items).find(row => obj(row).id === 'post_composition'));
  step(predatesFirstAnswer, 'composition').drafted_at = new Date(Date.parse(String(obj(firstAnswer.guide).at)) - 1).toISOString();
  expect(checkProject(dir, predatesFirstAnswer, { now, readOnly: true }).refusals.map(({ code, path }) => [code, path]))
    .toEqual([['PLAN_STEP_PREDATES_ANSWER', 'plan.steps[composition]']]);

  const set = read('evidence/interview/post_composition.json');
  set.id = 'composition-follow-up';
  set.drafted_at = new Date(now += 1000).toISOString();
  const choice = obj(arr(obj(arr(set.asks)[0]).options)[1]);
  const compose = obj(obj(choice.fragment).compose);
  obj(compose.canvas).width = 160;
  const setPath = 'evidence/interview/composition-follow-up.json';
  const digest = put(setPath, set);
  interviewOptionsCommand([question, dir, '--file', setPath], now);
  const words = join(dir, 'synthetic-owner.txt');
  writeFileSync(words, 'Choose the wider synthetic composition.');
  const answer = JSON.parse(interviewAnswerCommand([question, dir, '--set', setPath, '--sha256', digest,
    '--pick', `${question}=alternative`, '--by', 'owner', '--owner-chat', words, '--said-at', new Date(now).toISOString(),
    '--relayed-by', 'agent'], now += 1000)) as JsonObject;

  const next = nextProject(dir, now);
  const reviseComposition = `rig-create plan revise composition ${dir} --by agent --reason '<why this step fits the recorded answer>'`;
  const reviseFraming = `rig-create plan revise framing ${dir} --by agent --rests-on ${question} --reason '<why the revised row fits the current answer>'`;
  expect(commands(next, 'rig-create plan revise composition')).toEqual([reviseComposition]);
  expect(commands(next, 'rig-create plan replace composition')).toEqual([]);
  expect(commands(next, 'rig-create plan revise framing')).toEqual([reviseFraming]);
  const parseShellWords = (command: string): string[] => {
    const out: string[] = [];
    let current = '', quote = '', started = false;
    for (let i = 0; i < command.length; i++) {
      const ch = command[i]!;
      if (quote) {
        if (ch === quote) quote = '';
        else current += ch;
        started = true;
      } else if (ch === "'" || ch === '"') { quote = ch; started = true; }
      else if (ch === '\\') { current += command[++i]!; started = true; }
      else if (/\s/.test(ch)) { if (started) { out.push(current); current = ''; started = false; } }
      else { current += ch; started = true; }
    }
    if (started) out.push(current);
    return out;
  };
  const beforePaste = treeDigest(dir);
  for (const offered of [reviseComposition, reviseFraming]) {
    expect(() => planCommand(parseShellWords(offered).slice(2), now + 500)).toThrow(
      expect.objectContaining({ code: 'PLAN_OPTION_INVALID' }),
    );
    expect(treeDigest(dir)).toEqual(beforePaste);
  }
  expect(commands(next, 'rig-create scene write')).toEqual([]);
  expect(commands(next, 'rig-create direction write')).toEqual([]);
  expect(checkProject(dir, undefined, { now, readOnly: true }).refusals).toEqual([]);

  const source = read(sceneSource);
  source.canvas = compose.canvas!;
  obj(arr(source.characters)[0]).offset = obj(compose.character).offset!;
  put(sceneSource, source);
  expect(sceneCommand(['write', dir, '--compose-scene', sceneSource], now += 1000).exit).toBe(0);
  const intent = read(intentPath);
  obj(obj(intent.citations).composition).quote = answer.verbatim!;
  put(intentPath, intent);
  const write = () => directionCommand(['write', dir, '--file', intentPath], now += 1000);
  const priorBytes = treeDigest(dir);
  const refusal = 'DIRECTION_PLAN_ANSWER_SUPERSEDED';
  expect(write).toThrow(expect.objectContaining({ code: refusal, message: expect.stringContaining(reviseComposition) }));
  expect(write).toThrow(expect.objectContaining({ code: refusal, message: expect.stringContaining(reviseFraming) }));
  expect(treeDigest(dir)).toEqual(priorBytes);

  const reason = 'The composition step still records a valid take on the wider canvas.';
  expect(planCommand(parseShellWords(reviseComposition.replace('<why this step fits the recorded answer>', reason)).slice(2),
    now += 1000).exit).toBe(0);
  const revisedAt = new Date(now).toISOString();
  expect(write).toThrow(expect.objectContaining({ code: refusal, message: expect.stringContaining(reviseFraming) }));
  const framing = parseShellWords(reviseFraming.replace('<why the revised row fits the current answer>', 'Check the wider canvas.')).slice(2);
  expect(planCommand([...framing, '--does', 'Check the wider frame'], now += 1000).exit).toBe(0);
  const repaired = read('project.json');
  expect(arr(obj(repaired.plan).replaced)).toContainEqual(expect.objectContaining({ step: completed, action: 'revised', reason, at: revisedAt }));
  const revised: JsonObject = { ...completed, drafted_at: revisedAt };
  delete revised.status;
  expect(step(repaired, 'composition')).toEqual(revised);
  const fresh = nextProject(dir, now);
  expect(commands(fresh, 'rig-create plan revise composition')).toEqual([]);
  expect(commands(fresh, 'rig-create plan revise framing')).toEqual([]);
  expect(commands(fresh, 'rig-create direction write')).toHaveLength(1);
  expect(write().exit).toBe(0);
}
