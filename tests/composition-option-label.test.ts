import { expect, test } from 'bun:test';
import { compositionOptionLabel, compositionOptionText } from '../src/choices.ts';
import { readComposeValue } from '../src/compose-value.ts';

test('#1376 composition labels round displayed seconds in English and Korean', () => {
  expect(compositionOptionLabel({ owner: { language: 'en' } }, 'Take', false, 40 / 12))
    .toBe('Take (Fixed camera · 3.33 s)');
  expect(compositionOptionLabel({ owner: { language: 'ko-KR' } }, '테이크', true, 40 / 12))
    .toBe('테이크 (키프레임 카메라 · 3.33초)');
  expect(compositionOptionLabel({}, 'Whole', false, 4)).toBe('Whole (Fixed camera · 4 s)');
  expect(compositionOptionLabel({}, 'Half', false, 4.5)).toBe('Half (Fixed camera · 4.5 s)');
  expect(compositionOptionLabel({}, 'Short', false, 0.004)).toBe('Short (Fixed camera · <0.01 s)');
});

test('#1376 the interview label preserves the exact authored composition duration', () => {
  const duration = 40 / 12;
  const compose = {
    canvas: { width: 128, height: 128 },
    plates: [], order: ['actor'], character: { offset: [0, 0] }, idle_tracks: [], idle: { duration },
  };
  const option = { id: 'keep', kind: 'value', label: 'Take', effect: 'Use this take.', fragment: { compose } };
  const original = JSON.stringify(option);

  expect(compositionOptionText(import.meta.dir, {}, option)).toEqual({
    label: 'Take (Fixed camera · 3.33 s)', effect: option.effect,
  });
  expect(JSON.stringify(option)).toBe(original);
  expect(readComposeValue(compose, 'option.fragment.compose').idle?.duration).toBe(duration);
});
