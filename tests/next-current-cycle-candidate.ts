import { expect } from 'bun:test';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { composeCandidate, prepareCandidateScene, resolveCandidateSet } from '../src/candidate.ts';
import { arr, obj } from './fixtures.ts';
import { readJson } from './next-current-cycle-helpers.ts';

const requireCore = createRequire(import.meta.url);
const { decodePng } = requireCore('@rig-c/core/plate') as { decodePng: (bytes: Uint8Array) => { width: number; height: number; data: Uint8Array } };

const CANDIDATE_ROOT = 'scratch/composition-evidence';

export async function renderPickedCandidate(dir: string, setId: string, at: number) {
  const project = readJson(join(dir, 'project.json'));
  const { options } = resolveCandidateSet(dir, project, 'post_composition', setId, at);
  const option = options.find(row => row.optionId === 'keep')!;
  mkdirSync(join(dir, CANDIDATE_ROOT), { recursive: true });
  const snapshots = new Map<string, Buffer>();
  const candidate = prepareCandidateScene(dir, project, option, `${CANDIDATE_ROOT}/scene.json`, snapshots);
  await composeCandidate(dir, project, `${CANDIDATE_ROOT}/take`, candidate, snapshots);
}

export function comparePickedTake(dir: string) {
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
