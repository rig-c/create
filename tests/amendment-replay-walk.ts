import { expect } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { outputRoot, sha256 } from '../src/current.ts';
import { MOTION_SEAMS_INVENTORY, MOTION_SEAMS_REPORT } from '../src/direction-motion-seams.ts';
import { formatNext, nextProject } from '../src/next.ts';
import { handoff } from '../src/review-handoff.ts';
import { CONFIG, current, PARTS_STAGE, readProject } from './amendment-replay-fixtures.ts';
import { directionPublicationMove, withCurrentDirectionPublisher } from './current-direction-publication-fixture.ts';
import { createFixtureStore } from './fixture-cache.ts';
import { obj } from './fixtures.ts';
import { treeDigest } from './helpers.ts';

const COMPOSE_BUILD = 'derived/compose-character';
export const DIRECTION_PLAN_PATH = 'plans/direction.md';
export const DIRECTION_PLAN_TEXT = 'Rebuild the retained synthetic composition with its recorded choices.\n';
const partsCli = Bun.fileURLToPath(import.meta.resolve('@rig-c/parts/bin/rig-parts.cjs'));
const coreCli = join(import.meta.dir, '../node_modules/@rig-c/core/bin/rigc.cjs');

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

export const rigFixtures = createFixtureStore();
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
export async function walk(dir: string, since: number, { stopAtPartsAdvisory = false, requireFreshMotion = false } = {}) {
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
