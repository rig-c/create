import { createHash, randomUUID } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFileSync, realpathSync } from './check-reads.ts';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { asArray, asString, checkProject, collectItems, collectSignoffs, isObject, loadCollection, type Finding } from './check.ts';
import { relativeInventory } from './draft-reuse.ts';
import { readProject } from './feedback.ts';
import { publicationFile } from './job-publication.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { OWNER_CHAT_FLAGS, ownerChatAuthorityFinding, ownerChatFinding, readOwnerChat } from './owner-chat.ts';
import { collectPlanReplaced, retainedPlanStepAt } from './plan-history.ts';
import { toolSubject } from './history-subjects.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { readVerbatim } from './record-input.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import { liveSignoff, type Reopen } from './reopen.ts';
import { staleSignoffAnswer } from './signoff-answers.ts';
import { stageIndex, stageOfStep } from './stages.ts';
import { latestPartsApproval } from './structure.ts';
import type { Json, JsonObject } from './templates.ts';
import { eligibleBoundPaths } from './writer-commit-paths.ts';

/** Fixed approval-kind → step-0 gap mapping. These are missing proofs, not inferred dependencies. */
export const AMENDMENT_APPROVAL_GAPS: Readonly<Record<string, string>> = {
  interview: 'G1',
  'plan-approved': 'G2',
  parts: 'G3',
  'parts-review': 'G5',
  'rigging-interview': 'G2',
  rigging: 'G3',
  'rig-review': 'G7',
  'post-interview': 'G2',
  post: 'G3',
  'direction-review': 'G7',
  accepted: 'G9',
};

export interface Amendment extends Reopen {
  readonly index: number;
  readonly target: JsonObject;
}

export interface AmendmentApproval {
  readonly path: string;
  readonly stage: string;
  readonly checkpoint?: string;
  readonly reason: string;
  readonly gap?: string;
}

export interface AmendmentSummary {
  readonly path: string;
  readonly target: JsonObject;
  readonly lapsed: AmendmentApproval[];
  readonly upstream: AmendmentApproval[];
  readonly keep_by_binding: AmendmentApproval[];
}

export function isRiggingMotionAmendment(target: JsonObject | undefined): boolean {
  return target?.kind === 'motion-track' && target.stage === 'rigging';
}

function keepsRiggingCheckpoint(target: JsonObject | undefined, stage: string, checkpoint: string | null): boolean {
  return isRiggingMotionAmendment(target) && stage === 'rigging' && checkpoint !== null && checkpoint !== 'motion';
}

/** A rigging motion amendment cuts the motion checkpoint and downstream approvals. */
export function liveRecordedSignoff(events: readonly Reopen[], signoff: { stage: string; at: number; checkpoint: string | null }): boolean {
  const { stage, at, checkpoint } = signoff;
  const cutoffs = events.filter(event => !keepsRiggingCheckpoint((event as Partial<Amendment>).target, stage, checkpoint));
  return liveSignoff(cutoffs, stage, at);
}

/** Approvals an amendment leaves live because a checkpoint identifies an independent step. */
export function keepByBinding(project: JsonObject, target: JsonObject, approval: { stage: string; checkpoint?: string }): boolean {
  if (keepsRiggingCheckpoint(target, approval.stage, approval.checkpoint ?? null)) return true;
  if (target.kind !== 'interview-answer' || approval.checkpoint === undefined) return false;
  const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject)
    .filter(step => step.id === approval.checkpoint && stageOfStep(step.phase as 'rig' | 'post', approval.checkpoint) === approval.stage);
  return steps.length === 1 && !amendmentResetsStep(target, steps[0]!.phase, steps[0]!.id, steps[0]!.rests_on);
}

/** The question id an interview-answer target names: the id itself, or the answer path check reports for it. */
export function amendedAnswerId(target: JsonObject): string {
  const id = String(target.id);
  return /^interview\.(?:framing|waypoints|post\.items)\[([^\]]+)\]\.(?:answer|guide)$/.exec(id)?.[1] ?? id;
}

