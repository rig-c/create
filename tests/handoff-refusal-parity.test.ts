import { expect, test } from 'bun:test';
import { appendFileSync, cpSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { declaredPartsFiles, readPartsManifest } from '@rig-c/parts/src/parts.ts';
import { JOB_COMMENT_ONLY_ACT_SCHEMA } from '@rig-c/review/job-host';
import { repinNumberedCopy } from '../scripts/check-example-numbered.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { amendmentLapsedSteps } from '../src/amend.ts';
import type { CheckReport, Finding } from '../src/check.ts';
import { commentEntry } from '../src/comment-record.ts';
import { sha256 } from '../src/current.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { decodeReviewAct } from '../src/review-act.ts';
import { ADVANCE_ACCEPTED_DIRECTION_PUBLICATION_SINCE } from '../src/stage-progress.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { arr, copyLegacyCurrentExample, fixture, obj, step } from './fixtures.ts';
import { run, tempDir } from './helpers.ts';

const NOW = new Date(EXAMPLE_NOW).toISOString();
const RIG_CONFIG = 'specs/rig/config.json';
const RIG_MODEL = 'outputs/rig/check/build/skeleton.model.json';
const PARTS_MANIFEST = 'outputs/parts/rig/parts.json';
const OPEN_COMMENT = { code: 'OUTPUT_COMMENT_OPEN', path: 'comments[0]' };
const DIRECTION_UNPUBLISHED = { code: 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', path: 'current.direction' };
type FindingKey = Pick<Finding, 'code' | 'path'>;

const currentProject = () => fixture(undefined, 'example-current/project.json');
const load = (file: string): JsonObject => JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
const save = (file: string, record: JsonObject): void => writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
const binding = (dir: string, path: string) => ({ path, sha256: sha256(readFileSync(join(dir, path))) });
const cli = (dir: string, ...args: string[]) => run([process.execPath, join(import.meta.dir, 'cli-at.ts'), NOW, ...args], dir, {});
const check = (dir: string) => cli(dir, 'interview', '--check', '--json');

function findingKeys(findings: FindingKey[]): FindingKey[] {
  return findings.map(({ code, path }) => ({ code, path }))
    .sort((a, b) => a.code.localeCompare(b.code) || a.path.localeCompare(b.path));
}

function checkedWithoutRefusals(dir: string): CheckReport {
  const checked = check(dir);
  expect(checked.code, checked.stderr || checked.stdout).toBe(0);
  const report = JSON.parse(checked.stdout) as CheckReport;
  expect(report).toMatchObject({ ok: true, refusals: [] });
  return report;
}

function expectClean(dir: string, expectedHandoff: JsonObject, rigArgs: string[] = []) {
  const checkReport = checkedWithoutRefusals(dir);
  const handedOff = cli(dir, 'handoff', '--json', ...rigArgs);
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(0);
  const handoffReport = JSON.parse(handedOff.stdout) as { ok: boolean; warnings?: Finding[] };
  expect(handoffReport).toMatchObject({ ok: true, ...expectedHandoff });
  return { checkReport, handoffReport };
}

function expectParity(dir: string, expected: FindingKey[], rigArgs: string[] = []): void {
  const checked = check(dir);
  const handedOff = cli(dir, 'handoff', '--json', ...rigArgs);
  expect(checked.code, checked.stderr || checked.stdout).toBe(1);
  const report = JSON.parse(checked.stdout) as CheckReport;
  expect(report.ok).toBe(false);
  expect(findingKeys(report.refusals)).toEqual(findingKeys(expected));
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(checked.code);
  expect(handedOff.stdout, handedOff.stderr).not.toBe('');
  const handoffReport = JSON.parse(handedOff.stdout) as { ok: boolean; refusals: Finding[] };
  expect(handoffReport.ok).toBe(false);
  expect(findingKeys(handoffReport.refusals)).toEqual(findingKeys(report.refusals));
}

/** Retain a synthetic owner act and its comment projection without a live Review job. */
function retainComment(dir: string, project: JsonObject, output: 'rig' | 'parts', at: string, parts: JsonObject | null = null): string {
  const projectHash = binding(dir, 'project.json').sha256;
  const bytes = JSON.stringify({
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA, kind: 'comments', at,
    jobId: 'synthetic-handoff-review', publicationId: 'synthetic-publication', actId: 'synthetic-comment',
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'owner', role: 'owner' } },
    source: {
      sourceHash: sha256('Synthetic Review source.'), projectHash, package: { id: 'synthetic-package', revision: 'one' },
      selector: { kind: 'current', output, record: projectHash },
      model: output === 'rig' ? binding(dir, RIG_MODEL) : null,
      direction: null, optionSet: null, appliedResult: null, plan: null, parts,
    },
    value: { comments: [{ text: 'Keep the displayed synthetic pose.' }] },
  });
  const act = decodeReviewAct(bytes, 'comments');
  const digest = sha256(bytes);
  project.comments = [commentEntry(act, 'user', null)];
  project.review_acts = [{ schema: 'rig-create/review-act@1', kind: act.kind, jobId: act.jobId, actId: act.actId,
    comment: 0, sha256: digest, bytes }];
  return digest;
}

