// Replay recorded producer arguments in fresh output directories.

import { basename, dirname, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import corePackage from '@rig-c/core/package.json';
import partsPackage from '@rig-c/parts/package.json';
import { asArray, isObject, type Finding } from './check-context.ts';
import { outputRoot, type CurrentKind } from './current.ts';
import { RunRecordError, validateRunRecord } from './run-record.ts';
import type { JsonObject } from './templates.ts';
import { type ShellWord, inDirectory } from './next-stale-output.ts';
import { boundRun } from './next-stale-receipts.ts';

export function hasStagedOut(argv: string[], spec: 'rig-run/2' | 'rig-run/3' | 'rigc-run/2'): boolean {
  if (spec === 'rigc-run/2') {
    // Core accepts both flag spellings and refuses a flag token as another flag's value.
    const outs = argv.flatMap((arg, i) => arg === '--out' ? [argv[i + 1]] : arg.startsWith('--out=') ? [arg.slice(6)] : []);
    return !argv.includes('--') && outs.length === 1 && outs[0] === '.';
  }

  // Parts only accepts separate flag/value pairs. Its check parser strips switches before reading the pairs.
  const check = argv[0] === 'check';
  const switches = new Set(['--seam-pairs', '--keep-stills', '--all-sets', '--no-extremes', check ? '--json' : '--loop']);
  const args = argv.slice(1).filter(arg => !check || !switches.has(arg));
  let out: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (switches.has(flag)) continue;
    const value = args[++i];
    if (!flag.startsWith('--') || flag === '--' || flag.includes('=') || value === undefined || value.startsWith('--')) return false;
    if (flag === '--out') {
      if (out !== undefined) return false;
      out = value;
    }
  }
  return out === '.';
}

export function warnReplayVersion(kind: CurrentKind, path: string, record: JsonObject, installed: { name: string; version: string }, warnings: Finding[]): void {
  const recorded = record.package as { version: string };
  if (recorded.version === installed.version) return;
  const field = `current.${kind}.rebuild`;
  warnings.push({ code: 'REBUILD_PRODUCER_VERSION_MISMATCH', path: field,
    message: `${field}: ${path} recorded ${installed.name} ${recorded.version}, and Create has ${installed.version} installed. Run the recorded arguments and record the verified result as a new output.` });
}

export function replayRuns(dir: string, kind: CurrentKind, node: JsonObject, stage: string, quote: ShellWord, warnings: Finding[], partsLauncher = ['rig-parts']) {
  const rebuild = isObject(node.rebuild) ? node.rebuild : undefined;
  const listed = rebuild?.recorded === true;
  const entries = listed ? asArray(rebuild.runs) : [node.run];
  const missing: string[] = [];
  const runs: { command: string; step: string }[] = [];
  if (rebuild?.recorded === false && typeof rebuild.note === 'string') missing.push(rebuild.note);
  for (const entry of entries) {
    try {
      const { path, bytes } = boundRun(dir, kind, node, entry);
      const { spec, record } = validateRunRecord(bytes, path, { allowAssembleInputs: kind === 'parts' });
      if (spec !== 'rig-run/2' && spec !== 'rig-run/3' && spec !== 'rigc-run/2') {
        throw new Error(`${path} has no recorded argv (${spec})`);
      }
      if (listed && (!isObject(entry) || entry.spec !== spec || !isDeepStrictEqual(entry.argv, record.argv))) {
        throw new Error(`${path} disagrees with the recorded rebuild spec or argv`);
      }
      const argv = record.argv as string[];
      if (!hasStagedOut(argv, spec)) throw new Error(`${path} has no single effective --out . for safe staged replay`);

      const command = String(record.command);
      warnReplayVersion(kind, path, record, spec === 'rigc-run/2' ? corePackage : partsPackage, warnings);
      const producer = spec === 'rigc-run/2' ? ['rigc', command, ...argv] : [...partsLauncher, ...argv];
      const suffix = posix.dirname(path).slice(outputRoot(kind).length + 1);
      const dirs = suffix ? suffix.split('/').map((_, i, segments) => `${stage}/${segments.slice(0, i + 1).join('/')}`) : [];
      const prepare = dirs.map(path => {
        const name = quote(basename(path));
        return inDirectory(dirname(path), `test ! -L ${name} && mkdir -p -- ${name}`, quote);
      });
      const run = inDirectory(dirs.at(-1) ?? stage, producer.map(quote).join(' '), quote);
      runs.push({ command, step: [...prepare, run].join(' && ') });
    } catch (error) {
      missing.push(error instanceof RunRecordError ? `${error.path}: ${error.why}` : error instanceof Error ? error.message : String(error));
    }
  }
  // `rebuild.runs` sorts by path. Parts build/check must produce the model before Core renders it.
  runs.sort((a, b) => Number(a.command === 'render') - Number(b.command === 'render'));
  return { runs, missing };
}