/** A reset follows the amendment's owning stage and any narrower step scope. */
export function amendmentResetsStep(target: JsonObject, phase: Json | undefined, id: Json | undefined, restsOn: Json | undefined): boolean {
  if (typeof id !== 'string') return false;
  if (isRiggingMotionAmendment(target)) return phase === 'post' || (phase === 'rig' && id === 'motion');
  return (phase === 'rig' || phase === 'post')
    && stageIndex(stageOfStep(phase, id)) >= stageIndex(String(target.stage))
    && (target.kind !== 'interview-answer' || asArray(restsOn).includes(amendedAnswerId(target)));
}

/** The plan steps an amendment resets; the other steps keep their status. */
export function amendmentLapsedSteps(project: JsonObject, target: JsonObject): JsonObject[] {
  return asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject)
    .filter(step => amendmentResetsStep(target, step.phase, step.id, step.rests_on));
}

/** The amendments that reset this step's current generation, newest first. */
export function historicalStepAmendments(
  project: JsonObject,
  step: JsonObject,
  amendments: readonly Amendment[] = collectAmendments(project, []),
): Amendment[] {
  const history = collectPlanReplaced(project, []).filter(edit => (edit.step as JsonObject).id === step.id);
  // Revisions preserve execution history. Removing a definition ends its generation.
  const removal = history.findLastIndex(edit => edit.action === 'removed');
  const addedAfter = removal < 0 ? -Infinity : Date.parse(String(history[removal]?.at));
  const revisions = history.slice(removal + 1);
  return amendments.filter(({ at, target }) => {
    if (at <= addedAfter) return false;
    const definition = retainedPlanStepAt(revisions, step.id, at) ?? step;
    return !(Date.parse(String(definition.drafted_at)) > at)
      && amendmentResetsStep(target, definition.phase, definition.id, definition.rests_on);
  }).sort((a, b) => b.at - a.at || b.index - a.index);
}

/** The reopens and amendments that cut a step's approvals: all but interview-answer amendments of answers it does not rest on. */
export function stepLapseEvents(events: readonly Reopen[], restsOn: Json | undefined): Reopen[] {
  return events.filter(event => {
    const target = (event as Partial<Amendment>).target;
    return target?.kind !== 'interview-answer' || asArray(restsOn).includes(amendedAnswerId(target));
  });
}

/** Only well-formed human amendments can invalidate approvals. Historical bindings name recorded bytes. */
export function collectAmendments(project: JsonObject, refusals: Finding[]): Amendment[] {
  const out: Amendment[] = [];
  const invalid = (code: string, path: string, why: string): void => {
    refusals.push({ code, path, message: `${path}: ${why}; record a human amend with an artifact, its owning stage and new input hashes` });
  };
  if (project.amendments !== undefined && !Array.isArray(project.amendments)) {
    invalid('AMENDMENT_MALFORMED', 'amendments', 'must be a list');
    return out;
  }
  for (const [index, raw] of asArray(project.amendments).entries()) {
    const path = `amendments[${index}]`;
    if (!isObject(raw) || ['by', 'at', 'verbatim'].some(k => asString(raw[k]) === null)
      || !(raw.by as string).trim() || !Number.isFinite(Date.parse(raw.at as string))
      || (raw.source !== undefined && typeof raw.source !== 'string')) {
      invalid('AMENDMENT_MALFORMED', path, 'needs by, a valid at, verbatim and optional text source');
      continue;
    }
    if ((raw.by as string).trim().toLowerCase() === 'agent') {
      invalid('SIGNOFF_NOT_HUMAN', path, 'signed by agent');
      continue;
    }
    const target = raw.target;
    if (!isObject(target) || !['part', 'config-field', 'motion-track', 'interview-answer', 'draft'].includes(String(target.kind))
      || typeof target.id !== 'string' || !target.id.trim() || typeof target.stage !== 'string'
      || target.stage === 'accepted' || !Object.hasOwn(AMENDMENT_APPROVAL_GAPS, target.stage)) {
      invalid('AMENDMENT_TARGET_INVALID', `${path}.target`, 'needs kind, non-empty artifact id and a non-terminal owning stage');
      continue;
    }
    if (target.kind === 'draft' && (target.stage !== 'parts-review'
      || asArray(project.drafts).filter(draft => isObject(draft) && draft.id === target.id).length !== 1)) {
      invalid('AMENDMENT_TARGET_INVALID', `${path}.target`, 'a draft target needs parts-review and one registered draft id');
      continue;
    }
    const authority = target.kind === 'draft' ? ownerChatAuthorityFinding(raw, path, raw.verbatim) : ownerChatFinding(raw, path);
    if (authority) { refusals.push(authority); continue; }
    if (!Array.isArray(raw.changes) || raw.changes.length === 0 || raw.changes.some(c => !isObject(c)
      || typeof c.path !== 'string' || !c.path.trim() || typeof c.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(c.sha256))
      || new Set(raw.changes.map(c => (c as JsonObject).path)).size !== raw.changes.length) {
      invalid('AMENDMENT_CHANGES_INVALID', `${path}.changes`, 'needs distinct new input paths and lowercase SHA-256 hashes');
      continue;
    }
    out.push({ index, target, stage: target.stage, at: Date.parse(raw.at as string) });
  }
  return out;
}

