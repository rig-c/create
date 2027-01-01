/**
 * Collection pins (docs/COLLECTIONS.md § Pins) and `collection --check`.
 *
 * `collection pin` records the committed current rig or the latest numbered rig
 * of each member, plus the collection's `outputs/v<N>/` files.
 *
 * `collection --check` (also what `interview --check` runs on a collection)
 * verifies the pins of the latest collection version that has outputs. A
 * verified current pin can describe an earlier rig. It also checks the collection record: schema,
 * stage, sign-offs, the collection's own answers, and that every member in
 * `members[]` has a project record. It does not run each member's interview
 * check: run `interview --check` in the member.
 */
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { collectSignoffs, COLLECTION_SCHEMA, type Finding } from './check.ts';
import { canonicalCollectionStage, COLLECTION_STAGE_VALUES, LEGACY_COLLECTION_STAGE_VALUES } from './collection.ts';
import { hasNumberedOutputs, isCurrentProject } from './current.ts';
import type { CommandResult } from './interview.ts';
import { refuseNumberedWriter } from './numbered-retirement.ts';
import { ownerChatFinding } from './owner-chat.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { checkScratchBindings } from './scratch-bindings.ts';
import { collectionAnswerCommand } from './collection-answer.ts';
import { checkPausedStage, checkRecordPauses, isUnsignedCurrentPauseEntry } from './stage-progress.ts';
import { hasStageOrder, PAUSED_STAGE } from './stages.ts';
import type { JsonObject } from './templates.ts';
import { type NumberedPin, type CollectionReport, SHA256, isObject, asArray, asString, hashIfPresent, latestRigVersion, buildFiles, current, outputRole, type Member, readMembers, openCollectionGit, currentRig, currentPinProblem, unverifiedCurrentPin } from './pins-check-members.ts';
import { pinCollection } from './pins-check-writer.ts';
import { checkCollectionAnswers } from './pins-collection-answers.ts';
import { pinPathIsConfined } from './pins-file-path.ts';
import { currentPinMembers, readPins, readCollectionJson, shownCollectionVersion, type StoredPin } from './pins-stored.ts';

export { type PinFile, type PinRig, type Pin, type CollectionReport, sha256File, outputRole, latestRigVersion } from './pins-check-members.ts';
export { type PinResult, buildPins, pinCollection } from './pins-check-writer.ts';

export { collectionDirOf } from './collection-binding-reader.ts';

// ------------------------------------------------------------------ checking

/** Every way a member's current build differs from its pin, one refusal each, all naming the member. */
function comparePin(m: Member, project: JsonObject, pin: NumberedPin, cv: number, refusals: Finding[]): void {
  const stale = (message: string): void => {
    refusals.push({ code: 'PIN_STALE', path: m.path, message: `${m.path}: ${message}; collection v${cv}'s output is stale until a new collection version pins it` });
  };
  const rigs = asArray(project.versions).filter(isObject).filter(v => v.kind === undefined || v.kind === 'rig');
  const version = pin.selection === 'explicit' ? rigs.find(v => v.n === pin.version) ?? null : latestRigVersion(project);
  if (pin.version === null) {
    if (version !== null) {
      stale(`has rig version ${version.n as number}, which is not pinned (pin v${cv} predates the member's versions[])`);
      return;
    }
    for (const rig of pin.rigs) {
      for (const f of rig.files) {
        if (!pinPathIsConfined(m.dir, f.path)) {
          stale(`${f.role} path from pin v${cv} is not a regular path inside the member (${f.path}, variant ${rig.variant})`);
          continue;
        }
        const disk = hashIfPresent(m.dir, f.path);
        if (disk !== null && disk !== f.sha256) stale(`${f.role} sha256 differs from pin v${cv} (${f.path}, variant ${rig.variant})`);
      }
    }
    return;
  }
  if (version === null) {
    stale(pin.selection === 'explicit' ? `recorded rig version ${pin.version} no longer exists for explicit pin v${cv}` : `has no rig version; pin v${cv} names version ${pin.version}`);
    return;
  }
  const n = version.n as number;
  if (n !== pin.version) {
    stale(`rig version ${n} is not pinned; pin v${cv} names version ${pin.version}`);
    return;
  }
  if (rigs.filter(v => v.n === n).length > 1) {
    stale(`multiple rig versions share version ${n}`);
    return;
  }
  const sourcePaths = asArray(version.outputs).filter(isObject)
    .flatMap(output => outputRole(output) !== null && typeof output.path === 'string' ? [output.path] : []);
  const provenance = version.provenance;
  if (isObject(provenance) && isObject(provenance.config) && typeof provenance.config.path === 'string') sourcePaths.push(provenance.config.path);
  const unconfined = sourcePaths.find(path => !pinPathIsConfined(m.dir, path));
  if (unconfined !== undefined) {
    stale(`rig file ${unconfined} from version ${n} is not a regular path inside the member`);
    return;
  }
  const files = buildFiles(m.dir, version);
  const fileKey = (variant: string, role: string, path: string): string => JSON.stringify([variant, role, path]);
  const now = new Map<string, (typeof files)[number]>();
  for (const file of files) {
    const key = fileKey(file.variant, file.role, file.path);
    const earlier = now.get(key);
    if (earlier !== undefined && earlier.recorded !== file.recorded) {
      stale(`rig version ${n} lists conflicting hashes for ${file.role} ${file.path} (variant ${file.variant})`);
      return;
    }
    now.set(key, file);
  }
  const pinned = new Set<string>();
  for (const rig of pin.rigs) {
    for (const f of rig.files) {
      const key = fileKey(rig.variant, f.role, f.path);
      pinned.add(key);
      const build = now.get(key);
      if (build === undefined) {
        stale(`${f.role} ${f.path} (variant ${rig.variant}) is pinned in v${cv} but version ${n} no longer lists it`);
      } else if (current(build) !== f.sha256 || (pin.selection === 'explicit' && build.recorded !== null && build.recorded !== f.sha256)) {
        stale(`${f.role} sha256 differs from pin v${cv} (${f.path}, variant ${rig.variant}${build.on_disk !== null ? ', hashed on disk' : ''})`);
      }
    }
  }
  for (const f of files) {
    if (!pinned.has(fileKey(f.variant, f.role, f.path))) stale(`${f.role} ${f.path} (variant ${f.variant}) of version ${n} is not pinned in v${cv}`);
  }
}

