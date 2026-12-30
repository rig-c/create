import { afterEach, beforeEach, test } from 'bun:test';
import { testClock } from './clock.ts';
import { status, refused, partsProject } from './progress-writers-fixture.ts';

beforeEach(() => testClock.set(new Date('2026-11-20T00:00:00Z')));
afterEach(() => testClock.reset());

test.each([
  ['missing-step', 'in-progress'],
  ['assemble', 'unknown-status'],
] as const)('#1706 step-status refuses %s to %s without writing', (id, value) => {
  const dir = partsProject('parts');
  refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, id, value));
});
