import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isObject } from '../src/check.ts';
import { FROZEN_RUN_SPECS, validateRunRecord } from '../src/run-record.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { lockedPackage, type ToolchainKind } from '../src/toolchain-lock.ts';
import { sha } from './numbered-io.ts';
import { getJsonPointer } from './numbered-rig-inputs.ts';

export function createRigEvidence(dir: string, evidence: string) {
  const evidenceFiles: JsonObject[] = [];
  const retain = (targetRel: string, bytes: Buffer, inInventory = true): JsonObject => {
    const full = join(dir, targetRel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, bytes);
    const digest = sha(bytes);
    if (inInventory && !evidenceFiles.some(e => e.path === targetRel)) {
      evidenceFiles.push({ path: targetRel, sha256: digest });
    }
    return { path: targetRel, sha256: digest, bytes: bytes.length };
  };
  return { dir, evidence, evidenceFiles, retain };
}

export type RigEvidence = ReturnType<typeof createRigEvidence>;

export function retainBuildEvidence(
  { dir, evidence, retain }: RigEvidence,
  options: Record<string, string>,
  runRecords: string[],
) {
  const lockAbs = resolve(dir, options['--toolchain-lock']!);
  const lockBytes = readFileSync(lockAbs);
  let lockRaw: Json;
  let strictJson = false;
  try { lockRaw = JSON.parse(lockBytes.toString('utf8')) as Json; strictJson = true; }
  catch { lockRaw = Bun.JSONC.parse(lockBytes.toString('utf8')) as Json; }
  const lockKind: ToolchainKind = strictJson && isObject(lockRaw) && lockRaw.lockfileVersion === 3 ? 'npm-lock-v3' : 'bun-lock';
  const builtWith: JsonObject = {
    '@rig-c/parts': String(lockedPackage(lockRaw as JsonObject, lockKind, '@rig-c/parts').version),
    '@rig-c/core': String(lockedPackage(lockRaw as JsonObject, lockKind, '@rig-c/core').version),
  };
  const lockTarget = `${evidence}/${lockKind === 'bun-lock' ? 'bun.lock' : 'package-lock.json'}`;
  const lockBinding = retain(lockTarget, lockBytes);

  const runs: JsonObject[] = [];
  for (let idx = 0; idx < runRecords.length; idx++) {
    const rrAbs = resolve(dir, runRecords[idx]!);
    const rrBytes = readFileSync(rrAbs);
    const { spec } = validateRunRecord(rrBytes, runRecords[idx]!);
    const slug = FROZEN_RUN_SPECS.includes(spec as typeof FROZEN_RUN_SPECS[number])
      ? spec.replace('/', '-')
      : `extra-run-${idx + 1}`;
    const binding = retain(`${evidence}/${slug}.json`, rrBytes);
    runs.push({ spec, source: binding });
  }

  const compileBytes = readFileSync(resolve(dir, options['--compile-report']!));
  const compileBinding = retain(`${evidence}/compile-report.json`, compileBytes);

  const atBytes = readFileSync(resolve(dir, options['--at-source']!));
  const atDoc = JSON.parse(atBytes.toString('utf8')) as Json;
  const at = String(getJsonPointer(atDoc, options['--at-pointer']!));
  const atBinding = retain(`${evidence}/at-source.json`, atBytes);
  return { lockKind, builtWith, lockBinding, runs, compileBinding, at, atBinding };
}