function checkPins(dir: string, shown: JsonObject, pins: StoredPin[], members: Member[], refusals: Finding[], warnings: Finding[]): void {
  const cv = shown.n as number;
  const git = pins.some(({ pin }) => 'kind' in pin) ? openCollectionGit(dir) : undefined;
  for (const m of members) {
    const stored = pins.find(({ pin }) => pin.member === m.name);
    if (stored === undefined) {
      if (m.project === null) continue;
      refusals.push({ code: 'PIN_MISSING', path: m.path, message: `${m.path}: is a member but collection v${cv} has no pin for it; its output was not made from a pinned build of this member` });
      continue;
    }
    const { pin, index } = stored;
    if ('kind' in pin) {
      const path = `versions[n=${cv}].pins[${index}]`;
      const problem = currentPinProblem(m, pin, git);
      if (problem !== undefined) {
        refusals.push(unverifiedCurrentPin(path, m.name, problem));
        continue;
      }
      const live = asString(currentRig(m.project)?.files_sha256);
      const pinned = pin.rig.files_sha256;
      if (live !== pinned) {
        const comparison = live !== null && SHA256.test(live) ? `live rig ${live.slice(0, 12)}` : 'no live rig to compare';
        warnings.push({ code: 'PIN_MEMBER_EARLIER', path, message: `${path} (${m.name}): commit ${pin.record.commit} pins rig ${pinned.slice(0, 12)}, ${comparison}. Keep the pinned output, or make a new output and pin the live rig.` });
      }
    } else if (m.project !== null) {
      comparePin(m, m.project, pin, cv, refusals);
    }
  }
  for (const { pin: p } of pins) {
    if (!members.some((m) => m.name === p.member)) {
      refusals.push({ code: 'PIN_UNKNOWN_MEMBER', path: `members[${p.member}]`, message: `collection v${cv} pins '${p.member}', which is not in members[]` });
    }
  }
  for (const o of asArray(shown.outputs)) {
    if (!isObject(o)) continue;
    const path = asString(o.path);
    if (path === null) continue;
    const confined = pinPathIsConfined(dir, path);
    const disk = confined ? hashIfPresent(dir, path) : null;
    if (!confined || (disk !== null && disk !== asString(o.sha256))) {
      warnings.push({ code: 'OUTPUT_CHANGED', path: `versions[${cv}].outputs`, message: `${path} on disk does not hash to collection v${cv}'s record; an output is frozen when pinned` });
    }
  }
}