export function draftAmendmentTime(project: JsonObject, draftId: string): number {
  return Math.max(-Infinity, ...collectAmendments(project, [])
    .filter(amendment => amendment.target.kind === 'draft' && amendment.target.id === draftId)
    .map(amendment => amendment.at));
}

/** The changes must name the actual new parts inputs, including the target's manifest. */
export function assertDraftAmendmentChanges(draft: JsonObject, changes: Json | undefined, path: string): { path: string; sha256: string } {
  const parts = draft.parts;
  if (!isObject(parts)) refuse('AMENDMENT_TARGET_INVALID', `${path}: target draft must retain its parts inventory; register the corrected draft`);
  const inventory = new Map(relativeInventory(parts, path).map(file => [`${parts.path}/${file.path}`, file.sha256]));
  const manifest = `${parts.path}/parts.json`;
  if (!Array.isArray(changes) || !changes.some(change => isObject(change) && change.path === manifest)
    || changes.some(change => !isObject(change) || typeof change.path !== 'string' || typeof change.sha256 !== 'string'
      || inventory.get(change.path) !== change.sha256)) {
    refuse('AMENDMENT_CHANGES_INVALID', `${path}: changes must bind the target draft's recorded parts bytes; use --change ${manifest} with the registered draft`);
  }
  return { path: manifest, sha256: inventory.get(manifest)! };
}

/** A draft amendment changes the inventory bound by the parts approval it lapses. */
export function changedDraftInventory(project: JsonObject, draft: JsonObject, at: number): ReturnType<typeof relativeInventory> {
  const approvedId = latestPartsApproval(project, at)?.draft_id;
  const approved = asArray(project.drafts).filter(isObject).filter(row => row.id === approvedId);
  const approvedParts = approved[0]?.parts;
  if (!(Date.parse(String(draft.at)) <= at) || !isObject(draft.parts) || approved.length !== 1 || !isObject(approvedParts)) {
    refuse('AMENDMENT_TARGET_INVALID', 'amendments.target: a registered draft and a live prior parts-review signoff are required; restore their records before amending');
  }
  const inventory = relativeInventory(draft.parts, 'amendments.target');
  if (isDeepStrictEqual(relativeInventory(approvedParts, 'amendments.target'), inventory)) {
    refuse('AMENDMENT_CHANGES_INVALID', 'amendments.changes: the target parts match the live parts-review signoff; amend a draft with changed parts bytes');
  }
  return inventory;
}

