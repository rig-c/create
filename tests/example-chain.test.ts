import { expect, test } from 'bun:test';
import { validateChainSteps } from '../scripts/generate-example-chain.ts';
import { hash, receipt } from './example-chain-fixture.ts';

test.each([
  ['output hash', 'missing output hash'],
  ['citation', 'missing seed citation'],
] as const)('#1706 incomplete %s leaves the chain receipt intact', (field, error) => {
  const steps = receipt();
  if (field === 'output hash') steps[1]!.output_sha256 = hash.slice(1);
  else steps[0]!.seed!.citation = '';
  const before = JSON.stringify(steps);
  expect(() => validateChainSteps(steps)).toThrow(error);
  expect(JSON.stringify(steps)).toBe(before);
});
