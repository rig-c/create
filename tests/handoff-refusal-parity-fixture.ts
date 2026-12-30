import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { declaredPartsFiles, readPartsManifest } from '@rig-c/parts/src/parts.ts';
import { JOB_COMMENT_ONLY_ACT_SCHEMA } from '@rig-c/review/job-host';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import type { CheckReport, Finding } from '../src/check.ts';
import { commentEntry } from '../src/comment-record.ts';
import { CURRENT_PARTS_PUBLICATION_CHANGED, CURRENT_RIG_FILES_SINCE, sha256 } from '../src/current.ts';
import { currentPartsPublicationVersion } from '../src/job-outbox.ts';
import { decodeReviewAct } from '../src/review-act.ts';
import { SIGNOFF_PARTS_PUBLICATION_SINCE } from '../src/signoff-target.ts';
import { type JsonObject } from '../src/templates.ts';
import { arr, fixture, obj, retainSignoffs } from './fixtures.ts';
import { run } from './helpers.ts';

export const RIG_FILES_CUTOFF = Date.parse(CURRENT_RIG_FILES_SINCE);
export const COMMAND_NOW = Math.max(EXAMPLE_NOW, RIG_FILES_CUTOFF + 1000);
export const NOW = new Date(COMMAND_NOW).toISOString();
export const RIG_CONFIG = 'specs/rig/config.json';
export const RIG_MODEL = 'outputs/rig/check/build/skeleton.model.json';
export const PARTS_MANIFEST = 'outputs/parts/rig/parts.json';
export const PARTS_CONFIG = 'specs/rig/assemble.json';
export const PARTS_STAGING = 'outputs/parts.next';
export const PARTS_PUBLICATION = { code: CURRENT_PARTS_PUBLICATION_CHANGED, path: 'current.parts' };
export const OPEN_COMMENT = { code: 'OUTPUT_COMMENT_OPEN', path: 'comments[0]' };
export const CHANGED_RIG_FILES = { code: 'CURRENT_RIG_FILES_CHANGED', path: 'current.rig.files' };
export const POST_PICK_PATH = 'interview.post.items[post_composition].guide';
export const PICK_CHRONOLOGY = 'POST_COMPOSITION_PICK_CHRONOLOGY';
export const DIRECTION_UNPUBLISHED = { code: 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', path: 'current.direction' };
export const SEEDED_REFUSAL = { code: 'ADVANCE_ACCEPTED_SEEDED_PUBLICATION_REFUSED', path: 'generator_provenance' };
export const GENERATOR_NOTICE = 'generated example: publications are seeded';

export type FindingKey = Pick<Finding, 'code' | 'path'>;
export const currentProject = () => fixture(undefined, 'example-current/project.json');
export const load = (file: string): JsonObject => JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
export const save = (file: string, record: JsonObject): void => writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
export const binding = (dir: string, path: string) => ({ path, sha256: sha256(readFileSync(join(dir, path))) });
export const cliAt = (dir: string, at: string, env: Record<string, string>, ...args: string[]) =>
  run([process.execPath, join(import.meta.dir, 'cli-at.ts'), at, ...args], dir, env);
export const cli = (dir: string, ...args: string[]) => cliAt(dir, NOW, {}, ...args);
export const check = (dir: string) => cli(dir, 'interview', '--check', '--json');

/** The worked example's events follow the shared cutoff, so a later write must follow them too. */
export function afterRecordedEvents(dir: string, floor: string): string {
  const instants = [...readFileSync(join(dir, 'project.json'), 'utf8').matchAll(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g)]
    .map(match => Date.parse(match[0]));
  return new Date(Math.max(Date.parse(floor), ...instants.map(at => at + 1_000))).toISOString();
}

export function retainMotionBoundary(project: JsonObject): void {
  project.stage = 'motion';
  project.advances = arr(project.advances).filter(move => !['direction', 'accepted'].includes(String(obj(move).stage)));
  retainSignoffs(project, signoff => signoff.stage !== 'direction-review');
  delete obj(project.current).direction;
  const plan = obj(project.plan);
  plan.steps = arr(plan.steps).filter(row => obj(row).phase === 'rig');
  const interview = obj(project.interview);
  interview.step_plans = arr(interview.step_plans).filter(row => obj(row).step !== 'direction');
}

export function findingKeys(findings: FindingKey[]): FindingKey[] {
  return findings.map(({ code, path }) => ({ code, path }))
    .sort((a, b) => a.code.localeCompare(b.code) || a.path.localeCompare(b.path));
}

export function checkedWithoutRefusals(dir: string): CheckReport {
  const checked = check(dir);
  expect(checked.code, checked.stdout || checked.stderr).toBe(0);
  const report = JSON.parse(checked.stdout) as CheckReport;
  expect(report).toMatchObject({ ok: true, refusals: [] });
  return report;
}

export function expectClean(dir: string, expectedHandoff: JsonObject, rigArgs: string[] = []) {
  const checkReport = checkedWithoutRefusals(dir);
  const handedOff = cli(dir, 'handoff', '--json', ...rigArgs);
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(0);
  const handoffReport = JSON.parse(handedOff.stdout) as { ok: boolean; warnings?: Finding[] };
  expect(handoffReport).toMatchObject({ ok: true, ...expectedHandoff });
  return { checkReport, handoffReport };
}

export function expectParity(dir: string, expected: FindingKey[], rigArgs: string[] = []): CheckReport {
  return expectParityResults(check(dir), cli(dir, 'handoff', '--json', ...rigArgs), expected);
}

export function expectParityResults(checked: ReturnType<typeof run>, handedOff: ReturnType<typeof run>, expected: FindingKey[]): CheckReport {
  expect(checked.code, checked.stderr || checked.stdout).toBe(1);
  const report = JSON.parse(checked.stdout) as CheckReport;
  expect(report.ok).toBe(false);
  expect(findingKeys(report.refusals)).toEqual(findingKeys(expected));
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(checked.code);
  expect(handedOff.stdout, handedOff.stderr).not.toBe('');
  const handoffReport = JSON.parse(handedOff.stdout) as { ok: boolean; refusals: Finding[] };
  expect(handoffReport.ok).toBe(false);
  expect(findingKeys(handoffReport.refusals)).toEqual(findingKeys(report.refusals));
  return report;
}

/** Retain a synthetic owner act and its comment projection without a live Review job. */
export function retainComment(dir: string, project: JsonObject, output: 'rig' | 'parts' | null, at: string,
  parts: JsonObject | null = null, shown?: JsonObject, comment: JsonObject = { text: 'Keep the displayed synthetic pose.' },
): string {
  const projectHash = binding(dir, 'project.json').sha256;
  const bytes = JSON.stringify({
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA, kind: 'comments', at,
    jobId: 'synthetic-handoff-review', publicationId: 'synthetic-publication', actId: 'synthetic-comment',
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'owner', role: 'owner' } },
    source: {
      sourceHash: sha256('Synthetic Review source.'), projectHash, package: { id: 'synthetic-package', revision: 'one' },
      selector: output === null ? null : { kind: 'current', output, record: projectHash },
      model: output === 'parts' ? null : binding(dir, RIG_MODEL),
      direction: null, optionSet: null, appliedResult: null, plan: null, parts,
      ...(shown ? { files: [shown] } : {}),
    },
    value: { comments: [comment] },
  });
  const act = decodeReviewAct(bytes, 'comments');
  const digest = sha256(bytes);
  project.comments = [commentEntry(act, 'user', null)];
  project.review_acts = [{ schema: 'rig-create/review-act@1', kind: act.kind, jobId: act.jobId, actId: act.actId,
    comment: 0, sha256: digest, bytes }];
  return digest;
}

