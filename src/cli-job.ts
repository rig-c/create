import { join } from 'node:path';
import { commandExitCode } from './git-spawn.ts';
import { jobRuntimeCommand } from './job-writer.ts';
import { OWNER_CHAT_FLAGS } from './owner-chat.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';

function parseJobArgs(action: string, args: string[]) {
  const positional: string[] = [];
  const options: Record<string, string> = {};
  const questions: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (action === 'open' && arg === '--question') {
      const value = args[++index];
      if (!value || value.startsWith('-')) refuse('JOB_BINDING_INVALID', 'project.json: job open requires a value for each --question', USAGE_EXIT);
      questions.push(value);
      options[arg] = value;
    } else if (action === 'open' && ['--reviewer', '--role', '--draft', '--rig', '--current'].includes(arg)) {
      const value = args[++index];
      if (!value || value.startsWith('-') || options[arg]) refuse('JOB_BINDING_INVALID', 'project.json: job open requires one value for each reviewer option', USAGE_EXIT);
      options[arg] = value;
    } else if (action === 'open' && (arg === '--plan' || arg.startsWith('--plan='))) {
      refuse('JOB_BINDING_INVALID', 'project.json.plan: job open --plan was removed; read the plan in project.json and share it in chat', USAGE_EXIT);
    } else if (action === 'open' && arg === '--questions' && !options[arg]) options[arg] = 'true';
    else if (action === 'close' && arg === '--retire-refused' && !options[arg]) options[arg] = 'true';
    else if ((action === 'close' || action === 'withdraw-act') && ['--by', ...OWNER_CHAT_FLAGS].includes(arg) && options[arg] === undefined) {
      const value = args[++index];
      if (!value || value.startsWith('-') || !value.trim()) refuse('JOB_BINDING_INVALID', `project.json.review_acts: ${arg} requires a value; see job ${action} help`, USAGE_EXIT);
      options[arg] = value;
    }
    else if (action === 'close' && arg === '--discard-acts' && options[arg] === undefined) {
      const next = args[index + 1];
      if (next !== undefined && !next.startsWith('-')) {
        if (!next.trim()) refuse('JOB_BINDING_INVALID', 'project.json: job close --discard-acts requires a non-empty reason', USAGE_EXIT);
        options[arg] = next;
        index++;
      } else {
        options[arg] = '';
      }
    } else if (action === 'close' && arg === '--reason' && options[arg] === undefined) {
      const value = args[++index];
      if (!value || value.startsWith('-') || !value.trim()) refuse('JOB_BINDING_INVALID', 'project.json: job close --discard-acts requires a non-empty reason', USAGE_EXIT);
      options[arg] = value;
    }
    else if (action === 'acts' && ['--json', '--omit-images', '--include-images', '--wait'].includes(arg) && !options[arg]) options[arg] = 'true';
    else if (action === 'acts' && arg === '--timeout-ms' && options[arg] === undefined) {
      const value = args[++index] ?? '';
      if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 600_000) {
        refuse('JOB_BINDING_INVALID', 'project.json: job acts --timeout-ms requires an integer from 1 to 600000', USAGE_EXIT);
      }
      options[arg] = value;
    }
    else if (arg.startsWith('-')) refuse('JOB_BINDING_INVALID', 'project.json: unsupported job option; see help', USAGE_EXIT);
    else positional.push(arg);
  }
  return { positional, options, questions };
}

