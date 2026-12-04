import { expect, test } from 'bun:test';
import { run } from './helpers.ts';

test.each(['corrections.ts', 'correction-writers.ts'])(
  '%s loads as the first Create module in a fresh process',
  module => {
    const result = run([process.execPath, '-e', `import ${JSON.stringify(`./src/${module}`)};`],
      `${import.meta.dir}/..`, process.env as Record<string, string>);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
  },
);
