import { afterAll, expect, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_ANCHOR, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { amendCommand } from '../src/amend-writer.ts';
import { checkProject, type CheckReport } from '../src/check.ts';
import { currentHash, currentRigFileBinding, outputRoot, sha256, type CurrentKind } from '../src/current.ts';
import { MOTION_SEAMS_INVENTORY, MOTION_SEAMS_REPORT } from '../src/direction-motion-seams.ts';
import { formatNext, nextProject } from '../src/next.ts';
import { readPartsSections } from '../src/parts-sections.ts';
import { planCommand } from '../src/plan-writers.ts';
import { stepStatusCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { handoff } from '../src/review.ts';
import { STEP_PLAN_SCHEMA } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { isUnmeasuredRow } from '../src/unmeasured.ts';
import { directionPublicationMove, withCurrentDirectionPublisher } from './current-direction-publication-fixture.ts';
import oldReplay from './fixtures/amendment-replay-before-1279.json';
import { arr, copyLegacyCurrentExample, fixture, obj, step } from './fixtures.ts';
import { createFixtureStore } from './fixture-cache.ts';
import { tempDir, treeDigest } from './helpers.ts';

const { decodePng, encodePng } = createRequire(import.meta.url)('@rig-c/core/plate') as {
  decodePng: (bytes: Uint8Array) => { width: number; height: number; data: Uint8Array };
  encodePng: (width: number, height: number, rgba: Uint8Array) => Uint8Array;
};

const START = EXAMPLE_ANCHOR + 5 * 60_000;
const CONFIG = 'specs/rig/config.json';
const ASSEMBLE_CONFIG = 'specs/rig/assemble.json';
const PARTS = 'outputs/parts';
const PARTS_STAGE = 'outputs/parts.next';
const LAYERS = 'derived/layers';
const COMPOSE_BUILD = 'derived/compose-character';
const DIRECTION_PLAN_PATH = 'plans/direction.md';
const DIRECTION_PLAN_TEXT = 'Rebuild the retained synthetic composition with its recorded choices.\n';
const partsCli = Bun.fileURLToPath(import.meta.resolve('@rig-c/parts/bin/rig-parts.cjs'));
const coreCli = join(import.meta.dir, '../node_modules/@rig-c/core/bin/rigc.cjs');
const readProject = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
const publicExample = () => fixture(undefined, 'example-current/project.json');
const current = (project: JsonObject, kind: string) => obj(obj(project.current)[kind]);
const replayCases = {
  part: { stage: 'parts', target: 'lantern', change: 'derived/layers/lantern.png',
    outputs: ['parts', 'rig', 'motion', 'direction'] },
  'config-field': { stage: 'rigging', target: '/bones', change: CONFIG, outputs: ['rig', 'motion', 'direction'] },
  'motion-track': { stage: 'rigging', target: 'idle', change: 'specs/motion/loop-seam.json', outputs: ['motion', 'direction'] },
  'interview-answer': { stage: 'rigging', target: 'bones', change: CONFIG, outputs: ['rig', 'motion', 'direction'] },
} as const;
type Kind = keyof typeof replayCases;

function amend(dir: string, kind: Kind, now: number) {
  const { stage, target, change } = replayCases[kind];
  const words = join(dir, 'amendment-owner-words.txt');
  writeFileSync(words, 'Revisit the proposed synthetic work.\n');
  expect(amendCommand([stage, dir, '--kind', kind, '--target', target, '--change', change,
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(now - 500).toISOString(), '--relayed-by', 'agent'], now).exit)
    .toBe(0);
}

function cliOnPath(dir: string) {
  const bin = join(dir, 'derived', 'amendment-walk-bin');
  const home = join(dir, 'derived', 'amendment-walk-codex');
  mkdirSync(bin, { recursive: true });
  mkdirSync(home, { recursive: true });
  for (const [name, args] of [
    ['rig-create', '"$WALK_CREATE" "$WALK_AT"'], ['rig-parts', '"$WALK_PARTS"'], ['rigc', '"$WALK_CORE"'],
  ]) {
    writeFileSync(join(bin, name), `#!/bin/sh\nexec "$WALK_BUN" ${args} "$@"\n`, { mode: 0o700 });
  }
  return (command: string, now: number) => Bun.spawnSync(['/bin/sh', '-c', command], {
    cwd: dir, stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, PATH: [bin, process.env.PATH].join(delimiter), CODEX_HOME: home,
      SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH, WALK_BUN: process.execPath,
      WALK_AT: new Date(now).toISOString(), WALK_CREATE: join(import.meta.dir, 'cli-at.ts'),
      WALK_PARTS: partsCli, WALK_CORE: coreCli },
  });
}

const rigFixtures = createFixtureStore();
afterAll(() => rigFixtures.cleanup());
const rigStage = 'outputs/rig.next';
const rigParts = 'outputs/parts/rig';
const painting = 'inputs/painting.png';
const requirements = 'specs/rig/interview-requirements.json';
const rigProducerSuffix = [
  `rig-parts rig --config ${CONFIG} --parts ${rigParts} --out ${rigStage}`,
  `rig-parts check --rig ${rigStage} --out ${rigStage}/check --parts ${rigParts} --source ${painting} --page-edges free --pack-shape polygon --requirements ${requirements} --no-extremes)`,
].join(' && ');

async function replayCommand(dir: string, command: string, now: number, run: ReturnType<typeof cliOnPath>) {
  const writerAt = command.lastIndexOf(' && rig-create record rig ');
  const producer = command.slice(0, writerAt);
  if (writerAt < 0 || !producer.endsWith(rigProducerSuffix) || existsSync(join(dir, rigStage))) return run(command, now);

  // This cache covers the inline animation and painting inputs in this fixture.
  // A file-backed animation or setup plate goes through the original shell.
  const config = obj(JSON.parse(readFileSync(join(dir, CONFIG), 'utf8')));
  const setup = obj(obj(JSON.parse(readFileSync(join(dir, requirements), 'utf8'))).setup_painting);
  if (config.animations_from !== undefined || setup.backdrop !== undefined || setup.figure_mask !== undefined) {
    return run(command, now);
  }
  // The producers read the same explicit inputs even when the Parts record
  // or amendment differs. The record command still runs against each project.
  const digest = sha256(JSON.stringify({
    command: producer.replaceAll(dir, '<project>'), epoch: EXAMPLE_SOURCE_DATE_EPOCH, bun: Bun.version,
    tools: [partsCli, coreCli].map(cli => [sha256(readFileSync(cli)), sha256(readFileSync(join(dirname(cli), '../package.json')))]),
    rig: [...treeDigest(join(dir, 'specs/rig'))],
    parts: [...treeDigest(join(dir, rigParts))],
    painting: sha256(readFileSync(join(dir, painting))),
  }));
  const hit = rigFixtures.has(digest);
  await rigFixtures.withFixture(digest, dir, stage => stage([rigStage], () => {
    const receipt = run(producer, now);
    if (receipt.exitCode !== 0) throw new Error(`Rig replay producer failed (${receipt.exitCode})\n${producer}\n${receipt.stdout}\n${receipt.stderr}`);
  }));
  console.log('AMENDMENT_RIG_CACHE', hit ? 'hit' : 'miss', digest);
  return run(command.slice(writerAt + ' && '.length), now);
}

// Follow commands returned by next. The retained scene and intent supply the
// creative inputs. The shell adapters route commands to the installed producers.
async function walk(dir: string, since: number, { stopAtPartsAdvisory = false, requireFreshMotion = false } = {}) {
  const run = cliOnPath(dir);
  const executed = new Set<string>();
  const advances: string[] = [];
  const recorded: string[] = [];
  const counts = { moves: 0, status: 0, advance: 0, record: 0, producer: 0, prepare: 0 };
  const runnable = /^(?:\(cd |rig-create (?:advance |step-status |plan propose direction |structure-snapshot |record (?:parts|rig|motion|direction) |scene (?:write|stage-compose) |direction write ))/;
  const motionSeamsDir = dirname(MOTION_SEAMS_REPORT);
  let stagedMotionSeams: ReturnType<typeof treeDigest> | undefined;
  const publishDirection = directionPublicationMove(dir);
  let now = since;
  return withCurrentDirectionPublisher(dir, async publish => {
    for (let i = 0; i < 56; i++) {
      const report = nextProject(dir, now += 1000);
      const printed = formatNext(report);
      expect(report.refusals, `Replay after ${JSON.stringify({ advances, counts })}\n${printed}`).toEqual([]);
      if (requireFreshMotion) {
        const motion = obj(obj(readProject(dir).current).motion ?? {});
        if (!(Date.parse(String(motion.at)) > since)) {
          expect(report.moves.filter(move => move.awaits === 'interview.post.items[post_composition].guide'), printed).toEqual([]);
          expect(report.moves.some(move => move.command?.includes('rig-create candidate open ')), printed).toBe(false);
        }
      }
      const command = report.moves.find(move =>
        move.role !== 'human' && move.command && (runnable.test(move.command)
          || (move.command === publishDirection && move.act.startsWith('Publish the recorded direction to Review before advancing'))))?.command;
      if (stopAtPartsAdvisory && (i === 0 || !command)) {
        expect(report.warnings, printed).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.parts' }));
        const advisory = report.moves.find(move => move.field === 'current.parts');
        expect(advisory, printed).toMatchObject({
          awaits: 'current.parts', command: null,
          act: expect.stringContaining(`Preserve the occupied ${PARTS_STAGE} at an unused path before rebuilding.`),
        });
        expect(report.moves.some(move => move.command?.startsWith('rig-create handoff '))).toBe(false);
      }
      if (stopAtPartsAdvisory && !command) {
        const file = join(dir, 'project.json');
        const beforeHandoff = readFileSync(file);
        expect(() => handoff(dir, null, now)).toThrow(expect.objectContaining({ code: 'OUTPUT_STALE' }));
        expect(readFileSync(file)).toEqual(beforeHandoff);
        console.log(`#1288 layer replay stopped before Parts rebuild with OUTPUT_STALE ${JSON.stringify({ advances, counts })}`);
        return { advances, recorded, counts };
      }
      if (report.accepted) {
        expect(report).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', awaits: [],
          moves: [{ command: `rig-create handoff ${dir} --json` }] });
        if (recorded.includes('direction')) {
          if (!stagedMotionSeams) throw new Error('Replay recorded direction without staging a motion-seams bundle');
          const root = outputRoot('direction');
          expect(treeDigest(join(dir, root, motionSeamsDir))).toEqual(stagedMotionSeams);
          expect(current(readProject(dir), 'direction').motion_seams).toMatchObject({
            report: { path: `${root}/${MOTION_SEAMS_REPORT}`, sha256: stagedMotionSeams.get('report.json') },
            inventory: { path: `${root}/${MOTION_SEAMS_INVENTORY}`, sha256: stagedMotionSeams.get('inventory.json') },
          });
        }
        const check = checkProject(dir, undefined, { now, readOnly: true });
        expect(check).toMatchObject({
          stage: 'accepted', effective_stage: 'accepted', refusals: [],
        });
        expect(handoff(dir, null, now)).toMatchObject({ ok: true, record: 'current.rig' });
        return { advances, recorded, counts, check };
      }

      if (!command || executed.has(command)) {
        throw new Error(`Replay stalled after ${JSON.stringify({ advances, counts })}\n${printed}`);
      }
      if (stopAtPartsAdvisory) throw new Error(`Occupied Parts staging offered a runnable replay command: ${command}\n${printed}`);
      executed.add(command);
      if (command === publishDirection) {
        // The publication adapter supplies only the synthetic reviewer and the
        // injected clock. Keep the listener alive across the next/advance round.
        await publish(now);
        counts.moves++;
        continue;
      }
      if (command.startsWith('rig-create plan propose direction ')) {
        expect(report.stage, printed).toBe('direction');
        writeFileSync(join(dir, DIRECTION_PLAN_PATH), DIRECTION_PLAN_TEXT);
      }
      if (command.startsWith('rig-create scene stage-compose ') && existsSync(join(dir, COMPOSE_BUILD))) {
        // stage-compose requires a new destination. Keep the retained build for comparison.
        renameSync(join(dir, COMPOSE_BUILD), join(dir, 'derived/compose-character-before-replay'));
      }
      const filled = command.replace("'<frames-per-second>'", '1')
        .replace("'<plans/direction.md>'", DIRECTION_PLAN_PATH)
        .replace("'<intent.json>'", 'specs/direction/intent.json');
      const receipt = await replayCommand(dir, filled, now, run);
      const composeFrom = /\brig-parts compose --scene \S+ --out ([^\s)]+)/.exec(filled)?.[1];
      if (composeFrom) {
        stagedMotionSeams = treeDigest(join(dir, composeFrom, motionSeamsDir));
        expect([...stagedMotionSeams.keys()]).toEqual(expect.arrayContaining(['report.json', 'inventory.json', 'frames/f0000.png']));
      }
      expect(receipt.exitCode,
        `${command}\n${receipt.stdout}\n${receipt.stderr}\n${JSON.stringify({ advances, counts })}\n${printed}`).toBe(0);
      counts.moves++;
      counts.producer += [...command.matchAll(/(?:^| && )(?:rig-parts|rigc) /g)].length;
      for (const [, kind] of command.matchAll(/(?:^| && )rig-create record ([a-z-]+) /g)) {
        recorded.push(kind!);
        counts.record++;
      }
      const advance = /(?:^| && )rig-create advance ([a-z-]+)/.exec(command)?.[1];
      if (advance !== undefined) {
        counts.advance++;
        advances.push(advance);
      }
      if (command.startsWith('rig-create step-status ')) counts.status++;
      if (/^rig-create (?:scene|direction|structure-snapshot|plan propose)/.test(command)) counts.prepare++;
    }
    throw new Error(`Replay exceeded its move budget after ${JSON.stringify({ advances, counts })}`);
  });
}

