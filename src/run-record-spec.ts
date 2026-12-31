import { isAbsolute, posix, win32 } from 'node:path';
import type { Json } from './templates.ts';

export const RUN_RECORD_SINCE = '2026-11-08T00:00:00Z';
export const FROZEN_RUN_SPECS = ['rig-run/1', 'rigc-run/1'] as const;
export type FrozenRunSpec = (typeof FROZEN_RUN_SPECS)[number];
export const RUN_SPECS = ['rig-run/1', 'rig-run/2', 'rig-run/3', 'rigc-run/1', 'rigc-run/2'] as const;
export type RunSpec = (typeof RUN_SPECS)[number];
export const RIGC_INPUT_ROLES = ['rig', 'motion', 'manifest', 'cuts'] as const;
export const RIGC_REQUIRED_ROLES = ['rig', 'motion'] as const;
export const RIGC_RENDER_INPUT_ROLES = ['skeleton', 'atlas', 'model', 'environment', 'viewport', 'boundary'] as const;
export const RIGC_RENDER_REQUIRED_ROLES = ['skeleton'] as const;

export const isBuildWrapperRole = (role: string): boolean => /^(?:alt\[\d+\]\.)?(?:full|head)$/.test(role);

export const absolute = (path: string): boolean => isAbsolute(path) || win32.isAbsolute(path);
export const literal = (path: string): boolean => !!path && !absolute(path) && !path.includes('\\') && !path.includes(':') && path.split('/').every(p => p !== '' && p !== '.' && p !== '..');
export const relativeRunPath = (path: Json | undefined): path is string =>
  typeof path === 'string' && path.length > 0 && !absolute(path) && !path.startsWith('~') && !path.includes('\\') && !path.includes(':')
  && path.split('/').every(segment => segment !== '' && segment !== '.');
export const isRunRecordOutputName = (path: string): boolean => {
  const name = posix.basename(path);
  return name === 'run.json' || name.endsWith('-run.json');
};
export const hex64 = (value: Json | undefined): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export class RunRecordError extends Error {
  constructor(readonly code: string, readonly path: string, readonly why: string) {
    super(`${path}: ${why}; retain the unedited producer run.json and record current rig or motion outputs with rig-create record rig --from <dir> --config <file> or rig-create record motion --from <dir>`);
  }
}

export function fail(code: string, path: string, why: string): never {
  throw new RunRecordError(code, path, why);
}

export function isFrozenRunSpec(value: Json | undefined): value is FrozenRunSpec {
  return value === 'rig-run/1' || value === 'rigc-run/1';
}

export function isRunSpec(value: Json | undefined): value is RunSpec {
  return (RUN_SPECS as readonly unknown[]).includes(value);
}

/** Validate recorded argv, including the command token for Parts records. */
export function runArgvProblem(argv: Json | undefined, spec: 'rig-run/2' | 'rig-run/3' | 'rigc-run/2', command?: string): string | undefined {
  if (!Array.isArray(argv) || argv.length === 0) return 'argv must be a nonempty array of strings';
  for (const token of argv) {
    if (typeof token !== 'string') return 'argv entries must be strings';
    if (absolute(token)) return `argv token ${JSON.stringify(token)} must be relative to the output directory, not an absolute path`;
    if (token.startsWith('--') && token.includes('=')) {
      const value = token.slice(token.indexOf('=') + 1);
      if (absolute(value)) return `argv token ${JSON.stringify(token)} must carry a path relative to the output directory, not an absolute path`;
    }
  }
  if (spec === 'rig-run/3' && argv[0] !== 'build') return 'argv[0] must be "build"';
  if (spec === 'rig-run/2') {
    const first = argv[0];
    if (command !== undefined ? first !== command : (first !== 'check' && first !== 'build')) {
      return command !== undefined
        ? `argv[0] must equal command ${JSON.stringify(command)}`
        : 'argv[0] must be "check" or "build"';
    }
  }
  return undefined;
}