export function keepComment(actSha: string) {
  return { comment: 0, act_sha256: actSha, by: 'agent', at: NOW, after: [], no_change: true,
    reason: 'The owner confirmed the displayed synthetic result.' };
}

export function plantPartsPublicationTime(dir: string, project: JsonObject, beforeCutoff: boolean, clock: 'published_at' | 'observed_at'): FindingKey {
  const signoffs = arr(project.signoffs);
  const original = obj(signoffs.find(signoff => obj(signoff).stage === 'parts-review'));
  const cutoff = Date.parse(SIGNOFF_PARTS_PUBLICATION_SINCE);
  const at = new Date(cutoff - (beforeCutoff ? 1 : 0)).toISOString();
  const saidAt = new Date(Date.parse(at) - 1000).toISOString();
  const manifest = readPartsManifest(join(dir, PARTS_MANIFEST));
  const publication: JsonObject = {
    job_id: 'synthetic-handoff-review', publication_id: 'synthetic-publication',
    source_sha256: sha256('synthetic publication source'), generation: 1,
    version_sha256: currentPartsPublicationVersion(project),
    parts: {
      enumeratorVersion: obj(obj(obj(project.current).parts).built_with)['@rig-c/parts']!,
      manifest: binding(dir, PARTS_MANIFEST),
      images: declaredPartsFiles(manifest).map(image => ({
        ...image, sha256: binding(dir, join(dirname(PARTS_MANIFEST), image.path)).sha256,
      })),
    },
    observed_at: at,
    ...(clock === 'published_at' ? { published_at: at } : {}),
  };
  const field = `signoffs[${signoffs.length}].parts_publication`;
  signoffs.push({ ...original, at, said_at: saidAt, verbatim: 'I approve the synthetic Parts publication.', parts_publication: publication });
  return { code: 'SIGNOFF_PARTS_PUBLICATION_INVALID', path: field };
}

export const offset = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString();

export function expectHandoffOnlyRefusal(dir: string, code: string, detail: string, ...args: string[]): void {
  const handedOff = cli(dir, 'handoff', ...args);
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(1);
  expect(handedOff.stderr).toContain(`rig-create: ${code}:`);
  expect(handedOff.stderr).toContain(detail);
}
