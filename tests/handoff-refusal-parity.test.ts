import { beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { declaredPartsFiles, readPartsManifest } from '@rig-c/parts/src/parts.ts';
import { readPng, writePng } from '@rig-c/parts/src/raster/png.ts';
import { JOB_COMMENT_ONLY_ACT_SCHEMA, type JobOwnerHost } from '@rig-c/review/job-host';
import { repinNumberedCopy } from '../scripts/check-example-numbered.ts';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { generateExampleCurrent } from '../scripts/generate-example-current.ts';
import { amendmentLapsedSteps } from '../src/amend.ts';
import type { CheckReport, Finding } from '../src/check.ts';
import { OUTPUT_COMMENT_UNINGESTED_SINCE } from '../src/check-review-comments.ts';
import { choiceVerbatim } from '../src/choices.ts';
import { commentEntry } from '../src/comment-record.ts';
import { CURRENT_PARTS_PUBLICATION_CHANGED, CURRENT_PARTS_PUBLICATION_SINCE, CURRENT_RIG_FILES_SINCE, DIRECTION_OUTPUT_INTEGRITY, DIRECTION_OUTPUT_INTEGRITY_SINCE, sha256 } from '../src/current.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { openCreateJob, openCurrentPublication } from '../src/job-host.ts';
import { currentPartsPublicationVersion, JOB_BINDING_FILE, jobHash, jobPrivateRoot, publicationVersionHash, readWriterBinding, writePrivateJson } from '../src/job-outbox.ts';
import { inspectCurrentPublication } from '../src/job-publication.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { MOTION_LOOP_SEAM_POLICY_PATH } from '../src/motion-loop-seam.ts';
import type { NextReport } from '../src/next.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { entryReference, referenceArgument } from '../src/plan-bar-amendments.ts';
import { decodeReviewAct } from '../src/review-act.ts';
import { shellWord } from '../src/shell-word.ts';
import { SIGNOFF_RECORD_TIME } from '../src/signoff-target.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { arr, copyLegacyCurrentExample, fixture, obj, retainSignoffs, setRigPartsPublicationStamp, step } from './fixtures.ts';
import { gitEnv, run, tempDir } from './helpers.ts';

const RIG_FILES_CUTOFF = Date.parse(CURRENT_RIG_FILES_SINCE);
const COMMAND_NOW = Math.max(EXAMPLE_NOW, RIG_FILES_CUTOFF + 1000);
const NOW = new Date(COMMAND_NOW).toISOString();
const RIG_CONFIG = 'specs/rig/config.json';
const RIG_MODEL = 'outputs/rig/check/build/skeleton.model.json';
const PARTS_MANIFEST = 'outputs/parts/rig/parts.json';
const PARTS_CONFIG = 'specs/rig/assemble.json';
const PARTS_STAGING = 'outputs/parts.next';
const PARTS_PUBLICATION = { code: CURRENT_PARTS_PUBLICATION_CHANGED, path: 'current.parts' };
const PARTS_MEMBERSHIP = { code: 'RIG_PARTS_MEMBERSHIP_CHANGED', path: 'current.rig' };
const OPEN_COMMENT = { code: 'OUTPUT_COMMENT_OPEN', path: 'comments[0]' };
const CHANGED_RIG_FILES = { code: 'CURRENT_RIG_FILES_CHANGED', path: 'current.rig.files' };
const POST_PICK_PATH = 'interview.post.items[post_composition].guide';
const PICK_CHRONOLOGY = 'POST_COMPOSITION_PICK_CHRONOLOGY';
const DIRECTION_UNPUBLISHED = { code: 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', path: 'current.direction' };
const SEEDED_REFUSAL = { code: 'ADVANCE_ACCEPTED_SEEDED_PUBLICATION_REFUSED', path: 'generator_provenance' };
const GENERATOR_NOTICE = 'generated example: publications are seeded';
type FindingKey = Pick<Finding, 'code' | 'path'>;

const currentProject = () => fixture(undefined, 'example-current/project.json');
const load = (file: string): JsonObject => JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
const save = (file: string, record: JsonObject): void => writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
const binding = (dir: string, path: string) => ({ path, sha256: sha256(readFileSync(join(dir, path))) });
const cliAt = (dir: string, at: string, env: Record<string, string>, ...args: string[]) =>
  run([process.execPath, join(import.meta.dir, 'cli-at.ts'), at, ...args], dir, env);
const cli = (dir: string, ...args: string[]) => cliAt(dir, NOW, {}, ...args);
const check = (dir: string) => cli(dir, 'interview', '--check', '--json');
/** The worked example's events follow the shared cutoff, so a later write must follow them too. */
function afterRecordedEvents(dir: string, floor: string): string {
  const instants = [...readFileSync(join(dir, 'project.json'), 'utf8').matchAll(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g)]
    .map(match => Date.parse(match[0]));
  return new Date(Math.max(Date.parse(floor), ...instants.map(at => at + 1_000))).toISOString();
}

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
  expect(checked.code, checked.stdout || checked.stderr).toBe(0);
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

function expectParity(dir: string, expected: FindingKey[], rigArgs: string[] = []): CheckReport {
  return expectParityResults(check(dir), cli(dir, 'handoff', '--json', ...rigArgs), expected);
}

function expectParityResults(checked: ReturnType<typeof run>, handedOff: ReturnType<typeof run>, expected: FindingKey[]): CheckReport {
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

test('#1527 a changed recorded part image refuses check and handoff and next restores it', () => {
  const dir = generateExampleCurrent(join(realpathSync(tempDir()), 'walk'), 'post_composition', undefined, false);
  const env = gitEnv();
  const recorded = run(['git', 'log', '-1', '--format=%H', '--grep=^parts:'], dir, env);
  expect(recorded.code, recorded.stderr).toBe(0);
  expect(recorded.stdout.trim()).toMatch(/^[a-f0-9]{40}$/);
  const checkout = run(['git', 'checkout', '--detach', '--quiet', recorded.stdout.trim()], dir, env);
  expect(checkout.code, checkout.stderr).toBe(0);

  const file = 'outputs/parts/rig/parts/lantern.png';
  const bytes = readFileSync(join(dir, 'project.json'));
  const project = load(join(dir, 'project.json'));
  expect(project.stage).toBe('parts');
  expect(Object.keys(obj(project.current))).toEqual(['parts']);
  const files = arr(obj(obj(project.current).parts).files).map(obj);
  const index = files.findIndex(row => row.path === file);
  expect(index).toBeGreaterThanOrEqual(0);
  expect(checkedWithoutRefusals(dir).warnings).toEqual([]);
  expectHandoffOnlyRefusal(dir, 'RIG_VERSION_UNACCEPTED', 'current.rig:');

  const image = readPng(join(dir, file));
  image.data[0] = image.data[0]! ^ 1;
  writePng(join(dir, file), image);
  const path = `current.parts.files[${index}]`;
  const report = expectParity(dir, [{ code: 'CURRENT_PART_IMAGE_CHANGED', path }]);
  expect(report.refusals[0]?.message).toContain(file);
  expect(report.refusals[0]?.message).toContain(String(files[index]!.sha256));
  expect(report.refusals[0]?.message).toContain(sha256(readFileSync(join(dir, file))));
  const advance = cli(dir, 'advance', 'rigging', '--retain-parts-check', 'evidence/parts-check-2/parts-check.json');
  expect(advance.code, advance.stderr || advance.stdout).toBe(1);
  expect(advance.stderr).toContain(`CURRENT_PART_IMAGE_CHANGED: ${path}:`);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);

  const next = cli(dir, 'next', '--json');
  const { moves } = JSON.parse(next.stdout) as NextReport;
  const move = moves.find(move => move.field === path);
  expect(move?.command).toContain(`restore --source=${recorded.stdout.trim()} --worktree`);
  const restored = run(['sh', '-ec', move!.command!], dir, env);
  expect(restored.code, restored.stderr).toBe(0);
  expect(sha256(readFileSync(join(dir, file)))).toBe(String(files[index]!.sha256));
  expect(checkedWithoutRefusals(dir).warnings).toEqual([]);
  expectHandoffOnlyRefusal(dir, 'RIG_VERSION_UNACCEPTED', 'current.rig:');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test.each([
  ['constraints', 'physics_declaration_required', 'PLANNED_RIG_PHYSICS_UNDECLARED', 'plan.steps[constraints].physics_required'],
  ['seethrough', 'bound_layers_required', 'PLANNED_SEETHROUGH_LAYERS_MISSING', 'plan.steps[seethrough]'],
] as const)('handoff keeps the shared warning for unstamped %s completed after the old cutoff', (id, stamp, code, path) => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  retainMotionBoundary(project);
  const row = step(project, id);
  const current = obj(project.current);
  const doneAt = id === 'constraints' ? Date.parse(String(obj(current.rig).at)) + 2 : Date.parse(String(obj(current.parts).at)) - 1;
  expect(doneAt).toBeGreaterThan(Date.parse('2026-12-03T18:00:00Z'));
  if (id === 'constraints') {
    // The earlier constraints completion belongs to a rig recorded before the count stamp existed.
    delete obj(current.rig).physics_constraint_count_required;
    delete row.physics_required;
    // Keep the Parts stamp and rebind the synthetic signoff and post options to that rig.
    setRigPartsPublicationStamp(dir, project, true);
  } else project.derived = [];
  Object.assign(row, {
    does: `Prepare synthetic ${id}.`,
    produces: `Synthetic ${id} evidence.`,
    status: 'done',
    status_history: [
      { schema: 'rig-create/step-status@2', from_status: 'pending', status: 'in-progress',
        by: 'agent', at: new Date(doneAt - 1).toISOString() },
      { schema: 'rig-create/step-status@2', from_status: 'in-progress', status: 'done',
        by: 'agent', at: new Date(doneAt).toISOString() },
    ],
  });
  save(file, project);
  const { checkReport, handoffReport } = expectClean(dir, { record: 'current.rig' });
  const key = { code, path };
  const warning = checkReport.warnings.find(({ code }) => code === key.code);
  expect(warning?.path).toBe(path);
  expect(warning?.message).toContain('The completion stands.');
  expect(warning?.message).toContain(id === 'constraints'
    ? 'To record one, run rig-create plan revise constraints --physics-required --by agent'
    : 'To bind one, use an authored PSD');
  expect(handoffReport.warnings).toContainEqual(warning);

  obj(arr(row.status_history).at(-1))[stamp] = true;
  save(file, project);
  expectParity(dir, [key]);

  if (id !== 'constraints') return;
  row.physics_required = 'false';
  save(file, project);
  expectParity(dir, [key]);

  row.physics_required = true;
  save(file, project);
  expectParity(dir, [{ ...key, code: 'PLANNED_RIG_PHYSICS_MISSING' }]);
});

test('#1521 a pending physics step cannot record zero constraints and a stamped rig refuses the same evidence at rest', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  retainMotionBoundary(project);
  retainSignoffs(project, signoff => signoff.stage !== 'rig-review');
  const post = obj(obj(project.interview).post);
  arr(post.items).map(obj).find(item => item.id === 'post_composition')!.guide = null;
  const row = step(project, 'constraints');
  Object.assign(row, { does: 'Prepare synthetic constraints.', produces: 'Physics evidence.',
    status: 'pending', physics_required: true });
  const rig = obj(obj(project.current).rig);
  // Start from the earlier recording that warns on zero constraints, then stamp it below to exercise refusal.
  delete rig.physics_constraint_count_required;
  save(file, project);
  const key = { code: 'PLANNED_RIG_PHYSICS_MISSING', path: 'plan.steps[constraints].physics_required' };
  const { checkReport, handoffReport } = expectClean(dir, { record: 'current.rig' });
  const warning = checkReport.warnings.find(finding => finding.code === key.code);
  expect(warning).toMatchObject({ ...key, message: expect.stringContaining('earlier release') });
  expect(handoffReport.warnings).toContainEqual(warning);

  cpSync(join(dir, 'outputs/rig'), join(dir, 'outputs/rig.next'), { recursive: true });
  const producerReport = 'check/build-report.json';
  const liveReport = binding(dir, `outputs/rig/${producerReport}`);
  const stagedReport = binding(dir, `outputs/rig.next/${producerReport}`);
  const expectRecordRefusal = () => {
    const original = readFileSync(file);
    const refused = cliAt(dir, afterRecordedEvents(dir, NOW), {}, 'record', 'rig', '--from', 'outputs/rig.next',
      '--config', RIG_CONFIG);
    expect(refused.code, refused.stdout || refused.stderr).toBe(1);
    expect(refused.stderr).toContain(key.code);
    expect(readFileSync(file)).toEqual(original);
    expect(binding(dir, liveReport.path)).toEqual(liveReport);
    expect(binding(dir, stagedReport.path)).toEqual(stagedReport);
  };
  expectRecordRefusal();

  rig.physics_constraint_count_required = true;
  save(file, project);
  expectParity(dir, [key]);
  expectRecordRefusal();

  delete row.physics_required;
  save(file, project);
  expectParity(dir, [{ ...key, code: 'PLANNED_RIG_PHYSICS_UNDECLARED' }]);
});

test('#1521 removing the feedback bound to a physics declaration refuses check and handoff', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  retainMotionBoundary(project);
  save(file, project);
  const at = afterRecordedEvents(dir, NOW);
  const runWriter = (...args: string[]) => {
    const result = cliAt(dir, at, {}, ...args);
    expect(result.code, result.stderr || result.stdout).toBe(0);
  };
  runWriter('plan', 'propose', 'rigging', '--file', 'plans/rigging.md', '--by', 'agent', '--no-physics-required');
  writeFileSync(join(dir, 'feedback.txt'), 'Keep the rig without physics as proposed.\n');
  runWriter('plan', 'feedback', 'rigging', '--owner-chat', 'feedback.txt', '--by', 'owner',
    '--said-at', at, '--relayed-by', 'agent');
  runWriter('plan', 'revise', 'constraints', '--by', 'agent', '--no-physics-required');
  const stamped = load(file);
  const proposal = arr(obj(stamped.interview).step_plans).map(obj).findLast(plan => plan.step === 'rigging');
  expect(proposal?.feedback).toHaveLength(1);
  expect(obj(stamped.plan).rig_physics_declaration).toMatchObject({ feedback: { index: 0 } });
  proposal!.feedback = [];
  save(file, stamped);
  const checked = cliAt(dir, at, {}, 'interview', '--check', '--json');
  const handedOff = cliAt(dir, at, {}, 'handoff', '--json');
  expectParityResults(checked, handedOff, [{ code: 'PLAN_PHYSICS_BINDING_INVALID', path: 'plan.rig_physics_declaration' }]);
});

/** Retain a synthetic owner act and its comment projection without a live Review job. */
function retainComment(dir: string, project: JsonObject, output: 'rig' | 'parts' | null, at: string, parts: JsonObject | null = null, shown?: JsonObject): string {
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
  project.comment_closures = [{
    ...keepComment(actSha), by: 'owner', source: OWNER_CHAT_SOURCE, answers_comment: actSha,
    owner_words: 'Keep the displayed synthetic Parts.', said_at: NOW, relayed_by: 'operator',
  }];
}

function plantPartsPublicationTime(
  dir: string, project: JsonObject, clock: 'published_at' | 'observed_at',
  stamp: true | typeof SIGNOFF_RECORD_TIME | undefined, at = NOW,
): FindingKey {
  const signoffs = arr(project.signoffs);
  const original = obj(signoffs.find(signoff => obj(signoff).stage === 'parts-review'));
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
  const signature: JsonObject = { ...original, at, said_at: saidAt, verbatim: 'I approve the synthetic Parts publication.', parts_publication: publication };
  if (stamp === undefined) delete signature.relay_chronology_checked;
  else signature.relay_chronology_checked = stamp;
  signoffs.push(signature);
  return { code: 'SIGNOFF_PARTS_PUBLICATION_INVALID', path: field };
}

function plantPostPickChronology(dir: string, project: JsonObject, historical: boolean): void {
  const item = arr(obj(obj(project.interview).post).items).map(obj).find(row => row.id === 'post_composition')!;
  const original = obj(item.guide);
  const set = load(join(dir, String(obj(obj(original.choice).set).path)));
  const draftedAt = Date.parse(String(set.drafted_at));
  const registeredAt = Math.max(draftedAt + 1, Date.parse(String(original.said_at)));
  const at = Date.parse(String(original.at)) + 1;
  const valid = structuredClone(original);
  valid.at = new Date(at + 1).toISOString();
  valid.said_at = new Date(registeredAt).toISOString();
  // Preserve the retained direction citation when adding the choice stamp.
  valid.owner_words = original.verbatim!;
  obj(valid.choice).registered_at = new Date(registeredAt).toISOString();
  const early = { ...valid, at: new Date(at).toISOString(), said_at: new Date(registeredAt - 1).toISOString() };
  item.history = historical ? [original, early] : [original];
  item.guide = historical ? valid : early;
}

const currentCases: [string, (dir: string, project: JsonObject) => void, FindingKey[]][] = [
  ['current post-composition pick chronology', (dir, project) => plantPostPickChronology(dir, project, false),
    [{ code: PICK_CHRONOLOGY, path: `${POST_PICK_PATH}.said_at` }]],
  ['historical post-composition pick chronology', (dir, project) => plantPostPickChronology(dir, project, true),
    [{ code: PICK_CHRONOLOGY, path: `${POST_PICK_PATH}.history[1].said_at` }]],
  ['plan chronology', (_dir, project) => {
    step(project, 'composition').drafted_at = obj(project.plan).drafted_at!;
  }, [{ code: 'PLAN_STEP_PREDATES_ANSWER', path: 'plan.steps[composition]' }]],
  ['invalid comment closure', (dir, project) => {
    const actSha = retainComment(dir, project, 'rig', NOW);
    project.comment_closures = [{ ...keepComment(actSha), reason: '' }];
    obj(arr(project.advances).at(-1)).comment_dispositions = [];
  }, [OPEN_COMMENT, { code: 'COMMENT_CLOSURE_INVALID', path: 'comment_closures[0]' }]],
  ['Parts membership on a stamped rig', (dir, project) => {
    plantPartsMembership(dir, project);
    setRigPartsPublicationStamp(dir, project, true);
  }, [PARTS_MEMBERSHIP]],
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

test('handoff and check warn on Parts membership for an unstamped 3.0.0 rig recorded after the former cutoff', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const rig = obj(obj(project.current).rig);
  expect(Date.parse(String(rig.at))).toBeGreaterThan(Date.parse('2026-12-04T05:00:00Z'));
  setRigPartsPublicationStamp(dir, project, false);
  plantPartsMembership(dir, project);
  save(file, project);

  const { checkReport, handoffReport } = expectClean(dir, { record: 'current.rig' });
  const warning = { ...PARTS_MEMBERSHIP, message: expect.stringContaining('This rig was written by an earlier release, so check and handoff only warn; advancing the project is refused until the repair above.') };
  expect(checkReport.warnings.filter(finding => finding.code === PARTS_MEMBERSHIP.code)).toEqual([warning]);
  expect(handoffReport.warnings?.filter(finding => finding.code === PARTS_MEMBERSHIP.code)).toEqual([warning]);
});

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
  const at = afterRecordedEvents(dir, DIRECTION_OUTPUT_INTEGRITY_SINCE);
  const recorded = cliAt(dir, at, {}, 'record', 'direction', '--from', staged, '--direction', CURRENT_DIRECTION_PATH);
  expect(recorded.code, recorded.stderr || recorded.stdout).toBe(0);
  expect(directionRecord(dir).at).toBe(at);
  // The re-recorded direction is not the one the acceptance cites until it is published and accepted again.
  expectParity(dir, [DIRECTION_UNPUBLISHED]);

  // The composed direction's motion-seams gate also binds the check report, so a
  // changed report refuses there as well. Integrity still names the record path.
  const seamsReport = { code: 'DIRECTION_MOTION_SEAMS_BINDING', path: 'outputs/direction/check/check.json' };
  const controls: [string, (copy: string) => void, FindingKey[]][] = [
    ['current.direction.report', copy => {
      const file = join(copy, DIRECTION_REPORT);
      const report = load(file);
      expect(report.PASS).toBe(true);
      report.PASS = false;
      save(file, report);
    }, [seamsReport]],
    ['current.direction.report', copy => appendFileSync(join(copy, DIRECTION_REPORT), '\n'), [seamsReport]],
    [directionFileField(dir, DIRECTION_CONTACT), copy => rmSync(join(copy, DIRECTION_CONTACT)), []],
    ['current.direction.files[0]', copy => renameSync(join(copy, DIRECTION_ROOT), join(copy, 'unavailable-direction')),
      [{ code: 'DIRECTION_MOTION_SEAMS_BINDING', path: 'outputs/direction/motion-seams/report.json' }]],
  ];
  for (const [path, damage, alsoRefused] of controls) {
    const copy = join(tempDir(), 'project');
    cpSync(dir, copy, { recursive: true });
    damage(copy);
    expectParity(copy, [{ code: DIRECTION_OUTPUT_INTEGRITY, path }, ...alsoRefused, DIRECTION_UNPUBLISHED]);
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

test.each(['published_at', 'observed_at'] as const)('#1523 stored Parts publication uses %s and the signoff stamp', clock => {
  // This copy has fixed historical output times even after the current example is regenerated.
  const dir = join(tempDir(), 'project');
  copyLegacyCurrentExample(dir);
  const baselineWarnings = checkedWithoutRefusals(dir).warnings;
  const file = join(dir, 'project.json');
  const project = load(file);
  // The old boolean stamp attested the verified finish. It does not opt in to
  // the publication refusal, including at times before the previous cutoff.
  for (const [stamp, at] of [[undefined, NOW], [true, '2026-12-04T11:59:59.999Z'], [true, NOW]] as const) {
    const legacy = structuredClone(project);
    const warning = plantPartsPublicationTime(dir, legacy, clock, stamp, at);
    save(file, legacy);
    const warned = expectClean(dir, { record: 'current.rig' });
    expect(findingKeys(warned.checkReport.warnings)).toEqual(findingKeys([...baselineWarnings, warning]));
    expect(findingKeys(warned.handoffReport.warnings ?? [])).toContainEqual(warning);
  }

  const refusal = plantPartsPublicationTime(dir, project, clock, SIGNOFF_RECORD_TIME);
  save(file, project);
  expectParity(dir, [refusal]);

  const signoff = obj(arr(project.signoffs).at(-1));
  signoff.said_at = obj(signoff.parts_publication)[clock]!;
  if (clock === 'published_at') obj(signoff.parts_publication).observed_at = NOW;
  save(file, project);
  expect(checkedWithoutRefusals(dir).warnings).toEqual(baselineWarnings);
  expectClean(dir, { record: 'current.rig' });
}, 30_000);

// Build the same record, package and owner-only acknowledgment bindings that a
// local Review publication leaves. No Review server or credentials are needed.
function partsPublicationFixture(signed: boolean, legacy = false) {
  // The retained legacy copy dates every event before the cutoff, so a record can precede it.
  const dir = legacy ? join(tempDir(), 'project') : currentProject();
  if (legacy) copyLegacyCurrentExample(dir);
  const env = gitEnv({ name: 'Synthetic Parts owner', email: 'parts@example.invalid' });
  const git = (...args: string[]): void => {
    const result = run(['git', ...args], dir, env);
    expect(result.code, result.stderr || result.stdout).toBe(0);
  };
  git('init', '-q');
  git('add', '--', '.gitignore', 'evidence', 'inputs', 'outputs/parts', 'project.json', 'specs');
  const publish = (generation: number, at: string): string => {
    const bytes = readFileSync(join(dir, 'project.json'));
    const digest = sha256(bytes);
    const result = { path: 'review-live.json', selector: { kind: 'current', output: 'parts', record: digest } } as const;
    const inspection = inspectCurrentPublication(dir, load(join(dir, 'project.json')), 'parts', digest);
    expect(inspection.parts).toBeDefined();
    writeFileSync(join(dir, result.path), inspection.manifestBytes);
    git('add', '--', result.path);
    git('commit', '-qm', `publish: current parts ${digest.slice(0, 12)}`);
    const jobId = 'synthetic-parts-handoff';
    const publicationId = `parts-display-${generation}`;
    const key = jobHash(JSON.stringify([jobId, publicationId]));
    writePrivateJson(join(jobPrivateRoot(dir), 'acknowledged-publications', `${key}.json`), {
      schema: 'rig-create/job-acknowledged@1', jobId, publicationId, generation, requestId: publicationId, result,
      versionHash: publicationVersionHash(bytes, result),
      partsDisplay: { sourceHash: sha256(publicationId), parts: inspection.parts, publishedAt: at, observedAt: at },
    });
    return publicationId;
  };
  const write = (at: string, ...args: string[]) => cliAt(dir, at, env, ...args);
  const sign = (at: string, saidAt: string, ...args: string[]) => write(at, 'signoff', 'parts-review', '--json', '--by', 'owner',
    '--relayed-by', 'operator', '--owner-chat', 'parts-owner.txt', '--said-at', saidAt, ...args);
  const project = load(join(dir, 'project.json'));
  const publishedAt = offset(String(obj(arr(project.advances).at(-1)).at), 1_000);
  publish(1, publishedAt);
  writeFileSync(join(dir, 'parts-owner.txt'), 'The Parts set shown in Review is ready.\n');
  if (signed) {
    const original = sign(offset(publishedAt, 1_000), publishedAt);
    expect(original.code, original.stderr).toBe(0);
    const signoff = JSON.parse(original.stdout) as JsonObject;
    expect(obj(arr(load(join(dir, 'project.json')).signoffs).at(-1))).toEqual(signoff);
    expect(signoff.parts_publication).toBeUndefined();
  }
  return { dir, publish, write, sign };
}

function stagePartsChange(dir: string, change: 'names' | 'png' | 'manifest'): void {
  const staged = join(dir, PARTS_STAGING);
  cpSync(join(dir, 'outputs/parts'), staged, { recursive: true });
  const manifestPath = join(staged, 'rig/parts.json');
  const manifest = load(manifestPath);
  const renamed = new Map([['lantern', 'renamed_lantern'], ['torso', 'renamed_torso']]);
  const paths = new Map<string, string>();
  if (change === 'names') {
    for (const part of arr(manifest.parts).map(obj)) part.name = renamed.get(String(part.name)) ?? part.name!;
    for (const [from, to] of renamed) {
      paths.set(`parts/${from}.png`, `parts/${to}.png`);
      renameSync(join(staged, `rig/parts/${from}.png`), join(staged, `rig/parts/${to}.png`));
    }
    save(manifestPath, manifest);
  } else if (change === 'png') {
    const lantern = arr(manifest.parts).map(obj).find(part => String(part.name).endsWith('lantern'))!;
    cpSync(join(staged, 'rig/parts/face.png'), join(staged, `rig/parts/${String(lantern.name)}.png`));
  } else appendFileSync(manifestPath, '\n');

  // These receipt rows seal only the controlled fixture files. The report's
  // passing status and producer measurement fields come from the fixture.
  const runFile = join(staged, 'run.json');
  const receipt = load(runFile);
  for (const row of arr(receipt.outputs).map(obj)) {
    const path = String(row.path);
    const renamedPath = path.startsWith('rig/') ? paths.get(path.slice(4)) : undefined;
    if (renamedPath) row.path = `rig/${renamedPath}`;
    row.sha256 = binding(staged, String(row.path)).sha256;
  }
  save(runFile, receipt);
  const reportPath = join(staged, 'check/parts-check.json');
  const report = load(reportPath);
  for (const row of arr(report.inputs).map(obj)) {
    row.path = paths.get(String(row.path)) ?? row.path!;
    if (row.status === 'read') row.sha256 = binding(staged, `rig/${String(row.path)}`).sha256;
  }
  if (change === 'names') {
    const names = obj(report.parts);
    names.primary = arr(names.primary).map(name => renamed.get(String(name)) ?? name);
  }
  save(reportPath, report);
}

const offset = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString();

test.each(['names', 'png', 'manifest', 'historical', 'unsigned publication'] as const)('signed Parts publication parity for %s', change => {
  const { dir, publish, write, sign } = partsPublicationFixture(change !== 'unsigned publication', change === 'historical');
  expectClean(dir, { record: 'current.rig' });
  const cutoff = CURRENT_PARTS_PUBLICATION_SINCE;
  const at = change === 'historical' ? offset(cutoff, -1) : afterRecordedEvents(dir, cutoff);
  stagePartsChange(dir, change === 'historical' || change === 'unsigned publication' ? 'names' : change);
  const recorded = write(at, 'record', 'parts', '--from', PARTS_STAGING, '--config', PARTS_CONFIG);
  expect(recorded.code, recorded.stderr).toBe(0);

  if (change === 'manifest' || change === 'historical' || change === 'unsigned publication') {
    const report = checkedWithoutRefusals(dir);
    const findings = report.warnings.filter(finding => finding.code === PARTS_PUBLICATION.code);
    expect(findingKeys(findings)).toEqual(change === 'historical' ? [PARTS_PUBLICATION] : []);
    expectHandoffOnlyRefusal(dir, 'OUTPUT_STALE', 'current.rig:');
    return;
  }
  const finding = expectParity(dir, [PARTS_PUBLICATION]).refusals[0]!;
  expect(finding.message).toContain(change === 'names'
    ? 'Added (2): ["renamed_lantern","renamed_torso"]. Removed (2): ["lantern","torso"]. Changed pixels (0): [].'
    : 'Added (0): []. Removed (0): []. Changed pixels (1): ["lantern"].');
  if (change !== 'names') return;

  const publishedAt = offset(at, 2_000);
  const publication = publish(2, publishedAt);
  const pending = expectParity(dir, [PARTS_PUBLICATION]).refusals[0]!;
  expect(pending.message).toContain(`structure-snapshot, then relay the owner's words with rig-create signoff parts-review --parts-publication ${publication}`);
  const snapshot = write(offset(at, 3_000), 'structure-snapshot');
  expect(snapshot.code, snapshot.stderr).toBe(0);
  const standalone = sign(offset(at, 4_000), publishedAt);
  expect(standalone.code, standalone.stderr).toBe(0);
  expectParity(dir, [PARTS_PUBLICATION]);
  const projectPath = join(dir, 'project.json');
  const before = readFileSync(projectPath);
  const early = sign(offset(at, 5_000), offset(publishedAt, -1), '--parts-publication', publication);
  expect(early.code, early.stderr).toBe(1);
  expect(early.stderr).toContain('SIGNOFF_PARTS_PUBLICATION_INVALID');
  expect(readFileSync(projectPath)).toEqual(before);
  const relayed = sign(offset(at, 5_000), publishedAt, '--parts-publication', publication);
  expect(relayed.code, relayed.stderr).toBe(0);
  checkedWithoutRefusals(dir);
  expectHandoffOnlyRefusal(dir, 'OUTPUT_STALE', 'current.rig:');

  // A later edit is measured from the explicitly signed set, even in a clone
  // whose owner-only publication receipts were left behind.
  rmSync(jobPrivateRoot(dir), { recursive: true });
  stagePartsChange(dir, 'png');
  const later = write(offset(at, 6_000), 'record', 'parts', '--from', PARTS_STAGING, '--config', PARTS_CONFIG);
  expect(later.code, later.stderr).toBe(0);
  expect(expectParity(dir, [PARTS_PUBLICATION]).refusals[0]?.message).toContain(`signed Parts publication ${publication}`);
}, 30_000);

test('#1486 handoff and check key an unapproved no-change closure on its writer, not its date', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const commentAt = Date.parse(NOW) - 10_000;
  const actSha = retainComment(dir, project, 'rig', new Date(commentAt).toISOString());
  // An earlier writer stored no owner-reply fields; it warns even after any cutoff hour.
  const earlier = { ...keepComment(actSha), at: new Date(commentAt + 5_000).toISOString() };
  const finding = { code: 'COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED', path: 'comment_closures[0]' };
  project.comment_closures = [earlier];
  save(file, project);
  expect(findingKeys(checkedWithoutRefusals(dir).warnings)).toEqual([finding]);
  const handedOff = cli(dir, 'handoff', '--json');
  expect(handedOff.code, handedOff.stderr).toBe(0);
  expect(findingKeys(JSON.parse(handedOff.stdout).warnings)).toEqual([finding]);

  // A stamped acceptance also requires a disposition for the comment.
  obj(arr(project.advances).at(-1)).comment_dispositions = [];
  // The owner-reply writer's fields without valid authority refuse at any date.
  project.comment_closures = [{
    ...earlier, by: 'owner', source: OWNER_CHAT_SOURCE, answers_comment: actSha,
    owner_words: 'Keep the displayed synthetic pose.', said_at: new Date(commentAt - 1_000).toISOString(), relayed_by: 'operator',
  }];
  save(file, project);
  expectParity(dir, [OPEN_COMMENT, finding]);

  // The reply fields without the owner's words cannot stand in for the relay.
  const stamped = obj(arr(project.comment_closures)[0]);
  delete stamped.owner_words;
  stamped.said_at = new Date(commentAt + 1_000).toISOString();
  save(file, project);
  expectParity(dir, [OPEN_COMMENT, finding]);

  // A non-agent actor is also the owner-reply writer's stamp: without any reply field it still refuses.
  for (const key of ['answers_comment', 'owner_words', 'said_at', 'relayed_by', 'source']) delete stamped[key];
  expect(stamped.by).toBe('owner');
  save(file, project);
  expectParity(dir, [OPEN_COMMENT, finding]);

  // The earlier writer's row (agent, no reply fields), dated after the cutoff hour, still warns.
  expect((earlier as Record<string, unknown>).by).toBe('agent');
  expect(Date.parse(earlier.at)).toBeGreaterThan(Date.parse(OUTPUT_COMMENT_UNINGESTED_SINCE));
  project.comment_closures = [earlier];
  save(file, project);
  expect(findingKeys(checkedWithoutRefusals(dir).warnings)).toEqual([finding]);
  expect(cli(dir, 'handoff', '--json').code).toBe(0);
}, 15_000);

test('#1487 a stored composition pick is keyed on the options writer stamp, not its date', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const item = arr(obj(obj(project.interview).post).items).map(obj).find(row => row.id === 'post_composition')!;
  const stamped = obj(item.guide);
  const choice = obj(stamped.choice);
  expect(choice.registered_at).toBeDefined();
  const stampFinding = { code: PICK_CHRONOLOGY, path: `${POST_PICK_PATH}.choice.registered_at` };

  // An earlier options writer stored no stamp and the displayed contributions as verbatim.
  const earlierChoice = structuredClone(choice);
  delete earlierChoice.registered_at;
  delete earlierChoice.delegation_reason;
  item.guide = { ...stamped, choice: earlierChoice, verbatim: choiceVerbatim(arr(earlierChoice.picks).map(obj), earlierChoice.note) };
  save(file, project);
  expect(findingKeys(checkedWithoutRefusals(dir).warnings)).toEqual([stampFinding]);
  const handedOff = cli(dir, 'handoff', '--json');
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(0);
  const handoffWarnings = (JSON.parse(handedOff.stdout) as { warnings?: Finding[] }).warnings ?? [];
  expect(findingKeys(handoffWarnings)).toEqual([stampFinding]);
  // The stored honest pick needs nothing: the warning says so and carries no remedy.
  expect(handoffWarnings[0]!.message).toBe(`${stampFinding.path}: the option set was registered by an earlier release, which did not record its registration time. The pick stands; no action is needed.`);

  // A stamp whose registration evidence does not hold refuses at any date.
  const controls: [string, FindingKey][] = [
    [offset(String(stamped.at), 1_000), { code: PICK_CHRONOLOGY, path: `${POST_PICK_PATH}.said_at` }],
    ['invalid', stampFinding],
  ];
  for (const [registeredAt, expected] of controls) {
    item.guide = { ...stamped, choice: { ...choice, registered_at: registeredAt } };
    save(file, project);
    const refused = expectParity(dir, [expected]);
    // Only a stamped set's refusal carries the remedy.
    expect(refused.refusals[0]!.message).toContain("Retain the direction plan and register the inputs and options before showing them, then relay the owner's actual --said-at.");
  }
}, 15_000);

