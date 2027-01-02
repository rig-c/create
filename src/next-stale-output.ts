// Output locations, record commands and path handling shared by the recovery moves.

import { posix } from 'node:path';
import { isObject, type Finding } from './check-context.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { adoptedRigInventoryProblem, outputRoot, type CurrentKind } from './current.ts';
import type { NextMove } from './next-report.ts';
import type { JsonObject } from './templates.ts';

export type ShellWord = (value: string) => string;

const CURRENT_OUTPUT_PREPARATION: Record<CurrentKind, string> = {
  parts: 'assemble and check the parts with the producer config',
  rig: 'build and check the rig with the producer config',
  motion: 'render the motion from the recorded rig',
  direction: 'write the current scene and direction specs, run rig-create scene stage-compose for the Parts scene, then run rig-parts compose',
};

export const DEFAULT_RIG_CONFIG = 'specs/rig/config.json';
export const RIG_ROOT = outputRoot('rig');
export const RIG_STAGE = `${RIG_ROOT}.next`;
export const PARTS_ROOT = outputRoot('parts');
export const PARTS_STAGE = `${PARTS_ROOT}.next`;
export const RIG_PARTS = `${PARTS_ROOT}/rig`;
export const CHECK_RUN = 'check/check-run.json';

export function currentOutputMove(dir: string, kind: CurrentKind, quote: ShellWord, config = DEFAULT_RIG_CONFIG): NextMove {
  const field = `current.${kind}`;
  const from = `${outputRoot(kind)}.next`;
  const source = kind === 'parts' || kind === 'rig' ? ` --config ${quote(config)}`
    : kind === 'direction' ? ` --direction ${CURRENT_DIRECTION_PATH}` : '';
  return { role: 'agent', field, awaits: field,
    command: `rig-create record ${kind} ${quote(dir)} --from ${from}${source}`,
    act: `Prepare ${from} before recording: ${CURRENT_OUTPUT_PREPARATION[kind]}.` };
}

export function adoptedOutputPath(kind: CurrentKind, node: JsonObject): string | undefined {
  const version = isObject(node.adopted) ? node.adopted.version : undefined;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return undefined;
  const subdir = { parts: 'out', rig: 'out', motion: 'idle', direction: 'compose' }[kind];
  return `outputs/v${version}/${subdir}`;
}

/** Verify the adopted rig's entire recorded product inventory, including its images and compiled build. */
export function adoptedRigInventoryMatches(dir: string, project: JsonObject, rig: JsonObject): boolean {
  return adoptedRigInventoryProblem(dir, project, rig) === undefined;
}

export function inDirectory(dir: string, step: string, quote: ShellWord): string {
  const cwd = quote(dir);
  return `(cd -P ${cwd} && test "$PWD" = ${cwd} && ${step})`;
}

export function within(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

/** Resolve a receipt-relative input from the producer output directory to a project path. */
export function receiptInputPath(receiptDir: string, value: string): string {
  const path = posix.join(receiptDir, value);
  if (posix.isAbsolute(value) || /[\\:\0]/.test(value) || posix.normalize(value) !== value
    || path === '.' || within(path, '..')) throw new Error(`unsafe receipt-relative path ${JSON.stringify(value)}`);
  return path;
}

export function staleOutputReason(kind: CurrentKind, finding: Finding): string {
  return finding.message.replace(`; rebuild it upstream-first and record it with rig-create record ${kind}`, '');
}

export function assemblePathArg(path: string): string {
  return path.startsWith('-') ? `./${path}` : path;
}
