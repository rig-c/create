import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { shellWord } from '../src/shell-word.ts';
import { TEMPLATES_DIR } from '../src/templates.ts';
import { clockedCli, gitEnv, tempDir } from './helpers.ts';

const root = realpathSync(tempDir('rig-create-next-painting-', { scope: 'suite' }));

test.each(['bare', 'installed'])('next registers a fresh painting through its %s command', form => {
  const outside = join(root, form);
  mkdirSync(outside);
  const dir = join(outside, "synthetic actor's rig");
  const bin = form === 'installed' ? join(dir, 'node_modules/.bin') : join(outside, 'bin');
  const writer = [process.execPath, ...clockedCli()];
  const env = {
    ...gitEnv(),
    PATH: [dirname(process.execPath), bin, process.env.PATH ?? ''].join(delimiter),
  };
  const run = (command: string[]) => {
    const result = Bun.spawnSync(command, { cwd: outside, env, stdout: 'pipe', stderr: 'pipe', timeout: 15_000 });
    expect(result.exitCode, result.stderr.toString() + result.stdout.toString()).toBe(0);
    return result.stdout.toString();
  };

  run([...writer, 'init', dir, '--owner-language', 'en', '--no-install']);
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${writer.map(shellWord).join(' ')} "$@"\n`, { mode: 0o700 });

  const next = () => run([...writer, 'next', dir]);
  const report = next();
  const firstMove = report.split('\n').find(line => /^  \[(agent|producer|human)\] \(/.test(line));
  const command = /^  \[agent\] \(painting -> painting\) (.+)$/.exec(firstMove ?? '')?.[1];
  if (!command) throw new Error(`next did not offer painting registration first:\n${report}`);
  expect(command).toStartWith(form === 'installed'
    ? `(cd ${shellWord(dir)} && bun x --no-install rig-create input add `
    : 'rig-create input add ');
  expect(command).toContain("'inputs/<painting-file>'");
  expect(report).toContain('Copy the source painting into inputs/');

  const painting = "inputs/actor's painting.png";
  copyFileSync(join(TEMPLATES_DIR, 'example-current/inputs/painting.png'), join(dir, painting));
  run(['/bin/sh', '-c', command.replace("'inputs/<painting-file>'", shellWord(painting))
    .replace("'<origin>'", shellWord('synthetic source'))]);
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as Record<string, unknown>;
  expect(project.painting).toBe(painting);

  const after = next();
  expect(after).not.toContain('(painting -> painting)');
  expect(after).toContain('rig-create plan propose parts ');
});
