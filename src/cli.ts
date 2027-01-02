#!/usr/bin/env bun
import { BOUND_WRITE_HELP, HELP, JOB_HELP } from './cli-help.ts';
import { jobCommand } from './cli-job.ts';
import { CLI_COMMAND_NAMES, COMMANDS, JOB_SUBCOMMANDS, RETIRED_NUMBERED_COMMANDS } from './cli-registry.ts';
import { takePendingNotices, takePublishedLines } from './job-writer.ts';
import { refuseNumberedWriter } from './numbered-retirement.ts';
import { runningCreateVersion } from './pins.ts';
import { Refusal, formatRefusal, refuse, USAGE_EXIT } from './refusal.ts';

export { BOUND_WRITE_HELP, CLI_COMMAND_NAMES, JOB_SUBCOMMANDS, RETIRED_NUMBERED_COMMANDS };

/**
 * Run one command at `now` (ms since the epoch). The process entry below is the
 * only place create reads the wall clock; tests and scripts pass a fixed instant
 * (docs/CLOCK.md "The clock").
 */
export function main(argv: string[], now: number): number {
  const [first, ...rest] = argv;
  try {
    const command = first !== undefined && Object.hasOwn(COMMANDS, first) ? COMMANDS[first] : undefined;
    const help = first === 'job' ? JOB_HELP : command?.help;
    if (help !== undefined && (rest.includes('--help') || rest.includes('-h'))) {
      process.stdout.write(`${help}\n`);
      return 0;
    }
    if (first === 'job') {
      const [action, ...args] = rest;
      if (!JOB_SUBCOMMANDS.includes(action as typeof JOB_SUBCOMMANDS[number])) refuse('JOB_BINDING_INVALID', 'project.json: use job open|acts|reconcile|withdraw-act|close', USAGE_EXIT);
      return jobCommand(action, args, now);
    }
    if (first === undefined || first === '--help' || first === '-h' || first === 'help') {
      process.stdout.write(HELP);
      return 0;
    }
    if (first === '--version' || first === '-v') {
      process.stdout.write(`${runningCreateVersion()}\n`);
      return 0;
    }
    if (command === undefined) {
      if (Object.hasOwn(RETIRED_NUMBERED_COMMANDS, first)) {
        refuseNumberedWriter(first, RETIRED_NUMBERED_COMMANDS[first]);
      }
      const label = first === '' || /[\s\x00-\x1f\x7f]/u.test(first) ? JSON.stringify(first) : first;
      refuse('UNKNOWN_COMMAND', `no command named ${label} (see rig-create --help)`, USAGE_EXIT);
    }
    takePublishedLines();
    takePendingNotices();
    const result = command.run(rest, now);
    if (typeof result === 'number') return result;
    const jobLines = takePublishedLines();
    const text = typeof result === 'string' ? result : result.stdout;
    const output = !rest.includes('--json') && jobLines.length ? `${text}\n${jobLines.join('\n')}` : text;
    if (output || first !== 'history') process.stdout.write(`${output}\n`);
    if (typeof result !== 'string' && result.stderr) process.stderr.write(`${result.stderr}\n`);
    // A committed record whose publication is pending is a success with a named WARN (create#844).
    const pending = takePendingNotices();
    if (pending.length) process.stderr.write(`${pending.join('\n')}\n`);
    return typeof result === 'string' ? 0 : result.exit;
  } catch (error) {
    const jobLines = takePublishedLines();
    const pending = takePendingNotices();
    if (error instanceof Refusal) {
      if (!rest.includes('--json') && jobLines.length) process.stdout.write(`${jobLines.join('\n')}\n`);
      if (pending.length) process.stderr.write(`${pending.join('\n')}\n`);
      process.stderr.write(`${formatRefusal(error)}\n`);
      return error.exitCode;
    }
    if (jobLines.length) process.stderr.write(`${jobLines.join('\n')}\n`);
    if (pending.length) process.stderr.write(`${pending.join('\n')}\n`);
    throw error;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2), Date.now());
}