test('#1514 a release-era composition pick can name a plate without a registration time', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const item = arr(obj(obj(project.interview).post).items).map(obj).find(row => row.id === 'post_composition')!;
  const stamped = obj(item.guide);
  const background = arr(project.inputs).map(obj).find(row => row.path === 'inputs/background.png')!;
  delete background.at;
  const choice = structuredClone(obj(stamped.choice));
  delete choice.registered_at;
  expect(Date.parse(String(stamped.at))).toBeGreaterThan(Date.parse('2026-12-04T12:00:00Z'));
  item.guide = { ...stamped, choice, verbatim: choiceVerbatim(arr(choice.picks).map(obj), choice.note) };
  save(file, project);

  const finding = { code: PICK_CHRONOLOGY, path: `${POST_PICK_PATH}.said_at` };
  expect(findingKeys(checkedWithoutRefusals(dir).warnings))
    .toContainEqual(finding);
  const handedOff = cli(dir, 'handoff', '--json');
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(0);
  expect(findingKeys(JSON.parse(handedOff.stdout).warnings)).toEqual([finding]);

  item.guide = stamped;
  save(file, project);
  expectParity(dir, [finding]);
}, 15_000);

test('#1514 a direction plan revised between the pick and its relay warns on a release-era pick', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const item = arr(obj(obj(project.interview).post).items).map(obj).find(row => row.id === 'post_composition')!;
  const stamped = obj(item.guide);
  const choice = structuredClone(obj(stamped.choice));
  delete choice.registered_at;
  const plans = arr(obj(project.interview).step_plans);
  const plan = obj(plans.find(row => obj(row).step === 'direction'));
  plans.push({ ...plan, at: offset(String(stamped.at), -1) });
  item.guide = { ...stamped, choice, verbatim: choiceVerbatim(arr(choice.picks).map(obj), choice.note) };
  save(file, project);

  const finding = { code: PICK_CHRONOLOGY, path: `${POST_PICK_PATH}.said_at` };
  const { checkReport, handoffReport } = expectClean(dir, { record: 'current.rig' });
  for (const warnings of [checkReport.warnings, handoffReport.warnings ?? []]) {
    expect(warnings).toContainEqual(expect.objectContaining({
      ...finding, message: expect.stringContaining('precedes the selected direction plan'),
    }));
  }

  item.guide = stamped;
  save(file, project);
  expectParity(dir, [finding]);
}, 15_000);

