import { validateRunRecord } from './run-record-validate.ts';
import { currentStructureObject } from './structure-declarations.ts';
import { currentPartsBytes, type Binding } from './structure-files.ts';
import type { Json, JsonObject } from './templates.ts';

const isObject = (value: Json | undefined): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const PARTS_ROOT = 'outputs/parts';
const PARTS_RUN = `${PARTS_ROOT}/run.json`;
export const digest = (value: Json | undefined): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function structureBinding(binding: Json | undefined): binding is Binding {
  return isObject(binding) && Object.keys(binding).length === 2 && digest(binding.sha256) && typeof binding.path === 'string'
    && Buffer.from(binding.path).toString('utf8') === binding.path
    && !/[\\:\0]/.test(binding.path) && binding.path.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

/** --config may name a byte-identical copy of the producer's path. Resolve by the recorded digest. */
function currentPartsConfig(parts: JsonObject, producer: JsonObject): Binding {
  const digest = isObject(producer.config) ? producer.config.sha256 : undefined;
  const inputs = Array.isArray(parts.built_from) ? parts.built_from.filter(isObject) : [];
  const matches = inputs.filter(entry => entry.sha256 === digest);
  const match = matches[0];
  if (matches.length !== 1 || typeof digest !== 'string' || typeof match?.path !== 'string'
    || inputs.filter(entry => entry.path === match.path).length !== 1) {
    throw Error('current.parts.built_from: expected one unambiguous binding for the producer config digest');
  }
  return { path: match.path, sha256: digest };
}

/** The producer receipt identifies the assembly config, including after a mesh replacement. */
export function readPartsConfig(dir: string, parts: JsonObject, at: number) {
  if (!isObject(parts.run) || typeof parts.run.path !== 'string' || !digest(parts.run.sha256)
    || typeof parts.at !== 'string' || !(Date.parse(parts.at) <= at)) {
    throw Error('expected a current parts record with its producer receipt available at the requested time');
  }
  const run = { path: parts.run.path, sha256: parts.run.sha256 };
  const runBytes = currentPartsBytes(dir, run);
  let config: Binding;
  if (isObject(parts.replacement)) {
    const retained = parts.replacement.assembly_config;
    if (!structureBinding(retained)) throw Error('the prior Parts record has no retained assembly config binding for the mesh structure snapshot');
    config = retained;
  } else {
    if (run.path !== PARTS_RUN) throw Error('expected the recorded assemble run at outputs/parts/run.json');
    const { record } = validateRunRecord(runBytes, run.path, { specs: ['rig-run/1'], allowAssembleInputs: true });
    if (record.command !== 'assemble' || !Array.isArray(record.inputs)) throw Error(`${run.path}: expected an assemble run with its inputs`);
    config = currentPartsConfig(parts, record);
  }
  const configValue = currentStructureObject(dir, config);
  return { run, config, configValue };
}
