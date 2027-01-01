/** Resolve the config from the bound primary producer run without re-running the producer. */
import { asArray, isObject } from './review-versions.ts';
import { RunRecordError } from './run-record-spec.ts';
import { validateRunRecord } from './run-record-validate.ts';
import type { Binding } from './structure-files.ts';
import type { JsonObject } from './templates.ts';

export function configFromRigRun(rig: JsonObject, run: Binding, bytes: Buffer, stale: (why: string) => never): JsonObject {
  let producer: ReturnType<typeof validateRunRecord>;
  try { producer = validateRunRecord(bytes, run.path, { specs: ['rig-run/1', 'rig-run/2', 'rig-run/3'] }); }
  catch (error) {
    if (!(error instanceof RunRecordError)) throw error;
    return stale(`${error.path}: ${error.why}; rebuild and record the current rig for current-rig context`);
  }
  const { spec, record } = producer;
  const expectedRun = spec === 'rig-run/1' ? 'outputs/rig/run.json' : 'outputs/rig/build-run.json';
  if (run.path !== expectedRun || record.command !== (spec === 'rig-run/1' ? 'rig' : 'build') || !isObject(record.config)
    || typeof record.config.sha256 !== 'string' || !record.config.sha256.trim()) {
    return stale(`${run.path}: retain the current rig's primary producer run and config for current-rig context`);
  }

  // record rig binds --config by the producer digest. The run's path is relative to its original output directory.
  const configHash = record.config.sha256;
  const inputs = asArray(rig.built_from).filter(isObject);
  const matches = inputs.filter(binding => binding.sha256 === configHash);
  if (matches.length !== 1 || inputs.filter(binding => binding.path === matches[0]!.path).length !== 1) {
    return stale('current.rig.built_from: the producer config digest must bind one file; record the rig with an unambiguous config');
  }
  return { path: matches[0]!.path!, sha256: configHash };
}
