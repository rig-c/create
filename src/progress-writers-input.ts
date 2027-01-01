import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { refuse, USAGE_EXIT } from './refusal.ts';

const ADVANCE_FLAGS = ['--source', '--parts-check', '--parts', '--retain-parts-check'];
const STATUS_FLAGS = ['--by', '--note-file'];
const RETIRED_ADVANCE_FLAGS = ['--by', '--verbatim-file'];

export function progressOptions(args: string[], command: 'advance' | 'step-status'): { positional: string[]; opts: Record<string, string>; json: boolean } {
  const positional: string[] = [];
  const opts: Record<string, string> = {};
  const flags = command === 'advance' ? ADVANCE_FLAGS : STATUS_FLAGS;
  const retired = command === 'advance' ? RETIRED_ADVANCE_FLAGS : [];
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--json') json = true;
    else if (retired.includes(arg)) {
      refuse('ADVANCE_WORDS_REMOVED', `advances: advance no longer takes ${arg}; the move records the live stage signoff it rests on, so record the person's approval with signoff --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator> and advance without words`, USAGE_EXIT);
    } else if (flags.includes(arg)) {
      const value = args[++i];
      if (arg in opts || value === undefined || value.trim() === '' || value === '--json' || flags.includes(value) || retired.includes(value)) {
        refuse('PROGRESS_OPTION_INVALID', `${command}: ${arg} needs one value; see help`, USAGE_EXIT);
      }
      opts[arg] = value;
    } else if (arg.startsWith('-')) refuse('UNKNOWN_OPTION', `${command}: unsupported ${arg}; see help`, USAGE_EXIT);
    else positional.push(arg);
  }
  if (command !== 'advance' && opts['--by'] === undefined) refuse('PROGRESS_OPTION_INVALID', `${command}: supply --by; see help`, USAGE_EXIT);
  return { positional, opts, json };
}

export function readStatusNote(notePath: string, step: string): { note: string; note_sha256: string } {
  try {
    const bytes = readFileSync(notePath);
    if (bytes.length === 0 || bytes.length > 1000) throw new Error('invalid size');
    // Keep a leading BOM too: the stored text and digest bind the original UTF-8 bytes.
    return { note: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
      note_sha256: createHash('sha256').update(bytes).digest('hex') };
  } catch {
    refuse('PROGRESS_OPTION_INVALID', `plan.steps[${step}].status_history: ${notePath}: supply a readable non-empty UTF-8 --note-file of at most 1,000 bytes`, USAGE_EXIT);
  }
}
