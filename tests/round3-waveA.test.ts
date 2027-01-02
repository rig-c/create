import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerCameraScenes, optionSetCameraScenes, unwrapCompose } from '../src/camera-choice-scenes.ts';
import { CANDIDATE_HOST_BINDING_FILE, candidateHostBinding } from '../src/candidate-host-binding.ts';
import { optionSetWindRefusalBindings } from '../src/compose-wind-refusals.ts';
import { INTAKE_QUESTION, intakeItem } from '../src/intake-item.ts';
import { CURRENT_PAUSE_SINCE, isUnsignedCurrentPauseEntry } from '../src/stage-progress-pause.ts';
import type { JsonObject } from '../src/templates.ts';

const dirs: string[] = [];
const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-create-r3-waveA-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('Round 3 Wave A extracted leaves', () => {
  test('intakeItem returns undefined without intake.choice and classifies present choice', () => {
    expect(intakeItem({})).toBeUndefined();
    const item = intakeItem({ intake: { choice: { answer: null } } });
    expect(item?.id).toBe(INTAKE_QUESTION);
    expect(item?.path).toBe('intake.choice.answer');
  });

  test('unwrapCompose checks own property and scene helpers collect camera_scene bindings', () => {
    const inherited = Object.create({ compose: { camera_scene: { path: 'a', sha256: 'b' } } }) as JsonObject;
    expect(unwrapCompose(inherited)).toBe(inherited);
    expect(unwrapCompose({ compose: { camera_scene: 'x' } })).toEqual({ camera_scene: 'x' });
    expect(optionSetCameraScenes({
      question: 'post_composition',
      asks: [{ options: [{ fragment: { compose: { camera_scene: { path: 's.json', sha256: '0'.repeat(64) } } } }] }],
    })).toEqual([{ path: 's.json', sha256: '0'.repeat(64) }]);
    expect(answerCameraScenes({
      value: { compose: { camera_scene: 'v' } },
      choice: { picks: [{ other_fragment: { compose: { camera_scene: 'o' } } }] },
    })).toEqual(['v', 'o']);
  });

  test('optionSetWindRefusalBindings ignores prototype-inherited with_idle keys', () => {
    const declarations = Object.create({ cloak: false });
    const set: JsonObject = {
      asks: [{
        options: [{
          fragment: {
            compose: {
              character: {
                with_idle: declarations,
                with_idle_refused: {
                  cloak: {
                    scene: { path: `evidence/wind/${'a'.repeat(64)}/${'b'.repeat(64)}/s.json.scene.json`, sha256: 'b'.repeat(64) },
                    compose: { path: `evidence/wind/${'a'.repeat(64)}/${'b'.repeat(64)}/s.json.compose.txt`, sha256: 'c'.repeat(64) },
                  },
                },
              },
            },
          },
        }],
      }],
    };
    expect(optionSetWindRefusalBindings(set)).toEqual([]);
  });

  test('isUnsignedCurrentPauseEntry rejects invalid dates, early dates, signed entries and non-current path', () => {
    expect(isUnsignedCurrentPauseEntry({ stage: 'paused', signoff: null, at: CURRENT_PAUSE_SINCE }, true)).toBe(true);
    expect(isUnsignedCurrentPauseEntry({ stage: 'paused', signoff: null, at: 'not-a-date' }, true)).toBe(false);
    expect(isUnsignedCurrentPauseEntry({ stage: 'paused', signoff: null, at: '2026-11-27T23:59:59Z' }, true)).toBe(false);
    expect(isUnsignedCurrentPauseEntry({ stage: 'paused', signoff: 's', at: CURRENT_PAUSE_SINCE }, true)).toBe(false);
    expect(isUnsignedCurrentPauseEntry({ stage: 'paused', signoff: null, at: CURRENT_PAUSE_SINCE }, false)).toBe(false);
  });

  test('candidateHostBinding returns undefined on ENOENT and refuses invalid host.json', () => {
    const dir = makeTempDir();
    expect(candidateHostBinding(dir)).toBeUndefined();
    writeFileSync(join(dir, CANDIDATE_HOST_BINDING_FILE), 'null\n', { mode: 0o600 });
    expect(() => candidateHostBinding(dir)).toThrow(expect.objectContaining({ code: 'JOB_BINDING_INVALID' }));
  });
});
