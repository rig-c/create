import { resolve } from 'node:path';
import { asArray, checkProject, PROJECT_SCHEMA } from './check.ts';
import { FEEDBACK_WITHDRAWALS_FIELD, parseFeedbackPair, readProject } from './feedback.ts';
import type { CommandResult } from './command-result.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { OWNER_CHAT_FLAGS, OWNER_CHAT_USAGE, readOwnerChat } from './owner-chat.ts';
import { prepareOwnerChatCommit } from './owner-chat-commit.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { writeRecord } from './record-input.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import type { JsonObject } from './templates.ts';

export const FEEDBACK_HELP = `feedback:
  rig-create feedback withdraw <N>:<K> [<dir>] ${OWNER_CHAT_USAGE} [--json]
    Relay the owner's chat withdrawal of an open direction verdict versions[v<N>].verdicts[<K>]
    on the current path without writing a replacement direction record.`;

const VALUE_FLAGS = ['--by', ...OWNER_CHAT_FLAGS, '--from-review', '--verbatim-file', '--source'] as const;

function usage(why: string): never {
  refuse(
    'FEEDBACK_WITHDRAW_USAGE',
    `project.json.${FEEDBACK_WITHDRAWALS_FIELD}: ${why}; usage: rig-create feedback withdraw <N>:<K> [<dir>] ${OWNER_CHAT_USAGE}`,
    USAGE_EXIT,
  );
}

export function feedbackCommand(args: string[], now: number): CommandResult {
  const [action, ...rest] = args;
  if (action === 'help' || args.includes('--help')) return { stdout: FEEDBACK_HELP, exit: 0 };
  if (action !== 'withdraw') usage('expected subcommand withdraw');

  const opts: Record<string, string> = {};
  const positional: string[] = [];
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === '--json') {
      if (json) usage('duplicate --json');
      json = true;
    } else if ((VALUE_FLAGS as readonly string[]).includes(arg)) {
      const value = rest[++i];
      if (value === undefined || value.startsWith('--') || opts[arg] !== undefined) {
        usage(`${arg} needs one value`);
      }
      opts[arg] = value;
    } else if (arg.startsWith('-')) {
      usage(`unsupported option ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length < 1 || positional.length > 2) {
    usage('expected <N>:<K> and at most one optional project directory');
  }
  const pair = parseFeedbackPair(positional[0]!);
  if (pair === null || pair.version < 1) {
    usage(`expected <N>:<K> with positive version N and zero-based verdict index K, got ${JSON.stringify(positional[0])}`);
  }

  const dir = resolve(positional[1] ?? process.cwd());
  const release = acquireBoundJobWrite(dir, { kind: 'record-only' }, true);
  try {
    const { file, project, bytes } = readProject(dir);
    if (project.schema !== PROJECT_SCHEMA) {
      refuse('SCHEMA_UNKNOWN', `project.json.schema: feedback withdraw reads ${PROJECT_SCHEMA}`);
    }
    const existing = project[FEEDBACK_WITHDRAWALS_FIELD];
    if (existing !== undefined && !Array.isArray(existing)) {
      refuse('FEEDBACK_WITHDRAWAL_INVALID', `${FEEDBACK_WITHDRAWALS_FIELD}: expected an array; restore project.json before withdrawing feedback`);
    }
    const index = Array.isArray(existing) ? existing.length : 0;
    const entryPath = `${FEEDBACK_WITHDRAWALS_FIELD}[${index}]`;
    const chat = readOwnerChat(opts, opts['--by'] ?? '', now, entryPath, true)!;
    const row: JsonObject = {
      version: pair.version,
      verdict: pair.verdict,
      ...chat,
    };
    const candidate: JsonObject = {
      ...structuredClone(project),
      [FEEDBACK_WITHDRAWALS_FIELD]: [...asArray(existing), row],
    };

    const before = checkProject(dir, project, { now });
    const after = checkProject(dir, candidate, { now });
    const journalProblem = after.refusals.find(
      finding => finding.path === FEEDBACK_WITHDRAWALS_FIELD || finding.path.startsWith(`${FEEDBACK_WITHDRAWALS_FIELD}[`),
    );
    if (journalProblem) refuse(journalProblem.code, journalProblem.message);
    const [fresh, ...more] = newFindings(baselineOf(before), after.refusals);
    if (fresh) {
      refuse(fresh.code, [fresh.message, ...more.map(f => `${f.code}: ${f.message}`)].join('\n  '));
    }

    assertCleanProjectStep(dir, ['project.json']);
    const ownerInput = prepareOwnerChatCommit(dir, opts['--owner-chat'], chat);
    if (ownerInput) assertCleanProjectStep(dir, [ownerInput.path], true);
    writeRecord(file, bytes, candidate, 'rig-create-feedback-withdraw', 'FEEDBACK_WITHDRAW_SOURCE_CHANGED');
    commitToolWrite(
      dir,
      'feedback withdraw',
      ownerInput ? ['project.json', ownerInput.path] : ['project.json'],
      bytes,
      `feedback withdraw: v${pair.version} verdict ${pair.verdict}`,
    );
    const verdict = `versions[v${pair.version}].verdicts[${pair.verdict}]`;
    const payload = { withdrawal: entryPath, verdict, entry: row };
    return {
      stdout: json ? JSON.stringify(payload, null, 2) : `feedback withdraw: closed ${verdict} at ${entryPath}`,
      exit: 0,
    };
  } finally {
    release();
  }
}