function assertPreservedHistory(before: JsonObject, after: JsonObject) {
  const previousAdvances = arr(before.advances);
  expect(arr(after.advances).slice(0, previousAdvances.length)).toEqual(previousAdvances);
  expect(after.reopens).toEqual(before.reopens);
  expect(after.signoffs).toEqual(before.signoffs!);
  expect(after.interview).toEqual(before.interview!);
  expect(after.versions).toEqual(before.versions);
}

function editLanternPixel(dir: string) {
  const file = join(dir, replayCases.part.change);
  const before = decodePng(readFileSync(file));
  const edited = Uint8Array.from(before.data);
  const alpha = edited.findIndex((value, index) => index % 4 === 3 && value === 255);
  expect(alpha).toBeGreaterThanOrEqual(3);
  edited[alpha - 3] = edited[alpha - 3]! ^ 1;
  writeFileSync(file, encodePng(before.width, before.height, edited));
  const bytes = readFileSync(file);
  const after = decodePng(bytes);
  expect([after.width, after.height]).toEqual([before.width, before.height]);
  expect(Uint8Array.from(after.data)).toEqual(edited);
  expect(after.data.filter((value, index) => value !== before.data[index]).length).toBe(1);
  return sha256(bytes);
}

function expectCleanAccepted(check: CheckReport | undefined) {
  expect(check).toMatchObject({
    ok: true, stage: 'accepted', effective_stage: 'accepted', refusals: [], warnings: [],
  });
}

