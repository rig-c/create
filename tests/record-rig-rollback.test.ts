import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { checkProject as checkProjectAt } from '../src/check.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { inputCommand } from '../src/inputs.ts';
import { nextProject } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { recordCommand } from '../src/record.ts';
import { stageCompose } from '../src/scene-stage-compose.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { type JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { copyLegacyCurrentExample } from './fixtures.ts';
import { tempDir, treeDigest } from './helpers.ts';
import { NEXT, CONFIG, CONFIG_REQUIREMENTS, sha, read, write, producerOut, project, record, refused } from './record-rig-fixture.ts';

test('#1293 a planted refusal after install restores project.json, outputs/rig and outputs/rig.next byte-identically', () => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  const retainedPath = 'outputs/rig/retained.bin';
  write(dir, retainedPath, 'retained synthetic input\n');
  expect(inputCommand(['add', retainedPath, dir, '--origin', 'Synthetic retained input.'], testClock.now()).exit).toBe(0);
  expect(checkProject(dir).refusals.map(f => f.code)).not.toContain('INPUT_FILE_UNREADABLE');

  producerOut(dir);
  const treeSha = (root: string): string => sha(JSON.stringify([...treeDigest(root)]));
  const projectShaBefore = sha(readFileSync(join(dir, 'project.json')));
  const rigDigestBefore = treeDigest(join(dir, 'outputs/rig'));
  const rigShaBefore = treeSha(join(dir, 'outputs/rig'));
  const nextDigestBefore = treeDigest(join(dir, NEXT));
  const nextShaBefore = treeSha(join(dir, NEXT));

  refused(() => record(dir), 'INPUT_FILE_UNREADABLE');

  expect(sha(readFileSync(join(dir, 'project.json')))).toBe(projectShaBefore);
  expect(treeDigest(join(dir, 'outputs/rig'))).toEqual(rigDigestBefore);
  expect(treeSha(join(dir, 'outputs/rig'))).toBe(rigShaBefore);
  expect(treeDigest(join(dir, NEXT))).toEqual(nextDigestBefore);
  expect(treeSha(join(dir, NEXT))).toBe(nextShaBefore);
  expect(readdirSync(join(dir, 'outputs')).filter(name => name.startsWith('rig')).sort()).toEqual(['rig', 'rig.next']);
});

const partsCli = Bun.fileURLToPath(import.meta.resolve('@rig-c/parts/bin/rig-parts.cjs'));
const coreCli = join(import.meta.dir, '../node_modules/@rig-c/core/bin/rigc.cjs');

function runProducer(dir: string, bin: string, ...cmdArgs: string[]): void {
  const proc = Bun.spawnSync([process.execPath, bin, ...cmdArgs], {
    cwd: dir,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      PATH: [join(import.meta.dir, '../node_modules/.bin'), process.env.PATH].join(delimiter),
      SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
    },
  });
  if (proc.exitCode !== 0) {
    throw new Error(`${cmdArgs.join(' ')} exited ${proc.exitCode}\n${proc.stdout.toString()}${proc.stderr.toString()}`);
  }
}

