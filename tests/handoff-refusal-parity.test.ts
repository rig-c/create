import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { declaredPartsFiles, readPartsManifest } from '@rig-c/parts/src/parts.ts';
import { sha256 } from '../src/current.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { type JsonObject } from '../src/templates.ts';
import { arr, obj, setRigPartsPublicationStamp, step } from './fixtures.ts';
import {
  NOW,
  OPEN_COMMENT,
  PARTS_MANIFEST,
  PICK_CHRONOLOGY,
  POST_PICK_PATH,
  binding,
  check,
  cli,
  currentProject,
  expectClean,
  expectParity,
  keepComment,
  load,
  retainComment,
  retainMotionBoundary,
  save,
  type FindingKey,
} from './handoff-refusal-parity-fixture.ts';

const PARTS_MEMBERSHIP = { code: 'RIG_PARTS_MEMBERSHIP_CHANGED', path: 'current.rig' };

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
  if (id === 'constraints') delete row.physics_required;
  else project.derived = [];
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

test.each(['missing', 'non-array'] as const)('#1676 handoff preserves every check refusal and message for a %s rig inventory', mode => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const rig = obj(obj(project.current).rig);
  if (mode === 'missing') delete rig.files;
  else rig.files = { entries: rig.files! };
  save(file, project);
  const before = readFileSync(file);

  const checked = check(dir);
  const handedOff = cli(dir, 'handoff', '--json');
  expect(checked.code, checked.stderr).toBe(1);
  expect(handedOff.code, handedOff.stderr).toBe(1);
  const report = JSON.parse(checked.stdout);
  expect(report.ok).toBe(false);
  expect(report.refusals).toContainEqual(expect.objectContaining({
    code: 'CURRENT_MALFORMED', path: 'current.rig.files', message: expect.any(String),
  }));
  expect(JSON.parse(handedOff.stdout)).toMatchObject({ ok: false });
  expect(JSON.parse(handedOff.stdout).refusals).toEqual(report.refusals);
  expect(readFileSync(file)).toEqual(before);
}, 15_000);