function expectReplayPending(dir: string, now: number, kinds: readonly CurrentKind[]) {
  const report = nextProject(dir, now);
  expect(report, formatNext(report)).toMatchObject({ accepted: false, refusals: [] });
  expect(report.warnings).toEqual(expect.arrayContaining(kinds.map(kind =>
    expect.objectContaining({ code: 'OUTPUT_STALE', path: `current.${kind}` }))));
  expect(report.moves.some(move => move.command?.startsWith('rig-create step-status '))).toBe(false);
  return report;
}

function expectFreshOutputs(dir: string, project: JsonObject, kinds: readonly CurrentKind[], since: number) {
  let previous = since;
  for (const kind of kinds) {
    const node = current(project, kind);
    const at = Date.parse(String(node.at));
    expect(at, `current.${kind}.at`).toBeGreaterThan(previous);
    previous = at;
    expect(currentHash(dir, outputRoot(kind))).toBe(node.files_sha256 as string);
    const { path, sha256: runHash } = obj(node.run);
    expect(sha256(readFileSync(join(dir, String(path))))).toBe(runHash as string);
  }
  if (kinds.includes('rig')) {
    expect(current(project, 'rig').built_from).toContainEqual({ path: PARTS, sha256: current(project, 'parts').files_sha256 });
  }
  if (kinds.includes('motion')) {
    const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
    if (!model) throw new Error('fresh rig is missing its compiled model binding');
    expect(current(project, 'motion').built_from).toContainEqual({ path: model.path, sha256: model.sha256 });
  }
  if (kinds.includes('direction')) {
    expect(current(project, 'direction').built_from).toContainEqual({
      path: 'outputs/motion', sha256: current(project, 'motion').files_sha256,
    });
  }
}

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

