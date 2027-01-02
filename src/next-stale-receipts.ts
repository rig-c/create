// Read inventory-bound runs and check the evidence for staged outputs.

import { join, posix } from 'node:path';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { asArray, isObject } from './check-context.ts';
import { literalFile } from './choices.ts';
import { isRunRecordFile, outputRoot, sha256, treeFiles, type CurrentKind } from './current.ts';
import type { NextMove } from './next-report.ts';
import { validateRunRecord } from './run-record.ts';
import type { Json, JsonObject } from './templates.ts';
import { type ShellWord, inDirectory } from './next-stale-output.ts';

export function boundRun(dir: string, kind: CurrentKind, node: JsonObject, binding: Json | undefined): { path: string; bytes: Buffer } {
  const root = `${outputRoot(kind)}/`;
  if (!isObject(binding) || typeof binding.path !== 'string' || !binding.path.startsWith(root) || !isRunRecordFile(binding.path)
    || !asArray(node.files).some(file => isObject(file) && file.path === binding.path && file.sha256 === binding.sha256)) {
    throw new Error('the run is not bound to the recorded output inventory');
  }
  const { path } = binding;
  let bytes: Buffer;
  try { bytes = readFileSync(literalFile(dir, path)); }
  catch { throw new Error(`${path} is missing or is not a literal file`); }
  if (sha256(bytes) !== binding.sha256) throw new Error(`${path} no longer matches its recorded sha256`);
  return { path, bytes };
}

export function recordConfig(dir: string, kind: CurrentKind, node: JsonObject): string | undefined {
  try {
    const { path, bytes } = boundRun(dir, kind, node, node.run);
    const { record } = validateRunRecord(bytes, path, { allowAssembleInputs: kind === 'parts' });
    if (!isObject(record.config)) return;
    const { path: config, sha256 } = record.config;
    const fromRun = posix.join(posix.dirname(path), String(config));
    const inputs = asArray(node.built_from).filter(isObject).filter(input => input.sha256 === sha256);
    // Old Parts receipts also used paths relative to the project working directory.
    const match = inputs.find(input => input.path === fromRun) ?? inputs.find(input => input.path === config);
    if (typeof match?.path === 'string') return match.path;
  } catch { /* The operator must name the config when its binding cannot be recovered. */ }
}

type RecoveryFile = { path: string; sha256: string; bytes: number };
export type RecoveryBinding = Pick<RecoveryFile, 'path' | 'sha256'>;

export function literalRecoveryTree(root: string, path: string): RecoveryFile[] {
  const absolute = join(root, path);
  if (!lstatSync(absolute).isDirectory() || realpathSync(absolute) !== absolute) {
    throw new Error(`${path} must be a literal directory`);
  }
  return treeFiles(root, path);
}

export function matchesRecoveryFile(root: string, path: string, digest: Json | undefined): boolean {
  try { return sha256(readFileSync(literalFile(root, path))) === digest; }
  catch { return false; }
}

export function requireRecoveryRun(root: string, from: string, files: RecoveryFile[], leaf: string,
  spec: 'rig-run/1' | 'rig-run/2' | 'rigc-run/2', otherEvidence: string[]): { record: JsonObject; receipt: RecoveryFile } {
  const at = `${from}/${leaf}`;
  const receipt = files.find(file => file.path === at);
  if (!receipt) throw new Error(`${at} is missing`);
  const bytes = readFileSync(literalFile(root, at));
  if (sha256(bytes) !== receipt.sha256) throw new Error(`${at} changed while reading staging`);
  const { record } = validateRunRecord(bytes, at, { specs: [spec], allowAssembleInputs: spec === 'rig-run/1' });
  const products = new Map((record.outputs as JsonObject[]).map(row =>
    [`${from}/${String(row.path)}`, row.sha256]));
  const staged = files.filter(file => file.path !== at && !otherEvidence.includes(file.path));
  if (products.size !== staged.length || staged.some(file => products.get(file.path) !== file.sha256)) {
    throw new Error(`${at}.outputs must bind every staged producer file by exact path and SHA-256`);
  }
  return { record, receipt };
}

export function withRecoveryHashes(root: string, move: NextMove, evidence: RecoveryBinding[], quote: ShellWord): NextMove {
  if (move.command === null) return move;
  // Recheck the exact evidence selected by next before creating or installing a stage.
  const bindings = new Map(evidence.map(file => [file.path, file.sha256]));
  const script = [
    'import { lstatSync, realpathSync } from "node:fs";',
    'import { resolve } from "node:path";',
    'for (let i = 1; i < process.argv.length; i += 2) {',
    'const path = process.argv[i];',
    'const literal = lstatSync(path).isFile() && realpathSync(path) === resolve(path);',
    'if (!literal || Bun.SHA256.hash(await Bun.file(path).arrayBuffer(), "hex") !== process.argv[i + 1]) {',
    'throw Error(path + " changed since next");',
    '}', '}',
  ].join(' ');
  const verify = ['bun', '-e', script, ...[...bindings].flatMap(([path, digest]) => [path, digest])].map(quote).join(' ');
  return { ...move, command: `${inDirectory(root, verify, quote)} && ${move.command}` };
}
