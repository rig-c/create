import { expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { CLI_COMMAND_NAMES, JOB_SUBCOMMANDS } from '../src/cli.ts';
import { dispatchCli } from './dispatch-cli.ts';
import { cli, gitEnv, tempDir } from './helpers.ts';

const childHelpCommands = new Set(['init', 'candidate open', 'candidate close', 'job', 'job acts']);

const helpCases = [
  ...CLI_COMMAND_NAMES.map(name => ({ command: [name], flag: '--help' })),
  { command: ['candidate', 'open'], flag: '--help' },
  { command: ['candidate', 'close'], flag: '--help' },
  { command: ['job'], flag: '--help' },
  ...JOB_SUBCOMMANDS.map(name => ({ command: ['job', name], flag: '--help' })),
  { command: ['init'], flag: '-h' },
];

for (const { command, flag } of helpCases) {
  const name = command.join(' ');
  test(`${name} ${flag} prints usage without writing into the working directory`, () => {
    const dir = tempDir();
    const args = [...command, flag];
    const result = childHelpCommands.has(name) ? cli(args, dir, gitEnv()) : dispatchCli(args, dir);

    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(new RegExp(`^ *(?:rig-create )?${name}(?:[:\\s]|$)`, 'm'));
    if (name === 'advance') expect(result.stdout).toContain('Routine plan completion is derived from recorded evidence.');
    expect(result.stderr).toBe('');
    expect(readdirSync(dir)).toEqual([]);
  });
}

test('job acts with an unknown option refuses with a usage exit', () => {
  const dir = tempDir();
  const result = cli(['job', 'acts', '--unknown'], dir, gitEnv());

  expect(result.code).toBe(2);
  expect(result.stdout).toBe('');
  expect(result.stderr).toContain('JOB_BINDING_INVALID:');
  expect(readdirSync(dir)).toEqual([]);
});
