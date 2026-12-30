import { describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readPlatePainting, readSourceMask } from '@rig-c/parts/src/plate.ts';
import { rigRegistrationFindings } from '../src/rig-version.ts';
import { checkProject, testClock } from './clock.ts';
import { run } from './helpers.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { registerCleanup, put, seedRig, setup } from './helpers/rig-version.ts';

registerCleanup();

/** Retired accepted-parts contract date (#981): kept as a fixture time only. */
const RIG_PARTS_APPROVAL_SINCE = '2026-11-19T00:00:00Z';

function setupPlateAssembly() {
  const f = setup();
  const draft = 'derived/drafts/plate-fixture';
  const assembly = `${draft}/assembly`;
  const painting = `${draft}/painting.png`;
  const config = `${draft}/config.json`;
  const layers = ['topwear', 'face', 'eyewhite-r', 'eyewhite-l'];
  mkdirSync(join(f.dir, draft, 'full/parts'), { recursive: true });
  cpSync(join(f.dir, 'source/rig/images/rectangle.png'), join(f.dir, painting));
  for (const name of layers) cpSync(join(f.dir, painting), join(f.dir, draft, 'full/parts', `${name}.png`));
  put(f.dir, `${draft}/full/layers.json`, {
    width: 8, height: 16, layers: layers.map(name => ({
      name, filename: `${name}.png`, left: 0, top: 0, right: 8, bottom: 16, depth_median: 0.5,
    })),
  });
  put(f.dir, config, {
    key: 'synthetic', scene: {}, seethrough: { resolution: 16, steps: 1, seed: 0, offload: false },
    assemble: { rig_scale: 1, plan: [['rectangle', 'full', 'topwear']] },
    bones: [{ name: 'anchor', parent: 'root', at: [0, 0] }], meshes: {}, regions: { rectangle: 'anchor' },
    motion: { duration: 1, tracks: [{ bone: 'anchor', prop: 'translatey', amp: 1, period: 1, phase: 0 }] },
  });
  const env = { ...process.env, CODEX_HOME: join(dirname(f.dir), 'codex-home'), SOURCE_DATE_EPOCH: String(testClock.now() / 1000) };
  const parts = (...args: string[]) => run([process.execPath, join(import.meta.dir, '../node_modules/@rig-c/parts/cli.ts'), ...args], f.dir, env);
  const assembled = parts('assemble', '--source', painting, '--full', `${draft}/full`, '--config', config, '--out', assembly);
  expect(assembled.stderr).toBe('');
  expect(assembled.code).toBe(0);
  const rigged = parts('rig', '--parts', `${assembly}/rig`, '--config', config, '--out', `${draft}/rig-out`);
  expect(rigged.stderr).toBe('');
  expect(rigged.code).toBe(0);
  expect(seedRetainedDraft(['plate-fixture', f.dir, '--from', `${draft}/rig-out`, '--parts', `${assembly}/rig`, '--config', config], testClock.now()).exit).toBe(0);
  f.args[f.args.indexOf('--parts') + 1] = `${assembly}/rig`;
  f.args[f.args.indexOf('--rig') + 1] = `${draft}/rig-out`;
  f.args.push('--run-record', `${draft}/rig-out/run.json`);
  return { ...f, assembly, painting };
}

describe('#871 retained assemble plate source checking', () => {
  test('Parts and Create reject a changed mask in a retained registration', () => {
    const { dir, args, painting } = setupPlateAssembly();
    expect(seedRig(args).exit).toBe(0);
    expect(checkProject(dir).refusals).toEqual([]);

    const source = readPlatePainting(join(dir, painting));
    const maskDir = join(dir, 'outputs/v1/plate-assemble/rig');
    const readMask = () => readSourceMask('figure-mask', maskDir, 8, 16, source.raster, source.bytes);
    expect(readMask().inside.reduce((sum, pixel) => sum + pixel, 0)).toBe(128);
    const maskPath = 'outputs/v1/plate-assemble/rig/figure_rig.png';
    const mask = readFileSync(join(dir, maskPath));
    mask[mask.length - 1] = mask[mask.length - 1]! ^ 1;
    writeFileSync(join(dir, maskPath), mask);
    expect(readMask).toThrow(expect.objectContaining({
      problems: [expect.objectContaining({ code: 'PLATE_MASK_RUN', object: join(dir, maskPath) })],
    }));
    expect(checkProject(dir).refusals).toContainEqual(expect.objectContaining({
      code: 'RIG_REGISTRATION_FILE_INVALID', message: expect.stringContaining(`${maskPath} changed`),
    }));
  });
});

test('#981 frozen registration without a parts approval validates cleanly', () => {
  const f = setup();
  testClock.set(new Date(RIG_PARTS_APPROVAL_SINCE));
  seedRig(f.args);
  expect(existsSync(join(f.dir, 'outputs/v1'))).toBe(true);
  expect(rigRegistrationFindings(f.dir, f.load())).toEqual([]);
});