test('#1514 a release-era coarse pick time warns in check and handoff', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const item = arr(obj(obj(project.interview).post).items).map(obj).find(row => row.id === 'post_composition')!;
  const stamped = obj(item.guide);
  const choice = structuredClone(obj(stamped.choice));
  delete choice.registered_at;
  const set = load(join(dir, String(obj(choice.set).path)));
  const pick: JsonObject = { ...stamped, choice, said_at: offset(String(set.drafted_at), -1),
    verbatim: choiceVerbatim(arr(choice.picks).map(obj), choice.note) };
  // Model a pick relayed by Create 3.0.0, which did not stamp relay_chronology_checked.
  delete pick.relay_chronology_checked;
  item.guide = pick;
  save(file, project);

  const finding = { code: 'INTERVIEW_PICK_PREDATES_OPTIONS', path: `${POST_PICK_PATH}.said_at` };
  const { checkReport, handoffReport } = expectClean(dir, { record: 'current.rig' });
  expect(findingKeys(checkReport.warnings)).toContainEqual(finding);
  expect(findingKeys(handoffReport.warnings ?? [])).toContainEqual(finding);

  item.guide = { ...pick, relay_chronology_checked: true };
  save(file, project);
  expectParity(dir, [finding]);
}, 15_000);

test('#1514 coarse release-era signoff and plan feedback warn in check and handoff', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const index = arr(project.signoffs).findIndex(row => obj(row).stage === 'parts-review');
  const signature = obj(arr(project.signoffs)[index]);
  // Model a signoff relayed by Create 3.0.0, which did not stamp relay_chronology_checked.
  delete signature.relay_chronology_checked;
  const parts = obj(obj(project.current).parts);
  const run = load(join(dir, String(obj(parts.run).path)));
  signature.said_at = offset(String(run.finished_at), -1);
  const plan = obj(arr(obj(project.interview).step_plans)[0]);
  const feedback: JsonObject = { source: OWNER_CHAT_SOURCE, by: 'owner', relayed_by: 'operator',
    owner_words: 'Keep the proposed parts.', said_at: offset(String(plan.at), -1), at: offset(String(plan.at), 1) };
  plan.feedback = [feedback];
  save(file, project);

  const findings = [
    { code: 'SIGNOFF_PREDATES_OUTPUT', path: `signoffs[${index}].said_at` },
    { code: 'STEP_PLAN_FEEDBACK_PREDATES_PLAN', path: 'interview.step_plans[0].feedback[0]' },
  ];
  const { checkReport, handoffReport } = expectClean(dir, { record: 'current.rig' });
  expect(findingKeys(checkReport.warnings)).toEqual(findingKeys(findings));
  expect(findingKeys(handoffReport.warnings ?? [])).toEqual(findingKeys(findings));

  signature.relay_chronology_checked = true;
  feedback.relay_chronology_checked = true;
  save(file, project);
  expectParity(dir, findings);
}, 15_000);

