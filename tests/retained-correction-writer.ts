import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { correctionCommand } from '../src/correction-writers.ts';
import { Refusal } from '../src/refusal.ts';
import type { ReviewReadRunner } from '../src/review-read.ts';
import { testClock } from './clock.ts';

const version = '2.8.0';
const requireRelease = createRequire(import.meta.url);
let writer: typeof correctionCommand | undefined;

function releasedWriter(): typeof correctionCommand {
  if (writer) return writer;
  const dir = mkdtempSync(join(tmpdir(), 'create-retained-correction-'));
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, dependencies: { '@rig-c/create': version } }));
  const installed = Bun.spawnSync([process.execPath, 'install', '--ignore-scripts', '--no-progress'],
    { cwd: dir, timeout: 45_000, stdout: 'pipe', stderr: 'pipe' });
  if (installed.exitCode !== 0) throw Error(`@rig-c/create@${version} install failed (${installed.signalCode ?? installed.exitCode}): ${installed.stderr}`);
  writer = (requireRelease(join(dir, 'node_modules/@rig-c/create/src/correction-writers.ts')) as { correctionCommand: typeof correctionCommand }).correctionCommand;
  return writer;
}

/** Seed a historical correction through its published writer. Supply a synthetic runner for Apply captures. */
export function retainedCorrectionCommand(args: string[], runner?: ReviewReadRunner, now = testClock.now()): ReturnType<typeof correctionCommand> {
  try {
    return releasedWriter()(args, now, runner ?? (() => { throw Error('supply a synthetic Review runner for retained correction fixtures'); }));
  } catch (error) {
    if (error instanceof Error && error.name === 'Refusal' && 'code' in error && typeof error.code === 'string'
      && 'exitCode' in error && typeof error.exitCode === 'number') {
      throw new Refusal(error.code, error.message, error.exitCode);
    }
    throw error;
  }
}
