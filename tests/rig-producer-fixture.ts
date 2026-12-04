import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { validateRunRecord } from '../src/run-record.ts';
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

/** Copy a real current build and plant only the historical primary receipt shape. */
export function stageHistoricalBuildOut(
  baseline: string, stage: string, spec: 'rig-run/2' | 'rig-run/3',
  adjustArgv?: (argv: string[]) => void,
): void {
  const name = 'build-run.json';
  const path = join(baseline, name);
  const { record } = validateRunRecord(readFileSync(path), path, { specs: ['rig-run/3'] });
  if (!Array.isArray(record.wrapper_pngs) || record.wrapper_pngs.length === 0) {
    throw new Error('The baseline must be a real wrapper build with PNG readings.');
  }
  const argv = [...record.argv as string[]];
  adjustArgv?.(argv);
  cpSync(baseline, stage, { recursive: true, filter: path => path !== join(baseline, name) });
  // Use the same historical shapes as the record-rig build fixture. Leave all
  // actual build payload and secondary producer receipts byte-for-byte intact.
  const { command, started_at, finished_at, config, inputs, outputs } = record;
  const version = spec === 'rig-run/2' ? '2.56.0' : '2.71.0';
  const synthetic = { spec, package: { name: '@rig-c/parts', version }, command,
    started_at, finished_at, config, ...(spec === 'rig-run/3' ? { inputs } : {}), outputs, argv };
  writeFileSync(join(stage, name), JSON.stringify(synthetic, null, 2) + '\n', { flag: 'wx' });
}
