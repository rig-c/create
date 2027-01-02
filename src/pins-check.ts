/**
 * Collection pins (docs/COLLECTIONS.md § Pins) and `collection --check`.
 */
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { COLLECTION_SCHEMA, type Finding } from './check.ts';
import { collectionAnswerCommand } from './collection-answer.ts';
import { COLLECTION_STAGE_VALUES, LEGACY_COLLECTION_STAGE_VALUES, canonicalCollectionStage } from './collection.ts';
import { isCurrentProject } from './current.ts';
import type { CommandResult } from './interview.ts';
import { refuseNumberedWriter } from './numbered-retirement.ts';
import { type CollectionReport, asArray, asString, readMembers } from './pins-check-members.ts';
import { pinCollection } from './pins-check-writer.ts';
import { checkCollectionRecord, isCurrentPathCollection, readCollectionMemberProjects } from './pins-collection-record.ts';
import { checkPins } from './pins-compare.ts';
import { currentPinMembers, readCollectionJson, readPins, shownCollectionVersion } from './pins-stored.ts';
import { USAGE_EXIT, refuse } from './refusal.ts';

export { type PinFile, type PinRig, type Pin, type CollectionReport, sha256File, outputRole, latestRigVersion } from './pins-check-members.ts';
export { type PinResult, buildPins, pinCollection } from './pins-check-writer.ts';
export { collectionDirOf } from './collection-binding-reader.ts';
export { isCurrentPathCollection, readCollectionMemberProjects, checkCollectionRecord };

export function checkCollection(dirArg: string): CollectionReport {
  return inspectCollection(dirArg).report;
}

/** The same collection read used by both check and next. */
export function inspectCollection(dirArg: string): { report: CollectionReport; hasCurrentMembers: boolean } {
  const dir = resolve(dirArg);
  const refusals: Finding[] = [];
  const warnings: Finding[] = [];
  const fail = () => ({ hasCurrentMembers: false, report: { kind: 'collection' as const, ok: false, collection_dir: dir, stage: null, effective_stage: null, members: [], pins_checked: null, refusals, warnings } });
  const file = join(dir, 'collection.json');
  if (!existsSync(file)) {
    refusals.push({ code: 'COLLECTION_JSON_MISSING', path: file, message: `${file} does not exist; run in a collection folder or name one` });
    return fail();
  }
  const read = readCollectionJson(file);
  if (!read.ok) {
    refusals.push({ code: 'COLLECTION_JSON_INVALID', path: file, message: `${file}: ${read.error}` });
    return fail();
  }
  const collection = read.value;
  if (collection.schema !== COLLECTION_SCHEMA) {
    refusals.push({ code: 'SCHEMA_UNKNOWN', path: 'schema', message: `schema is ${JSON.stringify(collection.schema ?? null)}; this check reads ${COLLECTION_SCHEMA}` });
    return fail();
  }
  const rawStage = asString(collection.stage);
  const stage = rawStage === null ? null : canonicalCollectionStage(rawStage);
  if (rawStage === null || stage === null) {
    refusals.push({ code: 'STAGE_UNKNOWN', path: 'stage', message: `stage is ${JSON.stringify(collection.stage ?? null)}; the collection stages are ${COLLECTION_STAGE_VALUES.join(', ')}` });
    return fail();
  }
  const recordValues = asArray(collection.stage_values);
  if (!isDeepStrictEqual(recordValues, COLLECTION_STAGE_VALUES) && !isDeepStrictEqual(recordValues, LEGACY_COLLECTION_STAGE_VALUES)) {
    warnings.push({ code: 'STAGE_VALUES_STALE', path: 'stage_values', message: `stage_values is ${JSON.stringify(recordValues)}; the collection order is [${COLLECTION_STAGE_VALUES.join(', ')}]; no collection writer rewrites this list, and the warning blocks nothing` });
  }
  const pinRefusals: Finding[] = [];
  const shown = shownCollectionVersion(collection, pinRefusals);
  const memberRefusals: Finding[] = [];
  const currentMembers = currentPinMembers(shown);
  const pins = shown === undefined ? [] : readPins(shown.pins, shown.n as number, currentMembers, pinRefusals);
  const members = readMembers(dir, collection, memberRefusals, currentMembers);
  const effective = checkCollectionRecord(collection, rawStage, refusals, warnings, members.map(m => m.project));
  refusals.push(...memberRefusals);
  for (const m of members) {
    if (m.why !== null) refusals.push({ code: 'MEMBER_PROJECT_MISSING', path: m.path, message: `${m.path}: ${m.why}` });
  }
  const membersDir = join(dir, 'members');
  if (lstatSync(membersDir, { throwIfNoEntry: false })?.isDirectory()) {
    const entries = readdirSync(membersDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isDirectory() && !members.some((m) => basename(m.dir) === entry.name)) {
        warnings.push({ code: 'MEMBER_UNREGISTERED', path: `members/${entry.name}`, message: `members/${entry.name}/ is not in collection.json members[]; register it (rig-create init --member makes and registers a member)` });
      }
    }
  }
  refusals.push(...pinRefusals);
  if (shown !== undefined) checkPins(dir, shown, pins, members, refusals, warnings);
  return {
    hasCurrentMembers: members.some(m => m.project !== null && isCurrentProject(m.project)),
    report: { kind: 'collection', ok: refusals.length === 0, collection_dir: dir, stage, effective_stage: effective, members: members.map(m => m.name), pins_checked: shown === undefined ? null : shown.n as number, refusals, warnings },
  };
}