test('#1523 check and handoff distinguish legacy relays from stamped chronology and restore signed bytes', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const signedAt = afterRecordedEvents(dir, NOW);
  const partsAt = String(obj(obj(project.current).parts).at);
  const index = arr(project.signoffs).length;
  const signature: JsonObject = { stage: 'parts', checkpoint: null, at: signedAt, by: 'owner', verbatim: 'Approve these parts.',
    source: OWNER_CHAT_SOURCE, said_at: partsAt, relayed_by: 'operator', relay_chronology_checked: SIGNOFF_RECORD_TIME };
  arr(project.signoffs).push(signature);
  save(file, project);
  expectClean(dir, { record: 'current.rig' });

  for (const [said, code] of [
    [offset(String(project.created_at), -1), 'SIGNOFF_PREDATES_PROJECT'],
    [offset(partsAt, -1), 'SIGNOFF_PREDATES_OUTPUT'],
  ] as const) {
    signature.said_at = said;
    delete signature.relay_chronology_checked;
    save(file, project);
    const expected = { code, path: `signoffs[${index}].said_at` };
    const legacy = expectClean(dir, { record: 'current.rig' });
    expect(findingKeys(legacy.checkReport.warnings)).toContainEqual(expected);
    expect(findingKeys(legacy.handoffReport.warnings ?? [])).toContainEqual(expected);
    signature.relay_chronology_checked = SIGNOFF_RECORD_TIME;
    save(file, project);
    expectParity(dir, [expected]);
  }

  signature.said_at = partsAt;
  const { source, said_at, relayed_by } = signature;
  for (const key of ['source', 'said_at', 'relayed_by']) delete signature[key];
  save(file, project);
  expectParity(dir, [{ code: 'SIGNOFF_CHRONOLOGY_RELAY_MISSING', path: `signoffs[${index}]` }]);
  Object.assign(signature, { source, said_at, relayed_by });

  retainMotionBoundary(project);
  save(file, project);
  const env = gitEnv({ name: 'Synthetic test', email: 'example@localhost' });
  expect(run(['git', 'init'], dir, env).code).toBe(0);
  expect(run(['git', 'add', '--', 'project.json'], dir, env).code).toBe(0);
  expect(run(['git', 'commit', '-m', 'Keep intact test signoff'], dir, env).code).toBe(0);
  const intact = readFileSync(file);
  signature.said_at = offset(partsAt, -1);
  save(file, project);
  const next = cli(dir, 'next', '--json');
  const report = JSON.parse(next.stdout) as NextReport;
  const refusal = report.refusals.find(row => row.code === 'SIGNOFF_PREDATES_OUTPUT')!;
  expect(report.moves).toContainEqual(expect.objectContaining({ role: 'human', field: refusal.field, command: refusal.fix }));
  const restore = run(['sh', '-c', refusal.fix], dir, { ...env, RIG_CREATE_VERIFIED_COMMIT: 'HEAD' });
  expect(restore.code, restore.stderr).toBe(0);
  expect(readFileSync(file)).toEqual(intact);
  expect(checkedWithoutRefusals(dir).refusals).toEqual([]);
}, 30_000);

test('#1523 a main-era review stamp does not attest the later record-time rule', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const index = arr(project.signoffs).findIndex(row => obj(row).stage === 'parts-review');
  const signature = obj(arr(project.signoffs)[index]);
  const partsAt = String(obj(obj(project.current).parts).at);
  signature.said_at = offset(partsAt, -1);
  signature.relay_chronology_checked = true;
  save(file, project);

  const finding = { code: 'SIGNOFF_PREDATES_OUTPUT', path: `signoffs[${index}].said_at` };
  const legacy = expectClean(dir, { record: 'current.rig' });
  expect(findingKeys(legacy.checkReport.warnings)).toContainEqual(finding);
  expect(findingKeys(legacy.handoffReport.warnings ?? [])).toContainEqual(finding);

  signature.relay_chronology_checked = SIGNOFF_RECORD_TIME;
  save(file, project);
  expectParity(dir, [finding]);
}, 15_000);

test('stored acceptance uses the publication citation to distinguish older writes from invalid evidence', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const acceptance = obj(arr(project.advances).at(-1));
  expect(acceptance).toMatchObject({ from_stage: 'direction', stage: 'accepted', post_not_passed: false });
  const citation = obj(acceptance.direction_publication);
  const clean = expectClean(dir, { record: 'current.rig' });
  expect(findingKeys(clean.checkReport.warnings)).not.toContainEqual(DIRECTION_UNPUBLISHED);
  expect(findingKeys(clean.handoffReport.warnings ?? [])).not.toContainEqual(DIRECTION_UNPUBLISHED);

  const later = new Date(EXAMPLE_NOW + 24 * 60 * 60 * 1000).toISOString();
  acceptance.at = later;
  delete acceptance.direction_publication;
  save(file, project);
  for (const args of [['interview', '--check', '--json'], ['handoff', '--json']]) {
    const result = cliAt(dir, later, {}, ...args);
    expect(result.code, result.stderr || result.stdout).toBe(0);
    const warnings = JSON.parse(result.stdout).warnings as Finding[];
    expect(findingKeys(warnings)).toContainEqual(DIRECTION_UNPUBLISHED);
    expect(warnings.find(finding => finding.code === DIRECTION_UNPUBLISHED.code)!.message).toBe(
      'current.direction: the acceptance was written by an earlier release, which did not record a publication of the direction. The acceptance stands; publishing the direction with rig-create job open --current direction and running rig-create advance accepted again binds one.');
  }

  acceptance.at = NOW;
  const damaged = { ...citation };
  delete damaged.version_sha256;
  acceptance.direction_publication = damaged;
  save(file, project);
  expectParity(dir, [DIRECTION_UNPUBLISHED]);
}, 15_000);

test('seeded stored acceptance checks generator provenance against the registered painting', () => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  expect(obj(obj(arr(project.advances).at(-1)).direction_publication).seeded).toBe(true);
  const provenance = obj(project.generator_provenance);
  expectClean(dir, { record: 'current.rig' });

  for (const args of [['next'], ['interview', '--check'], ['handoff']]) {
    for (const flags of [[], ['--json']]) {
      const result = cli(dir, ...args, ...flags);
      expect(result.code, result.stderr || result.stdout).toBe(0);
      expect(result.stderr.trim().split('\n')).toEqual([GENERATOR_NOTICE]);
      if (flags.length) expect(JSON.parse(result.stdout)).not.toHaveProperty('generator_provenance');
    }
  }
  delete project.generator_provenance;
  save(file, project);
  expectParity(dir, [SEEDED_REFUSAL]);
  project.generator_provenance = { ...provenance, painting_sha256: sha256('different artwork') };
  save(file, project);
  expectParity(dir, [SEEDED_REFUSAL]);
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

test.each([
  ['accepted', RIG_CONFIG],
  ['accepted', 'specs/rig/interview-requirements.json'],
  ['motion', RIG_CONFIG],
] as const)('#1527 documented handoff split at %s after %s changes', (stage, file) => {
  const dir = stage === 'accepted' ? currentProject() : fixture(retainMotionBoundary, 'example-current/project.json');
  expectClean(dir, { record: 'current.rig' });
  appendFileSync(join(dir, file), '\n');
  const report = checkedWithoutRefusals(dir);
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
  const summary = cli(dir, 'interview', '--check');
  expect(summary.code, summary.stderr).toBe(0);
  expect(summary.stdout).toContain('handoff will refuse until the stale rig is rebuilt and recorded');
  expectHandoffOnlyRefusal(dir, 'OUTPUT_STALE', 'current.rig:');
  const next = JSON.parse(cli(dir, 'next', '--json').stdout) as NextReport;
  expect(next.moves).toContainEqual(expect.objectContaining({ field: 'current.rig' }));
}, 15_000);

test('#1489 #1512 an open output comment warns on check, direction advance and handoff', () => {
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
  expect(expectClean(dir, { record: 'current.rig' }).handoffReport.warnings).toContainEqual(expect.objectContaining(OPEN_COMMENT));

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
  expect(expectClean(dir, { record: 'current.rig' }).handoffReport.warnings).toContainEqual(expect.objectContaining(OPEN_COMMENT));
}, 15_000);

test.each([
  ['open acceptance', '', OPEN_COMMENT],
  ['unrelated closure', 'response.txt', { code: 'COMMENT_CLOSURE_AFTER_UNRELATED', path: 'comment_closures[0]' }],
  ['unattested closure', 'evidence/comments/response.txt', { code: 'COMMENT_CLOSURE_RESPONSE_UNATTESTED', path: 'comment_closures[0]' }],
] as const)('#1512 a 3.0.0 %s warns after the old cutoffs in check and handoff', (_name, path, finding) => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const acceptance = obj(arr(project.advances).at(-1));
  delete acceptance.comment_dispositions;
  expect(Date.parse(String(acceptance.at))).toBeGreaterThan(Date.parse('2026-12-04T04:00:00Z'));
  const actSha = retainComment(dir, project, 'rig', new Date(COMMAND_NOW - 1000).toISOString());
  if (path) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), 'Synthetic response.\n');
    project.comment_closures = [{ comment: 0, act_sha256: actSha, by: 'agent', at: NOW, after: [binding(dir, path)] }];
  }
  save(file, project);
  const { checkReport, handoffReport } = expectClean(dir, { record: 'current.rig' });
  const warning = expect.objectContaining({ code: finding.code,
    path: path ? `${finding.path}.after[0]` : finding.path });
  expect(checkReport.warnings).toContainEqual(warning);
  expect(handoffReport.warnings).toContainEqual(warning);
  expect(checkReport.comments).toContainEqual(expect.objectContaining({ comment: 0, closed: Boolean(path) }));
  // A closure WARN blocks no forward write; an open comment on an earlier acceptance blocks a new acceptance.
  expect(checkReport.warnings.find(row => row.code === finding.code)?.message).toContain(path ? 'Nothing needs doing.'
    : 'an earlier release recorded this acceptance with comment dispositions optional, so check and handoff only warn; a new rig-create advance accepted is refused until each open comment has a disposition.');

  acceptance.comment_dispositions = [];
  if (path) obj(arr(project.comment_closures)[0]).response_scope_required = true;
  save(file, project);
  expectParity(dir, path ? [OPEN_COMMENT, finding] : [OPEN_COMMENT]);
  if (path) {
    obj(arr(project.comment_closures)[0]).after = [];
    save(file, project);
    expectParity(dir, [OPEN_COMMENT, { code: 'COMMENT_CLOSURE_INVALID', path: finding.path }]);
  }
});