function keepComment(actSha: string): JsonObject {
  return { comment: 0, act_sha256: actSha, by: 'agent', at: NOW, after: [], no_change: true,
    reason: 'The owner confirmed the displayed synthetic result.' };
}

function plantPartsMembership(dir: string, project: JsonObject): void {
  // The historical check and owner display agree with each other. The live rig and its Parts files stay intact.
  const before = 'parts/earlier_face.png';
  const after = 'parts/face.png';
  const olderManifestSha = sha256('Synthetic manifest with earlier_face in place of face.');
  const boundary = obj(obj(arr(project.advances)[0]).parts_check);
  const reportFile = join(dir, String(boundary.path));
  const report = load(reportFile);
  const inputs = arr(report.inputs).map(obj);
  inputs.find(row => row.path === 'parts.json')!.sha256 = olderManifestSha;
  inputs.find(row => row.path === after)!.path = before;
  const names = obj(report.parts);
  names.primary = arr(names.primary).map(name => name === 'face' ? 'earlier_face' : name);
  save(reportFile, report);
  boundary.sha256 = sha256(readFileSync(reportFile));

  const partsOutput = obj(obj(project.current).parts);
  const manifest = readPartsManifest(join(dir, PARTS_MANIFEST));
  const images = declaredPartsFiles(manifest).map(image => ({
    ...image, path: image.path === after ? before : image.path,
    sha256: binding(dir, join(dirname(PARTS_MANIFEST), image.path)).sha256,
  }));
  const viewAt = new Date(Date.parse(String(partsOutput.at)) + 1000).toISOString();
  const actSha = retainComment(dir, project, 'parts', viewAt, {
    enumeratorVersion: obj(partsOutput.built_with)['@rig-c/parts']!,
    manifest: { path: PARTS_MANIFEST, sha256: olderManifestSha }, images,
  });
  project.comment_closures = [keepComment(actSha)];
}

const currentCases: [string, (dir: string, project: JsonObject) => void, FindingKey[]][] = [
  ['plan chronology', (_dir, project) => {
    step(project, 'composition').drafted_at = obj(project.plan).drafted_at!;
  }, [{ code: 'PLAN_STEP_PREDATES_ANSWER', path: 'plan.steps[composition]' }]],
  ['invalid comment closure', (dir, project) => {
    const actSha = retainComment(dir, project, 'rig', NOW);
    project.comment_closures = [{ ...keepComment(actSha), reason: '' }];
  }, [OPEN_COMMENT, { code: 'COMMENT_CLOSURE_INVALID', path: 'comment_closures[0]' }]],
  ['open output comment after acceptance', (dir, project) => {
    retainComment(dir, project, 'rig', NOW);
  }, [OPEN_COMMENT]],
  ['Parts membership', plantPartsMembership, [{ code: 'RIG_PARTS_MEMBERSHIP_CHANGED', path: 'current.rig' }]],
];

test.each(currentCases)('handoff refusal report matches interview --check for %s', (_name, plant, expected) => {
  const dir = currentProject();
  expectClean(dir, { record: 'current.rig' });
  const file = join(dir, 'project.json');
  const project = load(file);
  plant(dir, project);
  save(file, project);
  expectParity(dir, expected);
}, 15_000);