test('#1293 record rig succeeds on a non-motion rig rebuild of an accepted derived-timing project', () => {
  const dir = join(tempDir('record-rig-1293-'), 'project');
  copyLegacyCurrentExample(dir);
  let now = Date.parse('2026-12-01T00:00:00.000Z');
  const stepNow = () => (now += 1_000);
  const readJson = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const putJson = (path: string, value: JsonObject): string => {
    const raw = `${JSON.stringify(value, null, 2)}\n`;
    write(dir, path, raw);
    return sha(raw);
  };

  // Seed an accepted project whose direction cites timing derived from a tiled wind composition.
  const seedAnims = 'specs/rig/seed-wind-animations.json';
  putJson(seedAnims, {
    spec: 'rigc-motion/1',
    animations: {
      wind: {
        duration: 2,
        loop: true,
        tracks: [{ physics: 'body_wind', property: 'wind', keys: [{ t: 0, v: [0] }, { t: 1, v: [1] }, { t: 2, v: [0] }] }],
      },
    },
  });
  const seedConfig = 'specs/rig/seed-wind.json';
  const baseConfig = readJson(CONFIG);
  ((baseConfig.bones as JsonObject[])[0] as JsonObject).tip = [64, 16];
  baseConfig.constraints = [{ type: 'physics', name: 'body_wind', bone: 'body', rotate: 1, inertia: 0 }];
  (baseConfig.motion as JsonObject).animations_from = 'seed-wind-animations.json';
  putJson(seedConfig, baseConfig);

  runProducer(dir, partsCli, 'rig', '--config', seedConfig, '--parts', 'outputs/parts/rig', '--out', NEXT);
  runProducer(dir, partsCli, 'check', '--rig', NEXT, '--parts', 'outputs/parts/rig', '--source', 'inputs/painting.png',
    '--requirements', CONFIG_REQUIREMENTS, '--out', `${NEXT}/check`, '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
  expect(recordCommand(['rig', dir, '--from', NEXT, '--config', seedConfig], stepNow()).exit).toBe(0);

  const contextReport = nextProject(dir, now);
  const compSet = readJson('evidence/interview/post_composition.json');
  const draftedAt = new Date(stepNow()).toISOString();
  compSet.id = 'seed-tiled-post-composition';
  compSet.drafted_at = draftedAt;
  compSet.context = contextReport.post_option_context!;
  for (const option of ((compSet.asks as JsonObject[])[0]!.options as JsonObject[])) {
    if (option.kind !== 'value') continue;
    const compose = (option.fragment as JsonObject).compose as JsonObject;
    (compose.character as JsonObject).with_idle = { wind: 2 };
    compose.idle = { duration: 4 };
    option.reason = 'The tiled take lasts 4 seconds.';
  }
  const compSetPath = 'evidence/interview/seed-tiled-post-composition.json';
  const compSetSha = putJson(compSetPath, compSet);
  interviewOptionsCommand(['post_composition', dir, '--file', compSetPath], stepNow());
  const ownerWords = 'evidence/interview/seed-tiled-owner.txt';
  write(dir, ownerWords, 'Keep the tiled wind composition.\n');
  const saidAt = new Date(now).toISOString();
  interviewAnswerCommand(['post_composition', dir, '--set', compSetPath, '--sha256', compSetSha,
    '--pick', 'post_composition=keep', '--by', 'owner', '--owner-chat', join(dir, ownerWords), '--said-at', saidAt, '--relayed-by', 'agent'], stepNow());
  expect(planCommand(['revise', 'composition', dir, '--by', 'agent', '--rests-on', 'post_composition',
    '--reason', 'Follow the tiled wind composition.'], stepNow()).exit).toBe(0);

  const seamFlags = ['--loop-seam-bar', '8,0', '--loop-seam-cap', '12'];
  runProducer(dir, coreCli, 'render', '--candidate', 'outputs/rig/check/build', '--out', 'outputs/motion.next',
    '--animation', 'idle', '--fps', '1', '--max', '32', '--poser', 'core', ...seamFlags);
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], stepNow()).exit).toBe(0);

  const scenePath = 'specs/direction/compose-scene.json';
  const composeScene = readJson(scenePath);
  ((composeScene.characters as JsonObject[])[0] as JsonObject).with_idle = { wind: 2 };
  ((composeScene.animations as JsonObject).idle as JsonObject).duration = 4;
  putJson(scenePath, composeScene);
  expect(sceneCommand(['write', dir, '--compose-scene', scenePath], stepNow()).exit).toBe(0);

  const items = ((read(dir).interview as JsonObject).post as JsonObject).items as JsonObject[];
  const guideQuote = (id: string) => String((items.find(row => row.id === id)!.guide as JsonObject).verbatim);
  const intentPath = 'specs/direction/intent.json';
  putJson(intentPath, {
    take: { duration: 4, loop: true },
    citations: {
      camera: { guide: 'camera_depth', asks: ['camera_depth'], quote: guideQuote('camera_depth') },
      timing: { guide: 'post_timing', asks: ['post_timing'], quote: guideQuote('post_timing') },
      composition: { guide: 'post_composition', asks: ['post_composition'], quote: guideQuote('post_composition') },
    },
  });
  const directionPath = 'specs/direction/direction.json';
  expect(directionCommand(['write', dir, '--file', intentPath], stepNow()).exit).toBe(0);
  expect((readJson(directionPath).citations as JsonObject).timing).toEqual({
    derived_from: 'composition', seconds: 4, loop: true,
  });

  rmSync(join(dir, 'derived/compose-character'), { recursive: true, force: true });
  expect(stageCompose([dir, '--compose-scene', scenePath]).exit).toBe(0);
  runProducer(dir, partsCli, 'compose', '--scene', scenePath, '--out', 'outputs/direction.next', ...seamFlags);
  expect(recordCommand(['direction', dir, '--from', 'outputs/direction.next', '--direction', directionPath], stepNow()).exit).toBe(0);

  const accepted = checkProjectAt(dir, undefined, { now });
  expect(accepted).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', refusals: [] });
  expect(accepted.warnings.map(({ code, path }) => ({ code, path }))).toEqual([
    { code: 'AGENT_GUIDE_STALE', path: 'AGENTS.md' },
    { code: 'QUESTION_SET_STALE', path: 'interview.question_set' },
    { code: 'PLANNED_SEETHROUGH_LAYERS_MISSING', path: 'plan.steps[seethrough]' },
    { code: 'PLANNED_RIG_PHYSICS_UNDECLARED', path: 'plan.steps[constraints].physics_required' },
    { code: 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', path: 'current.direction' },
    // The pick kept in history was stored by an earlier release without a registration time.
    { code: 'POST_COMPOSITION_PICK_CHRONOLOGY', path: 'interview.post.items[post_composition].guide.history[0].choice.registered_at' },
    { code: 'DIRECTION_MOTION_SEAMS_MISSING', path: 'current.direction.motion_seams' },
  ]);

  // Rebuild the rig with a mesh change that does not touch motion, then record rig directly.
  const rebuiltConfig = 'specs/rig/rebuilt-mesh.json';
  const meshConfig = readJson(seedConfig);
  meshConfig.meshes = { torso: { grid: 16, r: 4, segments: ['body'] } };
  delete (meshConfig.regions as JsonObject).torso;
  putJson(rebuiltConfig, meshConfig);

  runProducer(dir, partsCli, 'rig', '--config', rebuiltConfig, '--parts', 'outputs/parts/rig', '--out', NEXT);
  runProducer(dir, partsCli, 'check', '--rig', NEXT, '--parts', 'outputs/parts/rig', '--source', 'inputs/painting.png',
    '--requirements', CONFIG_REQUIREMENTS, '--out', `${NEXT}/check`, '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
  expect(readJson(`${NEXT}/check/check.json`).PASS).toBe(true);

  const recorded = recordCommand(['rig', dir, '--from', NEXT, '--config', rebuiltConfig, '--json'], stepNow());
  expect(recorded.exit).toBe(0);

  const afterCheck = checkProjectAt(dir, undefined, { now });
  expect(afterCheck.refusals).toEqual([]);
  expect(afterCheck.warnings.filter(f => f.code === 'OUTPUT_STALE').map(f => f.path))
    .toEqual(['current.motion', 'current.direction']);

  const afterNext = nextProject(dir, now);
  expect(afterNext.refusals).toEqual([]);
  expect(afterNext.accepted).toBe(false);
  expect(afterNext.moves.some(m => m.field === 'current.motion')).toBe(true);

  rmSync(join(dir, 'outputs/motion.next'), { recursive: true, force: true });
  runProducer(dir, coreCli, 'render', '--candidate', 'outputs/rig/check/build', '--out', 'outputs/motion.next',
    '--animation', 'idle', '--fps', '1', '--max', '32', '--poser', 'core', ...seamFlags);
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], stepNow()).exit).toBe(0);

  const directionNext = nextProject(dir, now);
  expect(directionNext.refusals).toEqual([]);
  expect(directionNext.moves.some(m => ['specs/direction/scene.json', 'specs/direction/direction.json', 'current.direction'].includes(m.field))).toBe(true);
}, 125_000);
