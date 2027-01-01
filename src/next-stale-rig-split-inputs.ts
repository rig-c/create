import { posix } from 'node:path';
import { readFileSync } from './check-reads.ts';
import { literalFile } from './choices-files.ts';
import type { JsonObject } from './templates.ts';
import { asArray, isObject } from './check-context.ts';
import { configInputBinding, configInputReferences, releaseAfter } from './config-inputs.ts';
import { sha256 } from './current-inventory.ts';
import { RIG_CHECK_REPORT_FILE } from './rig-check-report.ts';
import { partsRecoveryJson } from './next-stale-parts-json.ts';

export function splitRepairVersion(bytes: Buffer): boolean {
  try {
    const version = partsRecoveryJson(bytes)?.version;
    return typeof version === 'string' && version.split('.').every(part => Number.isSafeInteger(Number(part)))
      && (version === '2.69.0' || releaseAfter(version, '2.69.0'));
  } catch {
    return false;
  }
}

export function checkedSelectors(args: string[]): string[] {
  for (const [index, arg] of args.entries()) {
    if (Buffer.from(arg).toString('utf8') !== arg) throw new Error(`invalid value for check flag ${args[index - 1]}`);
  }
  return args;
}

type InputDigest = { path: string; sha256: string };

export function verifySwayEvidence(root: string, args: string[], evidence: readonly InputDigest[], rigRoot: string): void {
  const index = args.indexOf('--requirements');
  const requirements = index < 0 ? undefined : args[index + 1]?.replace(/^\.\//, '');
  const report = posix.join(rigRoot, 'check', RIG_CHECK_REPORT_FILE);
  // The sway recipe rewrites the requirements from JSON, and the report selects those bytes.
  for (const binding of evidence) {
    if (binding.path !== requirements && binding.path !== report) continue;
    const bytes = readFileSync(literalFile(root, binding.path));
    if (sha256(bytes) !== binding.sha256) throw new Error(`Changed Parts check input ${binding.path}`);
    if (!partsRecoveryJson(bytes)) throw new Error(`Invalid Parts check input ${binding.path}`);
  }
}

export function splitReplayInputs(root: string, config: { path: string; value: JsonObject }, configHash: string,
  inputs: JsonObject[], parts: JsonObject, receipt: string, checkArgs: string[],
  pathFlags: ReadonlySet<string>, allowed: (path: string) => boolean): InputDigest[] | string {
  // The current writer deduplicates paths, but will add its config-named
  // inputs and the check's reported requirements independently of the old rows.
  const newInputs: InputDigest[] = [];
  for (const ref of configInputReferences(root, config.value)) {
    const binding = configInputBinding(root, config.path, ref, false, root);
    const { path } = binding;
    const declared = posix.normalize(posix.join(posix.dirname(config.path), ref.value));
    if (posix.isAbsolute(ref.value) || (binding.directory ?? path) !== declared
      || !allowed(path)
      || !inputs.some(input => input.path === path && input.sha256 === binding.sha256)
      || sha256(readFileSync(literalFile(root, path))) !== binding.sha256) {
      return `RECORD_INPUT_CHANGED: Restore config.${ref.at} at ${declared} as a literal input with its recorded bytes.`;
    }
    newInputs.push({ path, sha256: binding.sha256 });
  }
  const checkInputs = [...inputs, ...asArray(parts.built_from).filter(isObject), ...asArray(parts.files).filter(isObject)];
  const checkedInputs: InputDigest[] = [];
  for (const flag of pathFlags) {
    const index = checkArgs.indexOf(flag);
    if (index === -1) continue;
    const path = checkArgs[index + 1]!.replace(/^\.\//, '');
    const digest = sha256(readFileSync(literalFile(root, path)));
    if (!checkInputs.some(input => input.path === path && input.sha256 === digest)) {
      return `RECORD_INPUT_CHANGED: ${receipt} ${flag} names ${path} without matching recorded input bytes.`;
    }
    checkedInputs.push({ path, sha256: digest });
    if (flag === '--requirements') newInputs.push({ path, sha256: digest });
  }
  const tie = newInputs.find(input => input.path !== config.path && input.sha256 === configHash);
  if (tie) {
    return `CURRENT_RIG_CONFIG_AMBIGUOUS: Re-recording would bind ${config.path} and ${String(tie.path)} with the same digest. Obtain distinct producer config and named input bindings before rebuilding.`;
  }
  return [...newInputs, ...checkedInputs];
}