/** Name each recorded approval act. Re-signatures remain separate acts in history. */
export function amendmentSummaries(project: JsonObject, amendments: readonly Amendment[], events: readonly Reopen[]): AmendmentSummary[] {
  const approvals = collectSignoffs(project, []).map(s => ({
    path: `signoffs[${s.index}]`, stage: s.stage, at: s.at,
    ...(s.checkpoint === null ? {} : { checkpoint: s.checkpoint }),
  }));
  for (const [vi, raw] of asArray(project.versions).entries()) {
    if (!isObject(raw)) continue;
    for (const [di, verdict] of asArray(raw.verdicts).entries()) {
      if (!isObject(verdict) || verdict.verdict !== 'accepted' || typeof verdict.by !== 'string'
        || verdict.by.toLowerCase() === 'agent' || !['rig-review', 'direction-review'].includes(String(verdict.review))) continue;
      approvals.push({ path: `versions[${vi}].verdicts[${di}]`, stage: String(verdict.review), at: Date.parse(String(verdict.at)) });
    }
  }
  return amendments.map(a => {
    const lapsed: AmendmentApproval[] = [];
    const upstream: AmendmentApproval[] = [];
    const kept: AmendmentApproval[] = [];
    for (const approval of approvals) {
      if (approval.at > a.at || stageIndex(approval.stage) < 0) continue;
      const named = { path: approval.path, stage: approval.stage, ...('checkpoint' in approval ? { checkpoint: approval.checkpoint } : {}) };
      const checkpoint = named.checkpoint ?? null;
      if (stageIndex(approval.stage) >= stageIndex(a.stage) && keepByBinding(project, a.target, named)) {
        if (isRiggingMotionAmendment(a.target)) {
          if (liveRecordedSignoff(events, { ...approval, checkpoint })) {
            kept.push({ ...named, reason: `checkpoint covers ${checkpoint}, a separate rigging step` });
          }
        } else {
          kept.push({ ...named, reason: `step does not rest on ${amendedAnswerId(a.target)}` });
        }
      } else if (stageIndex(approval.stage) >= stageIndex(a.stage)) {
        lapsed.push({ ...named, reason: 'no binding proves independence', gap: AMENDMENT_APPROVAL_GAPS[approval.stage] });
      } else if (liveSignoff(events, approval.stage, approval.at)) {
        upstream.push({ ...named, reason: 'stage precedes amended stage' });
      }
    }
    return { path: `amendments[${a.index}]`, target: a.target, lapsed, upstream, keep_by_binding: kept };
  });
}

export const AMEND_HELP = `amend:
  <stage> [<project dir>]  record a forward amendment, retaining project.stage
  --kind <kind>           part, config-field, motion-track, interview-answer or draft
  --target <id>           artifact id, config pointer, track id, answer id or path, or draft id
  --change <file>         new input under the project, hashed by the writer (repeatable)
  --by <who>              human signer (agent is refused)
  --verbatim-file <file>  unchanged UTF-8 words, or - for stdin (default)
  --source <text>         optional origin, separate from verbatim
  --owner-chat <file> --said-at <ISO> --relayed-by <who>
                          required for a registered draft at parts-review or changed parts at rigging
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
    // A draft amendment may be recorded at any stage (#981). With a live parts approval at rigging, its changed bytes are verified.
    const riggingDraft = opts['--kind'] === 'draft' && project.stage === 'rigging' && latestPartsApproval(project, now) !== undefined;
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
    collectAmendments({ drafts: project.drafts, amendments: [entry] }, entryErrors);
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
    if (riggingDraft) {
      const draft = asArray(project.drafts).filter(isObject).find(draft => draft.id === opts['--target'])!;
      assertDraftAmendmentChanges(draft, entry.changes, 'amendments.changes');
      const parts = draft.parts as JsonObject;
      const inventory = changedDraftInventory(project, draft, now);
      const root = realpathSync(dir);
      for (const binding of inventory) {
        const path = `${parts.path}/${binding.path}`;
        let bytes: Buffer;
        try { bytes = publicationFile(root, path); }
        catch { refuse('AMENDMENT_INPUT_UNREAD', `amendments.changes ${path}: restore the target draft's registered parts file before amending`); }
        if (createHash('sha256').update(bytes).digest('hex') !== binding.sha256) {
          refuse('AMENDMENT_CHANGES_INVALID', `amendments.changes ${path}: bytes differ from the registered target draft; restore them or register a new draft`);
        }
      }
    }
    if (!chat) entry.verbatim = readVerbatim(opts['--verbatim-file'] ?? '-');
    project.amendments = [...asArray(project.amendments), entry];
    const target = entry.target as JsonObject;
    const lapsed = amendmentLapsedSteps(project, target);
    for (const step of lapsed) step.status = 'pending';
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