test('#1522 a config-only closure needs a recorded model change and check and handoff share the repair', () => {
  const dir = fixture(retainMotionBoundary, 'example-current/project.json');
  const file = join(dir, 'project.json');
  const project = load(file);
  const seen = binding(dir, RIG_MODEL);
  const input = join(dir, RIG_CONFIG);
  const config = readFileSync(input, 'utf8');
  const commentAt = new Date(COMMAND_NOW - 2_000).toISOString();
  const actSha = retainComment(dir, project, 'rig', commentAt, null, binding(dir, RIG_CONFIG));
  save(file, project);
  const closeArgs = ['comment', '--close', '0', '--act-sha256', actSha];
  const afterArg = () => `${RIG_CONFIG}=${binding(dir, RIG_CONFIG).sha256}`;
  const code = 'COMMENT_CLOSURE_OUTPUT_UNCHANGED';

  appendFileSync(input, '\n');
  const original = readFileSync(file);
  const unchanged = cli(dir, ...closeArgs, '--after', afterArg());
  expect(unchanged.code, unchanged.stderr).toBe(1);
  expect(unchanged.stderr).toContain(code);
  expect(readFileSync(file)).toEqual(original);
  expect(binding(dir, RIG_MODEL)).toEqual(seen);

  const edited = config.replace('"amp": 0.9', '"amp": 1.1');
  expect(edited).not.toBe(config);
  writeFileSync(input, edited);
  const partsBin = join(import.meta.dir, '../node_modules/@rig-c/parts/bin/rig-parts.cjs');
  const partsRoot = 'outputs/parts/rig';
  const staging = 'outputs/rig.next';
  const env = { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
    PATH: `${join(import.meta.dir, '../node_modules/.bin')}${delimiter}${process.env.PATH ?? ''}` };
  for (const args of [
    ['rig', '--config', RIG_CONFIG, '--parts', partsRoot, '--out', staging],
    ['check', '--rig', staging, '--parts', partsRoot, '--source', 'inputs/painting.png',
      '--requirements', 'specs/rig/interview-requirements.json', '--out', `${staging}/check`,
      '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes'],
  ]) {
    const built = run([process.execPath, partsBin, ...args], dir, env);
    expect(built.code, built.stderr || built.stdout).toBe(0);
  }
  const builtAt = new Date(COMMAND_NOW - 1_000).toISOString();
  const recorded = cliAt(dir, builtAt, {}, 'record', 'rig', '--from', staging, '--config', RIG_CONFIG);
  expect(recorded.code, recorded.stderr).toBe(0);
  const changed = binding(dir, RIG_MODEL);
  expect(changed.sha256).not.toBe(seen.sha256);
  const closed = cli(dir, ...closeArgs, '--after', afterArg(), '--json');
  expect(closed.code, closed.stderr).toBe(0);
  expect(JSON.parse(closed.stdout).entry).toMatchObject({ output_change_required: true, output_change: changed });
  expectClean(dir, { record: 'current.rig' });

  const good = load(file);
  const historical = structuredClone(good);
  const legacy = obj(arr(historical.comment_closures)[0]);
  delete legacy.output_change_required;
  delete legacy.output_change;
  save(file, historical);
  const { checkReport, handoffReport } = expectClean(dir, { record: 'current.rig' });
  const warning = checkReport.warnings.find(row => row.code === code);
  expect(warning?.message).toContain('an earlier release');
  expect(handoffReport.warnings).toContainEqual(warning);

  const damaged = obj(arr(good.comment_closures)[0]);
  delete damaged.output_change;
  save(file, good);
  const path = 'comment_closures[0]';
  const { refusals, warnings } = expectParity(dir, [{ code, path }]);
  expect(warnings).toContainEqual(expect.objectContaining(OPEN_COMMENT));
  const planned = cli(dir, 'next', '--json');
  const next = JSON.parse(planned.stdout) as NextReport;
  const remedy = next.moves.find(move => move.field === 'comments[0]' && move.command?.includes('--after'))?.command;
  expect(remedy).toContain('--replaces 0');
  expect(refusals.find(row => row.code === code)?.message).toContain(remedy!);

  appendFileSync(input, '\n');
  const damagedBytes = readFileSync(file);
  const rejected = cli(dir, ...closeArgs, '--replaces', '0', '--after', afterArg());
  expect(rejected.code, rejected.stderr).toBe(1);
  expect(rejected.stderr).toContain(code);
  expect(readFileSync(file)).toEqual(damagedBytes);
  writeFileSync(input, edited);
  const runnable = remedy!.replace("'<path>=<sha256>'", shellWord(afterArg()));
  const repaired = run(['bash', '-ec',
    'runner=("$1" "$2" "$3"); rig-create() { "${runner[@]}" "$@"; }; eval "$4"',
    '_', process.execPath, join(import.meta.dir, 'cli-at.ts'), NOW, runnable], dir, {});
  expect(repaired.code, repaired.stderr).toBe(0);
  expect(obj(arr(load(file).comment_closures)[1])).toMatchObject({ replaces: 0, output_change: changed });
  expectClean(dir, { record: 'current.rig' });
}, 30_000);

test.each([
  ['removed', '', 'COMMENT_CLOSURE_INVALID', false],
  ['unrelated', 'response.txt', 'COMMENT_CLOSURE_AFTER_UNRELATED', false],
  ['unattested', 'evidence/comments/response.txt', 'COMMENT_CLOSURE_RESPONSE_UNATTESTED', true],
] as const)('#1512 repairs %s evidence using the command printed by check and handoff', (_name, path, code, noChange) => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  obj(arr(project.advances).at(-1)).comment_dispositions = [];
  const shownPath = 'shown-response.txt';
  writeFileSync(join(dir, shownPath), 'Shown in the synthetic Review publication.');
  const actSha = retainComment(dir, project, null, new Date(COMMAND_NOW - 1000).toISOString(), null, binding(dir, shownPath));
  save(file, project);
  writeFileSync(join(dir, shownPath), 'Changed in response to the comment.');
  const after = `${shownPath}=${binding(dir, shownPath).sha256}`;
  const close = ['comment', '--close', '0', '--act-sha256', actSha];
  const first = cli(dir, ...close, '--after', after, '--json');
  expect(first.code, first.stderr).toBe(0);
  const original = obj(arr(load(file).comment_closures)[0]);
  expect(original.response_scope_required).toBe(true);
  expectClean(dir, { record: 'current.rig' });
  const validBytes = readFileSync(file);
  const premature = cli(dir, ...close, '--replaces', '0', '--after', after);
  expect(premature.code, premature.stderr).toBe(1);
  expect(premature.stderr).toContain('COMMENT_CLOSURE_INVALID');
  expect(readFileSync(file)).toEqual(validBytes);

  const damaged = load(file);
  if (path) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), 'Unrelated evidence.');
  }
  const refused = obj(arr(damaged.comment_closures)[0]);
  refused.after = path ? [binding(dir, path)] : [];
  save(file, damaged);
  const finding = { code, path: 'comment_closures[0]' };
  const checked = expectParity(dir, [OPEN_COMMENT, finding]);
  const handedOff = JSON.parse(cli(dir, 'handoff', '--json').stdout) as { refusals: Finding[] };
  const command = `rig-create comment --close 0 ${shellWord(dir)} --act-sha256 ${actSha} --replaces 0`;
  const printed = noChange
    ? `${command} --no-change --reason '<reason>' --answers-comment ${actSha} --by '<owner>' --owner-chat '<file>' --said-at '<ISO>' --relayed-by '<operator>'`
    : `${command} --after '<path>=<sha256>'`;
  for (const report of [checked, handedOff]) {
    expect(report.refusals.find(row => row.code === code)?.message).toContain(printed);
    expect(report.refusals.find(row => row.code === OPEN_COMMENT.code)?.message).toContain(printed);
  }
  const words = 'owner-reply.txt';
  writeFileSync(join(dir, words), 'Keep the displayed result.');
  const authority = ['--no-change', '--reason', 'The owner confirmed the result.', '--answers-comment', actSha,
    '--by', 'owner', '--owner-chat', words, '--said-at', NOW, '--relayed-by', 'operator'];
  const repairArgs = noChange ? authority : ['--after', after];
  const bytes = readFileSync(file);
  const blocked = cli(dir, ...close, ...repairArgs);
  expect(blocked.code, blocked.stderr).toBe(1);
  expect(blocked.stderr).toContain(code);
  const badRepair = noChange ? ['--no-change', '--reason', 'No owner reply.'] : ['--after', `${shownPath}=${sha256('wrong bytes')}`];
  const rejected = cli(dir, ...close, '--replaces', '0', ...badRepair);
  expect(rejected.code, rejected.stderr).toBe(1);
  expect(rejected.stderr).toContain(noChange ? 'COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED' : 'COMMENT_CLOSURE_INVALID');
  expect(readFileSync(file)).toEqual(bytes);
  const repaired = cli(dir, ...close, '--replaces', '0', ...repairArgs, '--json');
  expect(repaired.code, repaired.stderr).toBe(0);
  const repairedClosures = arr(load(file).comment_closures);
  expect(repairedClosures[0]).toEqual(arr((JSON.parse(bytes.toString()) as JsonObject).comment_closures)[0]);
  expect(repairedClosures[1]).toMatchObject({ comment: 0, act_sha256: actSha, replaces: 0 });
  const clean = expectClean(dir, { record: 'current.rig' });
  expect(clean.checkReport.warnings).toEqual([]);
  expect(clean.handoffReport.warnings).toBeUndefined();
  const repairedBytes = readFileSync(file);
  expect(JSON.parse(cli(dir, ...close, '--replaces', '0', ...repairArgs, '--json').stdout).replayed).toBe(true);
  expect(readFileSync(file)).toEqual(repairedBytes);

  // A superseded closure cannot be replaced a second time: no fork from the same index.
  const forkArgs = noChange
    ? ['--no-change', '--reason', 'A second owner reply.', ...authority.slice(3)]
    : ['--after', after, '--reason', 'A second response.'];
  const fork = cli(dir, ...close, '--replaces', '0', ...forkArgs);
  expect(fork.code, fork.stderr).toBe(1);
  expect(fork.stderr).toContain('COMMENT_CLOSURE_INVALID');
  expect(readFileSync(file)).toEqual(repairedBytes);
  const forked = load(file);
  arr(forked.comment_closures).push({ ...obj(arr(forked.comment_closures)[1]), reason: 'A second response.' });
  save(file, forked);
  expectParity(dir, [OPEN_COMMENT, { code: 'COMMENT_CLOSURE_INVALID', path: 'comment_closures[2]' }]);
  writeFileSync(file, repairedBytes);

  const brokenLink = load(file);
  obj(arr(brokenLink.comment_closures)[1]).replaces = 1;
  save(file, brokenLink);
  expectParity(dir, [OPEN_COMMENT, finding, { code: 'COMMENT_CLOSURE_INVALID', path: 'comment_closures[1]' }]);
}, 30_000);

