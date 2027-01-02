import { DISCARD_CANDIDATE_SUBMIT } from './candidate-submit.ts';
import { intakeItem, intakeWarnings, INTAKE_QUESTION } from './intake.ts';
import { readFileSync } from 'node:fs';
import { isObject, type Item } from './check-context.ts';
import { collectItems, loadCollection } from './check-interview.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { ChoiceError, choiceAdoption } from './choices.ts';
import type { Json, JsonObject } from './templates.ts';

export const CHOICE_HELP = `interview-options <question> [<dir>] --file <retained project-relative JSON>
interview-options --adopt [<dir>]
interview-answer <source-question> [<dir>] --close-comment --job <jobId> --act <actId> --order <n>
  --by agent --reason-file <file> [--resolved-by-answer <question>]
interview-answer <question> [<dir>] --set <path> --sha256 <shown sha> --by <human>
  [--pick <ask>=<option>...] [--other <ask>=<file> --other-fragment <ask>=<JSON file>]...
  [--owner-chat <words file> --said-at <ISO date> --relayed-by <who>]
  [--job <id> --publication <id> for an owner-chat pick citing a Review publication]
  [--note-file <file>] [--source <location>] [--why-file <file> for a member override]
  [${DISCARD_CANDIDATE_SUBMIT} <reason>]
interview-decision <question> [<dir>] --by <agent> --reasoning-file <file>
  --fragment <ask>=<JSON file>...
interview-decision <question> [<dir>] --by agent --reasoning-file <file>
  --value-file <JSON file> --plan-quote-file <file>   (a value code reads, under a step plan)
Retain the shown set first. Each ask is picked explicitly; no recommended option is preselected.
If the owner hands back post_composition, relay their words and pass the set's auto option id with --pick (for example, post_composition=auto) to select the recommended option.
Write ask prompts, option labels and effects, and recommendation reasons in the owner's declared language.
For current direction, register post_composition with each option's camera and take length determined by its compose input.
To ask an answered question again, retain and register a new set id/path with
interview-options <question> --file <path>, then relay the owner's answer with
interview-answer <question> --set <id> --sha256 <hash> --pick <option> --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator>; history is kept.
--adopt: split-order projects adopt all choices; legacy-order projects may adopt
post choices at post-interview only. For full adoption, first adopt the split
stage order with a fresh parts/rigging interview (docs/INTERVIEW.md).`;
export function usage(why: string): never { refuse('INTERVIEW_OPTIONS_USAGE', `interview: ${why}; ${CHOICE_HELP}`, USAGE_EXIT); }
export interface Args { positional: string[]; one: Record<string,string>; many: Record<string,Map<string,string>>; adopt: boolean; }
export function parse(args: string[], allowed: string[], repeat: string[] = []): Args {
  const parsed: Args = { positional: [], one: {}, many: {}, adopt: false };
  for (let i=0;i<args.length;i++) {
    const arg = args[i] as string;
    if (arg === '--adopt' && allowed.includes(arg)) { if (parsed.adopt) usage('duplicate --adopt'); parsed.adopt = true; }
    else if (repeat.includes(arg) || allowed.includes(arg)) {
      const v = args[++i]; if (v === undefined || v.startsWith('--')) usage(`${arg} needs a value`);
      if (repeat.includes(arg)) {
        const eq = v.indexOf('='); if (eq < 1 || eq === v.length-1) usage(`${arg} needs ask=value`);
        const key = v.slice(0,eq); const values = parsed.many[arg] ?? new Map<string,string>();
        if (values.has(key)) usage(`${arg}: duplicate ask ${key}`);
        values.set(key,v.slice(eq+1)); parsed.many[arg] = values;
      } else { if (parsed.one[arg] !== undefined) usage(`duplicate ${arg}`); parsed.one[arg] = v; }
    } else if (arg.startsWith('-')) usage(`unknown flag ${arg}`);
    else parsed.positional.push(arg);
  }
  return parsed;
}
export function itemAt(project: JsonObject, dir: string, question: string | undefined): Item {
  if (!question) usage('question required');
  if (question === INTAKE_QUESTION) {
    if (project.stage !== 'parts') usage('intake_suitability is offered only in parts after recording a preflight');
    if (intakeWarnings(dir,project).some(w => w.code === 'INTAKE_REPORT_INVALID')) refuse('INTAKE_REPORT_INVALID','intake.reports: restore bound producer bytes before drafting choices');
    const intake = intakeItem(project); if (!intake) usage('record a preflight with intake-report first'); return intake;
  }
  const found = collectItems(project, { collection: loadCollection(dir) }).find(i => i.id === question);
  if (!found) usage(`unknown question ${question}`);
  return found;
}
export function readText(file: string): string { try { return readFileSync(file,'utf8'); } catch { return usage(`cannot read ${file}`); } }
export function jsonFile(file: string): Json { try { return JSON.parse(readText(file)) as Json; } catch { return usage(`invalid JSON file ${file}`); } }
export function run(action: () => string): string {
  try { return action(); } catch (e) { if (e instanceof ChoiceError) refuse(e.code, `interview: ${e.message}; retain the shown set and explicitly record each ask`, ); throw e; }
}

export function checkNewAnswer(dir: string, project: JsonObject, item: Item): void {
  if (item.path === 'intake.choice.answer') {
    if (choiceAdoption(project, item) === null) refuse('INTERVIEW_CHOICE_REQUIRED', 'intake.choice: adopt choices before recording a new choice');
    return;
  }
  if (choiceAdoption(project, item) === null) refuse('INTERVIEW_CHOICE_REQUIRED', `${item.path}: adopt order@2 with interview-options --adopt before recording new choices`);
  if (isObject(item.raw) && item.raw.basis === 'inherited') {
    // This changes the local member record, never its resolved collection source.
    if (!loadCollection(dir)) refuse('INTERVIEW_CHOICE_INVALID', `${item.path}: collection source unavailable; restore it before recording a member-local choice`);
  }
}
