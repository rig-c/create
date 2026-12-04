import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { MOTION_SEAMS_FRAMES, MOTION_SEAMS_INVENTORY, MOTION_SEAMS_REPORT, MOTION_SEAMS_REQUEST_SPEC, readDirectionMotionSeams } from '../src/direction-motion-seams.ts';
import { directionHash } from '../src/direction.ts';
import { arr, obj } from './fixtures.ts';
import { run, tempDir } from './helpers.ts';

test('#1517 binds a non-float32 take to the Parts inventory and uses the packed sample count', () => {
  const duration = 10 / 3;
  // Make the declared clock land on a half-frame and the packed one just below it.
  const fps = 12.15;
  const dir = tempDir();
  const repo = join(import.meta.dir, '..');
  const example = join(repo, 'templates/example-current');
  const partsBin = join(repo, 'node_modules/@rig-c/parts/bin/rig-parts.cjs');
  const read = (path: string) => obj(JSON.parse(readFileSync(path, 'utf8')));
  const put = (path: string, value: unknown) => writeFileSync(join(dir, path), JSON.stringify(value));
  const parts = (...args: string[]) => {
    const result = run([process.execPath, partsBin, ...args], dir, {
      PATH: [join(repo, 'node_modules/.bin'), process.env.PATH].join(delimiter),
    });
    expect(result.code, result.stdout + result.stderr).toBe(0);
  };

  mkdirSync(join(dir, 'spec'));
  cpSync(join(example, 'outputs/parts/rig'), join(dir, 'character'), { recursive: true });
  cpSync(join(example, 'specs/rig/interview-requirements.json'), join(dir, 'spec/interview-requirements.json'));
  cpSync(join(example, 'inputs/background.png'), join(dir, 'backdrop.png'));
  const config = read(join(example, 'specs/rig/config.json'));
  const motion = obj(config.motion);
  motion.duration = duration;
  obj(arr(motion.tracks)[0]).period = duration;
  put('spec/config.json', config);

  const scene = read(join(example, 'specs/direction/compose-scene.json'));
  obj(arr(scene.characters)[0]).build = 'character';
  obj(arr(scene.plates)[0]).image = 'backdrop.png';
  obj(obj(scene.animations).idle).duration = duration;
  put('scene.json', scene);
  put('request.json', { spec: MOTION_SEAMS_REQUEST_SPEC, animation: 'idle', fps });
  parts('rig', '--config', 'spec/config.json', '--parts', 'character', '--out', 'character/rig');
  parts('check', '--rig', 'character/rig', '--parts', 'character', '--source', join(example, 'inputs/painting.png'),
    '--requirements', 'spec/interview-requirements.json', '--out', 'character/check', '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
  parts('compose', '--scene', 'scene.json', '--out', 'composed', '--motion-seams', 'request.json');

  const composed = join(dir, 'composed');
  const inventory = read(join(composed, MOTION_SEAMS_INVENTORY));
  expect(inventory.duration).toBe(Math.fround(duration));
  expect(inventory.duration).not.toBe(duration);
  expect(Math.round(duration * fps) + 1).toBe(42);
  expect(inventory.frame_count).toBe(41);
  const firstStep = obj(arr(inventory.frames)[1]).time;
  expect(firstStep).toBe(1 / fps);
  expect(firstStep).not.toBe(Math.fround(1 / fps));

  const bind = (declared: number) => readDirectionMotionSeams({
    outputPath: 'composed', read: path => readFileSync(join(composed, path)), fps, duration: declared, animation: 'idle',
  });
  expect(bind(duration)).toMatchObject({ inventory: { path: MOTION_SEAMS_INVENTORY } });
  expect(() => bind(duration + 1 / fps)).toThrow(expect.objectContaining({ code: 'DIRECTION_MOTION_SEAMS_BINDING' }));
}, 60_000);

const direction = join(import.meta.dir, '../templates/example-current/outputs/direction');

// Model the new additive field and independent producer schedule controls with
// in-memory receipts sharing the worked example's bound build and frame PNG.
function bindModeledInventory(declared: number, packed: number, count: number, reportedDeclaration?: number | null) {
  const fps = 12;
  const read = (path: string) => readFileSync(join(direction, path));
  const report = obj(JSON.parse(read(MOTION_SEAMS_REPORT).toString('utf8')));
  const seed = obj(JSON.parse(read(MOTION_SEAMS_INVENTORY).toString('utf8')));
  const png = read(`${MOTION_SEAMS_FRAMES}f0000.png`);
  const { viewport, sha256 } = obj(arr(seed.frames)[0]);
  const frames = Array.from({ length: count }, (_, index) => ({
    index, time: index * (1 / fps), viewport, path: `frames/f${String(index).padStart(4, '0')}.png`, sha256,
  }));
  const bytes = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 1)}\n`);
  const inventory = bytes({
    spec: seed.spec, animation: 'idle', fps, duration: packed, frame_count: count, frames,
    ...(reportedDeclaration === undefined ? {} : { declared_duration: reportedDeclaration }),
  });
  const { binding_sha256: _binding, ...prior } = report;
  const body = { ...prior, fps, frame_count: count, inventory_sha256: directionHash(inventory) };
  const sealedReport = bytes({ ...body, binding_sha256: directionHash(bytes(body)) });
  return readDirectionMotionSeams({
    outputPath: 'composed', fps, duration: declared, animation: 'idle',
    read: path => path === MOTION_SEAMS_INVENTORY ? inventory : path === MOTION_SEAMS_REPORT ? sealedReport
      : path.startsWith(MOTION_SEAMS_FRAMES) ? png : read(path),
  });
}

test.each([
  ['10/3', 10 / 3, 3.3333332538604736, 41],
  ['10/3 hold', 10 / 3, 3.325000047683716, 41],
  ['1.045 hold', 1.045, 1.034999966621399, 13],
  ['3.5', 3.5, 3.5, 43],
] as const)('#1517 reconciles the %s take in current and additive inventories', (_name, declared, packed, count) => {
  const expected = { inventory: { path: MOTION_SEAMS_INVENTORY } };
  const refused = expect.objectContaining({ code: 'DIRECTION_MOTION_SEAMS_BINDING' });
  expect(bindModeledInventory(declared, packed, count)).toMatchObject(expected);
  expect(bindModeledInventory(declared, packed, count, declared)).toMatchObject(expected);
  expect(() => bindModeledInventory(declared, packed, count, declared + 1e-10)).toThrow(refused);
  expect(() => bindModeledInventory(declared, packed, count, null)).toThrow(refused);
  expect(() => bindModeledInventory(declared, packed, count - 1)).toThrow(refused);
  expect(() => bindModeledInventory(declared, packed, count - 1, declared)).toThrow(refused);
});

test('#1517 allows a float32 step late and one 60 Hz frame early, and trusts the exact declared field when present', () => {
  const packedStepAt = 2 ** -22;
  const refused = expect.objectContaining({ code: 'DIRECTION_MOTION_SEAMS_BINDING' });
  expect(bindModeledInventory(3.5, 3.5 + packedStepAt, 43)).toBeDefined();
  expect(() => bindModeledInventory(3.5, 3.5 + 2 * packedStepAt, 43)).toThrow(refused);
  expect(bindModeledInventory(3.5, Math.fround(3.5 - 1 / 60), 43)).toBeDefined();
  expect(() => bindModeledInventory(3.5, Math.fround(3.5 - 1 / 60 - 2 * packedStepAt), 43)).toThrow(refused);
  expect(() => bindModeledInventory(3.5, Math.fround(3.5 - 1 / 12), 42)).toThrow(refused);
  // The exact declared field does not excuse a packed timeline outside the window.
  expect(() => bindModeledInventory(3.5, Math.fround(3.5 - 1 / 12), 42, 3.5)).toThrow(refused);
  expect(bindModeledInventory(3.5, Math.fround(3.5 - 1 / 60), 43, 3.5)).toBeDefined();
});

test('#1517 a declared 4 s take with a packed 2 s inventory is refused', () => {
  expect(() => bindModeledInventory(4, 2, 25, 4)).toThrow(expect.objectContaining({ code: 'DIRECTION_MOTION_SEAMS_BINDING' }));
});
