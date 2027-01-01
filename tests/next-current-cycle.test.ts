// The replay and candidate subprocesses re-enter this file through import.meta.path.
import { expect, mock, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asArray, checkProject, isObject } from '../src/check.ts';
import { sha256 } from '../src/current.ts';
import * as cli from '../src/cli.ts';
import { shellWord } from '../src/job-acts.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { STAGE_VALUES } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { obj } from './fixtures.ts';
import { gitEnv, run, tempDir, treeDigest, type Run } from './helpers.ts';
import { commands, readJson } from './next-current-cycle-helpers.ts';
import { comparePickedTake, renderPickedCandidate } from './next-current-cycle-candidate.ts';
import { registerPartsTests, verifyPartsSnapshotLiteral } from './next-current-cycle-parts.ts';
import { registerSignoffTests } from './next-current-cycle-signoffs.ts';
import { registerAmendmentTests } from './next-current-cycle-amendments.ts';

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

function planMoves(report: NextReport) {
  return report.moves.filter(move => move.act.startsWith('Tell the owner the plan in chat before advancing'));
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

  function registerWalkTests(): void {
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
  }

  registerPartsTests();
  registerWalkTests();
  registerSignoffTests();
  registerAmendmentTests(getUnsignedReplay);
}