function copyPartsRun(dir: string) {
  cpSync(join(dir, PARTS), join(dir, PARTS_STAGE), { recursive: true });
  const path = join(dir, PARTS_STAGE, 'run.json');
  const run = JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
  return { path, run };
}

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

function historicalReplay(completed: boolean) {
  // This delta was emitted by the pre-#1279 writers against the retained
  // three-answer example. The first advance describes the old accepted -> post-interview jump.
  const dir = join(tempDir(), 'project');
  copyLegacyCurrentExample(dir);
  const project = readProject(dir);
  project.amendments = structuredClone(oldReplay.amendments);
  project.advances = [...arr(project.advances), ...structuredClone(oldReplay.advances.slice(0, completed ? 4 : 2))];
  project.stage = completed ? 'accepted' : 'post';
  for (const [id, history] of Object.entries(oldReplay.postStatusHistory)) {
    const row = step(project, id);
    row.status = completed ? 'done' : 'in-progress';
    row.status_history = [...arr(row.status_history), ...structuredClone(history.slice(0, completed ? 2 : 1))];
  }
  if (completed) current(project, 'direction').at = oldReplay.directionAt;
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
  return dir;
}

function historicalReplayWarnings(dir: string, project: JsonObject, accepted = false) {
  const questionSet = obj(project.interview).question_set;
  expect(questionSet).toBe('rig-create/interview@2 (waypoints read from @rig-c/parts 2.71.0)');
  const warnings = [{ code: 'AGENT_GUIDE_STALE', path: 'AGENTS.md' }];
  const installed = readPartsSections(dir).version;
  if (installed !== '2.71.0') warnings.push({ code: 'QUESTION_SET_STALE', path: 'interview.question_set' });
  return [
    ...warnings,
    { code: 'PLANNED_SEETHROUGH_LAYERS_MISSING', path: 'plan.steps[seethrough]' },
    { code: 'PLANNED_RIG_PHYSICS_UNDECLARED', path: 'plan.steps[constraints].physics_required' },
    ...(accepted ? [{ code: 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', path: 'current.direction' }] : []),
    // The replayed pick was stored by an earlier release without a registration time.
    { code: 'POST_COMPOSITION_PICK_CHRONOLOGY', path: 'interview.post.items[post_composition].guide.choice.registered_at' },
    { code: 'DIRECTION_MOTION_SEAMS_MISSING', path: 'current.direction.motion_seams' },
  ];
}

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
