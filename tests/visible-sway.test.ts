import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { samples, record, copy, stageReport } from './visible-sway-fixture.ts';

test.each([
  ['missing', {}],
  ['negative', { excursion_px: -1 }],
] as const)('#1706 record refuses a %s excursion and preserves the project', (_label, excursion) => {
  const dir = copy();
  stageReport(dir, { ...samples, status: 'FAIL', ...excursion });
  const path = join(dir, 'project.json');
  const before = readFileSync(path);
  expect(() => record(dir)).toThrow(expect.objectContaining({ code: 'VISIBLE_SWAY_INVALID' }));
  expect(readFileSync(path)).toEqual(before);
});