export function formatCollectionReport(report: CollectionReport): string {
  const lines = [`collection --check: ${report.collection_dir}`];
  if (report.stage !== null) lines.push(`  stage ${report.stage}${report.effective_stage !== report.stage ? ` (checked as ${report.effective_stage})` : ''}`);
  lines.push(`  members (${report.members.length}): ${report.members.join(', ') || 'none'}`);
  lines.push(report.pins_checked === null ? '  pins: no collection version has outputs yet; nothing to check against' : `  pins: checked against collection v${report.pins_checked} (the latest version with outputs)`);
  for (const r of report.refusals) lines.push(`  REFUSED ${r.code}: ${r.message}`);
  for (const w of report.warnings) lines.push(`  warning ${w.code}: ${w.message}`);
  const n = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;
  lines.push(report.ok ? `clean: ${n(report.warnings.length, 'warning')}` : `not clear: ${n(report.refusals.length, 'refusal')}, ${n(report.warnings.length, 'warning')}`);
  return lines.join('\n');
}

export const COLLECTION_HELP = `collection:
  answer <question> [<dir>] --by <who>
    (--value-file <answer JSON file> | --defer-until <stage> --reason-file <file>)
                   record a collection-scope answer or defer it until a later lifecycle stage;
                   retain the prior answer in history when present, without changing other fields
  pin [<dir>] [--changed <sentence>]
                   pin each committed current rig (or latest numbered rig) and hash the collection's outputs/v<N>/
  --check [<dir>] [--json]
                   verify the member pins of the latest collection version with outputs and check the collection
                   record (stage, sign-offs, answers, members[]) (docs/CHECKS.md)`;

export function collectionCommand(args: string[], now: number): CommandResult {
  const [first, ...rest] = args;
  if (first === 'answer') return collectionAnswerCommand(rest, now);
  if (first === 'pin') {
    if (rest.some(arg => arg === '--member' || arg.startsWith('--member='))) {
      refuseNumberedWriter('collection pin --member', {
        path: 'collection.json.versions',
        replacement: 'commit each member\'s current rig with rig-create record rig and run rig-create collection pin [<dir>]',
      });
    }
    let changed: string | null = null;
    const positional: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i] as string;
      if (arg === '--changed') {
        const value = rest[++i];
        if (value === undefined) refuse('COLLECTION_USAGE', '--changed takes a sentence', USAGE_EXIT);
        changed = value;
      } else if (arg.startsWith('-')) refuse('UNKNOWN_OPTION', `collection pin does not take ${arg}`, USAGE_EXIT);
      else positional.push(arg);
    }
    if (positional.length > 1) refuse('COLLECTION_USAGE', `collection pin takes one folder, got ${positional.join(' ')}`, USAGE_EXIT);
    const { result, refusals, dir } = pinCollection(positional[0] ?? process.cwd(), changed, new Date(now));
    if (result === null) {
      const lines = [`collection pin: ${dir}`, ...refusals.map((r) => `  REFUSED ${r.code}: ${r.message}`), `not pinned: ${refusals.length} refusal${refusals.length === 1 ? '' : 's'}`];
      return { stdout: lines.join('\n'), exit: 1 };
    }
    const lines = [
      `collection pin: ${dir}`,
      `  collection v${result.version}: ${result.pins.map(p => 'kind' in p ? `${p.member} current.rig @ ${p.record.commit}` : `${p.member} v${p.version}`).join(', ')}`,
      `  outputs/v${result.version}/: ${result.outputs.length} file${result.outputs.length === 1 ? '' : 's'} hashed`,
      ...(result.outputs.length === 0 ? [`  no outputs/v${result.version}/ yet: this version is not checked until it has outputs (make the output, then pin)`] : []),
      'collection.json is written, not committed.',
    ];
    return { stdout: lines.join('\n'), exit: 0 };
  }
  let check = false;
  let json = false;
  const positional: string[] = [];
  for (const arg of args) {
    if (arg === '--check') check = true;
    else if (arg === '--json') json = true;
    else if (arg.startsWith('-')) refuse('UNKNOWN_OPTION', `collection does not take ${arg}`, USAGE_EXIT);
    else positional.push(arg);
  }
  if (!check) refuse('COLLECTION_USAGE', 'collection needs pin or --check: rig-create collection pin [<dir>] | rig-create collection --check [<dir>]', USAGE_EXIT);
  if (positional.length > 1) refuse('COLLECTION_USAGE', `collection --check takes one folder, got ${positional.join(' ')}`, USAGE_EXIT);
  const report = checkCollection(positional[0] ?? process.cwd());
  return { stdout: json ? JSON.stringify(report, null, 2) : formatCollectionReport(report), exit: report.ok ? 0 : 1 };
}
