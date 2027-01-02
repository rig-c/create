import { linkSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { asArray, isObject, type CheckReport, type Finding } from './check-context.ts';
import { readFileSync, realpathSync } from './check-reads.ts';
import { literalFile } from './choices-files.ts';
import { currentFindings, currentHash, isCurrentProject, outputRoot, sha256, type CurrentKind } from './current.ts';
import { acknowledgedDirectionCitation, readWriterBinding } from './job-outbox.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { toolSubject } from './history-subjects.ts';
import { newPartsCheckDestination, type PendingPartsCheck } from './parts-check.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

export function isPublishAdvanceStage(stage: string): stage is 'rig-review' | 'direction-review' {
  return stage === 'rig-review' || stage === 'direction-review';
}

export function acquireAdvanceJobWrite(dir: string, _stage?: string): () => void {
  return acquireBoundJobWrite(dir, undefined, true);
}

/** Freeze evidence into the candidate. The accepted-boundary check decides whether it is required. */
export function retainAdvanceDirectionPublication(dir: string, project: JsonObject, entry: JsonObject): void {
  if (entry.stage !== 'accepted' || entry.post_not_passed === true) return;
  const citation = acknowledgedDirectionCitation(dir, project);
  if (citation) entry.direction_publication = citation;
}

/** The bound current-output gate shared by advance and its command preview. */
export function currentAdvanceOutputFinding(
  dir: string,
  project: JsonObject,
  stage: 'rig-review' | 'direction-review' | 'direction' | 'accepted',
  checked?: Pick<CheckReport, 'refusals' | 'warnings'>,
): Finding | undefined {
  const kinds: CurrentKind[] = stage === 'direction' ? ['rig', 'motion'] : stage === 'rig-review' ? ['rig'] : ['direction'];
  for (const kind of kinds) {
    const finding = boundAdvanceOutputFinding(dir, project, kind, stage, checked);
    if (finding) return finding;
  }
}

export function boundAdvanceOutputFinding(
  dir: string,
  project: JsonObject,
  kind: CurrentKind,
  stage: string,
  checked?: Pick<CheckReport, 'refusals' | 'warnings'>,
): Finding | undefined {
  const path = `current.${kind}`;
  const node = isObject(project.current) ? project.current[kind] : undefined;
  if (!isObject(node)) {
    return { code: 'JOB_PUBLICATION_INVALID', path,
      message: `${path}: record the current output with rig-create record ${kind} before advancing to ${stage}` };
  }
  const warnings: Finding[] = [];
  const invalid = checked === undefined
    ? currentFindings(dir, project, warnings)[0]
    : checked.refusals.find(finding => finding.code === 'CURRENT_MALFORMED');
  if (invalid) return invalid;
  const stale = (checked?.warnings ?? warnings).find(finding => finding.code === 'OUTPUT_STALE' && finding.path === path);
  if (stale) return { ...stale, code: 'JOB_PUBLICATION_INVALID' };
  if (isObject(node.adopted)) {
    const drift = asArray(node.files).filter(isObject).find(file => {
      try { return sha256(readFileSync(literalFile(dir, String(file.path)))) !== file.sha256; }
      catch { return true; }
    });
    if (drift) return { code: 'JOB_PUBLICATION_INVALID', path,
      message: `${path}: ${String(drift.path)} is missing or differs from the adopted output; restore the retained file before advancing` };
    return;
  }
  const root = outputRoot(kind);
  if (currentHash(dir, root) !== node.files_sha256) {
    return { code: 'JOB_PUBLICATION_INVALID', path,
      message: `${path}: ${root} is missing or differs from the recorded files_sha256; rebuild and record the current output with rig-create record ${kind}` };
  }
}

function defaultWriteRecord(temp: string, target: string, bytes: Buffer): void {
  writeFileSync(temp, bytes, { flag: 'wx' });
  renameSync(temp, target);
}

function publishPartsCheck(dir: string, report: PendingPartsCheck, temp: string): void {
  const target = join(realpathSync(dir), report.path);
  try {
    if (!newPartsCheckDestination(dir, report.path)) throw new Error('destination is occupied');
    mkdirSync(dirname(target), { recursive: true });
    if (realpathSync(dirname(target)) !== dirname(target)) throw new Error('destination follows a link');
    writeFileSync(temp, report.bytes, { flag: 'wx' });
    linkSync(temp, target);
  } catch {
    refuse('PARTS_CHECK_UNREAD', `${report.path}: cannot retain the recorded check at a fresh evidence path; preserve existing evidence and run next again`);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function commitAdvance(
  dir: string,
  file: string,
  project: JsonObject,
  writeRecord: (temp: string, target: string, bytes: Buffer) => void = defaultWriteRecord,
  assets: readonly string[] = [],
  original?: Buffer,
  pending?: PendingPartsCheck,
): void {
  const stage = String(project.stage);
  const last = asArray(project.advances).filter(isObject).at(-1);
  const from = last?.stage === stage && typeof last.from_stage === 'string' && last.from_stage ? last.from_stage : undefined;
  const subject = toolSubject('advance', from ? `${from} -> ${stage}` : stage);
  // Canonical moves reach this commit only after the writer has checked the full candidate.
  if (isPublishAdvanceStage(stage) && readWriterBinding(dir) && isCurrentProject(project)) {
    const finding = currentAdvanceOutputFinding(dir, project, stage);
    if (finding) refuse(finding.code, finding.message);
  }
  assertCleanProjectStep(dir, ['project.json']);
  assertCleanProjectStep(dir, assets, true);
  if (pending) assertCleanProjectStep(dir, [pending.path]);
  const preWrite = original ?? readFileSync(file);
  const temp = join(dir, `.project.json.advance-${process.pid}-${crypto.randomUUID()}`);
  const bytes = Buffer.from(`${JSON.stringify(project, null, 2)}\n`);
  if (pending) publishPartsCheck(dir, pending, `${temp}.report`);
  try {
    writeRecord(temp, file, bytes);
  } catch (error) {
    if (pending) rmSync(join(dir, pending.path));
    throw error;
  } finally {
    rmSync(temp, { force: true });
  }
  const originals = pending ? new Map([['project.json', preWrite], [pending.path, null]]) : preWrite;
  commitToolWrite(dir, 'advance', ['project.json', ...assets], originals, subject);
}