function jobInput(action: string, args: string[], now: number) {
  const { positional, options, questions } = parseJobArgs(action, args);
  if (options['--timeout-ms'] !== undefined && !options['--wait']) {
    refuse('JOB_BINDING_INVALID', 'project.json: --timeout-ms requires job acts --wait', USAGE_EXIT);
  }
  if (options['--include-images'] && !options['--json']) {
    refuse('JOB_BINDING_INVALID', 'project.json: --include-images requires job acts --json', USAGE_EXIT);
  }
  if (options['--omit-images'] && !options['--json']) {
    refuse('JOB_BINDING_INVALID', 'project.json: --omit-images requires job acts --json', USAGE_EXIT);
  }
  const timeoutMs = options['--wait'] ? Number(options['--timeout-ms'] ?? '600000') : undefined;
  if (action === 'withdraw-act') {
    if (positional.length === 0 || positional.length > 2 || !positional[0]!.trim()) {
      refuse('JOB_BINDING_INVALID', 'project.json.review_acts: job withdraw-act needs <actId>, one optional project directory and --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>', USAGE_EXIT);
    }
    if (!options['--by'] || OWNER_CHAT_FLAGS.some(flag => !options[flag])) {
      refuse('OWNER_CHAT_INVALID', 'project.json.review_acts: job withdraw-act requires --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>', USAGE_EXIT);
    }
  }
  if (options['--reason'] !== undefined) {
    if (options['--discard-acts'] !== '') refuse('JOB_BINDING_INVALID', 'project.json: --reason goes with job close --discard-acts', USAGE_EXIT);
    options['--discard-acts'] = options['--reason'];
  }
  if (options['--discard-acts'] === '' && !OWNER_CHAT_FLAGS.some(flag => options[flag] !== undefined)) {
    refuse('JOB_BINDING_INVALID', 'project.json.review_acts: job close --discard-acts requires a reason or relayed owner words', USAGE_EXIT);
  }
  if (action !== 'withdraw-act' && options['--discard-acts'] === undefined && ['--by', ...OWNER_CHAT_FLAGS].some(flag => options[flag] !== undefined)) {
    refuse('JOB_BINDING_INVALID', 'project.json.review_acts: discard attribution flags require job close --discard-acts', USAGE_EXIT);
  }
  if ((action !== 'withdraw-act' && positional.length > 1) || action === 'open' && (!options['--reviewer'] || !['owner', 'delegate'].includes(options['--role'] ?? ''))) {
    refuse('JOB_BINDING_INVALID', 'project.json: job open needs --reviewer <id> --role owner|delegate and one optional directory', USAGE_EXIT);
  }
  if (['--draft', '--rig', '--current', '--question', '--questions'].filter(flag => options[flag] !== undefined).length > 1) {
    refuse('JOB_BINDING_INVALID', 'project.json: job open takes one of --draft, --rig, --current, --question or --questions; choose one recorded result', USAGE_EXIT);
  }
  if (options['--current'] !== undefined && !['parts', 'rig', 'direction'].includes(options['--current'])) {
    refuse('JOB_BINDING_INVALID', 'project.json: job open --current expects parts, rig or direction', USAGE_EXIT);
  }
  const rootArg = action === 'withdraw-act' ? (positional[1] ?? process.cwd()) : (positional[0] ?? process.cwd());
  const question = options['--questions'] ? true : questions.length > 1 ? questions : questions[0];
  return {
    root: rootArg,
    actId: action === 'withdraw-act' ? positional[0] : undefined,
    reviewer: options['--reviewer'],
    role: options['--role'],
    draft: options['--draft'],
    rig: options['--rig'],
    current: options['--current'],
    question,
    json: options['--json'] === 'true',
    omitImages: options['--omit-images'] === 'true',
    timeoutMs,
    retireRefused: options['--retire-refused'] === 'true',
    discardActs: action === 'withdraw-act' || options['--discard-acts'] !== undefined ? options : undefined,
    now,
  };
}

/** Forward signals to foreground hosts and waiters. Other job actions return the child status synchronously. */
export function jobCommand(action: string, args: string[], now: number): number {
  const input = jobInput(action, args, now);
  const stdin = Buffer.from(JSON.stringify(input));
  const runtime = join(import.meta.dir, 'job-runtime.ts');
  if (action === 'open' || input.timeoutMs !== undefined) {
    const child = Bun.spawn(jobRuntimeCommand(action, runtime), {
      stdin, stdout: 'inherit', stderr: 'inherit',
    });
    const forward = (signal: 'SIGINT' | 'SIGTERM') => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    };
    const onSigint = () => forward('SIGINT');
    const onSigterm = () => forward('SIGTERM');
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);
    void child.exited.then(code => {
      process.off('SIGINT', onSigint);
      process.off('SIGTERM', onSigterm);
      process.exitCode = code;
    });
    return 0;
  }
  const child = Bun.spawnSync(jobRuntimeCommand(action, runtime), {
    stdin, stdout: 'inherit', stderr: 'inherit',
  });
  return commandExitCode(child);
}
