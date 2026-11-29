import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertCandidateStorage, candidateStorageBytes, CANDIDATE_STORAGE_LIMIT_BYTES, CANDIDATE_OPTION_RESERVATION_BYTES } from '../src/candidate-storage.ts';
import { tempDir } from './helpers.ts';

test('candidate storage refuses the option whose reservation crosses the live allocation ceiling', () => {
  const dir = tempDir();
  const path = join(dir, 'live');
  mkdirSync(path);
  writeFileSync(join(path, 'allocated.bin'), Buffer.alloc(8192, 42));
  const live = { path, question: 'post_composition', setId: 'choice-1', bytes: candidateStorageBytes(path) };
  const held = candidateStorageBytes(dir);
  expect(held).toBeGreaterThanOrEqual(8192);
  const existingReservations = CANDIDATE_STORAGE_LIMIT_BYTES - held - CANDIDATE_OPTION_RESERVATION_BYTES;
  expect(() => assertCandidateStorage(dir, live,
    existingReservations + CANDIDATE_OPTION_RESERVATION_BYTES, 0, 'within-budget')).not.toThrow();
  expect(() => assertCandidateStorage(dir, live,
    existingReservations + CANDIDATE_OPTION_RESERVATION_BYTES + 1, 0, 'crossing-option'))
    .toThrow(expect.objectContaining({
      code: 'CANDIDATE_STORAGE_LIMIT',
      message: expect.stringMatching(/^scratch\/candidates: Composing crossing-option.*Run rig-create candidate close <dir> --question post_composition/),
    }));
});

test('candidate storage identifies the largest allocated paths outside the live batch', () => {
  const dir = tempDir();
  const path = join(dir, 'live');
  mkdirSync(path);
  writeFileSync(join(path, 'allocated.bin'), Buffer.alloc(128 * 1024, 42));
  const live = { path, question: 'post_composition', setId: 'choice-1', bytes: candidateStorageBytes(path) };
  for (const [name, kib] of [['smallest', 16], ['largest', 64], ['third', 32], ['second', 48]] as const) {
    writeFileSync(join(dir, name), Buffer.alloc(kib * 1024, 42));
  }
  const reserve = CANDIDATE_STORAGE_LIMIT_BYTES - candidateStorageBytes(dir) + 1;
  expect(() => assertCandidateStorage(dir, live, reserve, 0)).toThrow(expect.objectContaining({
    code: 'CANDIDATE_STORAGE_LIMIT',
    message: expect.stringMatching(/"scratch\/candidates\/largest" \(\d+ allocated bytes\), "scratch\/candidates\/second" \(\d+ allocated bytes\), "scratch\/candidates\/third" \(\d+ allocated bytes\), and 1 more\. Candidate close for this batch will not free those paths\. Remove those paths/),
  }));
});
