import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, type Stats } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { asArray, checkProject, isObject } from './check.ts';
import { registrationObject } from './registration-json.ts';
import { baselineOf, findingKey, newFindings, stoppedEarly } from './refusal-baseline.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

interface Snapshot {
  file: string;
  target: string;
  parent: Stats;
  entry: Stats;
  bytes: Buffer;
}

type InterviewProject = Snapshot & { project: JsonObject };
type RecordedAnswers = readonly { id: string; correction: boolean }[];
type StaleCode = 'REVIEW_ACT_SOURCE_STALE' | 'INTERVIEW_OPTIONS_STALE';

function sameEntry(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function readSnapshot(file: string): Snapshot {
  const directory = realpathSync(dirname(file));
  const parent = lstatSync(directory);
  const target = join(directory, basename(file));
  const entry = lstatSync(target);
  if (!entry.isFile()) throw new Error('expected a regular file without a symlink');
  const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameEntry(entry, fstatSync(fd))) throw new Error('project.json changed during the read');
    return { file, target, parent, entry, bytes: readFileSync(fd) };
  } finally { closeSync(fd); }
}

/** Read the exact record bytes once under the interview writer's lock. */
export function readInterviewProject(dir: string): InterviewProject {
  const file = join(dir, 'project.json');
  try {
    const snapshot = readSnapshot(file);
    const project = registrationObject(snapshot.bytes);
    return { ...snapshot, project };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      refuse('PROJECT_JSON_MISSING', `${file} does not exist; run in a project folder or name one`);
    }
    const detail = error instanceof Error ? error.message : String(error);
    if (error instanceof SyntaxError || detail === 'not a JSON object') refuse('PROJECT_JSON_INVALID', `${file}: ${detail}`);
    refuse('PROJECT_JSON_INVALID', `${file}: restore a regular UTF-8 JSON object with unique keys and finite numbers (${detail})`);
  }
}

function stale(code: StaleCode): never {
  const retry = code === 'INTERVIEW_OPTIONS_STALE' ? 'record' : 'job';
  refuse(code, `project.json: record changed during interview validation; retry against the current ${retry}`);
}

function readForWrite(file: string, code: StaleCode): Snapshot {
  try { return readSnapshot(file); } catch { return stale(code); }
}

function assertUnchanged(original: Snapshot, code: StaleCode): void {
  const current = readForWrite(original.file, code);
  if (current.target !== original.target || !sameEntry(current.parent, original.parent)
    || !sameEntry(current.entry, original.entry) || !current.bytes.equals(original.bytes)) stale(code);
}

/** Partial interviews may retain unrelated pre-existing refusals. */
function validateSave(dir: string, original: JsonObject, candidate: JsonObject, now: number,
  baseline: JsonObject[], recordedAnswers: RecordedAnswers): void {
  const asRead = checkProject(dir,original,{now,rawStageReport:true});
  const counts = baselineOf(asRead);
  // A pending answer's stored baseline widens the record's own; it never stands in for a check that stopped early.
  if (!stoppedEarly(asRead)) for (const f of baseline) {
    const k = findingKey({ code: String(f.code), path: String(f.path) });
    counts.set(k,Math.max(counts.get(k) ?? 0,Number(f.count)));
  }
  const findings = newFindings(counts,checkProject(dir,candidate,{now}).refusals);
  const staleBinding = (finding: (typeof findings)[number], id: string): boolean =>
    finding.code === 'SIGNOFF_ANSWERS_STALE' && finding.path.endsWith(`.answer_hashes[${id}]`);
  const unsignedAnswers = recordedAnswers.filter(({ id, correction }) => correction && findings.some(finding => staleBinding(finding, id))).map(({ id }) => id);
  const stepsToRevise = new Set<string>();
  if (recordedAnswers.length && isObject(candidate.plan)) {
    for (const step of asArray(candidate.plan.steps).filter(isObject)) {
      const basis = asArray(step.rests_on);
      const stepPath = `plan.steps[${String(step.id)}]`;
      if (recordedAnswers.some(({ id }) => basis.includes(id))) stepsToRevise.add(stepPath);
    }
  }
  // A guide correction can also require its already-run steps to be re-signed.
  // Record an answer before asking for additions or revisions to steps that depend on it.
  const recordsTurn = asRead.effective_stage === 'rigging-interview' && recordedAnswers.some(({ id }) => id === 'turn');
  const first = findings.find(finding => !unsignedAnswers.some(id => staleBinding(finding, id))
    && !(finding.code === 'PLAN_STEP_PREDATES_ANSWER' && stepsToRevise.has(finding.path))
    && !(finding.code === 'RIG_DEPTH_PLAN_MISSING' && finding.path === 'plan.steps[turn]' && recordsTurn));
  if (first) refuse(first.code,first.message);
}

function replaceProject(snapshot: Snapshot, candidate: JsonObject, code: StaleCode, beforeWrite?: () => void): void {
  assertUnchanged(snapshot, code);
  beforeWrite?.();
  // The callback may validate evidence or touch the worktree. Recheck its destination before staging.
  assertUnchanged(snapshot, code);
  const directory = dirname(snapshot.target);
  const tmp = join(directory, `.interview-${process.pid}-${randomUUID()}.tmp`);
  const bytes = `${JSON.stringify(candidate, null, 2)}\n`;
  const fd = openSync(tmp, 'wx');
  try {
    try { writeFileSync(fd, bytes); } finally { closeSync(fd); }
    assertUnchanged(snapshot, code);
    renameSync(tmp, snapshot.target);
  } finally { rmSync(tmp, { force: true }); }
}

export function saveInterviewProject(snapshot: InterviewProject, dir: string, candidate: JsonObject, now: number,
  baseline: JsonObject[] = [], recordedAnswers: RecordedAnswers = [], beforeWrite?: () => void,
  code: StaleCode = 'REVIEW_ACT_SOURCE_STALE'): void {
  validateSave(dir, snapshot.project, candidate, now, baseline, recordedAnswers);
  replaceProject(snapshot, candidate, code, beforeWrite);
}

/** Public entry point for callers holding their own record bytes. */
export function save(file: string, dir: string, original: JsonObject, candidate: JsonObject, now: number, baseline: JsonObject[] = [],
  recordedAnswers: readonly { id: string; correction: boolean }[] = [], originalBytes?: Buffer, beforeWrite?: () => void): void {
  const code = 'REVIEW_ACT_SOURCE_STALE';
  const snapshot = readForWrite(file, code);
  validateSave(dir, original, candidate, now, baseline, recordedAnswers);
  if (originalBytes && !snapshot.bytes.equals(originalBytes)) stale(code);
  replaceProject(snapshot, candidate, code, beforeWrite);
}
