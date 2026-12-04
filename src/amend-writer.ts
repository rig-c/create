import { createHash, randomUUID } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFileSync, realpathSync } from './check-reads.ts';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { amendedAnswerId, amendmentLapsedSteps, collectAmendments } from './amend.ts';
import { asArray, checkProject, collectItems, collectSignoffs, loadCollection, type Finding } from './check.ts';
import { isCompactPlanStep } from './derived-plan.ts';
import { readProject } from './feedback.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { refuseNumberedWriter } from './numbered-retirement.ts';
import { OWNER_CHAT_FLAGS, readOwnerChat } from './owner-chat.ts';
import { prepareOwnerChatCommit } from './owner-chat-commit.ts';
import { toolSubject } from './history-subjects.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { readVerbatim } from './record-input.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import { staleSignoffAnswer } from './signoff-answers.ts';
import type { JsonObject } from './templates.ts';
import { eligibleBoundPaths } from './writer-commit-paths.ts';

export const AMEND_HELP = `amend:
  <stage> [<project dir>]  record a forward amendment, retaining project.stage
  --kind <kind>           part, config-field, motion-track or interview-answer
  --target <id>           artifact id, config pointer, track id, or answer id or path
  --change <file>         new input under the project, hashed by the writer (repeatable)
  --by <who>              human signer (agent is refused)
  --verbatim-file <file>  unchanged UTF-8 words, or - for stdin (default)
  --source <text>         optional origin, separate from verbatim
  --owner-chat <file> --said-at <ISO> --relayed-by <who>
                          relay the owner's exact words and their provenance
  --json                  print the amendment record
  The clock supplies at. Approval cutoffs start at the owning stage.
  Upstream steps keep their state. An interview-answer amendment resets only
  the steps that rest on that answer and keeps the other steps' checkpoints.
  A motion-track amendment at rigging resets motion and all post steps.
  Other rigging steps and their checkpoints stay in place.`;