export function isCurrentPathCollection(collection: JsonObject, memberProjects: readonly (JsonObject | null)[] = []): boolean {
  const versions = asArray(collection.versions).filter(isObject);
  const latest = versions.at(-1);
  if (latest !== undefined && asArray(latest.pins).some(pin => isObject(pin) && pin.kind === 'current-rig')) return true;
  const loaded = memberProjects.filter((project): project is JsonObject => project !== null);
  if (loaded.some(isCurrentProject)) return true;
  if (asArray(collection.versions).some(entry => !isObject(entry) || entry.pre_interview !== true)) return false;
  if (loaded.some(hasNumberedOutputs)) return false;
  return !loaded.some(project => isObject(project.interview) && !hasStageOrder(project));
}

export function readCollectionMemberProjects(dirArg: string, collection: JsonObject): (JsonObject | null)[] {
  const dir = resolve(dirArg);
  const shown = shownCollectionVersion(collection);
  const currentMembers = currentPinMembers(shown);
  return readMembers(dir, collection, [], currentMembers).map(member => member.project);
}

/** Historical signoff stages consulted to derive `effective_stage` while a collection is `paused`. */
const PAUSED_COLLECTION_SIGNOFF_ORDER = [
  'interview',
  'plan-approved',
  'reference',
  'post-interview',
  'direction-review',
] as const satisfies readonly (typeof LEGACY_COLLECTION_STAGE_VALUES)[number][];

/** Collection answers as `interview --check` reads a project's, against the collection's own stages. */
export function checkCollectionRecord(
  collection: JsonObject,
  stage: string,
  refusals: Finding[],
  warnings: Finding[] = [],
  memberProjects: readonly (JsonObject | null)[] = [],
): string {
  checkScratchBindings(collection, refusals, warnings);
  const signoffs = collectSignoffs(collection, refusals);
  const hasCanonicalOrder = isDeepStrictEqual(collection.stage_values, COLLECTION_STAGE_VALUES);
  let effective = stage;
  if (stage === PAUSED_STAGE) {
    if (hasCanonicalOrder) {
      const pause = asArray(collection.pauses).at(-1);
      const origin = isObject(pause) && pause.stage === PAUSED_STAGE ? asString(pause.from_stage) : null;
      const step = origin === null ? null : canonicalCollectionStage(origin);
      effective = step === null || step === PAUSED_STAGE || step === 'accepted' ? 'parts' : step;
    } else {
      effective = PAUSED_COLLECTION_SIGNOFF_ORDER.find(s => !signoffs.some(x => x.stage === s && x.checkpoint === null)) ?? 'accepted';
    }
  }
  const canonicalEffective = canonicalCollectionStage(effective)!;
  const usesLegacyOrder = !COLLECTION_STAGE_VALUES.includes(effective) || !hasCanonicalOrder;
  const legacyCur = usesLegacyOrder ? LEGACY_COLLECTION_STAGE_VALUES.indexOf(effective) : -1;
  for (const s of signoffs) {
    const path = `signoffs[${s.index}]`;
    if (!LEGACY_COLLECTION_STAGE_VALUES.includes(s.stage)) {
      refusals.push({ code: 'SIGNOFF_UNKNOWN_STAGE', path, message: `${path}: stage '${s.stage}' is not a collection signoff stage (${LEGACY_COLLECTION_STAGE_VALUES.join(', ')})` });
    } else if (s.stage === PAUSED_STAGE && s.checkpoint !== null) {
      refusals.push({ code: 'SIGNOFF_UNKNOWN_CHECKPOINT', path, message: `${path}: checkpoint '${s.checkpoint}' names no plan step of the '${s.stage}' phase` });
    }
    const chat = ownerChatFinding(s.record, path);
    if (chat) refusals.push(chat);
  }
  const currentPath = isCurrentPathCollection(collection, memberProjects);
  const unsignedPause = (entry: JsonObject): boolean => isUnsignedCurrentPauseEntry(entry, currentPath);
  checkPausedStage(collection, stage, signoffs, refusals, unsignedPause);
  checkRecordPauses(collection, refusals, s => s !== PAUSED_STAGE && canonicalCollectionStage(s) !== null, unsignedPause);

  checkCollectionAnswers(collection, canonicalEffective, legacyCur, {
    canonicalStage: canonicalCollectionStage, stages: COLLECTION_STAGE_VALUES, legacyStages: LEGACY_COLLECTION_STAGE_VALUES,
  }, refusals, warnings);
  return canonicalEffective;
}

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
    for (const entry of readdirSync(membersDir, { withFileTypes: true })) {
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