test('documented handoff-only exception: HANDOFF_RIG_STEP_PENDING after an interview-answer reset', () => {
  const dir = join(tempDir(), 'project');
  copyLegacyCurrentExample(dir);
  const legacy = expectClean(dir, { record: 'current.rig' });
  expect(findingKeys(legacy.checkReport.warnings.filter(({ code }) => code === PICK_CHRONOLOGY)))
    .toEqual([{ code: PICK_CHRONOLOGY, path: `${POST_PICK_PATH}.choice.registered_at` }]);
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

const LIVE_REVIEW_CUTOFF = Date.parse(OUTPUT_COMMENT_UNINGESTED_SINCE);
const LIVE_NOW = LIVE_REVIEW_CUTOFF + 60_000;
const LIVE_CLI = join(import.meta.dir, 'cli-at.ts');
const LIVE_REVIEWER = { id: 'synthetic-owner', role: 'owner' } as const;
const RENDER_RUN = 'check/idle_frames/render-run.json';

async function liveCommand(cwd: string, command: string[], env = process.env) {
  const child = Bun.spawn(command, { cwd, env, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  return { stdout, stderr, code };
}

function liveCli(dir: string, args: string[], at = LIVE_NOW) {
  return liveCommand(dir, [process.execPath, ...jobRuntimeExecArgv(), LIVE_CLI, new Date(at).toISOString(), ...args, dir, '--json']);
}

async function submitDirectionComment(host: JobOwnerHost, at: number): Promise<string> {
  const { publication, generation } = host.session.status();
  if (!publication) throw new Error('Review did not publish the direction output');
  const { publicationId, source } = publication;
  expect(source.selector).toMatchObject({ kind: 'current', output: 'direction' });
  const url = `${host.origin}/jobs/${host.session.jobId}/ui`;
  const headers = { origin: host.origin, 'X-Review-Capability': host.session.hostCredentials().ui, 'content-type': 'application/json' };
  const post = async (route: string, body: object): Promise<JsonObject> =>
    (await fetch(`${url}/${route}`, { method: 'POST', headers, body: JSON.stringify(body) })).json() as Promise<JsonObject>;
  const pageId = randomUUID();
  const displayed = await post('displayed', { publicationId, pageId, sourceHash: source.sourceHash });
  expect(displayed.ok).toBe(true);
  setSystemTime(new Date(at));
  try {
    const reply = await post('acts', {
      publicationId, pageId, displayedNonce: obj(displayed.value).displayedNonce,
      expectedGeneration: generation, submissionId: randomUUID(), kind: 'comments',
      value: { comments: [{ text: 'Please rerender the synthetic direction frames from the retained build.' }] },
    });
    expect(reply).toMatchObject({ ok: true, value: { kind: 'comments', at: new Date(at).toISOString() } });
    return String(obj(reply.value).actId);
  } finally { setSystemTime(); }
}

async function expectReviewAwait(dir: string, actId: string): Promise<void> {
  const next = await liveCli(dir, ['next']);
  expect(next.code, next.stderr || next.stdout).toBe(0);
  const report = JSON.parse(next.stdout) as NextReport;
  expect(report).toMatchObject({ stage: 'accepted', accepted: false });
  expect(report.awaits).toContain(`review_comments[${actId}]`);
  expect(report.moves.map(move => move.command)).toContain(`rig-create job acts ${shellWord(dir)} --json --omit-images`);
  expect(report.moves.some(move => move.command?.includes(`--from-review ${actId}`))).toBe(true);
  expect(report.moves.some(move => move.command?.startsWith('rig-create handoff '))).toBe(false);
}

function copyAcceptedProject(root: string): string {
  const dir = join(realpathSync(root), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  return dir;
}

async function publishDirectionForReview(dir: string, at = LIVE_REVIEW_CUTOFF - 2): Promise<JobOwnerHost> {
  const host = await openCreateJob(dir, LIVE_REVIEWER, at);
  try {
    await openCurrentPublication(dir, host, 'direction', at);
    return host;
  } catch (error) {
    host.stop();
    throw error;
  }
}

const ACCEPTED_PLAN_STALE = 'ADVANCE_ACCEPTED_PLAN_STALE';
const ACCEPTED_PLAN_REVISED = 'ADVANCE_ACCEPTED_PLAN_REVISED';
const ACCEPTED_PLAN_EVIDENCE_INVALID = 'ADVANCE_ACCEPTED_PLAN_EVIDENCE_INVALID';
const ACCEPTED_PLAN_OUTPUT_STALE = 'ADVANCE_ACCEPTED_PLAN_OUTPUT_STALE';

async function acceptedPlanReaders(dir: string, at: number) {
  return Promise.all([liveCli(dir, ['interview', '--check'], at), liveCli(dir, ['handoff'], at)]);
}

async function expectRevisedAcceptedPlans(dir: string, at: number, path: string): Promise<void> {
  const [checked, handedOff] = await acceptedPlanReaders(dir, at);
  expect(checked.code, checked.stderr || checked.stdout).toBe(0);
  const report = JSON.parse(checked.stdout) as CheckReport;
  expect(report).toMatchObject({ ok: true, refusals: [], warnings: [
    expect.objectContaining({ code: ACCEPTED_PLAN_REVISED, path,
      message: expect.stringContaining('acceptance no longer covers the current parts plan') }),
  ] });
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(1);
  expect(JSON.parse(handedOff.stdout)).toEqual({
    ok: false, project_dir: report.project_dir, refusals: [], warnings: report.warnings,
  });
}

async function expectCleanAcceptedPlans(dir: string, at: number): Promise<void> {
  for (const result of await acceptedPlanReaders(dir, at)) {
    expect(result.code, result.stderr || result.stdout).toBe(0);
    const report = JSON.parse(result.stdout) as CheckReport;
    expect(report.ok).toBe(true);
    expect(report.refusals ?? []).toEqual([]);
    expect(report.warnings ?? []).toEqual([]);
  }
}

async function acceptedPlanNext(dir: string, at: number): Promise<NextReport> {
  const result = await liveCli(dir, ['next'], at);
  expect(result.code, result.stderr || result.stdout).toBe(0);
  return JSON.parse(result.stdout) as NextReport;
}

function followAcceptedPlanMove(dir: string, command: string, at: number) {
  const cli = [process.execPath, ...jobRuntimeExecArgv(), LIVE_CLI, new Date(at).toISOString()].map(shellWord).join(' ');
  return liveCommand(dir, ['bash', '-c', `rig-create() { ${cli} "$@"; }\n${command}`]);
}

function copyBeforeFirstAcceptance(): string {
  const dir = copyAcceptedProject(tempDir());
  const file = join(dir, 'project.json');
  const project = load(file);
  // Start at the direction boundary so the test can bind an extra input before the acceptance writer runs.
  const checkpoint = arr(project.advances).slice(0, -1);
  expect(obj(checkpoint.at(-1)).stage).toBe('direction');
  expect(obj(arr(project.advances).at(-1))).toMatchObject({ stage: 'accepted', plan_evidence_stamp: expect.any(Object) });
  project.stage = 'direction';
  project.advances = checkpoint;
  save(file, project);
  return dir;
}

test('#1524 unstamped plan edits warn and a fresh acceptance refuses to seal stale bytes', async () => {
  const dir = copyAcceptedProject(tempDir());
  const projectPath = join(dir, 'project.json');
  const legacy = load(projectPath);
  const acceptance = obj(arr(legacy.advances).at(-1));
  // Model the earlier release, which wrote neither field.
  delete acceptance.plan_evidence;
  delete acceptance.plan_evidence_stamp;
  save(projectPath, legacy);
  const plan = join(dir, 'plans/rigging.md');
  const original = readFileSync(plan);
  const at = Date.parse(afterRecordedEvents(dir, NOW));
  const host = await publishDirectionForReview(dir, at);
  try {
    const before = readFileSync(projectPath);
    appendFileSync(plan, 'No physics. No blink.\n');
    const [checked, handedOff] = await acceptedPlanReaders(dir, at + 1000);
    expect(checked.code, checked.stderr || checked.stdout).toBe(0);
    const warning = (JSON.parse(checked.stdout) as CheckReport).warnings.find(row => row.code === 'STEP_PLAN_STALE');
    expect(warning).toMatchObject({ code: 'STEP_PLAN_STALE', path: 'interview.step_plans[1]',
      message: expect.stringContaining('An earlier release recorded the acceptance without a plan stamp') });
    expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(0);
    expect(JSON.parse(handedOff.stdout).warnings).toContainEqual(warning);
    const result = await liveCli(dir, ['advance', 'accepted'], at + 2000);
    expect(result.code, result.stderr || result.stdout).toBe(1);
    expect(result.stderr).toContain(ACCEPTED_PLAN_STALE);
    expect(result.stderr).toContain('plans/rigging.md');
    expect(readFileSync(projectPath)).toEqual(before);
    writeFileSync(plan, original);
    await expectCleanAcceptedPlans(dir, at + 3000);
  } finally { host.stop(); }
});

test('#1524 stamped acceptance shares refusals for edited rigging and assemble files and for removed evidence', async () => {
  const dir = copyBeforeFirstAcceptance();
  const projectPath = join(dir, 'project.json');
  const at = Date.parse(afterRecordedEvents(dir, NOW));
  const proposed = await liveCli(dir, ['plan', 'propose', 'parts', '--file', 'plans/parts.md', '--by', 'agent',
    '--input', PARTS_CONFIG], at);
  expect(proposed.code, proposed.stderr || proposed.stdout).toBe(0);
  expect(JSON.parse(proposed.stdout).inputs).toContainEqual(binding(dir, PARTS_CONFIG));
  const host = await publishDirectionForReview(dir, at + 1000);
  try {
    const accepted = await liveCli(dir, ['advance', 'accepted'], at + 2000);
    expect(accepted.code, accepted.stderr || accepted.stdout).toBe(0);
    const bytes = readFileSync(projectPath);
    const project = load(projectPath);
    const index = arr(project.advances).length - 1;
    const path = `advances[${index}].plan_evidence`;
    const receipt = obj(arr(project.advances)[index]);
    expect(receipt.plan_evidence).toHaveLength(4);
    expect(receipt.plan_evidence_stamp).toMatchObject({
      proposal_count: arr(obj(project.interview).step_plans).length,
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    await expectCleanAcceptedPlans(dir, at + 3000);

    for (const { step, file, text, other } of [
      { step: 'rigging', file: 'plans/rigging.md', text: 'No physics. No blink.\n', other: [] },
      { step: 'rigging', file: 'plans/rigging.md', text: null, other: [] },
      { step: 'parts', file: PARTS_CONFIG, text: ' \n', other: [{ code: 'STRUCTURE_DECISIONS_INVALID', path: 'signoffs[0].structure' }] },
    ]) {
      const target = join(dir, file);
      const original = readFileSync(target);
      if (text === null) rmSync(target);
      else appendFileSync(target, text);
      const expected = { code: ACCEPTED_PLAN_STALE, path: `${path}[${step}]` };
      const [checked, handedOff] = await acceptedPlanReaders(dir, at + 3000);
      const report = expectParityResults(checked, handedOff, [expected, ...other]);
      expect(report.warnings.some(warning => warning.code === 'STEP_PLAN_STALE')).toBe(false);
      const finding = report.refusals.find(row => row.code === expected.code)!;
      expect(finding.message).toContain(file);
      expect(finding.message).toContain('Restore the exact accepted bytes');
      expect(finding.message).toContain(`restore --source='<accepted-commit>' -- ${file} && rig-create interview --check`);
      expect(finding.message).toContain(`rig-create plan propose ${step}`);
      if (step === 'parts') expect(finding.message).toContain(`--input ${PARTS_CONFIG}`);
      const next = await acceptedPlanNext(dir, at + 3000);
      expect(next.accepted).toBe(false);
      expect(next.refusals).toContainEqual(expect.objectContaining({ code: expected.code, field: expected.path }));
      const repair = next.moves.find(move => move.field === expected.path);
      if (text === null) expect(repair).toMatchObject({ command: null, act: expect.stringContaining('git -C') });
      else expect(repair?.command).toStartWith('rig-create plan propose ');
      expect(next.moves.some(move => move.command?.startsWith('rig-create handoff '))).toBe(false);
      writeFileSync(target, original);
      await expectCleanAcceptedPlans(dir, at + 3000);
      expect(readFileSync(projectPath)).toEqual(bytes);
    }

    for (const field of ['plan_evidence', 'plan_evidence_stamp', 'one proposal']) {
      const damaged = JSON.parse(bytes.toString('utf8')) as JsonObject;
      const row = obj(arr(damaged.advances)[index]);
      if (field === 'one proposal') arr(row.plan_evidence).pop();
      else delete row[field];
      save(projectPath, damaged);
      const [checked, handedOff] = await acceptedPlanReaders(dir, at + 4000);
      const report = expectParityResults(checked, handedOff, [{ code: ACCEPTED_PLAN_EVIDENCE_INVALID, path }]);
      expect(report.refusals[0]?.message).toContain("restore --source='<accepted-commit>' -- project.json && rig-create interview --check");
      const next = await acceptedPlanNext(dir, at + 4000);
      expect(next.accepted).toBe(false);
      expect(next.moves).toContainEqual(expect.objectContaining({ field: path, command: null }));
    }
    writeFileSync(projectPath, bytes);
    await expectCleanAcceptedPlans(dir, at + 4000);
  } finally { host.stop(); }
});

test('#1524 an input-only proposal repair requires fresh scoped producer evidence before reacceptance', async () => {
  const dir = copyBeforeFirstAcceptance();
  const projectPath = join(dir, 'project.json');
  const evidence = 'evidence/assemble record.json';
  writeFileSync(join(dir, evidence), readFileSync(join(dir, PARTS_CONFIG)));
  const at = Date.parse(afterRecordedEvents(dir, NOW));
  const propose = ['plan', 'propose', 'parts', '--file', 'plans/parts.md', '--by', 'agent', '--input', evidence];
  const proposed = await liveCli(dir, propose, at);
  expect(proposed.code, proposed.stderr || proposed.stdout).toBe(0);
  const firstProposal = JSON.parse(proposed.stdout) as JsonObject;
  const host = await publishDirectionForReview(dir, at + 1000);
  try {
    const accepted = await liveCli(dir, ['advance', 'accepted'], at + 2000);
    expect(accepted.code, accepted.stderr || accepted.stdout).toBe(0);
    const bytes = readFileSync(projectPath);
    const initialProject = load(projectPath);
    const index = arr(initialProject.advances).length - 1;
    const moveAt = (offset: number) => at + offset * 1000;
    const repeated = await liveCli(dir, propose, moveAt(3));
    expect(repeated.code, repeated.stderr || repeated.stdout).toBe(0);
    expect(readFileSync(projectPath)).toEqual(bytes);

    const words = join(dir, 'owner-words.txt');
    writeFileSync(words, 'Keep those synthetic parts.\n');
    const feedback = await liveCli(dir, ['plan', 'feedback', 'parts', '--words-file', words, '--by', 'owner',
      '--said-at', new Date(moveAt(3)).toISOString(), '--relayed-by', 'agent'], moveAt(4));
    expect(feedback.code, feedback.stderr || feedback.stdout).toBe(0);
    await expectCleanAcceptedPlans(dir, moveAt(5));
    expect((await acceptedPlanNext(dir, moveAt(5))).accepted).toBe(true);

    appendFileSync(join(dir, evidence), ' \n');
    const repair = await acceptedPlanNext(dir, moveAt(6));
    const path = `advances[${index}].plan_evidence[parts]`;
    expect(repair).toMatchObject({ accepted: false, refusals: [expect.objectContaining({ code: ACCEPTED_PLAN_STALE, field: path })] });
    const proposalCommand = repair.moves.find(move => move.field === path)?.command;
    expect(proposalCommand).toBe(`rig-create plan propose parts ${shellWord(dir)} --file plans/parts.md --by agent --input ${shellWord(evidence)}`);
    const revised = await followAcceptedPlanMove(dir, proposalCommand!, moveAt(7));
    expect(revised.code, revised.stderr || revised.stdout).toBe(0);
    const afterProposal = load(projectPath);
    const proposals = arr(obj(afterProposal.interview).step_plans).map(obj);
    expect(proposals.at(-1)).toMatchObject({ step: 'parts', sha256: firstProposal.sha256,
      inputs: expect.arrayContaining([binding(dir, evidence)]) });
    expect(obj(proposals.at(-2)).feedback).toEqual([expect.objectContaining({ owner_words: 'Keep those synthetic parts.\n' })]);
    expect(afterProposal.signoffs).toEqual(initialProject.signoffs);
    expect(arr(afterProposal.advances)).toEqual(arr(initialProject.advances));

    await expectRevisedAcceptedPlans(dir, moveAt(8), path);
    const revisedInput = readFileSync(join(dir, evidence));
    appendFileSync(join(dir, evidence), 'Unrecorded second edit.\n');
    const [checked, handedOff] = await acceptedPlanReaders(dir, moveAt(8));
    expectParityResults(checked, handedOff, [{ code: ACCEPTED_PLAN_STALE, path }]);
    const tampered = await acceptedPlanNext(dir, moveAt(8));
    expect(tampered.moves).toEqual([expect.objectContaining({
      field: path, command: proposalCommand,
    })]);
    writeFileSync(join(dir, evidence), revisedInput);
    await expectRevisedAcceptedPlans(dir, moveAt(8), path);
    const pending = await acceptedPlanNext(dir, moveAt(8));
    expect(pending.accepted).toBe(false);
    expect(pending.moves).toContainEqual(expect.objectContaining({
      field: 'current.parts', command: expect.stringContaining('rig-parts assemble'),
    }));
    expect(pending.moves.some(move => /^rig-create (handoff|advance accepted) /.test(move.command ?? ''))).toBe(false);
    const stale = async (at: number) => {
      const before = readFileSync(projectPath);
      const result = await liveCli(dir, ['advance', 'accepted'], at);
      expect(result.code, result.stderr || result.stdout).toBe(1);
      expect(result.stderr).toContain(ACCEPTED_PLAN_OUTPUT_STALE);
      expect(result.stderr).toContain('current.parts');
      expect(readFileSync(projectPath)).toEqual(before);
    };
    await stale(moveAt(9));

    const rerecord = await liveCli(dir, ['record', 'parts', '--from', 'outputs/parts', '--config', PARTS_CONFIG], moveAt(10));
    expect(rerecord.code, rerecord.stderr || rerecord.stdout).toBe(0);
    await stale(moveAt(11));

    const producer = join(import.meta.dir, '../node_modules/@rig-c/parts/bin/rig-parts.cjs');
    const env = { ...process.env, SOURCE_DATE_EPOCH: String(Math.floor(moveAt(12) / 1000)) };
    for (const args of [
      ['assemble', '--source', 'inputs/painting.png', '--full', 'derived/layers', '--config', PARTS_CONFIG, '--out', PARTS_STAGING],
      ['check-parts', '--parts', `${PARTS_STAGING}/rig`, '--out', `${PARTS_STAGING}/check`],
    ]) {
      const result = await liveCommand(dir, [process.execPath, producer, ...args], env);
      expect(result.code, result.stderr || result.stdout).toBe(0);
    }
    const rebuilt = await liveCli(dir, ['record', 'parts', '--from', PARTS_STAGING, '--config', PARTS_CONFIG], moveAt(13));
    expect(rebuilt.code, rebuilt.stderr || rebuilt.stdout).toBe(0);
    const downstream = await acceptedPlanNext(dir, moveAt(14));
    expect(downstream.accepted).toBe(false);
    expect(downstream.moves.some(move => move.command?.startsWith('rig-create advance accepted '))).toBe(false);
    // The Parts producer carried the same product bytes. Refresh the existing downstream bindings in order.
    for (const [index, args] of [
      ['record', 'rig', '--from', 'outputs/rig', '--config', RIG_CONFIG],
      ['record', 'motion', '--from', 'outputs/motion'],
      ['record', 'direction', '--from', 'outputs/direction', '--direction', CURRENT_DIRECTION_PATH],
    ].entries()) {
      const result = await liveCli(dir, args, moveAt(15 + index));
      expect(result.code, result.stderr || result.stdout).toBe(0);
    }
    await openCurrentPublication(dir, host, 'direction', moveAt(18));
    const reacceptance = await acceptedPlanNext(dir, moveAt(19));
    expect(reacceptance.accepted).toBe(false);
    expect(reacceptance.moves.some(move => move.command?.startsWith('rig-create handoff '))).toBe(false);
    const advance = reacceptance.moves.find(move => move.command?.startsWith('rig-create advance accepted '))?.command;
    expect(advance).toBe(`rig-create advance accepted ${shellWord(dir)}`);
    const finished = await followAcceptedPlanMove(dir, advance!, moveAt(20));
    expect(finished.code, finished.stderr || finished.stdout).toBe(0);
    await expectCleanAcceptedPlans(dir, moveAt(21));
    expect((await acceptedPlanNext(dir, moveAt(21))).accepted).toBe(true);
  } finally { host.stop(); }
});

test.each([['before', -1], ['at', 0]] as const)(
  '#1490 shares live Review findings %s the cutoff and withholds the handoff move', async (_label, offset) => {
    const dir = copyAcceptedProject(tempDir());
    const host = await publishDirectionForReview(dir);
    const projectFile = join(dir, 'project.json');
    const finding = { code: 'OUTPUT_COMMENT_UNINGESTED', path: 'review_acts' };
    try {
      const actId = await submitDirectionComment(host, LIVE_REVIEW_CUTOFF + offset);
      const before = readFileSync(projectFile);
      const checked = await liveCli(dir, ['interview', '--check']);
      const handedOff = await liveCli(dir, ['handoff']);
      const severity = offset < 0 ? 'warnings' : 'refusals';
      const { [severity]: findings } = JSON.parse(checked.stdout) as CheckReport;
      expect(findings).toEqual([expect.objectContaining({
        ...finding, message: expect.stringContaining(`comment --from-review ${actId}`),
      })]);
      if (offset < 0) {
        expect(checked.code, checked.stderr || checked.stdout).toBe(0);
        expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(0);
        expect(JSON.parse(handedOff.stdout)).toMatchObject({ ok: true, warnings: findings });
      } else {
        expectParityResults(checked, handedOff, [finding]);
      }
      await expectReviewAwait(dir, actId);
      expect(readFileSync(projectFile)).toEqual(before);
    } finally { host.stop(); }
  },
);

test.each([
  ['created before the cutoff', LIVE_REVIEW_CUTOFF - 1],
  ['created at the cutoff', LIVE_REVIEW_CUTOFF],
  ['with no stored time', null],
] as const)(
  '#1490 dates a stopped Review host by its writer binding %s', async (_label, at) => {
    const dir = copyAcceptedProject(tempDir());
    const openedAt = at ?? LIVE_REVIEW_CUTOFF;
    const host = await publishDirectionForReview(dir, openedAt);
    host.stop();

    const stored = readWriterBinding(dir)!;
    expect(stored.createdAt).toBe(new Date(openedAt).toISOString());
    if (at === null) {
      const { createdAt: _createdAt, ...legacyBinding } = stored;
      writePrivateJson(join(dir, JOB_BINDING_FILE), legacyBinding, true);
    }

    const restarted = await openCreateJob(dir, LIVE_REVIEWER, LIVE_NOW);
    try {
      const rebound = readWriterBinding(dir)!;
      expect(rebound.jobId).toBe(stored.jobId);
      expect(rebound.listenerIncarnation).not.toBe(stored.listenerIncarnation);
      expect(rebound.createdAt).toBe(at === null ? undefined : stored.createdAt);
    } finally { restarted.stop(); }

    const unavailable = { code: 'JOB_ACTS_READ_REFUSED', path: 'project.json' };
    const checked = await liveCli(dir, ['interview', '--check']);
    const handedOff = await liveCli(dir, ['handoff']);
    if (at === LIVE_REVIEW_CUTOFF) {
      expectParityResults(checked, handedOff, [unavailable]);
    } else {
      expect(checked.code, checked.stderr || checked.stdout).toBe(0);
      expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(0);
      expect(JSON.parse(checked.stdout).warnings).toContainEqual(expect.objectContaining(unavailable));
      expect(JSON.parse(handedOff.stdout).warnings).toContainEqual(expect.objectContaining(unavailable));
    }

    // next never ends at a dead end: it first offers the moves that resolve the unreadable host.
    const reopen = `rig-create job open ${shellWord(dir)} --reviewer ${shellWord(stored.identity.reviewer.id)} --role ${stored.identity.reviewer.role}`;
    const close = `rig-create job close ${shellWord(dir)}`;
    const enforced = at === LIVE_REVIEW_CUTOFF;
    const next = await liveCli(dir, ['next']);
    expect(next.code, next.stderr || next.stdout).toBe(0);
    const report = JSON.parse(next.stdout) as NextReport;
    expect(report.stage).toBe('accepted');
    expect(report.warnings).toContainEqual(expect.objectContaining(unavailable));
    const commands = report.moves.map(move => move.command ?? '');
    expect(commands.slice(0, 2)).toEqual([reopen, close]);
    expect(commands.some(command => command.startsWith('rig-create handoff '))).toBe(!enforced);
    if (enforced) {
      expect(commands).toEqual([reopen, close]);
      const refusal = (JSON.parse(handedOff.stdout) as { refusals: Finding[] }).refusals;
      expect(refusal).toEqual([expect.objectContaining({ ...unavailable, message: expect.stringContaining(reopen) })]);
      expect(refusal[0]!.message).toContain(close);
    } else {
      expect(handedOff.code).toBe(0);
    }
    const text = await liveCommand(dir, [process.execPath, ...jobRuntimeExecArgv(), LIVE_CLI, new Date(LIVE_NOW).toISOString(), 'next', dir]);
    expect(text.code, text.stderr || text.stdout).toBe(0);
    expect(text.stdout).toContain(`WARN [JOB_ACTS_READ_REFUSED]`);
    expect(text.stdout).toContain(`job open ${shellWord(dir)} --reviewer ${shellWord(stored.identity.reviewer.id)}`);
    expect(text.stdout).toContain(`job close ${shellWord(dir)}`);
    expect(text.stdout.includes(`handoff ${shellWord(dir)}`)).toBe(!enforced);
  },
  15_000,
);

describe('#1490 recorded Review comment closure', () => {
  const root = tempDir('rig-create-review-closure-', { scope: 'suite' });
  let dir: string;

  beforeAll(async () => {
    dir = copyAcceptedProject(root);
    const file = join(dir, 'project.json');
    const project = load(file);
    obj(arr(project.advances).at(-1)).comment_dispositions = [];
    save(file, project);
    const current = join(dir, 'outputs/direction');
    const staged = join(dir, 'outputs/direction.next');
    cpSync(current, staged, { recursive: true });
    const frames = join(staged, 'check/idle_frames');
    rmSync(frames, { recursive: true });
    mkdirSync(frames);
    const core = join(import.meta.dir, '../node_modules/@rig-c/core/bin/rigc.cjs');
    const rendered = await liveCommand(frames, [process.execPath, core, 'render', '--candidate', '../build', '--animation', 'idle',
      '--fps', '12', '--max', '640', '--geometry', '--out', '.', '--loop-seam-bar', '8,0', '--loop-seam-cap', '12'],
    // A rebuild between the comment and the close, distinct from the example's own epoch.
    { ...process.env, SOURCE_DATE_EPOCH: String(Math.floor((LIVE_NOW - 1_000) / 1000)) });
    expect(rendered.code, rendered.stderr || rendered.stdout).toBe(0);
    expect(sha256(readFileSync(join(staged, RENDER_RUN)))).not.toBe(sha256(readFileSync(join(current, RENDER_RUN))));
  }, 30_000);

  test('#1525 advance refuses unread or open Review comments; ingesting and closing restores acceptance, check and handoff', async () => {
    const host = await publishDirectionForReview(dir);
    try {
      const actId = await submitDirectionComment(host, LIVE_REVIEW_CUTOFF);
      const file = join(dir, 'project.json');
      const beforePending = readFileSync(file);
      const pending = await liveCli(dir, ['advance', 'accepted']);
      expect(pending.code).toBe(1);
      expect(pending.stderr).toContain('OUTPUT_COMMENT_UNINGESTED');
      expect(pending.stderr).toContain(`comment --from-review ${actId}`);
      expect(readFileSync(file)).toEqual(beforePending);
      expectParityResults(await liveCli(dir, ['interview', '--check']), await liveCli(dir, ['handoff']),
        [{ code: 'OUTPUT_COMMENT_UNINGESTED', path: 'review_acts' }]);
      const ingested = await liveCli(dir, ['comment', '--from-review', actId]);
      expect(ingested.code, ingested.stderr || ingested.stdout).toBe(0);
      const receipt = obj(arr(load(join(dir, 'project.json')).review_acts).at(-1));
      expect(receipt).toMatchObject({ actId, kind: 'comments', comment: 0 });
      const beforeOpen = readFileSync(file);
      const open = await liveCli(dir, ['advance', 'accepted']);
      expect(open.code).toBe(1);
      expect(open.stderr).toContain(OPEN_COMMENT.code);
      expect(open.stderr).toContain('comment --close 0');
      expect(readFileSync(file)).toEqual(beforeOpen);
      expectParityResults(
        await liveCli(dir, ['interview', '--check']),
        await liveCli(dir, ['handoff']),
        [OPEN_COMMENT],
      );

      const recorded = await liveCli(dir, ['record', 'direction', '--from', 'outputs/direction.next', '--direction', 'specs/direction/direction.json']);
      expect(recorded.code, recorded.stderr || recorded.stdout).toBe(0);
      const after = binding(dir, `outputs/direction/${RENDER_RUN}`);
      const closed = await liveCli(dir, ['comment', '--close', '0', '--act-sha256', String(receipt.sha256),
        '--after', `${after.path}=${after.sha256}`], LIVE_NOW + 1);
      expect(closed.code, closed.stderr || closed.stdout).toBe(0);
      expect(JSON.parse(closed.stdout)).toMatchObject({ entry: { after: [after] } });
      // The closure is recorded; the rebuilt direction still needs its publication and a new acceptance.
      const closedCheck = await liveCli(dir, ['interview', '--check'], LIVE_NOW + 1);
      expect(JSON.parse(closedCheck.stdout)).toMatchObject({ comments: [expect.objectContaining({ closed: true })] });
      expectParityResults(closedCheck, await liveCli(dir, ['handoff'], LIVE_NOW + 1), [DIRECTION_UNPUBLISHED]);
      await openCurrentPublication(dir, host, 'direction', LIVE_NOW + 2);
      const accepted = await liveCli(dir, ['advance', 'accepted'], LIVE_NOW + 3);
      expect(accepted.code, accepted.stderr || accepted.stdout).toBe(0);
      const clear = await liveCli(dir, ['interview', '--check'], LIVE_NOW + 3);
      expect(clear.code, clear.stderr || clear.stdout).toBe(0);
      expect(JSON.parse(clear.stdout)).toMatchObject({ ok: true, refusals: [], comments: [expect.objectContaining({ closed: true })] });
      const ready = await liveCli(dir, ['handoff'], LIVE_NOW + 3);
      expect(ready.code, ready.stderr || ready.stdout).toBe(0);
      expect(JSON.parse(ready.stdout)).toMatchObject({ ok: true, record: 'current.rig' });
    } finally { host.stop(); }
  });
});

test('#1525 advance refuses a stopped Review host even on a binding that the readers warn about', async () => {
  const dir = copyAcceptedProject(tempDir());
  const file = join(dir, 'project.json');
  const host = await publishDirectionForReview(dir);
  host.stop();
  const before = readFileSync(file);
  const stopped = await liveCli(dir, ['advance', 'accepted']);
  expect(stopped.code).toBe(1);
  expect(stopped.stderr).toContain('JOB_ACTS_READ_REFUSED');
  const reopen = `rig-create job open ${shellWord(dir)} --reviewer synthetic-owner --role owner`;
  expect(stopped.stderr).toContain(reopen);
  expect(readFileSync(file)).toEqual(before);
  for (const args of [['interview', '--check'], ['handoff']]) {
    const result = await liveCli(dir, args);
    expect(result.code, result.stderr || result.stdout).toBe(0);
    expect(JSON.parse(result.stdout).warnings).toContainEqual(expect.objectContaining({ code: 'JOB_ACTS_READ_REFUSED' }));
  }
  const reopened = await openCreateJob(dir, LIVE_REVIEWER, LIVE_NOW);
  try {
    const accepted = await liveCli(dir, ['advance', 'accepted'], LIVE_NOW + 1);
    expect(accepted.code, accepted.stderr || accepted.stdout).toBe(0);
    expect(load(file).stage).toBe('accepted');
    expect(readFileSync(file)).not.toEqual(before);
  } finally { reopened.stop(); }
});

test('#1528 owner rule changes require a recorded relay and acceptance cites it', async () => {
  const { generateExampleCurrentLive } = await import('../scripts/generate-example-current.ts');
  const root = realpathSync(tempDir('rig-create-bar-relay-'));
  const input = (name: string, contents: string) => {
    const path = join(root, name);
    writeFileSync(path, contents);
    return path;
  };
  const reason = input('reason.txt', 'Relay the synthetic bar policy.\n');
  const bar = input('bar.txt', 'Inspect the synthetic motion.\n');
  const initial = input('initial.txt', 'Require two pixels of sway.\n');
  const replacementWords = '\uFEFFRequire three pixels of sway.\n';
  const withdrawalWords = 'Withdraw the numeric sway bar.\n';
  const replacementFile = input('replacement words.txt', replacementWords);
  const withdrawalFile = input('withdrawal.txt', withdrawalWords);
  const rule = { spec: 'rig-parts-visible-sway/1', metric: 'peak_to_peak_tip_minus_root_x', unit: 'output_px',
    comparator: 'gte', subject: { part: 'lantern', slot: 'lantern', attachment: 'lantern' }, threshold_px: 2 };
  const initialRule = input('initial.json', JSON.stringify(rule));
  const replacementRule = input("owner's replacement.json", JSON.stringify({ ...rule, threshold_px: 3 }));
  const relay = (file: string, said: string, by = 'owner') => ['--by', by, '--owner-chat', file, '--said-at', said, '--relayed-by', 'operator'];
  const entries = (dir: string) => arr(obj(load(join(dir, 'project.json')).plan).bar_amendments).map(obj);
  const dir = await generateExampleCurrentLive(join(root, 'walk'), { replay: { recordedRig(projectDir) {
    const file = join(projectDir, 'project.json');
    const at = Date.parse(String(obj(obj(load(file).current).rig).at));
    const iso = (offset = 0) => new Date(at + offset).toISOString();
    const amend = (offset: number, ...args: string[]) => cliAt(projectDir, iso(offset), {}, 'plan', 'bar-amend', 'motion',
      '--reason-file', reason, '--bar-file', bar, ...args);
    const applied = amend(-2, '--by', 'operator', '--quote-file', initial, '--rule-file', initialRule);
    expect(applied.code, applied.stderr).toBe(0);
    for (const [offset, wordsFile, operation] of [
      [-1, replacementFile, ['--rule-file', replacementRule]],
      [0, withdrawalFile, ['--withdraw']],
    ] as const) {
      const reference = referenceArgument(entryReference(entries(projectDir).at(-1)!));
      const args = ['--supersedes', reference, ...operation];
      const original = readFileSync(file);
      const legacy = amend(offset, ...args, '--by', 'agent', '--quote-file', wordsFile);
      expect(legacy.code).toBe(2);
      expect(legacy.stderr).toContain('BAR_AMENDMENT_OWNER_CHAT_REQUIRED');
      const agent = amend(offset, ...args, ...relay(wordsFile, iso(offset - 1), ' Agent '));
      expect(agent.code).toBe(1);
      expect(agent.stderr).toContain('OWNER_CHAT_INVALID');
      const early = amend(offset, ...args, ...relay(wordsFile, iso(offset - 2)));
      expect(early.code).toBe(1);
      expect(early.stderr).toContain('BAR_AMENDMENT_CHRONOLOGY');
      expect(readFileSync(file)).toEqual(original);
      const template = legacy.stderr.trimEnd().split('\n').at(-1)!;
      expect(template).toBe(`rig-create plan bar-amend motion ${shellWord(projectDir)}`
        + ` --supersedes ${shellWord(reference)} --reason-file ${shellWord(reason)} --bar-file ${shellWord(bar)} ${operation.map(shellWord).join(' ')}`
        + " --by '<owner>' --owner-chat '<words file>' --said-at '<ISO>' --relayed-by '<operator>'");
      const command = template.replace("'<owner>'", 'owner').replace("'<words file>'", () => shellWord(wordsFile))
        .replace("'<ISO>'", shellWord(iso(offset - 1))).replace("'<operator>'", 'operator');
      const entry = [process.execPath, join(import.meta.dir, 'cli-at.ts'), iso(offset)].map(shellWord).join(' ');
      const recovered = run(['bash', '-c', `rig-create() { ${entry} "$@"; }\n${command}`], projectDir, {});
      expect(recovered.code, recovered.stderr).toBe(0);
    }
  } } });
  const [original, replacement, withdrawal] = entries(dir);
  const ownerChat = (entry: JsonObject, verbatim: string) => ({ source: OWNER_CHAT_SOURCE, by: 'owner',
    at: entry.at, said_at: entry.said_at, relayed_by: 'operator', verbatim });
  expect(replacement).toMatchObject({ owner_chat_required: true, ...ownerChat(replacement!, replacementWords), said_at: original!.at });
  expect(withdrawal).toMatchObject({ owner_chat_required: true, ...ownerChat(withdrawal!, withdrawalWords), said_at: replacement!.at });
  const acceptedBytes = readFileSync(join(dir, 'project.json'));
  const accepted = load(join(dir, 'project.json'));
  expect(obj(arr(accepted.advances).at(-1))).toMatchObject({ stage: 'accepted', owner_rules: [
    { state: 'replaced', entry: entryReference(original!), replaced_by: entryReference(replacement!), owner_chat: ownerChat(replacement!, replacementWords) },
    { state: 'withdrawn', entry: entryReference(replacement!), withdrawn_by: entryReference(withdrawal!), owner_chat: ownerChat(withdrawal!, withdrawalWords) },
  ] });
  expect(expectClean(dir, { record: 'current.rig' }).checkReport.warnings).toEqual([]);

  // Exercise readers on a scratch copy of the writer-created record.
  const copy = join(root, 'tamper');
  cpSync(dir, copy, { recursive: true });
  const copyFile = join(copy, 'project.json');
  const key = { code: 'BAR_AMENDMENT_OWNER_CHAT_REQUIRED', path: 'plan.bar_amendments[2]' };
  const tamper = (change: (entry: JsonObject) => void) => {
    const candidate = structuredClone(accepted);
    change(obj(arr(obj(candidate.plan).bar_amendments).at(-1)));
    save(copyFile, candidate);
  };
  const stripRelay = (entry: JsonObject) => { delete entry.source; delete entry.said_at; delete entry.relayed_by; };
  tamper(entry => { stripRelay(entry); delete entry.owner_chat_required; });
  const { checkReport, handoffReport } = expectClean(copy, { record: 'current.rig' });
  const warning = checkReport.warnings.find(finding => finding.code === key.code);
  expect(warning).toMatchObject(key);
  expect(warning?.message).toContain('This withdrawal was written by an earlier release and has no recorded owner relay.');
  expect(handoffReport.warnings).toContainEqual(warning);
  const historicalNext = JSON.parse(cli(copy, 'next', '--json').stdout) as NextReport;
  expect(historicalNext.accepted).toBe(true);
  expect(historicalNext.warnings).toContainEqual(warning);

  tamper(stripRelay);
  expectParity(copy, [key]);
  tamper(entry => { entry.relayed_by = ''; });
  expectParity(copy, [{ code: 'OWNER_CHAT_INVALID', path: key.path }]);
  tamper(entry => { entry.by = ' Agent '; });
  expectParity(copy, [{ code: 'OWNER_CHAT_INVALID', path: key.path }]);
  tamper(entry => { delete entry.verbatim; });
  expectParity(copy, [{ code: 'BAR_AMENDMENT_INVALID', path: key.path }]);
  expect(JSON.parse(cli(copy, 'next', '--json').stdout)).toMatchObject({ accepted: false,
    moves: expect.arrayContaining([expect.objectContaining({ field: key.path })]) });
  tamper(entry => { entry.said_at = original!.at!; });
  const saidPath = `${key.path}.said_at`;
  expectParity(copy, [{ code: 'BAR_AMENDMENT_CHRONOLOGY', path: saidPath }]);
  const next = JSON.parse(cli(copy, 'next', '--json').stdout) as NextReport;
  expect(next.accepted).toBe(false);
  expect(next.moves).toContainEqual(expect.objectContaining({ field: saidPath, command: `rig-create interview --check ${shellWord(copy)}` }));
  writeFileSync(copyFile, acceptedBytes);
  const repaired = cli(copy, 'interview', '--check', copy, '--json');
  expect(repaired.code, repaired.stdout || repaired.stderr).toBe(0);
  expect(JSON.parse(repaired.stdout)).toMatchObject({ refusals: [], warnings: [] });
}, 120_000);

type Reader = 'check' | 'handoff' | 'next';
type FrozenFindingKey = { code: string; path?: string };
type Baseline = { exit: number; refusals: FrozenFindingKey[]; warnings: FrozenFindingKey[] };
type Snapshot = { files: Record<string, string>; released: Record<Reader, Baseline> };
type Manifest = {
  clock: string;
  readerClock: string;
  producerLockSha256: string;
  snapshots: Record<'accepted' | 'motion-open', Snapshot>;
};
const frozen = join(import.meta.dir, 'fixtures/create-3.0.0');
const manifest = JSON.parse(readFileSync(join(frozen, 'manifest.json'), 'utf8')) as Manifest;
const readers = { check: ['interview', '--check'], handoff: ['handoff'], next: ['next'] };
const fileSha256 = (file: string) => sha256(readFileSync(file));

function frozenFiles(root: string, folder = ''): string[] {
  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap(entry => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return frozenFiles(root, path);
    if (!entry.isFile()) throw new Error(`unexpected frozen entry: ${path}`);
    return [path];
  });
}

test('#1516 frozen registry snapshots match their SHA-256 seals', () => {
  expect(fileSha256(join(frozen, 'producer-lock.json'))).toBe(manifest.producerLockSha256);
  expect(Object.keys(manifest.snapshots).sort()).toEqual(['accepted', 'motion-open']);
  for (const [name, snapshot] of Object.entries(manifest.snapshots)) {
    const root = join(frozen, name);
    const inventory = frozenFiles(root).sort();
    expect(inventory).toEqual(Object.keys(snapshot.files).sort());
    expect(Object.fromEntries(inventory.map(path => [path, fileSha256(join(root, path))]))).toEqual(snapshot.files);
  }
});

test('#1516 the writer clock follows every *_SINCE in src', () => {
  const src = join(import.meta.dir, '../src');
  const anchor = Date.parse(manifest.clock);
  const declarations = frozenFiles(src).filter(path => path.endsWith('.ts')).flatMap(path =>
    [...readFileSync(join(src, path), 'utf8').matchAll(/^\s*(?:export\s+)?const\s+(\w+_SINCE)\b[^=\n]*=\s*([^;\n]+)/gm)]
      .map(([, name, initializer]) => ({ name, path, initializer })));
  expect(declarations.length).toBeGreaterThan(0);
  const uncovered = declarations.filter(({ initializer }) => {
    const date = /^['"]([^'"]+)['"]/.exec(initializer!)?.[1];
    return date === undefined || !(Date.parse(date) < anchor);
  });
  expect(uncovered).toEqual([]);
});

for (const reader of Object.keys(readers) as Reader[]) {
  for (const [name, fixture] of Object.entries(manifest.snapshots)) {
    test(`#1516 ${name} ${reader} keeps the published 3.0.0 result and adds only warnings`, () => {
      const dir = join(tempDir('rig-create-frozen-3-'), name);
      cpSync(join(frozen, name), dir, { recursive: true });
      const { code: exit, stdout, stderr } = cliAt(dir, manifest.readerClock, {}, ...readers[reader], '--json');
      expect(stdout, stderr).not.toBe('');
      const report = JSON.parse(stdout) as { refusals?: FrozenFindingKey[]; warnings?: FrozenFindingKey[] };
      const keys = (rows: FrozenFindingKey[] = []) => rows.map(({ code, path }) => ({ code, ...(path === undefined ? {} : { path }) }));
      const activated = reader === 'check' ? [
        'PLANNED_SEETHROUGH_LAYERS_MISSING', 'PLANNED_RIG_PHYSICS_UNDECLARED', 'COMMENT_CLOSURE_RESPONSE_UNATTESTED',
        'RIG_PARTS_MEMBERSHIP_CHANGED', ...(name === 'motion-open' ? ['OUTPUT_COMMENT_OPEN'] : []),
      ] : [];
      expect({ exit, refusals: keys(report.refusals) }).toEqual({ exit: fixture.released[reader].exit, refusals: fixture.released[reader].refusals });
      for (const warning of fixture.released[reader].warnings) expect(keys(report.warnings)).toContainEqual(warning);
      for (const code of activated) expect(keys(report.warnings).map(row => row.code)).toContain(code);
    });
  }
}
