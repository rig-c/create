import { expect, test } from 'bun:test';
import { appendFileSync, cpSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { declaredPartsFiles, readPartsManifest } from '@rig-c/parts/src/parts.ts';
import { JOB_COMMENT_ONLY_ACT_SCHEMA } from '@rig-c/review/job-host';
import { repinNumberedCopy } from '../scripts/check-example-numbered.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { amendmentLapsedSteps } from '../src/amend.ts';
import type { CheckReport, Finding } from '../src/check.ts';
import { commentEntry } from '../src/comment-record.ts';
import { CURRENT_RIG_FILES_SINCE, DIRECTION_OUTPUT_INTEGRITY, DIRECTION_OUTPUT_INTEGRITY_SINCE, sha256 } from '../src/current.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { currentPartsPublicationVersion } from '../src/job-outbox.ts';
import { MOTION_LOOP_SEAM_POLICY_PATH } from '../src/motion-loop-seam.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { decodeReviewAct } from '../src/review-act.ts';
import { SIGNOFF_PARTS_PUBLICATION_SINCE } from '../src/signoff-target.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { arr, copyLegacyCurrentExample, fixture, obj, retainSignoffs, step } from './fixtures.ts';
import { run, tempDir } from './helpers.ts';

const RIG_FILES_CUTOFF = Date.parse(CURRENT_RIG_FILES_SINCE);
const COMMAND_NOW = Math.max(EXAMPLE_NOW, RIG_FILES_CUTOFF + 1000);
const NOW = new Date(COMMAND_NOW).toISOString();
const RIG_CONFIG = 'specs/rig/config.json';
const RIG_MODEL = 'outputs/rig/check/build/skeleton.model.json';
const PARTS_MANIFEST = 'outputs/parts/rig/parts.json';
const OPEN_COMMENT = { code: 'OUTPUT_COMMENT_OPEN', path: 'comments[0]' };
const CHANGED_RIG_FILES = { code: 'CURRENT_RIG_FILES_CHANGED', path: 'current.rig.files' };
type FindingKey = Pick<Finding, 'code' | 'path'>;

const currentProject = () => fixture(undefined, 'example-current/project.json');
const load = (file: string): JsonObject => JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
const save = (file: string, record: JsonObject): void => writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
const binding = (dir: string, path: string) => ({ path, sha256: sha256(readFileSync(join(dir, path))) });
const cliAt = (dir: string, at: string, ...args: string[]) => run([process.execPath, join(import.meta.dir, 'cli-at.ts'), at, ...args], dir, {});
const cli = (dir: string, ...args: string[]) => cliAt(dir, NOW, ...args);
const check = (dir: string) => cli(dir, 'interview', '--check', '--json');

function retainMotionBoundary(project: JsonObject): void {
  project.stage = 'motion';
  project.advances = arr(project.advances).filter(move => !['direction', 'accepted'].includes(String(obj(move).stage)));
  retainSignoffs(project, signoff => signoff.stage !== 'direction-review');
  delete obj(project.current).direction;
  const plan = obj(project.plan);
  plan.steps = arr(plan.steps).filter(row => obj(row).phase === 'rig');
  const interview = obj(project.interview);
  interview.step_plans = arr(interview.step_plans).filter(row => obj(row).step !== 'direction');
}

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

function expectClean(dir: string, expectedHandoff: JsonObject, rigArgs: string[] = []): void {
  checkedWithoutRefusals(dir);
  const handedOff = cli(dir, 'handoff', '--json', ...rigArgs);
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(0);
  expect(JSON.parse(handedOff.stdout)).toMatchObject({ ok: true, ...expectedHandoff });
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

function plantPartsPublicationTime(dir: string, project: JsonObject, beforeCutoff: boolean, clock: 'published_at' | 'observed_at'): FindingKey {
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

const DIRECTION_ROOT = 'outputs/direction';
const DIRECTION_REPORT = `${DIRECTION_ROOT}/check/check.json`;
const DIRECTION_CONTACT = `${DIRECTION_ROOT}/check/contact.png`;
const directionRecord = (dir: string) => obj(obj(load(join(dir, 'project.json')).current).direction);

function directionFileField(dir: string, filename: string): string {
  const index = arr(directionRecord(dir).files).findIndex(file => obj(file).path === filename);
  expect(index).toBeGreaterThanOrEqual(0);
  return `current.direction.files[${index}]`;
}

test('handoff and check refuse a changed direction report, missing file or missing output tree under #1488', () => {
  const dir = currentProject();
  // The optional seam policy independently checks the report. Exercise the general output check.
  rmSync(join(dir, MOTION_LOOP_SEAM_POLICY_PATH), { force: true });
  const staged = `${DIRECTION_ROOT}.next`;
  cpSync(join(dir, DIRECTION_ROOT), join(dir, staged), { recursive: true });
  writeFileSync(join(dir, staged, 'synthetic-evidence.txt'), 'Additional synthetic producer evidence.\n');
  const at = new Date(Math.max(Date.parse(DIRECTION_OUTPUT_INTEGRITY_SINCE), Date.parse(String(directionRecord(dir).at)) + 1000)).toISOString();
  const recorded = cliAt(dir, at, 'record', 'direction', '--from', staged, '--direction', CURRENT_DIRECTION_PATH);
  expect(recorded.code, recorded.stderr || recorded.stdout).toBe(0);
  expect(directionRecord(dir).at).toBe(at);
  expectClean(dir, { record: 'current.rig' });

  const controls: [string, (copy: string) => void][] = [
    ['current.direction.report', copy => {
      const file = join(copy, DIRECTION_REPORT);
      const report = load(file);
      expect(report.PASS).toBe(true);
      report.PASS = false;
      save(file, report);
    }],
    ['current.direction.report', copy => appendFileSync(join(copy, DIRECTION_REPORT), '\n')],
    [directionFileField(dir, DIRECTION_CONTACT), copy => rmSync(join(copy, DIRECTION_CONTACT))],
    ['current.direction.files[0]', copy => renameSync(join(copy, DIRECTION_ROOT), join(copy, 'unavailable-direction'))],
  ];
  for (const [path, damage] of controls) {
    const copy = join(tempDir(), 'project');
    cpSync(dir, copy, { recursive: true });
    damage(copy);
    expectParity(copy, [{ code: DIRECTION_OUTPUT_INTEGRITY, path }]);
  }
});

test('handoff keeps the shared direction integrity warning for a pre-cutoff recording', () => {
  const dir = join(tempDir(), 'project');
  copyLegacyCurrentExample(dir);
  expect(Date.parse(String(directionRecord(dir).at))).toBeLessThan(Date.parse(DIRECTION_OUTPUT_INTEGRITY_SINCE));
  expectClean(dir, { record: 'current.rig' });
  // Run records are excluded from files_sha256, so this leaves the historical target intact.
  const receipt = `${DIRECTION_ROOT}/compose-run.json`;
  const path = directionFileField(dir, receipt);
  rmSync(join(dir, receipt));
  const report = checkedWithoutRefusals(dir);
  const finding = report.warnings.find(row => row.code === DIRECTION_OUTPUT_INTEGRITY);
  expect(finding).toMatchObject({ code: DIRECTION_OUTPUT_INTEGRITY, path });
  const handedOff = cli(dir, 'handoff', '--json');
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(0);
  expect(JSON.parse(handedOff.stdout).warnings).toContainEqual(finding);
});

test.each(['published_at', 'observed_at'] as const)('stored Parts publication uses %s and the signoff write cutoff', clock => {
  // This copy has fixed historical output times even after the current example is regenerated.
  const dir = join(tempDir(), 'project');
  copyLegacyCurrentExample(dir);
  const baselineWarnings = checkedWithoutRefusals(dir).warnings;
  const file = join(dir, 'project.json');
  const project = load(file);
  const legacy = structuredClone(project);
  const warning = plantPartsPublicationTime(dir, legacy, true, clock);
  save(file, legacy);
  expect(findingKeys(checkedWithoutRefusals(dir).warnings)).toEqual(findingKeys([...baselineWarnings, warning]));
  expectClean(dir, { record: 'current.rig' });

  const refusal = plantPartsPublicationTime(dir, project, false, clock);
  save(file, project);
  expectParity(dir, [refusal]);

  const signoff = obj(arr(project.signoffs).at(-1));
  signoff.said_at = obj(signoff.parts_publication)[clock]!;
  if (clock === 'published_at') obj(signoff.parts_publication).observed_at = NOW;
  save(file, project);
  expect(checkedWithoutRefusals(dir).warnings).toEqual(baselineWarnings);
  expectClean(dir, { record: 'current.rig' });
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

function expectHandoffOnlyRefusal(dir: string, code: string, detail: string, ...args: string[]): void {
  const handedOff = cli(dir, 'handoff', ...args);
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(1);
  expect(handedOff.stderr).toContain(`rig-create: ${code}:`);
  expect(handedOff.stderr).toContain(detail);
}

test('#1489 substituted rig files warn before the rig cutoff and refuse check and JSON handoff at the cutoff', () => {
  const dir = fixture(project => {
    retainMotionBoundary(project);
    retainSignoffs(project, signoff => signoff.stage !== 'rig-review');
    const current = obj(project.current);
    delete current.motion;
    obj(current.rig).at = new Date(RIG_FILES_CUTOFF - 1).toISOString();
    for (const item of arr(obj(obj(project.interview).post).items).map(obj)) {
      item.guide = null;
      item.history = [];
    }
  }, 'example-current/project.json');
  expectClean(dir, { record: 'current.rig' });

  // Substitute two real producer files while leaving the recorded rig inventory intact.
  const checkedDirection = join(dir, 'outputs/direction/check');
  expect(load(join(checkedDirection, 'check.json'))).toMatchObject({ PASS: true });
  for (const name of ['skeleton.json', 'skeleton.model.json']) {
    const original = join(dir, 'outputs/rig/check/build', name);
    const alternate = join(checkedDirection, 'build', name);
    expect(sha256(readFileSync(alternate))).not.toBe(sha256(readFileSync(original)));
    cpSync(alternate, original);
  }
  const historical = checkedWithoutRefusals(dir);
  expect(findingKeys(historical.warnings.filter(({ code }) => code === CHANGED_RIG_FILES.code))).toEqual([CHANGED_RIG_FILES]);
  expectHandoffOnlyRefusal(dir, CHANGED_RIG_FILES.code, `${CHANGED_RIG_FILES.path}:`, '--json');

  const file = join(dir, 'project.json');
  const project = load(file);
  obj(obj(project.current).rig).at = new Date(RIG_FILES_CUTOFF).toISOString();
  save(file, project);
  expectParity(dir, [CHANGED_RIG_FILES]);
}, 15_000);

test('documented handoff-only exception: OUTPUT_STALE for current.rig is a check warning', () => {
  const dir = currentProject();
  expectClean(dir, { record: 'current.rig' });
  appendFileSync(join(dir, RIG_CONFIG), '\n');
  const report = checkedWithoutRefusals(dir);
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
  expectHandoffOnlyRefusal(dir, 'OUTPUT_STALE', 'current.rig:');
}, 15_000);

test('#1489 an open output comment warns on check and direction advance while handoff refuses', () => {
  // Keep the answered post choice so check can isolate the open comment after the move.
  const dir = fixture(retainMotionBoundary, 'example-current/project.json');
  expectClean(dir, { record: 'current.rig' });
  const file = join(dir, 'project.json');
  const project = load(file);
  retainComment(dir, project, 'rig', new Date(COMMAND_NOW - 1000).toISOString());
  save(file, project);

  const motion = checkedWithoutRefusals(dir);
  expect(motion.stage).toBe('motion');
  expect(findingKeys(motion.warnings)).toContainEqual(OPEN_COMMENT);
  expect(motion.comments).toContainEqual(expect.objectContaining({ comment: 0, closed: false }));
  const text = cli(dir, 'interview', '--check');
  expect(text.code, text.stderr || text.stdout).toBe(0);
  expect(text.stdout).toMatch(/^open output comments: /m);
  expectHandoffOnlyRefusal(dir, OPEN_COMMENT.code, 'project.json.comments[0]:');

  const advanced = cli(dir, 'advance', 'direction', '--json');
  expect(advanced.code, advanced.stderr || advanced.stdout).toBe(0);
  expect(advanced.stderr).toContain('WARN OUTPUT_COMMENT_OPEN');
  const receipt = JSON.parse(advanced.stdout) as JsonObject;
  expect(receipt).toMatchObject({ from_stage: 'motion', stage: 'direction' });
  const persisted = load(file);
  expect(persisted.stage).toBe('direction');
  expect(arr(persisted.advances).at(-1)).toEqual(receipt);
  const direction = checkedWithoutRefusals(dir);
  expect(direction.stage).toBe('direction');
  expect(findingKeys(direction.warnings)).toContainEqual(OPEN_COMMENT);
  expect(direction.comments).toContainEqual(expect.objectContaining({ comment: 0, closed: false }));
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
