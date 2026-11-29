import { expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { COMPOSE_CHECK_PATH, COMPOSE_RUN_PATH, CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { nextProject } from '../src/next.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { run } from './helpers.ts';

const now = EXAMPLE_ANCHOR + 60_000;
const from = 'outputs/direction.next';
const scenePath = 'specs/direction/compose-scene.json';
const reportPath = `${from}/${COMPOSE_CHECK_PATH}`;
const rigRemedy = 'fix the rig, rebuild and repeat the rig step';

function postFixture(): string {
  const dir = fixture(project => {
    project.stage = 'post';
    project.advances = arr(project.advances).filter(move => !['direction-review', 'accepted'].includes(String(obj(move).stage)));
    project.signoffs = arr(project.signoffs).filter(signoff => obj(signoff).stage !== 'direction-review');
    delete obj(project.current).direction;
  }, 'example-current/project.json');
  rmSync(join(dir, 'outputs/direction'), { recursive: true });
  return dir;
}

const read = (dir: string, path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
const directionMoves = (dir: string) => nextProject(dir, now).moves.filter(move => move.field === 'current.direction');
const recordDirection = (dir: string) => run([process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(now).toISOString(),
  'record', 'direction', dir, '--from', from, '--direction', CURRENT_DIRECTION_PATH], dir, process.env as Record<string, string>);

test('#1231 record direction and next name the real Parts TEXTURE_STRETCH failure and route back to rig', () => {
  const dir = postFixture();
  const rigPath = 'derived/compose-character/rig/rig.json';
  const motionPath = 'derived/compose-character/rig/motion.json';
  const rig = read(dir, rigPath);
  const motion = read(dir, motionPath);

  // Keep the existing 56x72 torso's setup rectangle as a mesh. Key its parent so the weighted bone has no idle keys.
  arr(rig.bones).push({ name: 'torso-mesh', parent: 'body' });
  obj(arr(rig.slots).find(slot => obj(slot).name === 'torso')).bone = 'torso-mesh';
  obj(obj(obj(rig.skins).default).torso).torso = {
    type: 'mesh', image: 'torso.png', width: 56, height: 72,
    uvs: [0, 0, 1, 0, 1, 1, 0, 1], triangles: [0, 1, 2, 0, 2, 3], hull: 4,
    weights: [[-28, 12], [28, 12], [28, -60], [-28, -60]].map(([x, y]) => [{ bone: 'torso-mesh', x: x!, y: y!, weight: 1 }]),
  };
  // Stretch mid-idle and return to setup scale at the endpoint to keep the loop closed.
  arr(obj(obj(motion.animations).idle).tracks).push({ bone: 'body', property: 'scalex',
    keys: [{ t: 0, v: [1] }, { t: 2, v: [2.1] }, { t: 4, v: [1] }] });
  writeFileSync(join(dir, rigPath), JSON.stringify(rig));
  writeFileSync(join(dir, motionPath), JSON.stringify(motion));

  const parts = import.meta.resolve('@rig-c/parts/bin/rig-parts.cjs');
  const composed = run([process.execPath, Bun.fileURLToPath(parts), 'compose', '--scene', scenePath, '--out', from, '--no-extremes'],
    dir, process.env as Record<string, string>);
  const log = composed.stdout + composed.stderr;
  expect(composed.code, log).toBe(1);
  expect(log).toContain('FAIL  CHECK_TEXTURE_STRETCH:');
  const report = read(dir, reportPath);
  expect(report).toMatchObject({ spec: 'rig-parts-check/1', PASS: false, gate_spine_html_green: true });
  const failed = Object.entries(obj(report.bar_outcomes)).filter(([, value]) => obj(value).status === 'FAIL').map(([bar]) => bar);
  expect(failed).toEqual(['TEXTURE_STRETCH']);
  expect(existsSync(join(dir, from, COMPOSE_RUN_PATH))).toBe(false);

  const projectBefore = readFileSync(join(dir, 'project.json'));
  const recorded = recordDirection(dir);
  expect(recorded.code).toBe(1);
  expect(recorded.stderr).toContain('DIRECTION_COMPOSE_RUN:');
  expect(recorded.stderr).toContain(reportPath);
  expect(recorded.stderr).toMatch(/\bTEXTURE_STRETCH\b/);
  expect(recorded.stderr).toContain(rigRemedy);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(projectBefore);

  const moves = directionMoves(dir);
  expect(moves).toHaveLength(1);
  expect(moves[0]!.command).toBeNull();
  expect(moves[0]!.act).toContain('DIRECTION_COMPOSE_RUN:');
  expect(moves[0]!.act).toContain(reportPath);
  expect(moves[0]!.act).toMatch(/\bTEXTURE_STRETCH\b/);
  expect(moves[0]!.act).toContain(rigRemedy);
}, 30_000);

test('#1231 a missing direction output folder retains the folder remedy and next still offers compose', () => {
  const dir = postFixture();
  const projectBefore = readFileSync(join(dir, 'project.json'));
  expect(existsSync(join(dir, from))).toBe(false);

  const recorded = recordDirection(dir);
  expect(recorded.code).toBe(1);
  expect(recorded.stderr).toContain('RECORD_FROM_INVALID:');
  expect(recorded.stderr).toContain(`record direction --from ${from}`);
  expect(recorded.stderr).toContain('expected a real folder inside the project, with no symlink on the way');
  expect(recorded.stderr).not.toContain(rigRemedy);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(projectBefore);

  expect(directionMoves(dir)).toContainEqual(expect.objectContaining({
    role: 'producer', command: expect.stringContaining(`rig-parts compose --scene ${scenePath} --out ${from}`),
  }));
});
