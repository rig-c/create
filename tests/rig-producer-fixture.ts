import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { copyDraftRigOut } from './helpers.ts';

/** Stage the draft producer fixture and stamp the config it would have read at this location. */
export function stageDraftRigOut(to: string, config: string): void {
  if (!isAbsolute(config)) throw new Error('stageDraftRigOut requires an absolute config path');
  copyDraftRigOut(to);
  const runPath = join(to, 'run.json');
  const run = JSON.parse(readFileSync(runPath, 'utf8')) as { config: { path: string } };
  run.config.path = relative(to, config).split(sep).join('/');
  writeFileSync(runPath, `${JSON.stringify(run, null, 1)}\n`);
}