export function amendCommand(args: string[], now: number): { stdout: string; exit: number; stderr?: string } {
  const opts: Record<string, string> = {};
  const positional: string[] = [];
  const files: string[] = [];
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '--json') json = true;
    else if (['--kind', '--target', '--change', '--by', '--verbatim-file', '--source', ...OWNER_CHAT_FLAGS].includes(arg)) {
      const value = args[++i];
      if (value === undefined || !value.trim() || (arg !== '--change' && arg in opts)) refuse('AMENDMENT_OPTION_INVALID', `amendments: ${arg} needs one non-empty value; see amend help`, USAGE_EXIT);
      if (arg === '--change') files.push(value);
      else opts[arg] = value;
    } else if (arg.startsWith('-')) refuse('UNKNOWN_OPTION', `amendments: unsupported ${arg}; see amend help`, USAGE_EXIT);
    else positional.push(arg);
  }
  if (opts['--kind'] === 'draft') {
    refuseNumberedWriter('amend --kind draft', {
      path: 'amendments.target',
      replacement: 'record current parts with rig-create record parts --from <producer out> --config <rig config> and relay any owner chat signoff on the recorded output',
    });
  }
  if (positional.length < 1 || positional.length > 2 || opts['--by'] === undefined || opts['--kind'] === undefined || opts['--target'] === undefined || files.length === 0) {
    refuse('AMENDMENT_OPTION_INVALID', 'amendments: supply an owning stage, --kind, --target, --change and --by; see amend help', USAGE_EXIT);
  }
  const dir = resolve(positional[1] ?? process.cwd());
  readProject(dir);
  const release = acquireBoundJobWrite(dir, undefined, true);
  const tmp = join(dirname(resolve(dir, 'project.json')), `.amend-${process.pid}-${randomUUID()}.tmp`);
  try {
    const { file, project, bytes: original } = readProject(dir);
    const before = structuredClone(project);
    const errors: Finding[] = [];
    collectAmendments(project, errors);
    if (errors[0] !== undefined) refuse(errors[0].code, errors[0].message);
    const entry: JsonObject = {
      target: { stage: positional[0] as string, kind: opts['--kind'], id: opts['--target'] },
      by: opts['--by'], at: new Date(now).toISOString(), verbatim: '', changes: [],
    };
    if (opts['--source'] !== undefined) entry.source = opts['--source'];
    if (opts['--kind'] === 'interview-answer'
      && !collectItems(project, { collection: loadCollection(dir, project) }).some(item => item.id === opts['--target'] || item.path === opts['--target'])) {
      refuse('AMENDMENT_TARGET_INVALID', `amendments.target: interview-answer ${opts['--target']} names no question of this interview; name the changed answer by its question id or answer path`);
    }
    const chat = readOwnerChat(opts, opts['--by'], now, 'amendments');
    if (chat) {
      const { owner_words, ...authority } = chat;
      Object.assign(entry, authority, { verbatim: owner_words });
    }
    // Check the entry before reading change files or legacy verbatim words.
    entry.changes = files.map(path => ({ path, sha256: '0'.repeat(64) }));
    const entryErrors: Finding[] = [];
    collectAmendments({ amendments: [entry] }, entryErrors);
    if (entryErrors[0] !== undefined) refuse(entryErrors[0].code, entryErrors[0].message);
    entry.changes = files.map(path => {
      try {
        const canonical = realpathSync(resolve(dir, path));
        const local = relative(realpathSync(dir), canonical).split(sep).join('/');
        if (isAbsolute(path) || local === '' || local === '..' || local.startsWith('../')) throw new Error('new inputs must stay under the project');
        return { path: local, sha256: createHash('sha256').update(readFileSync(canonical)).digest('hex') };
      } catch (error) {
        refuse('AMENDMENT_INPUT_UNREAD', `amendments.changes ${path}: ${error instanceof Error ? error.message : String(error)}; retain the new input under the project and amend again`);
      }
    });
    if (!chat) entry.verbatim = readVerbatim(opts['--verbatim-file'] ?? '-');
    project.amendments = [...asArray(project.amendments), entry];
    const target = entry.target as JsonObject;
    const lapsed = amendmentLapsedSteps(project, target);
    for (const step of lapsed) {
      if (isCompactPlanStep(project, step)) delete step.status;
      else step.status = 'pending';
    }
    const asRead = checkProject(dir, before, { now });
    const fresh = newFindings(baselineOf(asRead), checkProject(dir, project, { now }).refusals);
    const staleSteps = new Set<string>();
    if (target.stage === 'post-interview' && target.kind === 'interview-answer') {
      const answerId = amendedAnswerId(target);
      const staleSignoffIndices = new Set(asRead.refusals.flatMap(finding => {
        const binding = staleSignoffAnswer(finding);
        return binding?.id === answerId ? [binding.index] : [];
      }));
      const approvals = collectSignoffs(before, []).filter(signoff => signoff.stage === target.stage
        && signoff.checkpoint === null && staleSignoffIndices.has(signoff.index));
      for (const step of lapsed) {
        const id = String(step.id);
        const path = `plan.steps[${id}]`;
        if (approvals.some(signoff => signoff.steps === null || signoff.steps.includes(id))) staleSteps.add(path);
      }
    }
    // Lapsing the stale approval exposes draft chronology. Keep that check refusal
    // until the step is replanned, but let the amendment that permits replanning through.
    const rejected = fresh.find(finding => finding.code !== 'PLAN_STEP_PREDATES_ANSWER' || !staleSteps.has(finding.path));
    if (rejected !== undefined) refuse(rejected.code, rejected.message);
    const assets = eligibleBoundPaths((entry.changes as { path: string }[]).map(change => change.path));
    const ownerInput = prepareOwnerChatCommit(dir, opts['--owner-chat'], chat);
    if (ownerInput) assets.push(ownerInput.path);
    assertCleanProjectStep(dir, ['project.json']);
    assertCleanProjectStep(dir, assets, true);
    writeFileSync(tmp, `${JSON.stringify(project, null, 2)}\n`, { flag: 'wx' });
    renameSync(tmp, file);
    const subject = toolSubject('amend', `${String(positional[0])} ${String(opts['--kind'])} ${String(opts['--target'])}`,
      chat ? ' (relayed)' : '');
    commitToolWrite(dir, 'amend', ['project.json', ...assets], original, subject);
    return {
      stdout: json ? JSON.stringify(entry, null, 2) : `amend: ${String(positional[0])} ${String(opts['--target'])} by ${String(entry.by)} at ${String(entry.at)}; stage retained`,
      exit: 0,
    };
  } finally {
    rmSync(tmp, { force: true });
    release();
  }
}