test('stored unpublished current acceptance warns before the cutoff and refuses at it in check and handoff', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const acceptance = obj(arr(project.advances).at(-1));
  expect(acceptance).toMatchObject({ from_stage: 'direction', stage: 'accepted', post_not_passed: false });
  const cutoff = Date.parse(ADVANCE_ACCEPTED_DIRECTION_PUBLICATION_SINCE);

  acceptance.at = new Date(cutoff - 1).toISOString();
  save(file, project);
  const { checkReport, handoffReport } = expectClean(dir, { record: 'current.rig' });
  expect(findingKeys(checkReport.warnings)).toContainEqual(DIRECTION_UNPUBLISHED);
  expect(findingKeys(handoffReport.warnings ?? [])).toContainEqual(DIRECTION_UNPUBLISHED);

  acceptance.at = new Date(cutoff).toISOString();
  save(file, project);
  expectParity(dir, [DIRECTION_UNPUBLISHED]);
}, 15_000);

test('the retired numbered handoff keeps its result when the project check refuses', () => {
  const dir = join(tempDir(), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-numbered'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  renameSync(join(dir, 'example-project.json'), file);
  repinNumberedCopy(dir);
  const rigArgs = ['--rig', '2'];
  expectClean(dir, { rig_version: 2 }, rigArgs);
  const cleanHandoff = cli(dir, 'handoff', '--json', ...rigArgs);
  const project = load(file);
  const acts = arr(project.review_acts);
  const path = `review_acts[${acts.length}]`;
  acts.push(null);
  save(file, project);
  const checked = check(dir);
  expect(checked.code).toBe(1);
  const report = JSON.parse(checked.stdout) as CheckReport;
  expect(findingKeys(report.refusals)).toEqual(findingKeys([
    { code: 'REVIEW_ACT_LEDGER_INVALID', path },
    { code: 'REVIEW_ACT_LEDGER_INVALID', path: 'signoffs[3].evidence' },
  ]));
  expect(cli(dir, 'handoff', '--json', ...rigArgs)).toEqual(cleanHandoff);
}, 15_000);

function expectHandoffOnlyRefusal(dir: string, code: string, detail: string): void {
  const handedOff = cli(dir, 'handoff');
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(1);
  expect(handedOff.stderr).toContain(`rig-create: ${code}:`);
  expect(handedOff.stderr).toContain(detail);
}

test('documented handoff-only exception: OUTPUT_STALE for current.rig is a check warning', () => {
  const dir = currentProject();
  expectClean(dir, { record: 'current.rig' });
  appendFileSync(join(dir, RIG_CONFIG), '\n');
  const report = checkedWithoutRefusals(dir);
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
  expectHandoffOnlyRefusal(dir, 'OUTPUT_STALE', 'current.rig:');
}, 15_000);

test('documented handoff-only exception: OUTPUT_COMMENT_OPEN before acceptance leaves check clean of that code', () => {
  const dir = fixture(project => {
    project.stage = 'direction';
    project.advances = arr(project.advances).filter(move => obj(move).stage !== 'accepted');
  }, 'example-current/project.json');
  expectClean(dir, { record: 'current.rig' });
  const file = join(dir, 'project.json');
  const project = load(file);
  retainComment(dir, project, 'rig', NOW);
  save(file, project);
  const report = checkedWithoutRefusals(dir);
  expect(report.stage).toBe('direction');
  expect(report.warnings.map(({ code }) => code)).not.toContain(OPEN_COMMENT.code);
  expect(report.comments).toContainEqual(expect.objectContaining({ comment: 0, closed: false }));
  expectHandoffOnlyRefusal(dir, OPEN_COMMENT.code, 'project.json.comments[0]:');
}, 15_000);

test('documented handoff-only exception: HANDOFF_RIG_STEP_PENDING after an interview-answer reset', () => {
  const dir = join(tempDir(), 'project');
  copyLegacyCurrentExample(dir);
  expectClean(dir, { record: 'current.rig' });
  const file = join(dir, 'project.json');
  const project = load(file);
  const target = { stage: 'rigging', kind: 'interview-answer', id: 'bones' };
  project.amendments = [{ target, by: 'owner', at: NOW, source: OWNER_CHAT_SOURCE,
    verbatim: 'Revisit the proposed synthetic bones.', said_at: new Date(EXAMPLE_NOW - 500).toISOString(),
    relayed_by: 'agent', changes: [binding(dir, RIG_CONFIG)] }];
  for (const row of amendmentLapsedSteps(project, target)) row.status = 'pending';
  save(file, project);
  checkedWithoutRefusals(dir);
  expectHandoffOnlyRefusal(dir, 'HANDOFF_RIG_STEP_PENDING', 'plan.steps[bones].status');
}, 15_000);
